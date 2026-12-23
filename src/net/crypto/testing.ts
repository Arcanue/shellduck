/**
 * Test helpers for code that sits on the crypto layers (the transport, the lobby, this folder's own
 * tests). Nothing here is used at run time.
 *
 * - `seededRandom(label)`: a reproducible `RandomSource` (SHA-256 in counter mode over the label),
 *   so a handshake or pairing transcript is the same bytes on every run. **Never** use it for real
 *   keys: its output is public.
 * - `sessionSecretsPair()` / `cipherPair()`: both ends of a session without running a handshake.
 * - `manualClock()`: a clock tests move by hand.
 * - `testIdentity(label)`: a signing identity from a label, with no file behind it.
 */

import { utf8, writeU32 } from './bytes.js';
import { createSessionCipher, type SessionCipher, type SessionCipherOptions } from './cipher.js';
import { ed25519PrivateKey, ed25519PublicOf, ed25519Sign, hkdfExpand, sha256, systemRandom, type RandomSource } from './primitives.js';
import { makeSessionSecrets, type SessionSecrets } from './secrets.js';

/** A reproducible random source. Test use only. */
export function seededRandom(label: string): RandomSource {
  const seed = sha256(utf8(`ducky test random: ${label}`));
  let counter = 0;
  return (count) => {
    const out = new Uint8Array(count);
    for (let at = 0; at < count; at += 32) {
      const index = new Uint8Array(4);
      writeU32(index, 0, counter++);
      out.set(sha256(seed, index).subarray(0, Math.min(32, count - at)), at);
    }
    return out;
  };
}

/** Both ends' secrets of one session (random unless `random` is given). */
export function sessionSecretsPair(random: RandomSource = systemRandom): { readonly initiator: SessionSecrets; readonly responder: SessionSecrets } {
  const root = random(32);
  const i2r = hkdfExpand(root, utf8('test i2r'), 32);
  const r2i = hkdfExpand(root, utf8('test r2i'), 32);
  const id = hkdfExpand(root, utf8('test id'), 8);
  return { initiator: makeSessionSecrets('initiator', id, i2r, r2i), responder: makeSessionSecrets('responder', id, i2r, r2i) };
}

/** Both ends' ciphers of one session. */
export function cipherPair(
  options: SessionCipherOptions = {},
  random: RandomSource = systemRandom,
): { readonly initiator: SessionCipher; readonly responder: SessionCipher } {
  const secrets = sessionSecretsPair(random);
  return { initiator: createSessionCipher(secrets.initiator, options), responder: createSessionCipher(secrets.responder, options) };
}

/** A clock moved by hand. */
export interface ManualClock {
  now(): number;
  advance(ms: number): void;
  set(ms: number): void;
}

/** A clock that starts at `start` (ms) and moves only when told to. */
export function manualClock(start = 1_000_000): ManualClock {
  let at = start;
  return {
    now: () => at,
    advance(ms) {
      at += ms;
    },
    set(ms) {
      at = ms;
    },
  };
}

/** An identity for tests: the Ed25519 key whose seed is `seededRandom(label)(32)`. */
export function testIdentity(label: string): { readonly publicKey: Uint8Array; sign(message: Uint8Array): Uint8Array } {
  const key = ed25519PrivateKey(seededRandom(`identity ${label}`)(32));
  const publicKey = ed25519PublicOf(key);
  return { publicKey, sign: (message) => ed25519Sign(key, message) };
}
