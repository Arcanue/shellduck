/**
 * This install's network identity: one Ed25519 key pair, made the first time it is needed and kept in
 * `<home>/identity/ed25519.json` (mode 0600, in a 0700 directory).
 *
 * ```json
 * { "v": 1, "kind": "ducky-identity", "algorithm": "ed25519",
 *   "publicKey": "<64 hex>", "privateKey": "<64 hex: the 32-byte seed>", "createdAt": 1797782400000 }
 * ```
 *
 * - **The private key never leaves this module as bytes.** In memory it is a `KeyObject` inside a
 *   closure; an `Identity` has a `sign` function and no key property, so printing one shows the
 *   public key and the fingerprint only. On disk the seed is hex under the name `privateKey`: the
 *   hub's `redact` masks that key name and `redactText` masks any 64-digit hex run, so even a log
 *   line that quoted the file would not show it.
 * - **Created without a race.** The file is written whole to a temp file and hard-linked into place
 *   (`createExclusive`), so a second process that also found nothing loads the first one's key
 *   instead of replacing it.
 * - **A file that cannot be used is set aside, not deleted**, and a new identity is made: an empty
 *   or cut-off file, invalid JSON, wrong field types, a public key that does not belong to the
 *   private key, something that is not a regular file. `message` then says in plain words what
 *   happened and that friends must pair again (their pinned key is the old one). Nothing throws.
 * - **A file from a newer Ducky Games is left alone** (DECISIONS.md: readers refuse versions newer
 *   than they know): the result is `ok: false` and LAN play stays off rather than replacing an
 *   identity the newer version would still read.
 * - **A file other users could read** (mode not 0600 after a restore, say) is tightened and reported
 *   in `warnings`: its key may have been copied, which only its owner can judge.
 *
 * The store builder can adopt the file later: `IDENTITY_FILE_NAME`, `identityFilePath` and the
 * `IdentityFile` shape are the contract.
 */

import { chmod, lstat } from 'node:fs/promises';
import { DIR_MODE, FILE_MODE, joinPath, type DuckyPaths, type VersionedFile } from '../../hub/contracts/home.js';
import { errnoCode } from '../../hub/contracts/runner.js';
import { ensurePrivateDir, readJsonFile } from '../../hub/home/index.js';
import { fromHex, isHexOf, toHex, wipe } from '../crypto/bytes.js';
import { ed25519PrivateKey, ed25519PublicOf, ed25519Sign, systemRandom, type RandomSource } from '../crypto/primitives.js';
import { createExclusive, setAsideFile, type SetAside } from './files.js';
import { fingerprintOf } from './fingerprint.js';

/** The identity file's name inside `DuckyPaths.identity`. */
export const IDENTITY_FILE_NAME = 'ed25519.json';
/** The newest identity file version this build reads and the one it writes. */
export const IDENTITY_FILE_VERSION = 1;
/** Anything larger is not an identity file. */
const IDENTITY_FILE_MAX_BYTES = 16 * 1024;

/** The identity file's content. */
export interface IdentityFile extends VersionedFile {
  readonly v: 1;
  readonly kind: 'ducky-identity';
  readonly algorithm: 'ed25519';
  /** The 32-byte public key, hex. */
  readonly publicKey: string;
  /** The 32-byte Ed25519 seed, hex. Secret. */
  readonly privateKey: string;
  /** Epoch ms when the identity was made. */
  readonly createdAt: number;
}

/** This install's identity: what it shows others, and the ability to sign as it. */
export interface Identity {
  /** The Ed25519 public key (32 bytes): what friends pin. */
  readonly publicKey: Uint8Array;
  /** The short form people compare by eye: "7K2M-9QXD-HA41". */
  readonly fingerprint: string;
  /** Epoch ms when it was made. */
  readonly createdAt: number;
  /** An Ed25519 signature of `message`. */
  sign(message: Uint8Array): Uint8Array;
}

/** Where the identity file lives. */
export function identityFilePath(paths: Pick<DuckyPaths, 'identity'>, platform: string = process.platform): string {
  return joinPath(platform, paths.identity, IDENTITY_FILE_NAME);
}

