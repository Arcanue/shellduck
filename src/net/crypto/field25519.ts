/**
 * Arithmetic in GF(2²⁵⁵ − 19) with BigInt, for the two places `node:crypto` does not reach:
 *
 * - `elligator2`: the map from a field element to a point on Curve25519 that pairing uses to turn a
 *   code into a base point (RFC 9380 §6.7.1 with the curve25519 parameters of §4.1: J = 486662,
 *   K = 1, Z = 2). Only the u coordinate is needed, so there is no square root, just one inversion
 *   and one squareness test.
 * - `ed25519PublicKeyProblem`: decoding an Ed25519 public key and checking it is a real point of
 *   large order, before it is pinned as a friend's identity.
 *
 * BigInt arithmetic does not run in constant time. That is acceptable here because of what flows
 * through it: public keys (not secret), and a hash of a pairing code that is used once and expires
 * in minutes, on a machine whose only observer of timing is a LAN peer behind network jitter. No
 * long-lived secret ever passes through this file: every secret scalar multiplication is done by
 * `node:crypto` (primitives.ts).
 */

/** The field prime. */
export const P = 2n ** 255n - 19n;

/** `a` reduced into 0 … P − 1. */
export function mod(a: bigint): bigint {
  const r = a % P;
  return r >= 0n ? r : r + P;
}

/** `base` to the power `exponent` in the field (square and multiply). */
export function pow(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let b = mod(base);
  let e = exponent;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

/** The inverse of `a`, with inv0(0) = 0 as in RFC 9380 §4. */
export function inv0(a: bigint): bigint {
  return pow(a, P - 2n);
}

/** True when `a` is zero or a quadratic residue (RFC 9380 §4 `is_square`). */
export function isSquare(a: bigint): boolean {
  const l = pow(a, (P - 1n) / 2n);
  return l === 0n || l === 1n;
}

/** A field element from 32 little-endian bytes (not reduced). */
export function fromLittleEndian(bytes: Uint8Array): bigint {
  let value = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[i]!);
  return value;
}

/** 32 little-endian bytes of a field element. */
export function toLittleEndian(value: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let v = value;
  for (let i = 0; i < 32; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

const J = 486662n;
const Z = 2n;

/**
 * Elligator 2 onto Curve25519: the u coordinate of the point a field element maps to. The result is
 * always on the curve itself, never on its twist, whatever `r` is.
 */
export function elligator2(r: bigint): bigint {
  let x1 = mod(-J * inv0(mod(1n + Z * r * r)));
  if (x1 === 0n) x1 = mod(-J);
  const gx1 = mod(x1 * x1 * x1 + J * x1 * x1 + x1);
  return isSquare(gx1) ? x1 : mod(-x1 - J);
}

/** True when `u` is the u coordinate of a point on Curve25519 (not on the twist). */
export function isOnCurve25519(u: bigint): boolean {
  return isSquare(mod(u * u * u + J * u * u + u));
}

// ─── edwards25519 points (public keys only) ──────────────────────────────────────────────────────

/** The curve constant d = −121665/121666. */
const D = mod(-121665n * inv0(121666n));
/** A square root of −1. */
const SQRT_M1 = pow(2n, (P - 1n) / 4n);

interface Point {
  readonly x: bigint;
  readonly y: bigint;
}

/** The complete addition law of −x² + y² = 1 + d·x²·y² (affine: three doublings do not need speed). */
function add(a: Point, b: Point): Point {
  const t = mod(D * a.x * b.x * a.y * b.y);
  return { x: mod((a.x * b.y + b.x * a.y) * inv0(mod(1n + t))), y: mod((a.y * b.y + a.x * b.x) * inv0(mod(1n - t))) };
}

/** RFC 8032 §5.1.3: the point of a 32-byte encoding, or null. Refuses y ≥ P (a second spelling of the same point). */
function decodePoint(bytes: Uint8Array): Point | null {
  const sign = bytes[31]! >> 7;
  const raw = bytes.slice();
  raw[31]! &= 0x7f;
  const y = fromLittleEndian(raw);
  if (y >= P) return null;
  const u = mod(y * y - 1n);
  const v = mod(D * y * y + 1n);
  // x = sqrt(u / v): the candidate (u/v)^((P+3)/8), corrected by sqrt(−1) when needed.
  let x = mod(u * pow(v, 3n) * pow(mod(u * pow(v, 7n)), (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  if (vx2 === u) {
    // x is right.
  } else if (vx2 === mod(-u)) x = mod(x * SQRT_M1);
  else return null;
  if (x === 0n && sign === 1) return null;
  if (Number(x & 1n) !== sign) x = mod(-x);
  return { x, y };
}

/**
 * What is wrong with `publicKey` as an Ed25519 identity, or null when it is fine. A key must be 32
 * bytes, the one canonical encoding of a point on the curve, and not one of the eight points of
 * small order: for those, signatures can be made without any private key, so pinning one as a
 * friend would let anyone be that friend.
 */
export function ed25519PublicKeyProblem(publicKey: Uint8Array): string | null {
  if (publicKey.length !== 32) return 'is not 32 bytes';
  const point = decodePoint(publicKey);
  if (point === null) return 'is not a point on the curve';
  let multiple = point;
  for (let i = 0; i < 3; i++) multiple = add(multiple, multiple);
  if (multiple.x === 0n && multiple.y === 1n) return 'is a small-order point';
  return null;
}
