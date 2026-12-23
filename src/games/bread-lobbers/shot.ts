/**
 * Bread in the air: how a throw starts and how one piece of bread moves for one step.
 *
 * `advanceShot` is the whole of the flight rules. The live match calls it with the map's dirty range
 * (a Burrow Loaf then digs for real); the bots and the aim preview call it with `null`, which reads
 * the map and changes nothing. Both follow the same path up to the first blast, because a loaf's own
 * tunnel never reaches the cell it tests for breaking out (see `digStep`).
 *
 * Integer and Q16.16 arithmetic only, with trigonometry from the engine's tables.
 */

import { FIXED_HALF, FIXED_ONE, fixedCos, fixedMul, fixedSin } from '../../engine/contracts/index.js';
import * as fxModule from './fx.js';
import * as rulesModule from './rules.js';
import * as terrainModule from './terrain.js';
import type { DirtyRange } from './terrain.js';
import * as typesModule from './types.js';
import type { Duck, Shot } from './types.js';

// Copied once: vitest turns every read of an imported binding into a getter call, which matters in
// these per-pixel loops (a bot flies dozens of throws to aim one). Bundled builds are unaffected.
const { degToUnits, idiv } = fxModule;
const {
  ACORN,
  ACORN_BOUNCES,
  ACORN_KEEP_8,
  ACORN_REST,
  AIR,
  BURROW,
  BURROW_LENGTH,
  BURROW_MIN,
  BURROW_RADIUS,
  BURROW_SPEED,
  DUCK_H,
  DUCK_HALF_W,
  GRAVITY,
  MAP_H,
  MAP_W,
  MAX_FLIGHT_STEPS,
  MUZZLE,
  OUT_MARGIN,
  OWN_GRACE,
  POWER_SPEED,
  WARP,
  WIND_ACCEL,
} = rulesModule;
const { carveDisc, solidAt } = terrainModule;
const { IN_PLAY } = typesModule;

/** What a step of flight ended in. */
export const FLYING = 0;
/** It burst at `hitX, hitY` (on ground, or on duck `hitDuck`). */
export const BOOM = 1;
/** It left the map. */
export const GONE = 2;
/** It sank in the pond at `hitX, hitY`. */
export const PLOP = 3;
/** A Feather Warp came to rest at `hitX, hitY`. */
export const WARPED = 4;

/** Rows above its ground row at which a duck holds the bread it throws. */
const HOLD_Y = 3;
/** How far ahead of itself a digging loaf looks for open air: just past its own tunnel. */
const DIG_LOOK = 4;

/** Launch velocity (Q16.16 px per step) for whole degrees and power. */
export function launchVelocity(angle: number, power: number): { readonly vx: number; readonly vy: number } {
  const u = degToUnits(angle);
  const speed = power * POWER_SPEED;
  return { vx: fixedMul(speed, fixedCos(u)), vy: -fixedMul(speed, fixedSin(u)) | 0 };
}

/** A piece of bread leaving `duck`'s wing. */
export function launch(duck: Pick<Duck, 'x' | 'y'>, seat: number, kind: number, angle: number, power: number): Shot {
  const u = degToUnits(angle);
  const v = launchVelocity(angle, power);
  return {
    kind,
    seat,
    x: (duck.x << 16) + FIXED_HALF + MUZZLE * fixedCos(u),
    y: ((duck.y - HOLD_Y) << 16) + FIXED_HALF - MUZZLE * fixedSin(u),
    vx: v.vx,
    vy: v.vy,
    age: 0,
    bounces: 0,
    skipped: false,
    dig: 0,
    dirX: 0,
    dirY: 0,
    dug: 0,
    live: true,
    hitX: -1,
    hitY: -1,
    hitDuck: -1,
    bounced: false,
    entered: false,
  };
}

/** The duck in play whose box, grown by `grow` pixels, holds `(x, y)`; -1 for none. `ignore` skips a seat. */
export function duckAt(ducks: readonly Duck[], x: number, y: number, ignore: number, grow = 0): number {
  for (let i = 0; i < ducks.length; i++) {
    const d = ducks[i]!;
    if (i === ignore || d.out !== IN_PLAY) continue;
    if (x >= d.x - DUCK_HALF_W - grow && x <= d.x + DUCK_HALF_W + grow && y >= d.y - DUCK_H - grow && y <= d.y - 1 + grow) return i;
  }
  return -1;
}

