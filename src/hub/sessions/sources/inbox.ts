/**
 * The 'hook-inbox' source: folds `inbox/*.evt` (Codex hooks through the sh shim, Claude's fallback
 * hooks and Windows through `sudocade report`) into session records, then deletes the files. The hub is
 * the inbox's only consumer; `readSessionSnapshot` folds it read-only.
 *
 * One scan: list the directory (lstat, symlinks skipped), sort oldest first (mtime, then name), read
 * at most INBOX_LIMITS.maxFilesPerScan files (each cut to MAX_INBOX_EVENT_BYTES), fold them in order
 * in one synchronous pass, then delete what was folded or judged junk. A backlog larger than one
 * scan schedules the next scan at once. Scans never overlap (`serializeRuns`), whichever of the
 * host's timer, the directory watch or the follow-up asks for one. Payloads are never logged.
 */

import { joinPath } from '../../contracts/home.js';
import { INBOX_LIMITS, MAX_INBOX_EVENT_BYTES } from '../../contracts/inbox.js';
import type { RefreshReason, SessionSource, SessionSourceContext, SessionSourceHandle } from '../../contracts/session-registry.js';
import { SESSION_TIMING, sessionKey, type SessionRecord } from '../../contracts/sessions.js';
import { foldAll, judgeInboxFile, sortInboxFiles, type DecodedEvent } from '../fold.js';
import { listRegularFiles, readRegularFile, serializeRuns, unlinkQuiet, watchDirectory, type DirWatch, type WatchDir } from '../fsutil.js';
import { realScheduler, type Scheduler } from '../types.js';
import { WATCH_DEBOUNCE_MS } from './files.js';

/** Options of the inbox source. */
export interface InboxSourceOptions {
  readonly watch?: WatchDir | false;
  readonly scheduler?: Scheduler;
  /** Files folded per scan (default INBOX_LIMITS.maxFilesPerScan). */
  readonly maxFilesPerScan?: number;
}

/** Pending permission markers (`pending/`) older than this are deleted. */
export const PENDING_MARKER_MAX_AGE_MS = INBOX_LIMITS.maxAgeMs;

/** Creates the 'hook-inbox' source. */
export function createInboxSource(options: InboxSourceOptions = {}): SessionSource {
  return {
    id: 'hook-inbox',
    label: 'Hook events (Codex, Claude fallback)',
    agents: ['codex', 'claude'],
    intervalMs: SESSION_TIMING.rescanMs,
    async start(ctx: SessionSourceContext): Promise<SessionSourceHandle> {
      return startInboxSource(ctx, options);
    },
  };
}

async function startInboxSource(ctx: SessionSourceContext, options: InboxSourceOptions): Promise<SessionSourceHandle> {
  const dir = ctx.paths.inbox;
  const scheduler = options.scheduler ?? realScheduler;
  const watchFn = options.watch === undefined ? watchDirectory : options.watch;
  const perScan = Math.max(1, options.maxFilesPerScan ?? INBOX_LIMITS.maxFilesPerScan);
  let watcher: DirWatch | undefined;
  let debounce: unknown;
  let followUp: unknown;
  let stopped = false;
  let markersCleanedAt = Number.NEGATIVE_INFINITY;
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
        ctx.log(`watch stopped (${error instanceof Error ? error.message : String(error)})`);
      },
    );
  };

  const scan = async (): Promise<void> => {
    const now = ctx.now();
    const listed = await listRegularFiles(dir, ctx.platform);
    if (listed === undefined || listed.length === 0) return;
    const sorted = sortInboxFiles(listed);
    const batch = sorted.slice(0, perScan);
    const reads = await Promise.all(
      batch.map(async (f) => {
        // Files older than the inbox's lifetime are dropped unread.
        if (now - f.mtimeMs > INBOX_LIMITS.maxAgeMs) return { f, text: undefined };
        const r = await readRegularFile(joinPath(ctx.platform, dir, f.name), MAX_INBOX_EVENT_BYTES, true);
        return { f, text: r.ok ? r.text : undefined };
      }),
    );
    if (stopped) return;
    const fold: DecodedEvent[] = [];
    const remove: string[] = [];
    let dropped = 0;
    for (const { f, text } of reads) {
      const verdict = judgeInboxFile(f, text, now);
      if (verdict.kind === 'fold') fold.push(verdict.decoded);
      else if (verdict.kind === 'drop') {
        remove.push(f.name);
        dropped++;
      }
    }
    if (fold.length > 0) {
      const table = new Map<string, SessionRecord>(ctx.current().map((r) => [sessionKey(r.agent, r.id), r]));
      const { emitted } = foldAll(table, fold);
      for (const rec of emitted) ctx.emit(rec);
      for (const d of fold) remove.push(d.file);
    }
    if (dropped > 0) ctx.log(`dropped ${dropped} unusable inbox file(s)`);
    await Promise.all(remove.map((name) => unlinkQuiet(joinPath(ctx.platform, dir, name))));
    if (sorted.length > batch.length && !stopped && followUp === undefined) {
      followUp = scheduler.setTimeout(() => {
        followUp = undefined;
        void handle.refresh('timer');
      }, 0);
    }
  };

  /** Deletes permission markers nobody cleared (a session that died while waiting). Hourly. */
  const cleanMarkers = async (): Promise<void> => {
    const now = ctx.now();
    if (now - markersCleanedAt < 60 * 60_000) return;
    markersCleanedAt = now;
    const markers = await listRegularFiles(ctx.paths.pending, ctx.platform);
    if (markers === undefined) return;
    await Promise.all(markers.filter((m) => now - m.mtimeMs > PENDING_MARKER_MAX_AGE_MS).map((m) => unlinkQuiet(joinPath(ctx.platform, ctx.paths.pending, m.name))));
  };

  // One scan at a time, whoever asks (the host's timer, the watch debounce, the follow-up): see serializeRuns.
  const refresh = serializeRuns(async () => {
    if (stopped) return;
    ensureWatch();
    try {
      await scan();
      await cleanMarkers();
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
      for (const h of [debounce, followUp]) if (h !== undefined) scheduler.clearTimeout(h);
      debounce = undefined;
      followUp = undefined;
    },
  };
  return handle;
}
