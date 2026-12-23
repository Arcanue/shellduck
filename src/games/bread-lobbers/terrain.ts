/**
 * The pond banks: a 160×80 grid of cells (air, sand, clay, soaked sand), how a round's banks are
 * generated from the seed, and the three things that change them: craters, soaking and collapse.
 *
 * Cell `(x, y)` is `cells[y * MAP_W + x]`; y grows downwards. Open cells at or below the pond's
 * surface row are water. Everything here is integer arithmetic on the state's own RNG stream.
 */

import type { Rng } from '../../engine/contracts/index.js';
import { fixedSin } from '../../engine/contracts/index.js';
import * as fxModule from './fx.js';
import * as rulesModule from './rules.js';

// Copied once: vitest turns every read of an imported binding into a getter call, which matters in
// these per-cell loops (carving, sliding sand). Bundled builds are unaffected.
const { clampInt, idiv } = fxModule;
const { AIR, CLAY, DUCK_H, MAP_H, MAP_W, SAND, WATER_Y, WET } = rulesModule;

/** The bank shapes a round can have. */
export const SHAPES: readonly string[] = Object.freeze(['Twin Banks', 'The Islands', 'The Ridge', 'The Terraces', 'The Cove']);

/** Where a duck starts: its centre column and the ground row it stands on. */
export interface Spawn {
  readonly x: number;
  readonly y: number;
}

/** A generated round. */
export interface GeneratedMap {
  readonly cells: Uint8Array;
  /** One spawn per seat, index = seat. */
  readonly spawns: readonly Spawn[];
  /** Index into SHAPES. */
  readonly shape: number;
}

/** Highest and lowest a bank's surface may be (rows). */
const TOP_Y = 16;
const LOW_Y = WATER_Y - 6;
/** Surface row of a pond's bed, and its shores: columns wide, rows risen per column. */
const BED_Y = WATER_Y + 4;
const SHORE = 6;
const SHORE_RISE = 3;
/** A spawn's surface is at most this low, and so is the ground within NEST columns of it. */
const SPAWN_LOW_Y = WATER_Y - 10;
const NEST = 3;

/** True when the cell is ground of any kind. Outside the map there is none. */
export function solidAt(cells: Uint8Array, x: number, y: number): boolean {
  if (x < 0 || x >= MAP_W || y < 0 || y >= MAP_H) return false;
  return cells[y * MAP_W + x] !== AIR;
}

/** The first ground row at or below `from` in column `x`, or MAP_H when there is none. */
export function groundBelow(cells: Uint8Array, x: number, from: number): number {
  if (x < 0 || x >= MAP_W) return MAP_H;
  let y = from < 0 ? 0 : from;
  while (y < MAP_H && cells[y * MAP_W + x] === AIR) y++;
  return y;
}

/** The topmost ground row of column `x` (MAP_H when the column is open to the bottom). */
export function surfaceY(cells: Uint8Array, x: number): number {
  return groundBelow(cells, x, 0);
}

/** A wave of `amp` pixels at column `x`: `amp × sin(x × freq + phase)`, rounded down. */
function wave(x: number, amp: number, freq: number, phase: number): number {
  return (amp * fixedSin(x * freq + phase)) >> 16;
}

/**
 * Generates a round's banks and spawns for `seats` ducks. Deterministic in the RNG stream.
 *
 * The map is split into one slot per duck. Ponds only ever open on the borders between slots and off
 * the sides of the map, and every duck's nest is raised clear of the water, so every duck has dry
 * ground whatever the shape. Every shape has water somewhere: twin banks and the cove around one
 * pond, islands with a channel between each pair, the ridge and the terraces running down into it.
 */