function end(s: Shot, code: number, x: number, y: number): number {
  s.live = false;
  s.hitX = x;
  s.hitY = y;
  return code;
}

/**
 * An acorn's bounce off the ground at cell `(cx, cy)`: its velocity is mirrored about the ground's
 * slope there (estimated from the ground cells around the touch) and it keeps five eighths of its
 * speed. Returns false when it is left too slow to go on, and should burst instead.
 */
function bounce(cells: Uint8Array, s: Shot, cx: number, cy: number): boolean {
  let nx = 0;
  let ny = 0;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (solidAt(cells, cx + dx, cy + dy)) {
        nx -= dx;
        ny -= dy;
      }
    }
  }
  if (nx === 0 && ny === 0) {
    nx = s.vx > 0 ? -1 : 1;
    ny = s.vy > 0 ? -1 : 1;
  }
  const dot = s.vx * nx + s.vy * ny;
  if (dot < 0) {
    const nn = nx * nx + ny * ny;
    s.vx -= idiv(2 * dot * nx, nn);
    s.vy -= idiv(2 * dot * ny, nn);
  }
  s.vx = idiv(s.vx * ACORN_KEEP_8, 8);
  s.vy = idiv(s.vy * ACORN_KEEP_8, 8);
  s.bounces++;
  s.bounced = true;
  return Math.abs(s.vx) + Math.abs(s.vy) >= ACORN_REST;
}

/**
 * One step of a Burrow Loaf underground: BURROW_SPEED pixels level, opening a tunnel of
 * BURROW_RADIUS behind it. It bursts when its length is used up, when a duck is within reach, or
 * when the cell DIG_LOOK pixels ahead is open air (it is about to break out). DIG_LOOK is 4 because
 * a tunnel disc of radius 2 covers cells at most 2.45 pixels from its centre, and a cell 4 pixels
 * ahead is at least 2.8 away: the loaf never tests a cell it dug itself, so a read-only probe and
 * the live shot agree.
 */
function digStep(cells: Uint8Array, ducks: readonly Duck[], s: Shot, dirty: DirtyRange | null): number {
  for (let k = 0; k < BURROW_SPEED; k++) {
    s.x += s.dirX;
    s.y += s.dirY;
    s.dig--;
    s.dug++;
    const cx = s.x >> 16;
    const cy = s.y >> 16;
    if (cx < 0 || cx >= MAP_W || cy < 0 || cy >= MAP_H) return end(s, GONE, cx, cy);
    if (dirty !== null) carveDisc(cells, cx, cy, BURROW_RADIUS, dirty);
    const d = duckAt(ducks, cx, cy, -1, BURROW_RADIUS);
    if (d >= 0) {
      s.hitDuck = d;
      return end(s, BOOM, cx, cy);
    }
    if (s.dig <= 0) return end(s, BOOM, cx, cy);
    if (s.dug >= BURROW_MIN && !solidAt(cells, (s.x + DIG_LOOK * s.dirX) >> 16, (s.y + DIG_LOOK * s.dirY) >> 16)) return end(s, BOOM, cx, cy);
  }
  s.age++;
  return FLYING;
}

/**
 * Moves one piece of bread by one step and says what became of it (FLYING, BOOM, GONE, PLOP or
 * WARPED; the place is left in `hitX`, `hitY`, `hitDuck`). With `dirty` null nothing is written to
 * the map.
 *
 * A step applies wind and gravity to the velocity, then moves in sub-steps of at most a pixel, so
 * nothing is flown through. In order, each sub-step checks: the edge of the map, a duck (not the
 * thrower in its first OWN_GRACE steps), the pond, the ground.
 */
