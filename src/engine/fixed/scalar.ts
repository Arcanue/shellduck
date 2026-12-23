/**
 * Scalar Q16.16 helpers beyond the contract's mul/div/sqrt, and the exact wide (above 2^53)
 * arithmetic that lengths and distance tests need. Every operation here is on integers held in
 * doubles and stays below 2^53, where `+ − ×`, `%` and division by a power of two are exact in every
 * engine; quotients are floored only where the numerator is below 2^53, where a correctly rounded
 * quotient cannot cross an integer. See index.ts for the rules of use.
 */

import { type Fixed, FIXED_ONE, fixedMul, isqrtExact } from '../contracts/fixed.js';

/** The largest Fixed (32767.99998…). */
export const FIXED_MAX: Fixed = 0x7fffffff;
/** The smallest Fixed (−32768). */
export const FIXED_MIN: Fixed = -0x80000000;

/** |a|, wrapping like int32 (|FIXED_MIN| is FIXED_MIN). */
export function fixedAbs(a: Fixed): Fixed {
  return (a < 0 ? -a : a) | 0;
}

/** −1, 0 or 1. */
export function fixedSign(a: Fixed): number {
  return a > 0 ? 1 : a < 0 ? -1 : 0;
}

/** The smaller of a and b. */
export function fixedMin(a: Fixed, b: Fixed): Fixed {
  return a < b ? a : b;
}

/** The larger of a and b. */
export function fixedMax(a: Fixed, b: Fixed): Fixed {
  return a > b ? a : b;
}

/** a clamped into [lo, hi]: max(lo, min(a, hi)), so lo wins when lo > hi. */
export function fixedClamp(a: Fixed, lo: Fixed, hi: Fixed): Fixed {
  const m = a > hi ? hi : a;
  return m < lo ? lo : m;
}

/** The fractional part, in [0, FIXED_ONE): `a − floor(a)`. */
export function fixedFrac(a: Fixed): Fixed {
  return a & 0xffff;
}

/**
 * a + (b − a)·t, with t in Q16.16 (0 gives a, FIXED_ONE gives b; values outside extrapolate). The
 * product is floored. Exact (no wrap) while b − a fits in int32, which holds when both are within
 * ±16383.99.
 */
export function fixedLerp(a: Fixed, b: Fixed, t: Fixed): Fixed {
  return (a + fixedMul((b - a) | 0, t)) | 0;
}

/** a + b clamped to [FIXED_MIN, FIXED_MAX] instead of wrapping. */
export function fixedAddSat(a: Fixed, b: Fixed): Fixed {
  const s = a + b;
  return s > FIXED_MAX ? FIXED_MAX : s < FIXED_MIN ? FIXED_MIN : s | 0;
}

/** a × b (Q16.16, floored) clamped to [FIXED_MIN, FIXED_MAX] instead of wrapping. */
export function fixedMulSat(a: Fixed, b: Fixed): Fixed {
  const high = a >> 16;
  const low = a & 0xffff;
  // high·b < 2^47 and the low part < 2^32: both exact; their sum is exact below 2^53.
  const s = high * b + Math.floor((low * b) / FIXED_ONE);
  return s > FIXED_MAX ? FIXED_MAX : s < FIXED_MIN ? FIXED_MIN : s | 0; // `| 0`: no −0
}

/** 2^32 as a double. */
const TWO32 = 4294967296;
/** Below this magnitude, x² + y² < 2^53 and plain double arithmetic is exact. */
const SMALL = 1 << 26;

/** Scratch of the wide helpers: (hi, lo) of an unsigned value hi·2^32 + lo, lo < 2^32. */
let wideHi = 0;
let wideLo = 0;

/** Sets (wideHi, wideLo) to v² for an integer 0 ≤ v < 2^34. */
function wideSquare(v: number): void {
  const l = v % 65536;
  const h = (v - l) / 65536; // < 2^18
  const mid = 2 * h * l; // < 2^35
  const midLo = mid % 65536;
  const midHi = (mid - midLo) / 65536;
  const low = l * l + midLo * 65536; // < 2^33
  const lowLo = low % TWO32;
  wideLo = lowLo;
  wideHi = h * h + midHi + (low - lowLo) / TWO32;
}