export function generateMap(rng: Rng, seats: number): GeneratedMap {
  const shape = rng.int(SHAPES.length);
  const h = new Int32Array(MAP_W);
  const mid = MAP_W >> 1;

  // 1. The shape's own profile (surface row per column).
  switch (shape) {
    case 0: {
      // Twin banks: two shoulders leaning towards one pond in the middle.
      const lean = rng.range(6, 12);
      for (let x = 0; x < MAP_W; x++) h[x] = 40 + idiv(lean * Math.max(0, 48 - Math.abs(x - mid)), 48);
      break;
    }
    case 1: {
      // Islands: one dome per slot.
      const slot = idiv(MAP_W, seats);
      for (let x = 0; x < MAP_W; x++) {
        const c = Math.min(seats - 1, idiv(x, slot)) * slot + (slot >> 1);
        const half = slot >> 1;
        const d = Math.abs(x - c);
        h[x] = 58 - idiv(18 * Math.max(0, half * half - d * d), half * half);
      }
      break;
    }
    case 2: {
      // One ridge, off centre, with low shoulders.
      const peak = mid + rng.range(-18, 18);
      const half = rng.range(44, 60);
      const rise = rng.range(22, 30);
      for (let x = 0; x < MAP_W; x++) {
        const d = Math.abs(x - peak);
        h[x] = 54 - idiv(rise * Math.max(0, half * half - d * d), half * half);
      }
      break;
    }
    case 3: {
      // Terraces: flat steps of uneven height.
      let level = rng.range(36, 56);
      let x = 0;
      while (x < MAP_W) {
        const width = rng.range(14, 26);
        for (let i = 0; i < width && x < MAP_W; i++, x++) h[x] = level;
        const jump = rng.range(5, 10) * (rng.int(2) === 0 ? -1 : 1);
        level = clampInt(level + jump, 30, 58);
      }
      break;
    }
    default: {
      // A cove: high rims, a low floor.
      const floor = rng.range(54, 60);
      const rim = rng.range(26, 32);
      for (let x = 0; x < MAP_W; x++) {
        const d = Math.abs(x - mid);
        h[x] = rim + idiv((floor - rim) * Math.max(0, mid * mid - d * d), mid * mid);
      }
      break;
    }
  }

  // 2. Two or three waves on top, gentler on the terraces.
  const waves = shape === 3 ? 1 : rng.range(2, 3);
  for (let k = 0; k < waves; k++) {
    const amp = shape === 3 ? 1 : rng.range(2, 4);
    const freq = rng.range(70, 220);
    const phase = rng.int(4096);
    for (let x = 0; x < MAP_W; x++) h[x] = h[x]! + wave(x, amp, freq, phase);
  }
  for (let x = 0; x < MAP_W; x++) h[x] = clampInt(h[x]!, TOP_Y, LOW_Y);

  // 3. Ponds: on borders between slots, and off the sides of the map. Each is a centre column and
  // a half-width of open water; `room` is the widest that still leaves the middle of a slot dry.
  const slot = idiv(MAP_W, seats);
  const room = (slot >> 1) - 9;
  const ponds: (readonly [number, number])[] = [];
  const between = (lo: number, hi: number): number => Math.min(rng.range(lo, hi), room);
  const edge = (): number => Math.min(rng.range(8, 14), (slot >> 1) - 12);
  // With an odd number of ducks a middle pond sits on a border beside the middle slot.
  const middle = slot * ((seats >> 1) + (seats % 2 === 1 ? rng.int(2) : 0));
  switch (shape) {
    case 0:
      ponds.push([middle, between(10, 16)]);
      break;
    case 1:
      // Channels a little narrower than a pond, so that four islands are still worth standing on.
      for (let i = 1; i < seats; i++) ponds.push([i * slot, Math.min(rng.range(7, 11), (slot >> 1) - 12)]);
      ponds.push([0, edge() - 3], [MAP_W - 1, edge() - 3]);
      break;
    case 2:
      ponds.push([0, edge()], [MAP_W - 1, edge()]);
      break;
    case 3:
      ponds.push([rng.int(2) === 0 ? 0 : MAP_W - 1, edge()], [slot * rng.range(1, seats - 1), between(5, 8)]);
      break;
    default:
      if (seats % 2 === 0) ponds.push([middle, between(12, 18)]);
      else ponds.push([slot * (seats >> 1), between(6, 9)], [slot * ((seats >> 1) + 1), between(6, 9)]);
      break;
  }
  for (const [centre, half] of ponds) {
    for (let x = centre - half - SHORE; x <= centre + half + SHORE; x++) {
      if (x < 0 || x >= MAP_W) continue;
      const d = Math.abs(x - centre);
      // A sloped shore, then the bed.
      h[x] = d <= half ? BED_Y : Math.max(h[x]!, BED_Y - (d - half) * SHORE_RISE);
    }
  }

  // 4. Spawns: a column near each slot's middle, on ground kept dry, flattened into a nest.
  const order = rng.shuffle(Array.from({ length: seats }, (_, i) => i));
  const spawns: Spawn[] = new Array<Spawn>(seats);
  for (let i = 0; i < seats; i++) {
    const centre = i * slot + (slot >> 1);
    const jitter = Math.max(0, (slot >> 1) - 22);
    const x = clampInt(centre + rng.range(-jitter, jitter), 8, MAP_W - 9);
    const top = Math.min(h[x]!, SPAWN_LOW_Y);
    for (let dx = -NEST; dx <= NEST; dx++) h[x + dx] = top;
    // The ground just beyond the nest never drops more than a shore's slope at once.
    for (let dx = NEST + 1; dx <= NEST + 3; dx++) {
      const cap = top + (dx - NEST) * 4;
      if (h[x + dx]! > cap) h[x + dx] = cap;
      if (h[x - dx]! > cap) h[x - dx] = cap;
    }
    spawns[order[i]!] = { x, y: top };
  }

  // 5. Fill: a coat of sand of uneven depth over clay.
  const cells = new Uint8Array(MAP_W * MAP_H);
  const sandAmp = rng.range(1, 3);
  const sandFreq = rng.range(90, 260);
  const sandPhase = rng.int(4096);
  for (let x = 0; x < MAP_W; x++) {
    const top = h[x]!;
    const depth = 6 + wave(x, sandAmp, sandFreq, sandPhase) + (top >= WATER_Y ? 2 : 0);
    for (let y = top; y < MAP_H; y++) cells[y * MAP_W + x] = y < top + depth ? SAND : CLAY;
  }
  return { cells, spawns, shape };
}