/** Options of `loadOrCreateIdentity`. */
export interface IdentityOptions {
  /** `DuckyPaths` (only `identity` is used). Tests pass a temporary home's. */
  readonly paths: Pick<DuckyPaths, 'identity'>;
  /** `process.platform` (default the real one): Windows has no file modes to check. */
  readonly platform?: string;
  /** This process's uid (default the real one; undefined on Windows). */
  readonly uid?: number;
  /** Epoch ms (default `Date.now`). */
  readonly now?: () => number;
  /** Random bytes for a new key (default the system CSPRNG). */
  readonly random?: RandomSource;
}

/** The outcome of `loadOrCreateIdentity`. */
export type IdentityLoad =
  | {
      readonly ok: true;
      readonly identity: Identity;
      /** True when this call made a new identity. */
      readonly created: boolean;
      readonly path: string;
      /** Set when an unusable file was moved out of the way. */
      readonly setAside?: SetAside;
      /** One plain paragraph to show the player when something happened they should know about. */
      readonly message?: string;
      /** Things that were fixed quietly but are worth a line in `ducky doctor`. */
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      /** Why there is no identity: LAN play stays off. */
      readonly reason: 'newer-version' | 'unusable-directory' | 'io';
      readonly path: string;
      /** One plain paragraph to show the player. */
      readonly message: string;
    };

/** An identity from its 32-byte seed. The seed array is wiped. */
function identityFromSeed(seed: Uint8Array, createdAt: number): Identity {
  const key = ed25519PrivateKey(seed);
  wipe(seed);
  const publicKey = ed25519PublicOf(key);
  return Object.freeze({ publicKey, fingerprint: fingerprintOf(publicKey), createdAt, sign: (message: Uint8Array) => ed25519Sign(key, message) });
}

/** A throwaway identity that is never written anywhere (tests, tools). */
export function createEphemeralIdentity(random: RandomSource = systemRandom, createdAt = 0): Identity {
  return identityFromSeed(random(32), createdAt);
}

type FileRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'ok'; readonly identity: Identity; readonly mode: number }
  | { readonly kind: 'unusable'; readonly reason: string }
  | { readonly kind: 'newer'; readonly version: number };

async function readIdentity(path: string): Promise<FileRead> {
  let mode: number;
  try {
    // lstat: a symbolic link is not followed. The key file is a plain file or it is not ours.
    const st = await lstat(path);
    if (!st.isFile()) return { kind: 'unusable', reason: 'it is not a regular file' };
    mode = st.mode;
  } catch (error) {
    const code = errnoCode(error);
    return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'missing' } : { kind: 'unusable', reason: `it cannot be read (${code ?? 'error'})` };
  }
  const read = await readJsonFile(path, IDENTITY_FILE_MAX_BYTES);
  if (!read.ok) {
    if (read.reason === 'missing') return { kind: 'missing' };
    return { kind: 'unusable', reason: read.reason === 'bad-json' ? 'it is not valid JSON' : read.reason === 'too-large' ? 'it is too large to be an identity file' : 'it cannot be read' };
  }
  const value = read.value;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { kind: 'unusable', reason: 'it does not hold an identity' };
  const file = value as Partial<Record<keyof IdentityFile, unknown>>;
  if (typeof file.v !== 'number' || !Number.isInteger(file.v) || file.v < 1) return { kind: 'unusable', reason: 'it has no version' };
  if (file.v > IDENTITY_FILE_VERSION) return { kind: 'newer', version: file.v };
  if (file.kind !== 'ducky-identity' || file.algorithm !== 'ed25519') return { kind: 'unusable', reason: 'it does not hold an identity' };
  if (!isHexOf(file.privateKey, 32) || !isHexOf(file.publicKey, 32)) return { kind: 'unusable', reason: 'its key is damaged' };
  if (typeof file.createdAt !== 'number' || !Number.isFinite(file.createdAt)) return { kind: 'unusable', reason: 'its date is damaged' };
  let identity: Identity;
  try {
    identity = identityFromSeed(fromHex(file.privateKey), file.createdAt);
  } catch {
    return { kind: 'unusable', reason: 'its key is damaged' };
  }
  // A public key that is not the private key's means the file was edited or half-restored.
  if (toHex(identity.publicKey) !== file.publicKey.toLowerCase()) return { kind: 'unusable', reason: 'its two keys do not belong together' };
  return { kind: 'ok', identity, mode };
}

