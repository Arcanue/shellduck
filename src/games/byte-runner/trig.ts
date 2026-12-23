/**
 * Sine and cosine for Byte Runner's moving platforms and flying bugs, computed with exact-rounded
 * operations only (+ - * / and Math.floor), so every JavaScript engine gets the same bits.
 *
 * `Math.sin` and `Math.cos` are implementation-approximated (engine.md §6): Node and Bun may differ
 * in the last bit, and in a platformer one bit decides whether a jump clears a ledge. A recorded run
 * (the future best-run ghost, a same-seed race) must replay identically everywhere.
 *
 * Range reduction to [-π, π], then the Taylor series to x²¹ in nested form: the error is below
 * 1e-11 on the whole range, far under anything the physics can see.
 */

const TAU = 6.283185307179586;
const HALF_PI = 1.5707963267948966;

/** sin(x) for finite x (NaN otherwise), the same on every engine. */
export function dsin(x: number): number {
  if (!Number.isFinite(x)) return Number.NaN;
  const r = x - Math.floor(x / TAU + 0.5) * TAU;
  const r2 = r * r;
  let s = 1;
  for (let n = 21; n >= 3; n -= 2) s = 1 - (r2 / (n * (n - 1))) * s;
  return r * s;
}

/** cos(x) for finite x (NaN otherwise), the same on every engine. */
export function dcos(x: number): number {
  return dsin(x + HALF_PI);
}