/** Columns whose ground changed since the last settle: collapse only has to look there. */
export interface DirtyRange {
  x0: number;
  x1: number;
}

/** Widens `dirty` to cover columns `a…b`. */
export function markDirty(dirty: DirtyRange, a: number, b: number): void {
  const lo = clampInt(a, 0, MAP_W - 1);
  const hi = clampInt(b, 0, MAP_W - 1);
  if (dirty.x1 < dirty.x0) {
    dirty.x0 = lo;
    dirty.x1 = hi;
    return;
  }
  if (lo < dirty.x0) dirty.x0 = lo;
  if (hi > dirty.x1) dirty.x1 = hi;
}

/** True when `(dx, dy)` lies inside a disc of radius `r` (a touch generous, so small discs look round). */
export function inDisc(dx: number, dy: number, r: number): boolean {
  return dx * dx + dy * dy <= r * r + r;
}

/** Opens a round crater of radius `r` at `(cx, cy)` and returns the cells removed. */
export function carveDisc(cells: Uint8Array, cx: number, cy: number, r: number, dirty: DirtyRange): number {
  let removed = 0;
  for (let dy = -r; dy <= r; dy++) {
    const y = cy + dy;
    if (y < 0 || y >= MAP_H) continue;
    for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx;
      if (x < 0 || x >= MAP_W || !inDisc(dx, dy, r)) continue;
      const i = y * MAP_W + x;
      if (cells[i] !== AIR) {
        cells[i] = AIR;
        removed++;
      }
    }
  }
  if (removed > 0) markDirty(dirty, cx - r, cx + r);
  return removed;
}

/** Soaks the sand within `r` of `(cx, cy)` (SAND becomes WET) and returns the cells soaked. */
export function soakDisc(cells: Uint8Array, cx: number, cy: number, r: number): number {
  let soaked = 0;
  for (let dy = -r; dy <= r; dy++) {
    const y = cy + dy;
    if (y < 0 || y >= MAP_H) continue;
    for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx;
      if (x < 0 || x >= MAP_W || !inDisc(dx, dy, r)) continue;
      const i = y * MAP_W + x;
      if (cells[i] === SAND) {
        cells[i] = WET;
        soaked++;
      }
    }
  }
  return soaked;
}

/**
 * One step of collapse in columns `x0…x1`: every sand cell with air under it drops one row. Scanning
 * each column from the bottom up moves a whole unsupported stack by one row a step. Returns whether
 * anything moved.
 */
export function collapseStep(cells: Uint8Array, x0: number, x1: number): boolean {
  let moved = false;
  for (let x = x0; x <= x1; x++) {
    for (let y = MAP_H - 2; y >= 0; y--) {
      const i = y * MAP_W + x;
      if (cells[i] === SAND && cells[i + MAP_W] === AIR) {
        cells[i + MAP_W] = SAND;
        cells[i] = AIR;
        moved = true;
      }
    }
  }
  return moved;
}

/** True when a duck standing on ground row `y` in column `x` has its body's middle column free. */
export function bodyFree(cells: Uint8Array, x: number, y: number): boolean {
  for (let k = 1; k <= DUCK_H; k++) if (solidAt(cells, x, y - k)) return false;
  return true;
}
