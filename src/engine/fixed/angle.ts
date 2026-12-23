/**
 * Angle helpers on the 4096-unit circle of contracts/fixed.ts (ANGLE_UNITS per turn, 0 along +x,
 * increasing towards +y). Angles are plain integers; every function accepts any int32 and wraps.
 */

import { type Angle, ANGLE_UNITS, type Fixed, fixedMul } from '../contracts/fixed.js';

/** Half a turn in angle units. */
export const HALF_TURN = ANGLE_UNITS / 2;
/** An eighth of a turn (45°) in angle units. */
export const EIGHTH_TURN = ANGLE_UNITS / 8;

/** The signed shortest turn from `from` to `to`, in [−2048, 2047] (half a turn is −2048). */
export function angleDiff(from: Angle, to: Angle): Angle {
  return (((to - from) & (ANGLE_UNITS - 1)) ^ HALF_TURN) - HALF_TURN;
}

/** `current` turned towards `target` by at most `maxStep` (≥ 0) units, the short way; wrapped. */
export function angleTurnTowards(current: Angle, target: Angle, maxStep: Angle): Angle {
  const d = angleDiff(current, target);
  const step = d > maxStep ? maxStep : d < -maxStep ? -maxStep : d;
  return (current + step) & (ANGLE_UNITS - 1);
}

/** The angle a fraction t (Q16.16, 0…FIXED_ONE) of the short way from a to b; floored; wrapped. */
export function angleLerp(a: Angle, b: Angle, t: Fixed): Angle {
  return (a + (fixedMul(angleDiff(a, b) << 16, t) >> 16)) & (ANGLE_UNITS - 1);
}

/**
 * Whole degrees to angle units, rounded to nearest (deg·4096/360 is never exactly half-way, so
 * there is no tie). For constants and level data; any integer degrees, wrapped.
 */
export function angleFromDegrees(degrees: number): Angle {
  const d = (((degrees | 0) % 360) + 360) % 360;
  return Math.floor((d * ANGLE_UNITS) / 360 + 0.5) & (ANGLE_UNITS - 1);
}

/** Angle units to degrees as a float, for display only (never feed it back into a simulation). */
export function angleToDegrees(angle: Angle): number {
  return ((angle & (ANGLE_UNITS - 1)) * 360) / ANGLE_UNITS;
}
