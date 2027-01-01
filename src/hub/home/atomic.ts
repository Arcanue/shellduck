/**
 * The atomic writer (contracts/home.ts `AtomicWriter`) and the matching readers.
 *
 * A write goes to `.<name>.<pid>.<nonce>.tmp` in the target's directory (created O_EXCL with the
 * file mode, fchmod'ed so the umask cannot loosen it), is fsync'ed, closed and renamed over the
 * target, so a reader sees the old file or the new one and never a torn one. On any error the temp
 * file is removed and the error rethrown. Windows refuses to rename over a file another process has
 * open (an antivirus scan, a reader), so there the rename is retried briefly.
 */

import { randomBytes } from 'node:crypto';
import { lstat, open, readdir, rename, rm } from 'node:fs/promises';
import { atomicTempPath, FILE_MODE, joinPath, TEMP_FILE_PATTERN, type AtomicWriteOptions, type AtomicWriter, type VersionedFile } from '../contracts/home.js';
import { errnoCode } from '../contracts/runner.js';

/** Options of `createAtomicWriter`. */
export interface AtomicWriterOptions {
  /** The pid in temp names (default `process.pid`). */
  readonly pid?: number;
  /** `process.platform` (default the real one): Windows skips chmod and retries renames. */
  readonly platform?: string;
  /** Temp-name nonces (default 6 random bytes as hex). */
  readonly nonce?: () => string;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Renames, retrying the transient Windows sharing errors (EPERM, EACCES, EBUSY) for up to ~0.5 s. */
export async function renameWithRetry(from: string, to: string, platform: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = errnoCode(error);
      if (platform !== 'win32' || attempt >= 8 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw error;
      await sleep(10 * (attempt + 1));
    }
  }
}

/** True for a value `writeJson` accepts: an object whose `v` is a non-negative integer. */
export function isVersioned(value: unknown): value is VersionedFile {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Number.isInteger((value as { v?: unknown }).v) && ((value as { v: number }).v >= 0);
}

/** A new AtomicWriter. */
export function createAtomicWriter(options: AtomicWriterOptions = {}): AtomicWriter {
  const pid = options.pid ?? process.pid;
  const platform = options.platform ?? process.platform;
  const nonce = options.nonce ?? (() => randomBytes(6).toString('hex'));

  const writeFile = async (target: string, data: string | Uint8Array, opts: AtomicWriteOptions = {}): Promise<void> => {
    const mode = opts.mode ?? FILE_MODE;
    const tmp = atomicTempPath(target, pid, nonce());
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(tmp, 'wx', mode);
      if (platform !== 'win32') await handle.chmod(mode);
      await handle.writeFile(data);
      if (opts.fsync !== false) await handle.sync();
      await handle.close();
      handle = undefined;
      await renameWithRetry(tmp, target, platform);
    } catch (error) {
      if (handle !== undefined) await handle.close().catch(() => undefined);
      await rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }
  };

  return {
    writeFile,
    async writeJson(target, value, opts) {
      if (!isVersioned(value)) throw new TypeError(`refusing to write ${target}: every Sudocade file carries a numeric "v"`);
      await writeFile(target, `${JSON.stringify(value)}\n`, opts);
    },
  };
}

/** Why a JSON file could not be read. */
export type JsonReadFailure = 'missing' | 'too-large' | 'unreadable' | 'bad-json';

/** The outcome of `readJsonFile`. */
export type JsonRead = { readonly ok: true; readonly value: unknown; readonly text: string } | { readonly ok: false; readonly reason: JsonReadFailure };

/** Default cap for `readJsonFile` (state files are small; anything bigger is junk or an attack). */
export const MAX_JSON_FILE_BYTES = 1024 * 1024;

/**
 * Reads and parses a JSON file, refusing anything over `maxBytes` (checked on the open handle, so a
 * file swapped in between cannot slip past) and anything that is not a regular file. Never throws.
 */
export async function readJsonFile(path: string, maxBytes: number = MAX_JSON_FILE_BYTES): Promise<JsonRead> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, 'r');
    const st = await handle.stat();
    if (!st.isFile()) return { ok: false, reason: 'unreadable' };
    if (st.size > maxBytes) return { ok: false, reason: 'too-large' };
    const buf = Buffer.alloc(Math.min(st.size, maxBytes) + 1);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buf, size, buf.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (size > maxBytes) return { ok: false, reason: 'too-large' };
      if (size === buf.length) break;
    }
    const text = buf.subarray(0, size).toString('utf8');
    try {
      return { ok: true, value: JSON.parse(text) as unknown, text };
    } catch {
      return { ok: false, reason: 'bad-json' };
    }
  } catch (error) {
    const code = errnoCode(error);
    return { ok: false, reason: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable' };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * Removes atomic-write leftovers (`TEMP_FILE_PATTERN`) older than `olderThanMs` from `dir` (not
 * recursive): what a writer killed between create and rename leaves behind. Returns how many went.
 * Never throws.
 */
export async function cleanupTempFiles(dir: string, now: number, olderThanMs = 60_000, platform: string = process.platform): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!TEMP_FILE_PATTERN.test(name)) continue;
    const path = joinPath(platform, dir, name);
    try {
      const st = await lstat(path);
      if (!st.isFile() || now - st.mtimeMs < olderThanMs) continue;
      await rm(path, { force: true });
      removed++;
    } catch {
      // Gone already, or not ours to remove.
    }
  }
  return removed;
}
