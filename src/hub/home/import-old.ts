/**
 * The one-time copy of a player's files from the home this app had under its old name (`ducky`:
 * contracts/home.ts `oldDefaultHome`) into the Sudocade home, so the duck, coins, scores, saves,
 * settings and friends are there on the first start after the rename (DECISIONS D7).
 *
 * How it stays safe:
 * - **The old home is only ever read.** It stays as it is, as a backup, and an old install keeps working.
 * - **Nothing is replaced.** A Sudocade home that already holds a player's files is left alone.
 * - **All or nothing.** Everything is copied to `<home>/.import/data` first. Only a complete copy is
 *   marked `ready` and moved into place, and `imported.json` ends it. A start after a crash or a full
 *   disk copies again, or goes on moving what was ready.
 * - **Never an empty duck by mistake.** When the copy fails the caller says so and does not start: a
 *   new duck on top would hide the old one.
 *
 * What belongs to one run of the old app stays behind (RUN_ENTRIES). An explicit home (SUDOCADE_HOME,
 * or the old DUCKY_HOME) is used as it is, so there is nothing to copy.
 */

import { cp, lstat, mkdir, open, readdir, readFile, rm, rmdir, stat } from 'node:fs/promises';
import { DIR_MODE, FILE_MODE, joinPath, oldDefaultHome, resolveSudocadeHome, TEMP_FILE_PATTERN, type HomeEnv, type VersionedFile } from '../contracts/home.js';
import { errnoCode } from '../contracts/runner.js';
import { createAtomicWriter, renameWithRetry } from './atomic.js';
import { isProcessAlive } from './claim.js';

/** `<home>/imported.json`: the copy is done. */
export const IMPORT_MARKER = 'imported.json';
/** `<home>/.import`: the copy while it is being made. */
export const IMPORT_DIR = '.import';
/** What one run of the old app left: sockets, sessions, hook events, logs, scripts with the old name. */
export const RUN_ENTRIES: readonly string[] = Object.freeze(['run', 'sessions', 'inbox', 'pending', 'bin', 'log', 'ai']);
/** Any of these with something in it means the Sudocade home has a player already. */
const PLAYER_ENTRIES: readonly string[] = Object.freeze(['store', 'saves', 'identity', 'friends.json', 'config.json']);

/** `imported.json`. */
export interface ImportMarker extends VersionedFile {
  readonly v: 1;
  /** The old home. */
  readonly from: string;
  /** Epoch ms. */
  readonly at: number;
}

export type ImportOutcome =
  /** Nothing to do: done before, no old home, an explicit home, or a player is here already. */
  | { readonly kind: 'none' }
  | { readonly kind: 'imported'; readonly from: string }
  /** `message` is one line for the player. */
  | { readonly kind: 'failed'; readonly message: string };

/** What tests replace. */
export interface ImportDeps {
  readonly now?: () => number;
  readonly pid?: number;
  readonly pidAlive?: (pid: number) => boolean;
  readonly sleep?: (ms: number) => Promise<void>;
  /** How long another process may take before this one gives up (default 20 s). */
  readonly waitMs?: number;
  /** Copies one entry of the old home (default `fs.cp`). */
  readonly copy?: (from: string, to: string) => Promise<void>;
}

