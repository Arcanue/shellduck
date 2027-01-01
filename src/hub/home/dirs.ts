/**
 * Private directories (hub.md §3): the home, `run/`, `$XDG_RUNTIME_DIR/sudocade` and the
 * `/tmp/sudocade-<uid>` socket fallback must belong to this user alone. They are checked with `lstat`
 * (a symlink is refused, never followed) and `privateDirProblems` before the hub binds or a client
 * connects. A failed check means "do not use it".
 *
 * `ensurePrivateDir` creates a missing directory with mode 0700 (chmod after mkdir, because mkdir's
 * mode goes through the umask) and tightens one this user owns whose mode lets others in. It never
 * touches a directory owned by someone else or a symlink: those stay problems.
 *
 * `tightenOwnedDir` is the same tightening without creating anything: clients (`sudocade open`,
 * `sudocade status`, `sudocade doctor`) run it before they connect, so a `run/` this user owns but left
 * loose (0777 after a backup restore) is fixed instead of being reported as "someone else's".
 */

import { chmod, lstat, mkdir } from 'node:fs/promises';
import { DIR_MODE, HOME_DIRS, privateDirProblems, type SudocadePaths, type PrivateDirStat } from '../contracts/home.js';
import { errnoCode } from '../contracts/runner.js';

/** The outcome of checking or preparing one directory. */
export interface DirCheck {
  /** The directory exists and passed `privateDirProblems`. */
  readonly ok: boolean;
  readonly exists: boolean;
  /** Readable problems ("is a symbolic link"); empty when ok. */
  readonly problems: readonly string[];
}

/** What a check needs about the process. */
export interface DirOwner {
  readonly platform: string;
  /** This process's uid (undefined on Windows). */
  readonly uid?: number;
}

async function statDir(dir: string): Promise<PrivateDirStat | 'missing' | { readonly error: string }> {
  try {
    const s = await lstat(dir);
    return { uid: s.uid, mode: s.mode, isDirectory: s.isDirectory(), isSymbolicLink: s.isSymbolicLink() };
  } catch (error) {
    const code = errnoCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
    return { error: code ?? 'unreadable' };
  }
}

/** Checks `dir` without changing anything. */
export async function checkPrivateDir(dir: string, owner: DirOwner): Promise<DirCheck> {
  const s = await statDir(dir);
  if (s === 'missing') return { ok: false, exists: false, problems: ['does not exist'] };
  if ('error' in s) return { ok: false, exists: true, problems: [`cannot be read (${s.error})`] };
  const problems = privateDirProblems(s, owner.uid, owner.platform);
  return { ok: problems.length === 0, exists: true, problems };
}

/** True for a directory this user owns (not a symlink) whose mode lets group or others in. */
function looseButOwned(s: PrivateDirStat, owner: DirOwner): boolean {
  const owned = owner.uid === undefined || s.uid === undefined || s.uid === owner.uid;
  return owner.platform !== 'win32' && s.isDirectory && !s.isSymbolicLink && owned && (s.mode & 0o077) !== 0;
}

/**
 * Tightens `dir` to 0700 when it exists, is a real directory (`lstat`: a symlink is never followed)
 * and belongs to this user; creates nothing and never touches anyone else's directory. Then checks
 * it as `checkPrivateDir` does. Never throws.
 */
export async function tightenOwnedDir(dir: string, owner: DirOwner): Promise<DirCheck> {
  const s = await statDir(dir);
  if (s !== 'missing' && !('error' in s) && looseButOwned(s, owner)) {
    try {
      await chmod(dir, DIR_MODE);
    } catch {
      // Reported by the check below.
    }
  }
  return checkPrivateDir(dir, owner);
}

/**
 * Makes sure `dir` exists and is private: creates it (and missing parents) with mode 0700, or
 * tightens the mode of one this user owns. Never throws.
 */
export async function ensurePrivateDir(dir: string, owner: DirOwner): Promise<DirCheck> {
  const win = owner.platform === 'win32';
  let s = await statDir(dir);
  if (s === 'missing') {
    try {
      await mkdir(dir, { recursive: true, mode: DIR_MODE });
      if (!win) await chmod(dir, DIR_MODE);
    } catch (error) {
      // Someone else may have created it at the same moment: fall through to the check.
      if (errnoCode(error) !== 'EEXIST') return { ok: false, exists: false, problems: [`cannot be created (${errnoCode(error) ?? 'error'})`] };
    }
    s = await statDir(dir);
  }
  if (s === 'missing') return { ok: false, exists: false, problems: ['does not exist'] };
  if ('error' in s) return { ok: false, exists: true, problems: [`cannot be read (${s.error})`] };
  if (looseButOwned(s, owner)) {
    try {
      await chmod(dir, DIR_MODE);
      s = { ...s, mode: (s.mode & ~0o777) | DIR_MODE };
    } catch {
      // Report the loose mode below.
    }
  }
  const problems = privateDirProblems(s, owner.uid, owner.platform);
  return { ok: problems.length === 0, exists: true, problems };
}

/** The outcome of preparing the whole home. */
export interface HomeCheck {
  readonly ok: boolean;
  /** One line per problem: "<dir> is a symbolic link". */
  readonly problems: readonly string[];
}

/**
 * Creates the home and every directory in HOME_DIRS (mode 0700), plus the Unix socket's directory
 * when it lives outside the home (`$XDG_RUNTIME_DIR/sudocade`, `/tmp/sudocade-<uid>`). Idempotent; never
 * throws. The hub runs it at start; `sudocade open` runs it before taking the launch claim.
 */
export async function ensureHome(paths: SudocadePaths, owner: DirOwner): Promise<HomeCheck> {
  const problems: string[] = [];
  const dirs: string[] = HOME_DIRS.map((key) => paths[key] as string);
  if (paths.endpoint.kind === 'unix' && !dirs.includes(paths.endpoint.dir)) dirs.push(paths.endpoint.dir);
  for (const dir of dirs) {
    const check = await ensurePrivateDir(dir, owner);
    for (const p of check.problems) problems.push(`${dir} ${p}`);
    // Without the home itself nothing below it can be private.
    if (dir === paths.home && !check.ok) return { ok: false, problems };
  }
  return { ok: problems.length === 0, problems };
}
