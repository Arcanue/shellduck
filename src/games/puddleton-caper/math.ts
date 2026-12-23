/**
 * The deterministic maths of the simulation. Positions and speeds are plain doubles: `+ - * /` and
 * `Math.sqrt` are correctly rounded everywhere, so they agree bit for bit on every runtime
 * (contracts/game.ts). Trigonometry comes from the engine's fixed-point tables, never `Math.sin`.
 *
 * Angles are in the engine's binary units: 4096 a turn, 0 along +x, growing clockwise on screen.
 */

import { ANGLE_UNITS, fixedAtan2, fixedCos, fixedSin } from '../../engine/contracts/index.js';

export const TURN = ANGLE_UNITS;
export const HALF_TURN = TURN / 2;
export const QUARTER = TURN / 4;
export const EIGHTH = TURN / 8;

let SIN = new Float64Array(0);
let COS = new Float64Array(0);

function build(): void {
  const s = new Float64Array(TURN);
  const c = new Float64Array(TURN);
  for (let a = 0; a < TURN; a++) {
    s[a] = fixedSin(a) / 65536;
    c[a] = fixedCos(a) / 65536;
  }
  SIN = s;
  COS = c;
}

/** Sine of an angle in units (rounded to the nearest unit). */
export function sinA(a: number): number {
  if (SIN.length === 0) build();
  return SIN[Math.floor(a + 0.5) & (TURN - 1)]!;
}

/** Cosine of an angle in units (rounded to the nearest unit). */
export function cosA(a: number): number {
  if (COS.length === 0) build();
  return COS[Math.floor(a + 0.5) & (TURN - 1)]!;
}

/** The angle of the vector (x, y), in [0, TURN). Exact to about a unit; any magnitude up to 30000. */
export function angleOf(x: number, y: number): number {
  return fixedAtan2(Math.round(y * 64) | 0, Math.round(x * 64) | 0);
}

/** Wraps an angle into [0, TURN). */
export function wrap(a: number): number {
  const r = a - Math.floor(a / TURN) * TURN;
  return r >= TURN ? 0 : r;
}

/** The shortest way from angle `from` to angle `to`, in [-HALF_TURN, HALF_TURN). */
export function turnTo(from: number, to: number): number {
  const d = wrap(to - from + HALF_TURN) - HALF_TURN;
  return d;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function approach(v: number, to: number, by: number): number {
  return v < to ? Math.min(to, v + by) : Math.max(to, v - by);
}

export function dist2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

export function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.sqrt(dist2(ax, ay, bx, by));
}

/** A small integer hash of two integers (textures, prop variety): no state, no RNG stream. */
export function hash2(x: number, y: number, salt = 0): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
