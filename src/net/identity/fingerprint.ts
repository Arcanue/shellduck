/**
 * The short fingerprint of an identity key: twelve Crockford symbols in three groups
 * ("7K2M-9QXD-HA41"), the first 60 bits of SHA-256 over a label and the public key.
 *
 * It is what two people compare by eye or read to each other, what a friends list shows beside a
 * name, and what discovery may announce instead of a name. It is not a secret and not a key: sixty
 * bits are enough that nobody can make a second key with the same fingerprint by accident or with a
 * spare afternoon, but the session handshake never trusts a fingerprint. It always checks the whole
 * pinned 32-byte key.
 */

import { crockfordEncode, crockfordNormalize, groupSymbols } from '../crypto/crockford.js';
import { utf8 } from '../crypto/bytes.js';
import { sha256 } from '../crypto/primitives.js';

/** Symbols in a fingerprint (without the hyphens). */
export const FINGERPRINT_SYMBOLS = 12;
/** Symbols per group when shown. */
export const FINGERPRINT_GROUP = 4;

const LABEL = utf8('ducky/id/v1 fingerprint');

/** The fingerprint of a 32-byte Ed25519 public key, grouped for reading: "7K2M-9QXD-HA41". */
export function fingerprintOf(publicKey: Uint8Array): string {
  if (publicKey.length !== 32) throw new RangeError('an identity public key is 32 bytes');
  return groupSymbols(crockfordEncode(sha256(LABEL, publicKey), FINGERPRINT_SYMBOLS), FINGERPRINT_GROUP);
}

/**
 * A fingerprint as someone typed or pasted it, in the canonical grouped form, or null when it is not
 * one (lower case, missing hyphens, spaces, `O` for `0` and `I`/`L` for `1` are all accepted).
 */
export function normalizeFingerprint(text: string): string | null {
  const symbols = crockfordNormalize(text, FINGERPRINT_SYMBOLS);
  return symbols === null ? null : groupSymbols(symbols, FINGERPRINT_GROUP);
}

/** True when two fingerprints, however they were typed, are the same one. */
export function fingerprintsMatch(a: string, b: string): boolean {
  const left = normalizeFingerprint(a);
  return left !== null && left === normalizeFingerprint(b);
}