/**
 * Loads this install's identity, making it first when there is none. Never throws: every failure is
 * a result with a message for the player.
 */
export async function loadOrCreateIdentity(options: IdentityOptions): Promise<IdentityLoad> {
  const platform = options.platform ?? process.platform;
  const uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
  const now = options.now ?? Date.now;
  const random = options.random ?? systemRandom;
  const path = identityFilePath(options.paths, platform);
  const dir = options.paths.identity;

  const dirCheck = await ensurePrivateDir(dir, { platform, ...(uid !== undefined ? { uid } : {}) });
  if (!dirCheck.ok) {
    return {
      ok: false,
      reason: 'unusable-directory',
      path,
      message: `Ducky Games cannot keep its network identity in ${dir}: the folder ${dirCheck.problems.join(' and ')}. Friends is off until that is fixed.`,
    };
  }

  const warnings: string[] = [];
  let setAside: SetAside | undefined;

  // Normally one round. Another only when a second process created the file between our look and our write.
  for (let round = 0; round < 3; round++) {
    const read = await readIdentity(path);

    if (read.kind === 'ok') {
      if (platform !== 'win32' && (read.mode & 0o077) !== 0) {
        try {
          await chmod(path, FILE_MODE);
          warnings.push(`The network identity file ${path} could be read by other users of this computer (mode ${(read.mode & 0o777).toString(8)}). It is private again now.`);
        } catch {
          warnings.push(`The network identity file ${path} can be read by other users of this computer and could not be made private.`);
        }
      }
      const message =
        setAside !== undefined
          ? `The network identity file could not be used (${setAside.reason}), so Ducky Games made a new identity. Friends have to pair with this computer again. The old file was kept as ${setAside.path}.`
          : undefined;
      return { ok: true, identity: read.identity, created: false, path, ...(setAside !== undefined ? { setAside } : {}), ...(message !== undefined ? { message } : {}), warnings };
    }

    if (read.kind === 'newer') {
      return {
        ok: false,
        reason: 'newer-version',
        path,
        message: `The network identity file was written by a newer Ducky Games (version ${read.version} of the file; this build reads version ${IDENTITY_FILE_VERSION}). It was left untouched. Update Ducky Games to play with friends.`,
      };
    }

    if (read.kind === 'unusable') {
      const moved = await setAsideFile(path, now(), platform);
      if (moved === null) {
        return {
          ok: false,
          reason: 'io',
          path,
          message: `The network identity file ${path} could not be used (${read.reason}) and could not be moved out of the way. Friends is off until it is removed or repaired.`,
        };
      }
      setAside = { path: moved, reason: read.reason };
    }

    // Missing (or just set aside): make one.
    const seed = random(32);
    const createdAt = now();
    const hexSeed = toHex(seed);
    const identity = identityFromSeed(seed, createdAt);
    const file: IdentityFile = { v: 1, kind: 'ducky-identity', algorithm: 'ed25519', publicKey: toHex(identity.publicKey), privateKey: hexSeed, createdAt };
    let outcome: 'created' | 'exists';
    try {
      outcome = await createExclusive(path, `${JSON.stringify(file)}\n`, platform);
    } catch (error) {
      return {
        ok: false,
        reason: 'io',
        path,
        message: `Ducky Games could not write its network identity to ${path} (${errnoCode(error) ?? 'error'}). Friends is off until that works.`,
      };
    }
    if (outcome === 'exists') continue;
    const message =
      setAside !== undefined
        ? `The network identity file could not be used (${setAside.reason}), so Ducky Games made a new identity. Friends have to pair with this computer again. The old file was kept as ${setAside.path}.`
        : undefined;
    return { ok: true, identity, created: true, path, ...(setAside !== undefined ? { setAside } : {}), ...(message !== undefined ? { message } : {}), warnings };
  }

  return { ok: false, reason: 'io', path, message: `The network identity file ${path} keeps changing while Ducky Games reads it. Friends is off for now; try again.` };
}

/** The mode the identity directory must have (re-exported for doctor checks). */
export const IDENTITY_DIR_MODE = DIR_MODE;
/** The mode the identity file must have. */
export const IDENTITY_FILE_MODE = FILE_MODE;
