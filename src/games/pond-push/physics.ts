/**
 * Pond Push's slide physics, in Q16.16 fixed point only (contracts/fixed.ts), so the same plans give
 * the same result on every machine and runtime, bit for bit: the LAN commit-reveal protocol (class B)
 * sends plans only and both peers resolve them here.
 *
 * The model, one call of `stepSlide` per simulation step (30 Hz):
 * 1. Every duck still on the ice moves by its velocity.
 * 2. Contacts are resolved pair by pair in a fixed order (duck index i < j, ascending, two passes):
 *    the pair is pushed apart along the contact normal, and when it approaches it exchanges an
 *    impulse (equal masses, restitution RESTITUTION < 1). Fixed-point rounding could add a few ulps of
 *    speed, so a guard walks the pair's new velocities towards zero until their kinetic energy is no
 *    more than before the contact: total energy never grows (tested as a property).
 * 3. Friction: each velocity component shrinks by DAMPING towards zero (symmetric rounding, so a
 *    negative velocity decays exactly like a positive one), and a duck slower than STOP_SPEED stops.
 * 4. A duck whose centre is past the floe's edge falls in: it stops colliding, drifts on and sinks
 *    for FALL_FRAMES steps (the renderer draws the splash).
 *
 * Kinetic energy is measured exactly in raw integer units (vx² + vy² of the int32 velocities, which
 * stay far below 2^53), never with fixedMul, whose rounding would hide small changes.
 *
 * No floats and no wall clock in here (a source scan test enforces it): only + − and fixed.ts.
 */

import type { Angle, Fixed } from '../../engine/contracts/index.js';
import { FIXED_ONE, fixedCos, fixedDiv, fixedMul, fixedSin, fixedSqrt } from '../../engine/contracts/index.js';

/** One rubber duck. Plain data: it lives in the game state. */
export interface Duck {
  /** Seat that owns it. */
  readonly owner: number;
  /** Position and velocity (units, units per step), Q16.16. */
  x: Fixed;
  y: Fixed;
  vx: Fixed;
  vy: Fixed;
  /** On the ice. */
  alive: boolean;
  /** Steps since it fell in (−1 while on the ice), capped at FALL_FRAMES. */
  fall: number;
  /** Seat of the last other player's duck that touched it this round, −1 for none (knock-off credit). */
  lastHit: number;
}

/** The floe: a disc. It shrinks (and shifts) every round. */
export interface Floe {
  cx: Fixed;
  cy: Fixed;
  r: Fixed;
}

/** Duck radius (1 unit) and the centre distance at which two ducks touch. */
export const DUCK_R: Fixed = FIXED_ONE;
export const CONTACT: Fixed = 2 * FIXED_ONE;
/** CONTACT², as Fixed (4.0). */
const CONTACT_SQ: Fixed = 4 * FIXED_ONE;
/** Velocity kept per step: 0.97 (friction on slick ice). */
export const DAMPING: Fixed = 63570;
/** Restitution of a duck-duck bump (0.9); the impulse factor is (1 + e) / 2 = 0.95. */
export const RESTITUTION: Fixed = 58982;
const IMPULSE: Fixed = 62259;
/** Below this speed (0.02 units per step) a duck stops. Compared on raw squares. */
export const STOP_SPEED: Fixed = 1311;
const STOP_SQ = STOP_SPEED * STOP_SPEED;
/** Launch speed per power level 0–5, in units per step (0.12 a level: alone, about 4 units of slide a level). */
export const POWER_SPEED: readonly Fixed[] = Object.freeze([0, 7864, 15729, 23593, 31457, 39322]);
/** Highest power level. */
export const MAX_POWER = 5;
/** Directions a duck can be sent in (16, as designed), and angle units per direction. */
export const DIRECTIONS = 16;
export const DIR_UNITS = 256;
/** Steps a fallen duck takes to sink. */
export const FALL_FRAMES = 24;
/** Contact passes per step. */
const PASSES = 2;

