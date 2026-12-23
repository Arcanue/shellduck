/**
 * The cryptographic primitives the net layers use, as thin wrappers over `node:crypto` (OpenSSL in
 * Node, BoringSSL in Bun). Nothing here is home-made except HKDF, which is twelve lines of HMAC
 * (RFC 5869) so the code does not depend on `crypto.hkdfSync` being present in every runtime.
 *
 * | Use                         | Primitive                              | Pinned by (primitives.test.ts)        |
 * |-----------------------------|----------------------------------------|---------------------------------------|
 * | hashing, transcript hashes  | SHA-256 (SHA-512 for the pairing map)  | FIPS 180-4 "abc" vectors              |
 * | key confirmation            | HMAC-SHA-256                           | RFC 4231 test cases 1 and 2           |
 * | key derivation, ratchet     | HKDF-SHA-256                           | RFC 5869 test cases 1 and 3           |
 * | key agreement               | X25519                                 | RFC 7748 §5.2 and §6.1                |
 * | identities, signatures      | Ed25519                                | RFC 8032 §7.1 tests 1 and 2           |
 * | packets, pairing boxes      | AES-256-GCM, 96-bit nonce, 128-bit tag | McGrew-Viega test cases 13 to 16      |
 *
 * AES-GCM rather than ChaCha20-Poly1305 because Bun's `node:crypto` lacks the latter (research 05
 * §4.10). Keys go in and out as raw 32-byte arrays: X25519 and Ed25519 keys are wrapped in the fixed
 * PKCS#8 / SPKI prefixes of RFC 8410, which both runtimes import.
 *
 * Every secret this module handles is 32 bytes. As hex that is 64 characters, the shape
 * `redactText` (src/hub/contracts/home.ts) masks, should one ever be printed by mistake.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  randomBytes as nodeRandomBytes,
  sign as nodeSign,
  timingSafeEqual,
  verify as nodeVerify,
  type KeyObject,
} from 'node:crypto';
import { concatBytes, isAllZero } from './bytes.js';

/** Length of every key, hash and shared secret here. */
export const KEY_BYTES = 32;
/** AES-GCM nonce length. */
export const NONCE_BYTES = 12;
/** AES-GCM tag length. */
export const TAG_BYTES = 16;
/** Ed25519 signature length. */
export const SIGNATURE_BYTES = 64;

/** Where random bytes come from (tests inject a counter so transcripts are reproducible). */
export type RandomSource = (count: number) => Uint8Array;

/** The system's CSPRNG. */
export const systemRandom: RandomSource = (count) => new Uint8Array(nodeRandomBytes(count));

/** A cryptographic operation that failed for a reason the caller must treat as "reject". */
export class CryptoError extends Error {
  readonly code: 'low-order' | 'bad-key' | 'bad-length';

  constructor(code: 'low-order' | 'bad-key' | 'bad-length', message: string) {
    super(message);
    this.name = 'CryptoError';
    this.code = code;
  }
}

function need(bytes: Uint8Array, length: number, what: string): void {
  if (bytes.length !== length) throw new CryptoError('bad-length', `${what} must be ${length} bytes`);
}

// ─── Hashes ──────────────────────────────────────────────────────────────────────────────────────

/** SHA-256 of the parts, in order. */
export function sha256(...parts: readonly Uint8Array[]): Uint8Array {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
}

/** SHA-512 of the parts, in order. */
export function sha512(...parts: readonly Uint8Array[]): Uint8Array {
  const h = createHash('sha512');
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
}

/** HMAC-SHA-256 of the parts under `key`. */
export function hmacSha256(key: Uint8Array, ...parts: readonly Uint8Array[]): Uint8Array {
  const h = createHmac('sha256', key);
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
}

/** HKDF-Extract (RFC 5869 §2.2): a 32-byte pseudorandom key from input keying material. */
export function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Uint8Array {
  return hmacSha256(salt.length === 0 ? new Uint8Array(KEY_BYTES) : salt, ikm);
}

/** HKDF-Expand (RFC 5869 §2.3): `length` bytes (at most 255 × 32) from a pseudorandom key. */
export function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 0 || length > 255 * KEY_BYTES) throw new CryptoError('bad-length', 'HKDF output length out of range');
  const out = new Uint8Array(length);
  let block: Uint8Array = new Uint8Array(0);
  for (let at = 0, counter = 1; at < length; counter++) {
    block = hmacSha256(prk, block, info, Uint8Array.of(counter));
    out.set(block.subarray(0, Math.min(block.length, length - at)), at);
    at += block.length;
  }
  return out;
}

