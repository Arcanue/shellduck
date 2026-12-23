/**
 * Q16.16 2D vectors. Two forms: scalar functions on raw components (allocation-free, for hot loops
 * and state kept in typed arrays) and small immutable `Vec2` objects for readable game code.
 *
 * Ranges: components are int32 Fixed. Sums, differences and products wrap like int32 (documented
 * per function); keep positions within ±16383 world units so a difference of two positions never
 * wraps. Lengths and distance tests are exact for every int32 input (they use 64-bit-wide integer
 * arithmetic), and a length that does not fit in int32 saturates at FIXED_MAX.
 */

import {
  type Angle,
  type Fixed,
  FIXED_ONE,
  fixedAtan2,
  fixedCos,
  fixedMul,
  fixedSin,
} from '../contracts/fixed.js';
import { FIXED_MAX, compareSumOfSquares, floorMulDiv, isqrtSumOfSquares } from './scalar.js';

/** An immutable Q16.16 vector. */
export interface Vec2 {
  readonly x: Fixed;
  readonly y: Fixed;
}

/** (0, 0). */
export const VEC_ZERO: Vec2 = Object.freeze({ x: 0, y: 0 });

/** A vector from int32 components (`| 0` turns −0 and stray floats into int32). */
export function vec2(x: Fixed, y: Fixed): Vec2 {
  return { x: x | 0, y: y | 0 };
}

/** ax·bx + ay·by, each product floored to Q16.16 first, the sum wrapped to int32. */
export function fixedDot(ax: Fixed, ay: Fixed, bx: Fixed, by: Fixed): Fixed {
  return (fixedMul(ax, bx) + fixedMul(ay, by)) | 0;
}

/** ax·by − ay·bx (the z of the 3D cross product), each product floored first, wrapped to int32. */
export function fixedCross(ax: Fixed, ay: Fixed, bx: Fixed, by: Fixed): Fixed {
  return (fixedMul(ax, by) - fixedMul(ay, bx)) | 0;
}

/** ⌊√(x² + y²)⌋ exactly, for any int32 components; saturates at FIXED_MAX (only near the limits). */
export function fixedLength(x: Fixed, y: Fixed): Fixed {
  const n = isqrtSumOfSquares(x, y);
  return n > FIXED_MAX ? FIXED_MAX : n;
}

/**
 * Compares the length of (x, y) with `r` exactly: −1 shorter, 0 equal, 1 longer. No square root and
 * no overflow for any int32 inputs: the cheapest correct "within range" test.
 */
export function compareLength(x: Fixed, y: Fixed, r: Fixed): number {
  return compareSumOfSquares(x, y, r);
}

/** a + b, componentwise, wrapped. */
export function vecAdd(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) | 0, y: (a.y + b.y) | 0 };
}

/** a − b, componentwise, wrapped. */
export function vecSub(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x - b.x) | 0, y: (a.y - b.y) | 0 };
}

/** −a, wrapped. */
export function vecNeg(a: Vec2): Vec2 {
  return { x: -a.x | 0, y: -a.y | 0 };
}

/** a × s (s in Q16.16), floored, wrapped. */
export function vecScale(a: Vec2, s: Fixed): Vec2 {
  return { x: fixedMul(a.x, s), y: fixedMul(a.y, s) };
}

/** a rotated a quarter turn towards +y: (−y, x). */
export function vecPerp(a: Vec2): Vec2 {
  return { x: -a.y | 0, y: a.x };
}

/** The dot product (see fixedDot). */
export function vecDot(a: Vec2, b: Vec2): Fixed {
  return fixedDot(a.x, a.y, b.x, b.y);
}

/** The cross product (see fixedCross): positive when b lies towards +y of a. */
export function vecCross(a: Vec2, b: Vec2): Fixed {
  return fixedCross(a.x, a.y, b.x, b.y);
}

/** The exact length (see fixedLength). */
export function vecLength(a: Vec2): Fixed {
  return fixedLength(a.x, a.y);
}

