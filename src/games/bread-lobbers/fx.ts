/**
 * Integer helpers for Bread Lobbers' simulation.
 *
 * The simulation is integer and Q16.16 fixed point only (contracts/fixed.ts), so a shot replays to
 * the same state on every machine and runtime. This is the ONE simulation file that may use the
 * division operator and `Math.sqrt`: both are exact-rounded by IEEE 754, and each result is turned
 * straight back into an exact integer here. The source scan in determinism.test.ts keeps every
 * other simulation file free of `/`, float literals and the approximated `Math` functions.
 */

/** `a ÷ b` truncated towards zero. Exact for |a| below 2^53; `b` must not be 0. */
export function idiv(a: number, b: number): number {
  return Math.trunc(a / b);
}

/** `a ÷ b` rounded to the nearest integer, halves away from zero. `b` must be positive. */
export function idivRound(a: number, b: number): number {
  return a >= 0 ? Math.trunc((a + (b >> 1)) / b) : -Math.trunc((-a + (b >> 1)) / b);
}

/** The largest integer whose square is at most `n` (n ≥ 0, below 2^52). */
export function isqrt(n: number): number {
  if (n <= 0) return 0;
  let r = Math.floor(Math.sqrt(n));
  while (r * r > n) r--;
  while ((r + 1) * (r + 1) <= n) r++;
  return r;
}

/** `v` held inside [lo, hi]. */
export function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Whole degrees (0 = right, 90 = straight up, 180 = left) as binary angle units (4096 a turn,
 * contracts/fixed.ts), rounded to the nearest unit with integer arithmetic.
 */
export function degToUnits(deg: number): number {
  return idivRound(deg * 4096, 360);
}

/** Binary angle units as whole degrees, rounded to the nearest. */
export function unitsToDeg(units: number): number {
  return idivRound(units * 360, 4096);
}