/** Equality of two byte strings in time that depends only on their lengths. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// ─── Raw keys ↔ KeyObjects (RFC 8410 prefixes) ───────────────────────────────────────────────────

const X25519_PKCS8 = Uint8Array.of(0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20);
const X25519_SPKI = Uint8Array.of(0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00);
const ED25519_PKCS8 = Uint8Array.of(0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20);
const ED25519_SPKI = Uint8Array.of(0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00);

function privateKeyObject(prefix: Uint8Array, raw: Uint8Array): KeyObject {
  const der = Buffer.from(concatBytes(prefix, raw));
  try {
    return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  } catch {
    // Never rethrow the library's error: it could quote the input.
    throw new CryptoError('bad-key', 'not a usable private key');
  } finally {
    der.fill(0);
  }
}

function publicKeyObject(prefix: Uint8Array, raw: Uint8Array): KeyObject {
  try {
    return createPublicKey({ key: Buffer.from(concatBytes(prefix, raw)), format: 'der', type: 'spki' });
  } catch {
    throw new CryptoError('bad-key', 'not a usable public key');
  }
}

function rawPublicOf(key: KeyObject): Uint8Array {
  const der = createPublicKey(key).export({ type: 'spki', format: 'der' });
  return new Uint8Array(der.subarray(der.length - KEY_BYTES));
}

// ─── X25519 ──────────────────────────────────────────────────────────────────────────────────────

/** The X25519 base point (u = 9). */
export const X25519_BASE_POINT: Uint8Array = Uint8Array.of(9, ...new Array<number>(31).fill(0));

/**
 * X25519(scalar, point) as in RFC 7748: the scalar is clamped by the library, `point` is any u
 * coordinate (the pairing exchange passes a base point derived from the code). Throws
 * `CryptoError('low-order')` when the result is all zeros, which is what a small-order point gives:
 * accepting it would let a peer force the shared secret.
 */
export function x25519(scalar: Uint8Array, point: Uint8Array): Uint8Array {
  need(scalar, KEY_BYTES, 'an X25519 scalar');
  need(point, KEY_BYTES, 'an X25519 point');
  let shared: Uint8Array;
  try {
    shared = new Uint8Array(diffieHellman({ privateKey: privateKeyObject(X25519_PKCS8, scalar), publicKey: publicKeyObject(X25519_SPKI, point) }));
  } catch (error) {
    if (error instanceof CryptoError) throw error;
    // OpenSSL and BoringSSL refuse an all-zero result themselves.
    throw new CryptoError('low-order', 'the key exchange produced no secret');
  }
  if (shared.length !== KEY_BYTES || isAllZero(shared)) throw new CryptoError('low-order', 'the key exchange produced no secret');
  return shared;
}

/** The public key of an X25519 scalar. */
export function x25519Public(scalar: Uint8Array): Uint8Array {
  need(scalar, KEY_BYTES, 'an X25519 scalar');
  return rawPublicOf(privateKeyObject(X25519_PKCS8, scalar));
}

/** A fresh X25519 key pair. */
export function x25519KeyPair(random: RandomSource = systemRandom): { readonly secret: Uint8Array; readonly publicKey: Uint8Array } {
  const secret = random(KEY_BYTES);
  need(secret, KEY_BYTES, 'random source output');
  return { secret, publicKey: x25519Public(secret) };
}

// ─── Ed25519 ─────────────────────────────────────────────────────────────────────────────────────

/** An Ed25519 private key held as a KeyObject, so printing it never shows key bytes. */
export function ed25519PrivateKey(seed: Uint8Array): KeyObject {
  need(seed, KEY_BYTES, 'an Ed25519 seed');
  return privateKeyObject(ED25519_PKCS8, seed);
}

/** The 32-byte public key of an Ed25519 private key. */
export function ed25519PublicOf(key: KeyObject): Uint8Array {
  return rawPublicOf(key);
}

/** An Ed25519 signature (64 bytes) of `message`. */
export function ed25519Sign(key: KeyObject, message: Uint8Array): Uint8Array {
  return new Uint8Array(nodeSign(null, message, key));
}

/** True when `signature` is `publicKey`'s Ed25519 signature of `message`. Never throws. */
export function ed25519Verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (publicKey.length !== KEY_BYTES || signature.length !== SIGNATURE_BYTES) return false;
  try {
    return nodeVerify(null, message, publicKeyObject(ED25519_SPKI, publicKey), signature);
  } catch {
    return false;
  }
}

// ─── AES-256-GCM ─────────────────────────────────────────────────────────────────────────────────

/** Encrypts and authenticates: returns ciphertext followed by the 16-byte tag. */
export function aesGcmSeal(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Uint8Array {
  need(key, KEY_BYTES, 'an AES-256 key');
  need(nonce, NONCE_BYTES, 'an AES-GCM nonce');
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const body = cipher.update(plaintext);
  const last = cipher.final();
  const tag = cipher.getAuthTag();
  const out = new Uint8Array(body.length + last.length + tag.length);
  out.set(body, 0);
  out.set(last, body.length);
  out.set(tag, body.length + last.length);
  return out;
}

/** Verifies and decrypts what `aesGcmSeal` made. Returns null when the tag does not match. */
export function aesGcmOpen(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array, aad: Uint8Array): Uint8Array | null {
  need(key, KEY_BYTES, 'an AES-256 key');
  need(nonce, NONCE_BYTES, 'an AES-GCM nonce');
  if (sealed.length < TAG_BYTES) return null;
  const split = sealed.length - TAG_BYTES;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(sealed.subarray(split));
    decipher.setAAD(aad);
    const body = decipher.update(sealed.subarray(0, split));
    const last = decipher.final();
    const out = new Uint8Array(body.length + last.length);
    out.set(body, 0);
    out.set(last, body.length);
    return out;
  } catch {
    return null;
  }
}
