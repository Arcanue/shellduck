/**
 * File handling shared by the identity file and the friends list.
 *
 * - `setAsideFile`: a file that cannot be used is renamed beside itself
 *   (`ed25519.json.corrupt-20261220T160102Z`), never deleted: it may be the only copy of someone's
 *   identity, and a person can still look at it.
 * - `createExclusive`: writes a new file so that it either appears complete or not at all, and never
 *   replaces a file that is already there. The content goes to a temp file (0600, fsync'ed) which is
 *   then hard-linked to the target; `link` fails if the target exists, so two processes that both
 *   found no identity cannot each keep a different one. Where hard links are not available it falls
 *   back to a plain atomic rename.
 */

import { randomBytes } from 'node:crypto';
import { chmod, link, lstat, open, rename, rm } from 'node:fs/promises';
import { atomicTempPath, FILE_MODE } from '../../hub/contracts/home.js';
import { errnoCode } from '../../hub/contracts/runner.js';

/** A file that was moved out of the way, and why. */
export interface SetAside {
  /** Where the file is now. */
  readonly path: string;
  /** Why it could not be used, in a few words. */
  readonly reason: string;
}

/** `now` as a compact UTC stamp for file names: 20261220T160102Z. */
export function fileStamp(now: number): string {
  const iso = new Date(Number.isFinite(now) ? now : 0).toISOString();
  return `${iso.slice(0, 19).replace(/[-:]/g, '')}Z`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Renames `path` to `<path>.corrupt-<stamp>` (with `-2`, `-3` … if that name is taken) and returns
 * the new path, or null when it could not be moved. The file keeps its content and gets mode 0600.
 * A symbolic link is moved as a link, never followed.
 */
export async function setAsideFile(path: string, now: number, platform: string = process.platform): Promise<string | null> {
  const base = `${path}.corrupt-${fileStamp(now)}`;
  for (let attempt = 1; attempt <= 20; attempt++) {
    const target = attempt === 1 ? base : `${base}-${attempt}`;
    if (await exists(target)) continue;
    try {
      await rename(path, target);
    } catch {
      return null;
    }
    if (platform !== 'win32') {
      try {
        const st = await lstat(target);
        if (st.isFile()) await chmod(target, FILE_MODE);
      } catch {
        // The file is out of the way; its mode is a nicety.
      }
    }
    return target;
  }
  return null;
}

/**
 * Writes `data` to a new file at `path` with mode 0600, atomically and without replacing an existing
 * file. Returns `exists` when a file was already there (it is left alone). Throws on I/O errors.
 */
export async function createExclusive(path: string, data: string, platform: string = process.platform): Promise<'created' | 'exists'> {
  const tmp = atomicTempPath(path, process.pid, randomBytes(6).toString('hex'));
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(tmp, 'wx', FILE_MODE);
    if (platform !== 'win32') await handle.chmod(FILE_MODE);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = undefined;
    try {
      await link(tmp, path);
      return 'created';
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'EEXIST') return 'exists';
      // No hard links here (some Windows and network file systems): a rename is still atomic.
      if (code !== 'EPERM' && code !== 'ENOSYS' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'EXDEV' && code !== 'EMLINK') throw error;
      if (await exists(path)) return 'exists';
      await rename(tmp, path);
      return 'created';
    }
  } finally {
    if (handle !== undefined) await handle.close().catch(() => undefined);
    await rm(tmp, { force: true }).catch(() => undefined);
  }
}
