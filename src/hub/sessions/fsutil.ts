/**
 * Careful file access for the sessions service. Everything under `sessions/` and `inbox/` is
 * untrusted (any process of the user can write there), so readers:
 * - never follow symlinks (a planted `sessions/x.json -> ~/.codex/auth.json` is never opened):
 *   `lstat` when listing, `O_NOFOLLOW` plus an `fstat` regular-file check when reading;
 * - cap how much they read;
 * - never throw: every failure is a value.
 */

import { Buffer } from 'node:buffer';
import { constants, promises as fsp, watch as fsWatch, type FSWatcher } from 'node:fs';
import { homedir as osHomedir } from 'node:os';
import { joinPath } from '../contracts/home.js';
import { errnoCode } from '../contracts/runner.js';

/** What a directory listing says about one regular file. */
export interface FileFacts {
  readonly name: string;
  readonly mtimeMs: number;
  readonly size: number;
  readonly ino: number;
}

/**
 * Regular files of `dir` (symlinks, directories and sockets skipped) with their `lstat` facts.
 * `[]` when the directory does not exist; undefined when it cannot be read (do not treat that as
 * "everything was deleted").
 */
export async function listRegularFiles(dir: string, platform: string, filter: (name: string) => boolean = () => true): Promise<FileFacts[] | undefined> {
  let names: string[];
  try {
    names = await fsp.readdir(dir);
  } catch (error) {
    return errorCode(error) === 'ENOENT' ? [] : undefined;
  }
  const facts = await Promise.all(
    names.filter(filter).map(async (name): Promise<FileFacts | undefined> => {
      try {
        const st = await fsp.lstat(joinPath(platform, dir, name));
        return st.isFile() ? { name, mtimeMs: st.mtimeMs, size: st.size, ino: st.ino } : undefined;
      } catch {
        return undefined;
      }
    }),
  );
  return facts.filter((f): f is FileFacts => f !== undefined);
}

/** The outcome of reading a file. */
export type ReadResult =
  | { readonly ok: true; readonly text: string; readonly size: number; readonly mtimeMs: number; readonly cut: boolean }
  | { readonly ok: false; readonly reason: 'missing' | 'not-file' | 'too-large' | 'error' };

/**
 * Reads a regular file without following a symlink. Files larger than `maxBytes` are refused, or,
 * with `allowCut`, read up to `maxBytes` (`cut: true`).
 */