export function advanceShot(cells: Uint8Array, waterY: number, ducks: readonly Duck[], wind: number, s: Shot, dirty: DirtyRange | null): number {
  s.bounced = false;
  s.entered = false;
  if (s.dig > 0) return digStep(cells, ducks, s, dirty);
  s.vx += wind * WIND_ACCEL;
  s.vy += GRAVITY;
  const big = Math.max(Math.abs(s.vx), Math.abs(s.vy));
  const n = Math.max(1, (big + 0xffff) >> 16);
  const sx = idiv(s.vx, n);
  const sy = idiv(s.vy, n);
  for (let i = 0; i < n; i++) {
    const fx = s.x;
    const fy = s.y;
    s.x += sx;
    s.y += sy;
    const cx = s.x >> 16;
    const cy = s.y >> 16;
    if (cx < -OUT_MARGIN || cx >= MAP_W + OUT_MARGIN || cy >= MAP_H) return end(s, GONE, cx, cy);
    // Above the map or just past a side there is only sky.
    if (cx < 0 || cx >= MAP_W || cy < 0) continue;
    const d = duckAt(ducks, cx, cy, s.age < OWN_GRACE ? s.seat : -1);
    if (d >= 0) {
      if (s.kind === WARP) {
        s.x = fx;
        s.y = fy;
        return end(s, WARPED, fx >> 16, fy >> 16);
      }
      s.hitDuck = d;
      return end(s, BOOM, cx, cy);
    }
    if (cells[cy * MAP_W + cx] === AIR) {
      if (cy < waterY) continue;
      // The pond. A flat-flying acorn with a bounce left skips off it.
      if (s.kind === ACORN && s.bounces < ACORN_BOUNCES && s.vy > 0 && Math.abs(s.vx) >= s.vy) {
        s.x = fx;
        s.y = fy;
        s.vy = -idiv(s.vy * ACORN_KEEP_8, 8) | 0;
        s.vx = idiv(s.vx * 7, 8);
        s.bounces++;
        s.skipped = true;
        s.bounced = true;
        break;
      }
      return end(s, PLOP, cx, cy);
    }
    // Ground.
    if (s.kind === ACORN && s.bounces < ACORN_BOUNCES) {
      s.x = fx;
      s.y = fy;
      if (!bounce(cells, s, cx, cy)) return end(s, BOOM, cx, cy);
      break;
    }
    if (s.kind === BURROW) {
      // It burrows level, the way it was heading: easy to read, and it comes out the far side of a
      // hill instead of diving into the bank.
      s.dirX = s.vx >= 0 ? FIXED_ONE : -FIXED_ONE;
      s.dirY = 0;
      s.dig = BURROW_LENGTH;
      s.dug = 0;
      s.entered = true;
      if (dirty !== null) carveDisc(cells, cx, cy, BURROW_RADIUS, dirty);
      break;
    }
    if (s.kind === WARP) {
      s.x = fx;
      s.y = fy;
      return end(s, WARPED, fx >> 16, fy >> 16);
    }
    return end(s, BOOM, cx, cy);
  }
  s.age++;
  if (s.age > MAX_FLIGHT_STEPS) return end(s, GONE, s.x >> 16, s.y >> 16);
  return FLYING;
}

/** Where a throw first comes down, without changing anything. */
export interface Probe {
  /** BOOM, GONE, PLOP or WARPED. */
  readonly code: number;
  readonly x: number;
  readonly y: number;
  /** The duck struck directly, or -1. */
  readonly duck: number;
  /** Steps in the air (and underground). */
  readonly steps: number;
}

/**
 * Flies one piece of bread from `seat`'s duck to its first blast, reading the map only. For a Triple
 * Seed this is the middle seed.
 */
export function probeShot(cells: Uint8Array, waterY: number, ducks: readonly Duck[], wind: number, seat: number, angle: number, power: number, kind: number): Probe {
  const s = launch(ducks[seat]!, seat, kind, angle, power);
  let code = FLYING;
  let steps = 0;
  while (code === FLYING) {
    code = advanceShot(cells, waterY, ducks, wind, s, null);
    steps++;
  }
  return { code, x: s.hitX, y: s.hitY, duck: s.hitDuck, steps };
}

/**
 * The first `count` points of a throw's arc, one every `every` steps, packed as `y * 256 + x`
 * (points outside the map are left out): the dotted aim preview. Stops where the bread would land.
 */
export function previewArc(cells: Uint8Array, waterY: number, ducks: readonly Duck[], wind: number, seat: number, angle: number, power: number, kind: number, count: number, every: number): number[] {
  const s = launch(ducks[seat]!, seat, kind, angle, power);
  const out: number[] = [];
  for (let step = 1; out.length < count && step <= count * every; step++) {
    if (advanceShot(cells, waterY, ducks, wind, s, null) !== FLYING || s.dig > 0) break;
    if (step % every !== 0) continue;
    const x = s.x >> 16;
    const y = s.y >> 16;
    if (x >= 0 && x < MAP_W && y >= 0 && y < MAP_H) out.push(y * 256 + x);
  }
  return out;
}
