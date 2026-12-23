/**
 * The password-authenticated key exchange behind pairing: Diffie-Hellman on Curve25519 where the
 * base point is derived from the code (the construction of CPace, built from `node:crypto`'s X25519
 * and SHA-512 plus the Elligator 2 map in ../crypto/field25519.ts).
 *
 * ```
 * G  = Elligator2( SHA-512( len|"ducky/pair/v1 generator" | len|code | zero pad to 128 | len|sid )[0..32] )
 * Ya = X25519(ya, G)      the joiner's share, ya random
 * Yb = X25519(yb, G)      the host's share, yb random
 * K  = X25519(ya, Yb) = X25519(yb, Ya)
 * ```
 *
 * Both ends reach the same K only when they started from the same code. What an attacker gets:
 *
 * - **Listening only**: Ya and Yb are uniformly random-looking curve points whatever the code is,
 *   and K is a Diffie-Hellman secret between them. Nothing recorded can be tested against a list of
 *   codes afterwards, so the 30-bit code cannot be brute-forced offline. This is the whole reason
 *   for not using the simpler "X25519, then HMAC with the code" exchange: there, an attacker who
 *   takes part in one run can try all 2³⁰ codes at home in seconds.
 * - **Taking part** (pretending to be either end): its share commits it to one guess of the code,
 *   because a share is a multiple of one particular G. If the guess is wrong it cannot compute K and
 *   learns only that this one guess was wrong. One run, one guess.
 *
 * Details that matter:
 * - The code and the label fill exactly one SHA-512 block (zero padded), so hashing takes the same
 *   time for any code.
 * - `sid` (16 random bytes from the joiner) makes G different in every attempt.
 * - X25519 clamps scalars to multiples of 8, which removes any small-order part of G or of a share;
 *   a share that is a small-order point gives an all-zero K, which `x25519` refuses.
 * - Curve25519 is twist-secure and Elligator 2 always lands on the curve, so no point validation
 *   beyond that is needed.
 * - K is never used directly: messages.ts feeds it through HKDF together with the transcript.
 *
 * This is not a certified implementation of the CPace Internet-Draft and makes no claim of
 * interoperating with one; it uses the same idea with this project's own labels.
 */

import { ByteWriter, utf8 } from '../crypto/bytes.js';
import { elligator2, fromLittleEndian, toLittleEndian } from '../crypto/field25519.js';
import { sha512, x25519 } from '../crypto/primitives.js';

const GENERATOR_LABEL = utf8('ducky/pair/v1 generator');
/** The SHA-512 block size: the label and the secret are padded to fill one block. */
const HASH_BLOCK_BYTES = 128;
/** Longest secret (code) the generator takes, in UTF-8 bytes. */
export const PAKE_SECRET_MAX_BYTES = 64;

/** The base point for one attempt: a Curve25519 u coordinate derived from the code and `sid`. */
export function pakeGenerator(secret: string, sid: Uint8Array): Uint8Array {
  const secretBytes = utf8(secret);
  if (secretBytes.length === 0 || secretBytes.length > PAKE_SECRET_MAX_BYTES) throw new RangeError('a pairing secret must be 1 to 64 bytes');
  if (sid.length === 0 || sid.length > 255) throw new RangeError('a pairing attempt id must be 1 to 255 bytes');
  const first = new ByteWriter().var8(GENERATOR_LABEL).var8(secretBytes);
  const input = first.zeros(HASH_BLOCK_BYTES - first.length).var8(sid).finish();
  const hash = sha512(input).subarray(0, 32);
  // A u coordinate is 255 bits: the top bit is dropped, as X25519 does with every u it reads.
  hash[31]! &= 0x7f;
  return toLittleEndian(elligator2(fromLittleEndian(hash)));
}

/** This end's share: X25519(scalar, generator). Throws `CryptoError('low-order')` for a degenerate generator. */
export function pakeShare(scalar: Uint8Array, generator: Uint8Array): Uint8Array {
  return x25519(scalar, generator);
}

/** The shared secret: X25519(scalar, their share). Throws `CryptoError('low-order')` for a small-order share. */
export function pakeSecret(scalar: Uint8Array, theirShare: Uint8Array): Uint8Array {
  return x25519(scalar, theirShare);
}
