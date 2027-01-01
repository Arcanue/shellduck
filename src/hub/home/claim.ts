/**
 * The launch claim (`run/launch-hub.lock`, contracts/home.ts `LaunchClaim`): the right to open the
 * hub window, so two `sudocade open` started at the same moment never open two windows.
 *
 * Taking it is atomic: the claim is written in full to a temp file, then hard-linked to the lock
 * name (`link` fails with EEXIST when a claim exists), so nobody ever reads a half-written claim.
 * Filesystems without hard links fall back to an O_EXCL create.
 *
 * Breaking a stale claim (older than the grace period, its pid dead, or unreadable for a while) is
 * where naive locks race: two clients both see it stale, one removes it and takes it, the other then
 * removes the *fresh* claim. So breakers serialize through a second O_EXCL file (`<lock>.break`),
 * re-read the claim while holding it, and remove the claim only if it is still byte-for-byte the
 * stale one they saw. A breaker that dies holding `.break` blocks others for at most BREAK_STALE_MS.
 */

import { link, lstat, open, readFile, rm, writeFile } from 'node:fs/promises';
import { atomicTempPath, FILE_MODE, isClaimStale, LAUNCH_CLAIM_GRACE_MS, type LaunchClaim } from '../contracts/home.js';
import { errnoCode } from '../contracts/runner.js';
import { pidExists } from '../sessions/fsutil.js';
import { randomBytes } from 'node:crypto';

/** A `.break` file older than this belongs to a dead breaker and may be removed. */
export const BREAK_STALE_MS = 2_000;
/** An unreadable claim younger than this may still be being written (O_EXCL fallback). */
const UNREADABLE_GRACE_MS = 2_000;

/** What claiming needs about the process and the clock. */
export interface ClaimOptions {
  /** This process's pid. */
  readonly pid: number;
  /** Epoch ms. */
  now(): number;
  /** Whether a pid runs (default `isProcessAlive`). */
  readonly pidAlive?: (pid: number) => boolean;
  readonly graceMs?: number;
  readonly platform?: string;
}

/** The outcome of `claimLaunch`. */
export type ClaimOutcome =
  | { readonly won: true; readonly claim: LaunchClaim }
  | { readonly won: false; readonly reason: 'held'; readonly holder?: LaunchClaim }
  | { readonly won: false; readonly reason: 'error'; readonly detail: string };

/**
 * True when `pid` names a running process (signal 0; EPERM means it exists but is not ours). The
 * hub's one pid check is `pidExists` (sessions/fsutil.ts); here "cannot tell" counts as not alive.
 */
export function isProcessAlive(pid: number): boolean {
  return pidExists(pid) === true;
}

/** Validates a claim read from disk. */
export function parseLaunchClaim(raw: unknown): LaunchClaim | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || o.scope !== 'hub') return undefined;
  if (typeof o.pid !== 'number' || !Number.isInteger(o.pid) || o.pid <= 0) return undefined;
  if (typeof o.at !== 'number' || !Number.isFinite(o.at)) return undefined;
  return { v: 1, pid: o.pid, at: o.at, scope: 'hub' };
}

/** What is at the lock path now. */
type LockRead = { readonly kind: 'missing' } | { readonly kind: 'claim'; readonly claim: LaunchClaim; readonly text: string } | { readonly kind: 'junk'; readonly text: string; readonly mtimeMs: number };

async function readLock(path: string): Promise<LockRead> {
  let text: string;
  let mtimeMs = 0;
  try {
    const st = await lstat(path);
    mtimeMs = st.mtimeMs;
    if (!st.isFile() || st.size > 4096) return { kind: 'junk', text: `<${st.isFile() ? 'big' : 'not a file'}>`, mtimeMs };
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return { kind: 'missing' };
    return { kind: 'junk', text: '<unreadable>', mtimeMs };
  }
  try {
    const claim = parseLaunchClaim(JSON.parse(text));
    if (claim !== undefined) return { kind: 'claim', claim, text };
  } catch {
    // junk below
  }
  return { kind: 'junk', text, mtimeMs };
}

/** Reads the current claim (undefined when there is none or it is unreadable). */
export async function readLaunchClaim(path: string): Promise<LaunchClaim | undefined> {
  const r = await readLock(path);
  return r.kind === 'claim' ? r.claim : undefined;
}