export async function readRegularFile(path: string, maxBytes: number, allowCut = false): Promise<ReadResult> {
  let fh: Awaited<ReturnType<typeof fsp.open>> | undefined;
  try {
    // O_NOFOLLOW is undefined on Windows (no symlink planting by other users there: per-user ACLs).
    fh = await fsp.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const st = await fh.stat();
    if (!st.isFile()) return { ok: false, reason: 'not-file' };
    if (st.size > maxBytes && !allowCut) return { ok: false, reason: 'too-large' };
    const length = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const { bytesRead } = await fh.read(buf, read, length - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    return { ok: true, text: buf.subarray(0, read).toString('utf8'), size: st.size, mtimeMs: st.mtimeMs, cut: st.size > length };
  } catch (error) {
    const code = errorCode(error);
    // ELOOP: the path is a symlink and O_NOFOLLOW refused it.
    if (code === 'ELOOP' || code === 'EISDIR') return { ok: false, reason: 'not-file' };
    return { ok: false, reason: code === 'ENOENT' ? 'missing' : 'error' };
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/** Deletes a file; true when it is gone afterwards (ENOENT counts as gone). Never throws. */
export async function unlinkQuiet(path: string): Promise<boolean> {
  try {
    await fsp.unlink(path);
    return true;
  } catch (error) {
    return errorCode(error) === 'ENOENT';
  }
}

/** A directory watch; `close` is idempotent. */
export interface DirWatch {
  close(): void;
}

/** How the sources watch directories (injectable: tests pass a fake or disable watching). */
export type WatchDir = (dir: string, onChange: () => void, onError: (error: unknown) => void) => DirWatch | undefined;

/**
 * `fs.watch` on a directory (FSEvents, inotify, ReadDirectoryChangesW), not persistent, so it never
 * keeps the process alive. Undefined when the directory cannot be watched (missing, too many
 * watches); callers rely on their rescan timer then.
 */
export const watchDirectory: WatchDir = (dir, onChange, onError) => {
  let watcher: FSWatcher | undefined;
  try {
    watcher = fsWatch(dir, { persistent: false }, () => onChange());
  } catch (error) {
    onError(error);
    return undefined;
  }
  const w = watcher;
  let closed = false;
  w.on('error', (error) => {
    if (!closed) {
      closed = true;
      w.close();
      onError(error);
    }
  });
  return {
    close() {
      if (closed) return;
      closed = true;
      w.close();
    },
  };
};

/** The `code` of a Node system error, if any (the contract's `errnoCode`, under its older name). */
export const errorCode: (error: unknown) => string | undefined = errnoCode;

/**
 * Whether process `pid` exists (signal 0): true when it does (EPERM: it is someone else's), false
 * when it does not (ESRCH), undefined when that cannot be told. The sessions code's one pid-alive check.
 */
export function pidExists(pid: number, kill: (pid: number, signal: 0) => void = (p, s) => void process.kill(p, s)): boolean | undefined {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    const code = errnoCode(error);
    return code === 'EPERM' ? true : code === 'ESRCH' ? false : undefined;
  }
}

/** True when `path` is `dir` or inside it (separator-aware; case-insensitive on Windows). */
export function isInside(path: string, dir: string, platform: string): boolean {
  if (path === '' || dir === '') return false;
  const norm = (p: string): string => {
    const s = p.replace(/[\\/]+$/, '');
    return platform === 'win32' ? s.replace(/\//g, '\\').toLowerCase() : s;
  };
  const p = norm(path);
  const d = norm(dir);
  const sep = platform === 'win32' ? '\\' : '/';
  return p === d || p.startsWith(d + sep);
}

/**
 * The working directory of the legacy classic games' own `claude -p` opponents:
 * `$CLAUDE_GAME_HOME/ai`, default `~/.claude-game/ai` (src/core/paths.ts `AI_DIR`). Recomputed from
 * `env` rather than imported, so the hub never reads the legacy module's import-time state.
 */
export function legacyClassicAiDir(env: Readonly<Record<string, string | undefined>>, platform: string, homedir?: string): string | undefined {
  const set = (v: string | undefined): string | undefined => (v !== undefined && v.trim() !== '' ? v : undefined);
  const gameHome = set(env.CLAUDE_GAME_HOME);
  if (gameHome !== undefined) return joinPath(platform, gameHome, 'ai');
  let home = set(homedir) ?? set(platform === 'win32' ? (env.USERPROFILE ?? env.HOME) : env.HOME);
  if (home === undefined) {
    try {
      home = set(osHomedir());
    } catch {
      home = undefined;
    }
  }
  return home !== undefined ? joinPath(platform, home, '.claude-game', 'ai') : undefined;
}

/**
 * Directories where Sudocade's own agent processes work (`<sudocade home>/ai`, and the legacy classic
 * games' `~/.claude-game/ai`): a session whose cwd is inside one is an opponent, never a session.
 */
export function internalAgentDirs(ai: string, env: Readonly<Record<string, string | undefined>>, platform: string, homedir?: string): string[] {
  const legacy = legacyClassicAiDir(env, platform, homedir);
  return legacy !== undefined && legacy !== ai ? [ai, legacy] : [ai];
}

/** True when `cwd` is inside one of `dirs` (internalAgentDirs). */
export function isInternalCwd(cwd: string, dirs: readonly string[], platform: string): boolean {
  return dirs.some((d) => isInside(cwd, d, platform));
}

/**
 * Wraps `run` so its calls never overlap: a call while one runs makes exactly one more run after it
 * (calls in between share it), and every caller's promise settles once a run that started after its
 * call has finished. Sources use it for their own refresh, because their watch and follow-up timers
 * call it directly, outside the source host's serialisation: two scans in parallel would read (and
 * fold) the same event files twice, and could fold an older event after a newer one.
 */
export function serializeRuns(run: () => Promise<void>): () => Promise<void> {
  let inFlight: Promise<void> | undefined;
  let again: Promise<void> | undefined;
  const go = (): Promise<void> => {
    if (inFlight !== undefined) {
      const after = (): Promise<void> => {
        again = undefined;
        return go();
      };
      again ??= inFlight.then(after, after);
      return again;
    }
    const current = run().finally(() => {
      if (inFlight === current) inFlight = undefined;
    });
    inFlight = current;
    return current;
  };
  return go;
}