/** Compares a² + b² with c² exactly: −1, 0 or 1. Each of |a|, |b|, |c| must be below 2^33. */
export function compareSumOfSquares(a: number, b: number, c: number): number {
  const x = a < 0 ? -a : a;
  const y = b < 0 ? -b : b;
  const r = c < 0 ? -c : c;
  if (x < SMALL && y < SMALL && r < SMALL * 1.4) {
    const s = x * x + y * y;
    const rr = r * r;
    return s < rr ? -1 : s > rr ? 1 : 0;
  }
  wideSquare(x);
  let hi = wideHi;
  let lo = wideLo;
  wideSquare(y);
  lo += wideLo;
  if (lo >= TWO32) {
    lo -= TWO32;
    hi += 1;
  }
  hi += wideHi;
  wideSquare(r);
  if (hi !== wideHi) return hi < wideHi ? -1 : 1;
  return lo < wideLo ? -1 : lo > wideLo ? 1 : 0;
}

/** 2^53 as a double: below it, integer products computed in doubles are exact. */
const TWO53 = 9007199254740992;

/** Sets (wideHi, wideLo) to u·v for integers 0 ≤ u, v < 2^34. */
function wideMul(u: number, v: number): void {
  const ul = u % 65536;
  const uh = (u - ul) / 65536; // < 2^18
  const vl = v % 65536;
  const vh = (v - vl) / 65536;
  const mid = uh * vl + ul * vh; // < 2^35
  const midLo = mid % 65536;
  const midHi = (mid - midLo) / 65536;
  const low = ul * vl + midLo * 65536; // < 2^33
  const lowLo = low % TWO32;
  wideLo = lowLo;
  wideHi = uh * vh + midHi + (low - lowLo) / TWO32;
}

/**
 * Compares a·b with c·d exactly: −1, 0 or 1. Each of |a|, |b|, |c|, |d| must be an integer below
 * 2^34 (products reach 2^68, far past where doubles are exact; this uses 64-bit-wide limbs).
 */
export function compareProducts(a: number, b: number, c: number, d: number): number {
  const p = a * b;
  const q = c * d;
  // A rounded product below 2^53 in magnitude is the exact product (rounding is monotonic).
  if (p < TWO53 && p > -TWO53 && q < TWO53 && q > -TWO53) return p < q ? -1 : p > q ? 1 : 0;
  const sp = p > 0 ? 1 : p < 0 ? -1 : 0;
  const sq = q > 0 ? 1 : q < 0 ? -1 : 0;
  if (sp !== sq) return sp < sq ? -1 : 1;
  wideMul(a < 0 ? -a : a, b < 0 ? -b : b);
  const hi = wideHi;
  const lo = wideLo;
  wideMul(c < 0 ? -c : c, d < 0 ? -d : d);
  const m = hi !== wideHi ? (hi < wideHi ? -1 : 1) : lo < wideLo ? -1 : lo > wideLo ? 1 : 0;
  return sp < 0 ? 0 - m : m; // both negative: the larger magnitude is the smaller product (0 − m: no −0)
}

/**
 * ⌊a·b / c⌋ exactly for integers 0 ≤ a ≤ c, 0 ≤ b < 2^32 and 0 < c < 2^34 (so the result is at
 * most b). The double estimate is within a unit or two of the truth; exact wide comparisons settle
 * it, so every engine returns the same integer.
 */
export function floorMulDiv(a: number, b: number, c: number): number {
  let q = Math.floor((a * b) / c);
  if (q > b) q = b;
  while (q > 0 && compareProducts(q, c, a, b) > 0) q -= 1; // q·c > a·b: too big
  while (compareProducts(q + 1, c, a, b) <= 0) q += 1; // (q + 1)·c ≤ a·b: too small
  return q;
}

/**
 * ⌊√(a² + b²)⌋ exactly, for |a|, |b| < 2^32 (the result is below 2^32.5). With raw Fixed inputs the
 * result is the Q16.16 length of the vector (a, b): no rescaling is needed.
 */
export function isqrtSumOfSquares(a: number, b: number): number {
  const x = a < 0 ? -a : a;
  const y = b < 0 ? -b : b;
  if (x < SMALL && y < SMALL) return isqrtExact(x * x + y * y);
  // Bit by bit from 2^32 down: keep each bit whose candidate square stays ≤ x² + y².
  let root = 0;
  for (let bit = TWO32; bit >= 1; bit /= 2) {
    const candidate = root + bit;
    if (compareSumOfSquares(x, y, candidate) >= 0) root = candidate;
  }
  return root;
}