/** Creates `path` holding `text` only if it does not exist; false on EEXIST. */
async function createExclusive(path: string, text: string, pid: number): Promise<boolean> {
  const tmp = atomicTempPath(path, pid, randomBytes(6).toString('hex'));
  try {
    await writeFile(tmp, text, { mode: FILE_MODE, flag: 'wx' });
    try {
      await link(tmp, path);
      return true;
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'EEXIST') return false;
      // No hard links here (FAT, some network shares): an O_EXCL create, written right away.
      if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'ENOSYS' && code !== 'EXDEV') throw error;
    }
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined);
  }
  try {
    const handle = await open(path, 'wx', FILE_MODE);
    try {
      await handle.writeFile(text);
    } finally {
      await handle.close();
    }
    return true;
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') return false;
    throw error;
  }
}

function isStale(read: LockRead, opts: ClaimOptions): boolean {
  if (read.kind === 'missing') return true;
  const now = opts.now();
  if (read.kind === 'junk') return now - read.mtimeMs >= UNREADABLE_GRACE_MS;
  const alive = (opts.pidAlive ?? isProcessAlive)(read.claim.pid);
  return isClaimStale(read.claim, now, opts.graceMs ?? LAUNCH_CLAIM_GRACE_MS, alive);
}

/**
 * Removes `seen` (a stale lock) unless someone replaced it meanwhile. Returns false when another
 * breaker is at work (the caller treats the claim as held).
 */
async function breakStale(path: string, seen: LockRead, opts: ClaimOptions): Promise<boolean> {
  const breaker = `${path}.break`;
  const text = JSON.stringify({ v: 1, pid: opts.pid, at: opts.now() });
  let mine = false;
  try {
    mine = await createExclusive(breaker, text, opts.pid);
    if (!mine) {
      const st = await lstat(breaker).catch(() => undefined);
      if (st !== undefined && opts.now() - st.mtimeMs >= BREAK_STALE_MS) await rm(breaker, { force: true });
      return false;
    }
    const again = await readLock(path);
    // Remove it only if it is still exactly the stale lock we saw (not a fresh claim made since).
    if (again.kind !== 'missing' && seen.kind !== 'missing' && again.text === seen.text) await rm(path, { force: true });
    return true;
  } finally {
    if (mine) await rm(breaker, { force: true }).catch(() => undefined);
  }
}

/**
 * Takes the launch claim at `path` (`SudocadePaths.launchLock`; its directory must exist). Wins when
 * there was none, or the one there was stale; loses to a live, recent claim. Never throws.
 */
export async function claimLaunch(path: string, opts: ClaimOptions): Promise<ClaimOutcome> {
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const claim: LaunchClaim = { v: 1, pid: opts.pid, at: opts.now(), scope: 'hub' };
      if (await createExclusive(path, `${JSON.stringify(claim)}\n`, opts.pid)) return { won: true, claim };
      const seen = await readLock(path);
      if (seen.kind === 'missing') continue;
      if (!isStale(seen, opts)) return seen.kind === 'claim' ? { won: false, reason: 'held', holder: seen.claim } : { won: false, reason: 'held' };
      if (!(await breakStale(path, seen, opts))) return seen.kind === 'claim' ? { won: false, reason: 'held', holder: seen.claim } : { won: false, reason: 'held' };
    }
    const holder = await readLaunchClaim(path);
    return holder !== undefined ? { won: false, reason: 'held', holder } : { won: false, reason: 'held' };
  } catch (error) {
    return { won: false, reason: 'error', detail: errnoCode(error) ?? (error instanceof Error ? error.message : 'error') };
  }
}

/**
 * Gives the claim back: removes the lock only when it is this pid's (never someone else's fresh
 * claim). Returns whether a claim was removed. Never throws.
 */
export async function releaseLaunch(path: string, pid: number): Promise<boolean> {
  const r = await readLock(path);
  if (r.kind !== 'claim' || r.claim.pid !== pid) return false;
  try {
    await rm(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes whatever claim is there: the hub does this once its endpoint is bound, because from then on
 * the endpoint itself is the lock. Never throws.
 */
export async function clearLaunchClaim(path: string): Promise<void> {
  await rm(path, { force: true }).catch(() => undefined);
}
