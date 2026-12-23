/**
 * The 'claude-files' source: the record files in `sessions/` (the Claude mod writes
 * `sessions/claude-<id>.json`; the hub itself persists hook-derived and reconciled records there, so
 * a restarted hub reads its own state back the same way). fs.watch plus a 2 s rescan.
 *
 * Every file is untrusted: symlinks are never followed, files over RECORD_FILE_MAX_BYTES are
 * skipped, unparsable ones are ignored until they change (a partial write by a non-atomic writer is
 * simply read again once it is complete), and a record must live in the file its agent and id name.
 * Unchanged files (same mtime, size and inode) are not re-read.
 */

import { joinPath, TEMP_FILE_PATTERN } from '../../contracts/home.js';
import type { RefreshReason, SessionSourceContext, SessionSourceHandle } from '../../contracts/session-registry.js';
import { sessionFileName, SESSION_TIMING, validateSessionRecord, type AgentId } from '../../contracts/sessions.js';
import { listRegularFiles, readRegularFile, serializeRuns, watchDirectory, type DirWatch, type WatchDir } from '../fsutil.js';
import { realScheduler, type RecordFileSource, type Scheduler } from '../types.js';

/** Record files larger than this are not records (a real one is well under 4 KiB). */
export const RECORD_FILE_MAX_BYTES = 64 * 1024;

/** Watch events are coalesced for this long before a rescan. */
export const WATCH_DEBOUNCE_MS = 40;

/** Options of the files source. */
export interface FilesSourceOptions {
  /** Directory watcher (default `fs.watch`); `false` relies on the rescan timer alone. */
  readonly watch?: WatchDir | false;
  readonly scheduler?: Scheduler;
}

interface Known {
  readonly mtimeMs: number;
  readonly size: number;
  readonly ino: number;
  /** The session the file held when it last parsed, for `forget` on delete. */
  readonly session?: { readonly agent: AgentId; readonly id: string };
}

/** Creates the 'claude-files' source. */
export function createFilesSource(options: FilesSourceOptions = {}): RecordFileSource {
  return {
    id: 'claude-files',
    label: 'Session record files',
    agents: ['claude', 'codex'],
    intervalMs: SESSION_TIMING.rescanMs,
    recordFiles: true,
    async start(ctx) {
      return startFilesSource(ctx, options);
    },
  };
}

async function startFilesSource(ctx: SessionSourceContext, options: FilesSourceOptions): Promise<SessionSourceHandle> {
  const dir = ctx.paths.sessions;
  const scheduler = options.scheduler ?? realScheduler;
  const watchFn = options.watch === undefined ? watchDirectory : options.watch;
  const known = new Map<string, Known>();
  const problems = new Map<string, number>();
  let watcher: DirWatch | undefined;
  let debounce: unknown;
  let stopped = false;
  let handle: SessionSourceHandle;

  const ensureWatch = (): void => {
    if (watchFn === false || watcher !== undefined || stopped) return;
    watcher = watchFn(
      dir,
      () => {
        if (debounce !== undefined || stopped) return;
        debounce = scheduler.setTimeout(() => {
          debounce = undefined;
          void handle.refresh('watch');
        }, WATCH_DEBOUNCE_MS);
      },
      (error) => {
        watcher = undefined;
        ctx.log(`watch stopped (${error instanceof Error ? error.message : String(error)}); rescanning every ${SESSION_TIMING.rescanMs} ms`);
      },
    );
  };

  const scan = async (): Promise<void> => {
    const files = await listRegularFiles(dir, ctx.platform, (n) => n.endsWith('.json') && !n.startsWith('.') && !TEMP_FILE_PATTERN.test(n));
    if (files === undefined) return;
    const present = new Set(files.map((f) => f.name));
    // Read changed files first, then emit in one synchronous pass (one change batch).
    const changed = files.filter((f) => {
      const k = known.get(f.name);
      return k === undefined || k.mtimeMs !== f.mtimeMs || k.size !== f.size || k.ino !== f.ino;
    });
    const reads = await Promise.all(changed.map(async (f) => ({ f, r: await readRegularFile(joinPath(ctx.platform, dir, f.name), RECORD_FILE_MAX_BYTES) })));
    if (stopped) return;
    for (const { f, r } of reads) {
      const base = { mtimeMs: f.mtimeMs, size: f.size, ino: f.ino };
      if (!r.ok) {
        if (r.reason === 'missing') continue;
        known.set(f.name, base);
        complain(f.name, f.mtimeMs, r.reason);
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(r.text);
      } catch {
        known.set(f.name, base);
        complain(f.name, f.mtimeMs, 'not JSON (partial write?)');
        continue;
      }
      const check = validateSessionRecord(parsed);
      if (!check.ok) {
        known.set(f.name, base);
        complain(f.name, f.mtimeMs, check.problems.join('; '));
        continue;
      }
      const rec = check.record;
      if (sessionFileName(rec.agent, rec.id) !== f.name) {
        known.set(f.name, base);
        complain(f.name, f.mtimeMs, 'record does not belong to this file name');
        continue;
      }
      known.set(f.name, { ...base, session: { agent: rec.agent, id: rec.id } });
      problems.delete(f.name);
      ctx.emit(rec);
    }
    for (const [name, k] of [...known]) {
      if (present.has(name)) continue;
      known.delete(name);
      problems.delete(name);
      if (k.session !== undefined) ctx.forget(k.session.agent, k.session.id);
    }
  };

  /** Logs a bad file once per version of it (never its content). */
  const complain = (name: string, mtimeMs: number, why: string): void => {
    if (problems.get(name) === mtimeMs) return;
    problems.set(name, mtimeMs);
    ctx.log(`ignoring ${name}: ${why}`);
  };

  // One scan at a time, whether the host's timer or the watch debounce asks (serializeRuns).
  const refresh = serializeRuns(async () => {
    if (stopped) return;
    ensureWatch();
    try {
      await scan();
    } catch (error) {
      ctx.log(`scan failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  handle = {
    refresh: (_reason: RefreshReason) => refresh(),
    stop() {
      stopped = true;
      watcher?.close();
      watcher = undefined;
      if (debounce !== undefined) scheduler.clearTimeout(debounce);
      debounce = undefined;
    },
  };
  return handle;
}