/** The angle of direction `dir` (0 = east, 4 = south, 8 = west, 12 = north: y grows downwards). */
export function dirAngle(dir: number): Angle {
  return (dir & (DIRECTIONS - 1)) * DIR_UNITS;
}

/** The launch velocity of a move. */
export function launchVelocity(dir: number, power: number): { readonly vx: Fixed; readonly vy: Fixed } {
  const p = power < 0 ? 0 : power > MAX_POWER ? MAX_POWER : power | 0;
  const speed = POWER_SPEED[p]!;
  const a = dirAngle(dir);
  return { vx: fixedMul(fixedCos(a), speed), vy: fixedMul(fixedSin(a), speed) };
}

/** Exact kinetic energy of one duck, in raw units (vx² + vy² of the int32 values). */
export function duckEnergy(d: Pick<Duck, 'vx' | 'vy'>): number {
  return d.vx * d.vx + d.vy * d.vy;
}

/** Exact total kinetic energy of the ducks still on the ice. */
export function totalEnergy(ducks: readonly Duck[]): number {
  let e = 0;
  for (const d of ducks) if (d.alive) e += duckEnergy(d);
  return e;
}

/** Fixed-point square of a distance (safe for |v| < 180 units). */
function sq(v: Fixed): Fixed {
  return fixedMul(v, v);
}

/** Whether the point is past the floe's edge. */
export function offFloe(floe: Floe, x: Fixed, y: Fixed): boolean {
  return sq(x - floe.cx) + sq(y - floe.cy) > sq(floe.r);
}

/** `v` scaled by DAMPING, rounded towards zero (so ± decay alike). */
function damp(v: Fixed): Fixed {
  return v >= 0 ? fixedMul(v, DAMPING) : -fixedMul(-v, DAMPING) | 0;
}

/** One ulp towards zero. */
function shave(v: Fixed): Fixed {
  return v > 0 ? v - 1 : v < 0 ? v + 1 : 0;
}

/** What one step did, for cues and stats. */
export interface SlideReport {
  /** Bumps this step: duck indexes and the impulse (Fixed, units per step). */
  readonly bumps: { readonly a: number; readonly b: number; readonly impulse: Fixed }[];
  /** Ducks that fell in this step. */
  readonly falls: number[];
}

/**
 * Resolves the contact between ducks `i` and `j` (both on the ice). Returns the impulse exchanged,
 * 0 when they only touched, −1 when they did not touch.
 */
export function resolvePair(ducks: Duck[], i: number, j: number): Fixed {
  const a = ducks[i]!;
  const b = ducks[j]!;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx >= CONTACT || dx <= -CONTACT || dy >= CONTACT || dy <= -CONTACT) return -1;
  const d2 = sq(dx) + sq(dy);
  if (d2 >= CONTACT_SQ) return -1;
  const dist = fixedSqrt(d2);
  // Two ducks on the very same spot: push them apart along +x (the lower index to the left).
  const nx = dist === 0 ? FIXED_ONE : fixedDiv(dx, dist);
  const ny = dist === 0 ? 0 : fixedDiv(dy, dist);
  // Separate: each moves half the overlap along the normal (the odd ulp goes to b).
  const overlap = CONTACT - dist;
  const half = overlap >> 1;
  const rest = overlap - half;
  a.x = (a.x - fixedMul(nx, half)) | 0;
  a.y = (a.y - fixedMul(ny, half)) | 0;
  b.x = (b.x + fixedMul(nx, rest)) | 0;
  b.y = (b.y + fixedMul(ny, rest)) | 0;
  // Impulse only when approaching along the normal.
  const rvn = fixedMul(b.vx - a.vx, nx) + fixedMul(b.vy - a.vy, ny);
  if (rvn >= 0) return 0;
  const before = duckEnergy(a) + duckEnergy(b);
  const j0 = fixedMul(-rvn, IMPULSE);
  const jx = fixedMul(j0, nx);
  const jy = fixedMul(j0, ny);
  let avx = (a.vx - jx) | 0;
  let avy = (a.vy - jy) | 0;
  let bvx = (b.vx + jx) | 0;
  let bvy = (b.vy + jy) | 0;
  // Rounding guard: never leave the pair with more energy than it brought.
  while (avx * avx + avy * avy + bvx * bvx + bvy * bvy > before) {
    avx = shave(avx);
    avy = shave(avy);
    bvx = shave(bvx);
    bvy = shave(bvy);
  }
  a.vx = avx;
  a.vy = avy;
  b.vx = bvx;
  b.vy = bvy;
  if (a.owner !== b.owner) {
    a.lastHit = b.owner;
    b.lastHit = a.owner;
  }
  return j0;
}