/** The exact distance between two points whose difference does not wrap. */
export function vecDistance(a: Vec2, b: Vec2): Fixed {
  return fixedLength((a.x - b.x) | 0, (a.y - b.y) | 0);
}

/**
 * a scaled to length FIXED_ONE (each component floored), or (0, 0) for the zero vector. Each
 * component is within about one unit of the true unit vector's (worst seen 1.0014 units, for
 * components of 2^25 and more), and the result is never longer than FIXED_ONE + 1.
 */
export function vecNormalize(a: Vec2): Vec2 {
  let x = a.x;
  let y = a.y;
  const m = Math.max(x < 0 ? -x : x, y < 0 ? -y : y);
  if (m === 0) return VEC_ZERO;
  // Short vectors are scaled up (exactly, by a power of two) until the larger component is in
  // [2^25, 2^26): the floored length then has a relative error below 2^-25, far under one unit of
  // the result, and x² + y² stays below 2^53 (the fast exact path).
  if (m < 1 << 25) {
    const scale = 1 << (25 - (31 - Math.clz32(m)));
    x *= scale;
    y *= scale;
  }
  const len = isqrtSumOfSquares(x, y);
  // |component| ≤ len, so each quotient is within ±FIXED_ONE; numerators stay below 2^48.
  return { x: Math.floor((x * FIXED_ONE) / len) | 0, y: Math.floor((y * FIXED_ONE) / len) | 0 };
}

/** a + (b − a)·t per component (t in Q16.16), floored. */
export function vecLerp(a: Vec2, b: Vec2, t: Fixed): Vec2 {
  return { x: (a.x + fixedMul((b.x - a.x) | 0, t)) | 0, y: (a.y + fixedMul((b.y - a.y) | 0, t)) | 0 };
}

/**
 * a unchanged when its length is at most `limit` (`max`, negative counts as 0), otherwise scaled down (towards zero) to a
 * length of at most `max` and more than max − 3 units (every component is ⌊|v|·max / ⌈|a|⌉⌋ with
 * its sign, computed exactly: no intermediate scale factor loses precision).
 */
export function vecClampLength(a: Vec2, limit: Fixed): Vec2 {
  const max = limit < 0 ? 0 : limit; // a negative limit is treated as 0
  if (compareLength(a.x, a.y, max) <= 0) return a;
  // ⌈|a|⌉ (below 2^32.5 < 2^34) is ≥ |a| > max ≥ 0, so each component's magnitude only shrinks and
  // the result is never longer than max. The loss is under max/|a| < 1 unit in length plus under
  // one unit per component from the floors.
  let len = isqrtSumOfSquares(a.x, a.y);
  if (compareSumOfSquares(a.x, a.y, len) !== 0) len += 1;
  const scaled = (v: number): number => (v < 0 ? -floorMulDiv(-v, max, len) : floorMulDiv(v, max, len)) | 0;
  return { x: scaled(a.x), y: scaled(a.y) };
}

/** a rotated by `angle` (towards +y for positive angles), with table sin/cos; floored. */
export function vecRotate(a: Vec2, angle: Angle): Vec2 {
  const c = fixedCos(angle);
  const s = fixedSin(angle);
  return { x: (fixedMul(a.x, c) - fixedMul(a.y, s)) | 0, y: (fixedMul(a.x, s) + fixedMul(a.y, c)) | 0 };
}

/** The vector of length `length` (default FIXED_ONE) pointing at `angle`. */
export function vecFromAngle(angle: Angle, length: Fixed = FIXED_ONE): Vec2 {
  return { x: fixedMul(fixedCos(angle), length), y: fixedMul(fixedSin(angle), length) };
}

/** The angle of a, in [0, ANGLE_UNITS), ±1 unit (fixedAtan2); 0 for the zero vector. */
export function vecAngle(a: Vec2): Angle {
  return fixedAtan2(a.y, a.x);
}

/** Componentwise equality. */
export function vecEquals(a: Vec2, b: Vec2): boolean {
  return a.x === b.x && a.y === b.y;
}