const isMissing = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(errnoCode(error) ?? '');

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/** True for a file with something in it, or a folder that holds one. */
async function holdsSomething(path: string): Promise<boolean> {
  let s;
  try {
    s = await stat(path);
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
  if (!s.isDirectory()) return s.size > 0;
  for (const name of await readdir(path)) if (await holdsSomething(joinPath(process.platform, path, name))) return true;
  return false;
}

async function copyEntry(from: string, to: string): Promise<void> {
  await cp(from, to, {
    recursive: true,
    // A settings file kept by a dotfile manager is a link: bring what it says, not the link.
    dereference: true,
    errorOnExist: true,
    force: false,
    preserveTimestamps: true,
    // An old app that is still open may be writing: its temp files come and go.
    filter: (source) => !TEMP_FILE_PATTERN.test(source.split(/[\\/]/).at(-1) ?? ''),
  });
}

/** Who is copying: the pid in `.import/pid`, or undefined when it cannot be read. */
async function ownerPid(path: string): Promise<number | undefined> {
  const pid = Number((await readFile(path, 'utf8').catch(() => '')).trim());
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

/** Copies the old home into the Sudocade home of `h`, once. Never throws. */
export async function importOldHome(h: HomeEnv, deps: ImportDeps = {}): Promise<ImportOutcome> {
  const resolved = resolveSudocadeHome(h);
  if (resolved.source !== 'default') return { kind: 'none' };
  const home = resolved.path;
  const old = oldDefaultHome(h);
  const at = (...parts: string[]): string => joinPath(h.platform, home, ...parts);
  const now = deps.now ?? Date.now;
  const pid = deps.pid ?? process.pid;
  const alive = deps.pidAlive ?? isProcessAlive;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const copy = deps.copy ?? copyEntry;
  const staging = at(IMPORT_DIR);
  const data = at(IMPORT_DIR, 'data');
  const ready = at(IMPORT_DIR, 'ready');
  const giveUpAt = now() + (deps.waitMs ?? 20_000);
  let mine = false;
  try {
    for (;;) {
      if (await exists(at(IMPORT_MARKER))) return { kind: 'none' };
      if (await exists(ready)) break;
      if (!(await exists(staging))) {
        // The old app refused a home that is a link, so a link holds no player's files.
        const source = await lstat(old).catch((error: unknown) => {
          if (isMissing(error)) return undefined;
          throw error;
        });
        if (source === undefined || !source.isDirectory()) return { kind: 'none' };
        for (const name of PLAYER_ENTRIES) if (await holdsSomething(at(name))) return { kind: 'none' };
        await mkdir(home, { recursive: true, mode: DIR_MODE });
        try {
          await mkdir(staging, { mode: DIR_MODE });
          mine = true;
        } catch (error) {
          if (errnoCode(error) !== 'EEXIST') throw error;
        }
      }
      if (mine) {
        await writeNew(at(IMPORT_DIR, 'pid'), `${pid}\n`);
        await mkdir(data, { mode: DIR_MODE });
        for (const name of (await readdir(old)).sort()) {
          if (RUN_ENTRIES.includes(name) || name.startsWith('.') || name === IMPORT_MARKER) continue;
          await copy(joinPath(h.platform, old, name), joinPath(h.platform, data, name));
        }
        await writeNew(ready, '');
        break;
      }
      // Somebody else is at it: a hub and the command that opened it can start in the same moment.
      const owner = await ownerPid(at(IMPORT_DIR, 'pid'));
      const age = now() - (await stat(staging).then((s) => s.mtimeMs, () => now()));
      if (owner === undefined ? age > 5_000 : owner === pid || !alive(owner)) {
        // Left by a start that ended half way: nothing in it is the only copy of anything.
        await rm(staging, { recursive: true, force: true });
        continue;
      }
      if (now() >= giveUpAt) return { kind: 'failed', message: 'Sudocade is still copying your duck and saves in another window. Try again in a moment.' };
      await sleep(100);
    }
    for (const name of await readdir(data).catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    })) {
      const target = at(name);
      // An empty folder (made by a hook that ran first) gives way; anything with content stays.
      await rmdir(target).catch(() => undefined);
      if (await exists(target)) continue;
      await renameWithRetry(joinPath(h.platform, data, name), target, h.platform).catch((error: unknown) => {
        // Another process moving the same ready copy was faster.
        if (!isMissing(error)) throw error;
      });
    }
    const marker: ImportMarker = { v: 1, from: old, at: now() };
    await createAtomicWriter({ platform: h.platform, pid }).writeJson(at(IMPORT_MARKER), marker);
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    return { kind: 'imported', from: old };
  } catch (error) {
    if (mine && !(await exists(ready).catch(() => true))) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    const code = errnoCode(error) ?? (error instanceof Error ? error.message : String(error));
    const why = code === 'ENOSPC' ? 'the disk is full' : code;
    return { kind: 'failed', message: `Sudocade could not copy your duck and saves from ${old} (${why}). That folder is unchanged. Please start Sudocade again once this is solved.` };
  }
}

async function writeNew(path: string, text: string): Promise<void> {
  const file = await open(path, 'wx', FILE_MODE);
  try {
    await file.writeFile(text);
    await file.sync();
  } finally {
    await file.close();
  }
}