/** True when every duck on the ice has stopped and every fallen duck has sunk. */
export function settled(ducks: readonly Duck[]): boolean {
  for (const d of ducks) {
    if (d.alive ? d.vx !== 0 || d.vy !== 0 : d.fall < FALL_FRAMES) return false;
  }
  return true;
}

/** Advances the slide by one step (see the file comment). */
export function stepSlide(ducks: Duck[], floe: Floe): SlideReport {
  const bumps: { a: number; b: number; impulse: Fixed }[] = [];
  const falls: number[] = [];
  const n = ducks.length;
  for (const d of ducks) {
    if (d.alive) {
      d.x = (d.x + d.vx) | 0;
      d.y = (d.y + d.vy) | 0;
    } else if (d.fall < FALL_FRAMES) {
      // Drifting while it sinks: cosmetic, but stepped here so it replays.
      d.x = (d.x + d.vx) | 0;
      d.y = (d.y + d.vy) | 0;
      d.vx = damp(d.vx);
      d.vy = damp(d.vy);
      d.fall++;
    }
  }
  for (let pass = 0; pass < PASSES; pass++) {
    for (let i = 0; i < n; i++) {
      if (!ducks[i]!.alive) continue;
      for (let j = i + 1; j < n; j++) {
        if (!ducks[j]!.alive) continue;
        const impulse = resolvePair(ducks, i, j);
        if (impulse > 0 && pass === 0) bumps.push({ a: i, b: j, impulse });
      }
    }
  }
  for (let i = 0; i < n; i++) {
    const d = ducks[i]!;
    if (!d.alive) continue;
    d.vx = damp(d.vx);
    d.vy = damp(d.vy);
    if (duckEnergy(d) < STOP_SQ) {
      d.vx = 0;
      d.vy = 0;
    }
    if (offFloe(floe, d.x, d.y)) {
      d.alive = false;
      d.fall = 0;
      falls.push(i);
    }
  }
  return { bumps, falls };
}

/**
 * Where a lone duck launched with this move comes to rest, with friction only and no other duck:
 * the "first slide" preview of your own plan. Also reports whether it leaves the floe on the way.
 * Uses nothing but the duck and its own move, never anyone else's plan.
 */
export function soloSlide(x: Fixed, y: Fixed, dir: number, power: number, floe: Floe): { readonly x: Fixed; readonly y: Fixed; readonly off: boolean; readonly steps: number } {
  let { vx, vy } = launchVelocity(dir, power);
  let px = x;
  let py = y;
  let steps = 0;
  while ((vx !== 0 || vy !== 0) && steps < 400) {
    px = (px + vx) | 0;
    py = (py + vy) | 0;
    vx = damp(vx);
    vy = damp(vy);
    if (vx * vx + vy * vy < STOP_SQ) {
      vx = 0;
      vy = 0;
    }
    steps++;
    if (offFloe(floe, px, py)) return { x: px, y: py, off: true, steps };
  }
  return { x: px, y: py, off: false, steps };
}
