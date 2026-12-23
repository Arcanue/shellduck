/**
 * Grid geometry for the simulation, in fixed point: what blocks a walker or a line of sight, a grid
 * walk (DDA) for sight lines and shots, circle-against-tile movement with wall sliding, and a
 * breadth-first step finder for enemies and the autopilot.
 *
 * Everything here uses only integers and the exact helpers of contracts/fixed.ts, so the same call
 * gives the same answer on every machine (the renderer has its own float ray caster in raycast.ts:
 * drawing may use floats, the rules may not).
 *
 * Doors are treated by the tile: a door blocks movement until it is `DOOR.pass` open and sight until
 * it is `DOOR.see` open. The thin door leaf in the middle of its tile is the renderer's business.
 */

import type { Fixed } from '../../engine/contracts/index.js';
import { FIXED_ONE, fixedDiv, fixedMul, fixedSqrt } from '../../engine/contracts/index.js';
import { T_OPEN, isDoorTile, type Level } from './level.js';
import { DOOR } from './sim-tuning.js';

/** How far each door is open (0..DOOR.travel), by door index. */
export type DoorOpen = ArrayLike<number>;

/** True when a walker cannot stand on tile `(tx, ty)`. Outside the map is solid. */
export function blocksMove(level: Level, doors: DoorOpen, tx: number, ty: number): boolean {
  if (tx < 0 || ty < 0 || tx >= level.w || ty >= level.h) return true;
  const i = ty * level.w + tx;
  const tile = level.tiles[i]!;
  if (tile === T_OPEN) return false;
  if (isDoorTile(tile)) return doors[level.doorAt[i]!]! < DOOR.pass;
  return true;
}

/** True when tile `(tx, ty)` stops a line of sight or a shot. Outside the map is solid. */
export function blocksSight(level: Level, doors: DoorOpen, tx: number, ty: number): boolean {
  if (tx < 0 || ty < 0 || tx >= level.w || ty >= level.h) return true;
  const i = ty * level.w + tx;
  const tile = level.tiles[i]!;
  if (tile === T_OPEN) return false;
  if (isDoorTile(tile)) return doors[level.doorAt[i]!]! < DOOR.see;
  return true;
}

/** What a grid walk found. Reused by callers (no allocation per ray). */
export interface GridHit {
  /** True when a blocking tile was reached within the distance asked for. */
  hit: boolean;
  /** Distance along the ray to the blocking tile's face, or the distance asked for. */
  dist: Fixed;
  /** The blocking tile (meaningless when `hit` is false). */
  tx: number;
  ty: number;
}

/** A fresh result record for `castGrid`. */
export function gridHit(): GridHit {
  return { hit: false, dist: 0, tx: 0, ty: 0 };
}

/** Direction components smaller than this never cross a grid line within any map (and 1/x stays in range). */
const MIN_DIR = 16;
/** "Never": larger than any distance in a 64×64 map. */
const FAR = 0x3fffffff;
/** No ray crosses more grid lines than this in a 64×64 map. */
const MAX_CROSSINGS = 130;

/**
 * Walks the grid from `(x, y)` along the unit direction `(dx, dy)` until a tile blocks sight or
 * `maxDist` is reached, and writes the result to `out`. When `seen` is given, every tile the ray
 * enters is marked in it (row-major), the blocking tile included: the map the player has seen.
 */
export function castGrid(level: Level, doors: DoorOpen, x: Fixed, y: Fixed, dx: Fixed, dy: Fixed, maxDist: Fixed, out: GridHit, seen?: Uint8Array): void {
  let tx = x >> 16;
  let ty = y >> 16;
  const adx = dx < 0 ? -dx : dx;
  const ady = dy < 0 ? -dy : dy;
  const stepX = dx < 0 ? -1 : 1;
  const stepY = dy < 0 ? -1 : 1;
  const deltaX = adx < MIN_DIR ? FAR : fixedDiv(FIXED_ONE, adx);
  const deltaY = ady < MIN_DIR ? FAR : fixedDiv(FIXED_ONE, ady);
  const fx = x & 0xffff;
  const fy = y & 0xffff;
  let sideX = adx < MIN_DIR ? FAR : fixedMul(dx < 0 ? fx : FIXED_ONE - fx, deltaX);
  let sideY = ady < MIN_DIR ? FAR : fixedMul(dy < 0 ? fy : FIXED_ONE - fy, deltaY);
  out.hit = false;
  out.dist = maxDist;
  if (seen !== undefined && tx >= 0 && ty >= 0 && tx < level.w && ty < level.h) seen[ty * level.w + tx] = 1;
  for (let i = 0; i < MAX_CROSSINGS; i++) {
    let dist: Fixed;
    if (sideX < sideY) {
      dist = sideX;
      sideX += deltaX;
      tx += stepX;
    } else {
      dist = sideY;
      sideY += deltaY;
      ty += stepY;
    }
    if (dist >= maxDist) return;
    const inside = tx >= 0 && ty >= 0 && tx < level.w && ty < level.h;
    if (seen !== undefined && inside) seen[ty * level.w + tx] = 1;
    if (blocksSight(level, doors, tx, ty)) {
      out.hit = true;
      out.dist = dist;
      out.tx = tx;
      out.ty = ty;
      return;
    }
  }
}

/** Distance between two points (rounded down). Exact for anything inside a 64×64 map. */
export function distance(x0: Fixed, y0: Fixed, x1: Fixed, y1: Fixed): Fixed {
  const dx = x1 - x0;
  const dy = y1 - y0;
  return fixedSqrt(fixedMul(dx, dx) + fixedMul(dy, dy));
}

const losHit = gridHit();

/** True when nothing blocks the straight line between two points. */
export function lineOfSight(level: Level, doors: DoorOpen, x0: Fixed, y0: Fixed, x1: Fixed, y1: Fixed): boolean {
  const len = distance(x0, y0, x1, y1);
  if (len < 256) return true;
  castGrid(level, doors, x0, y0, fixedDiv(x1 - x0, len), fixedDiv(y1 - y0, len), len, losHit);
  return !losHit.hit;
}

/** True when a circle of radius `r` at `(x, y)` overlaps a tile that blocks movement. */
export function circleBlocked(level: Level, doors: DoorOpen, x: Fixed, y: Fixed, r: Fixed): boolean {
  const x0 = (x - r) >> 16;
  const x1 = (x + r) >> 16;
  const y0 = (y - r) >> 16;
  const y1 = (y + r) >> 16;
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) if (blocksMove(level, doors, tx, ty)) return true;
  return false;
}

/** Something that moves on the grid. */
export interface Mover {
  x: Fixed;
  y: Fixed;
}

/**
 * Moves `m` by `(dx, dy)`, one axis at a time, so a walker pressed against a wall slides along it
 * instead of stopping. Returns true when either axis moved.
 */
export function slideMove(level: Level, doors: DoorOpen, m: Mover, dx: Fixed, dy: Fixed, r: Fixed): boolean {
  let moved = false;
  if (dx !== 0 && !circleBlocked(level, doors, m.x + dx, m.y, r)) {
    m.x += dx;
    moved = true;
  }
  if (dy !== 0 && !circleBlocked(level, doors, m.x, m.y + dy, r)) {
    m.y += dy;
    moved = true;
  }
  return moved;
}

/**
 * Corner help for a walker heading mostly along one axis: when a door jamb or a corner stops it
 * while the tile straight ahead of its centre is open, it is eased sideways towards the middle of
 * its row or column by at most `nudge`, until it fits. A doorway is one tile wide and a walker
 * 0.44, so without this a latched walk (terminals without key release) that is a little off line
 * stops dead at every door. Call it before `slideMove`. Returns true when it moved the walker.
 */
export function cornerHelp(level: Level, doors: DoorOpen, m: Mover, dx: Fixed, dy: Fixed, r: Fixed, nudge: Fixed): boolean {
  const ax = dx < 0 ? -dx : dx;
  const ay = dy < 0 ? -dy : dy;
  if (ax > 2 * ay) {
    if (!circleBlocked(level, doors, m.x + dx, m.y, r)) return false;
    const ty = m.y >> 16;
    if (blocksMove(level, doors, (m.x + (dx < 0 ? -(r + ax) : r + ax)) >> 16, ty)) return false;
    const want = tileCentre(ty) - m.y;
    const step = want > nudge ? nudge : want < -nudge ? -nudge : want;
    if (step === 0 || circleBlocked(level, doors, m.x, m.y + step, r)) return false;
    m.y += step;
    return true;
  }
  if (ay > 2 * ax) {
    if (!circleBlocked(level, doors, m.x, m.y + dy, r)) return false;
    const tx = m.x >> 16;
    if (blocksMove(level, doors, tx, (m.y + (dy < 0 ? -(r + ay) : r + ay)) >> 16)) return false;
    const want = tileCentre(tx) - m.x;
    const step = want > nudge ? nudge : want < -nudge ? -nudge : want;
    if (step === 0 || circleBlocked(level, doors, m.x + step, m.y, r)) return false;
    m.x += step;
    return true;
  }
  return false;
}

// ─── Finding the way ─────────────────────────────────────────────────────────────────────────────

/** Scratch for the breadth-first search: cleared at the start of every call, never read after it. */
let navDist = new Int16Array(0);
let navQueue = new Int16Array(0);

/**
 * The tile to step to next on a shortest path from tile `from` to tile `to` (both row-major
 * indexes), through open tiles and doors a walker fits through (`closedDoors`: also through doors
 * that are still shut, for a walker that can open them). Returns `from` when it already is there
 * and -1 when there is no way. Ties go north, east, south, west, in that order.
 */
export function nextTile(level: Level, doors: DoorOpen, from: number, to: number, closedDoors = false): number {
  if (from === to) return from;
  const { w, h, tiles } = level;
  const n = w * h;
  if (navDist.length < n) {
    navDist = new Int16Array(n);
    navQueue = new Int16Array(n);
  }
  navDist.fill(-1, 0, n);
  const passable = (i: number): boolean => {
    const tile = tiles[i]!;
    if (tile === T_OPEN) return true;
    if (!isDoorTile(tile)) return false;
    return closedDoors || doors[level.doorAt[i]!]! >= DOOR.pass;
  };
  // Search outwards from the goal, so the answer is read off the start's neighbours.
  let head = 0;
  let tail = 0;
  navDist[to] = 0;
  navQueue[tail++] = to;
  while (head < tail) {
    const i = navQueue[head++]!;
    if (i === from) break;
    const d = navDist[i]! + 1;
    const x = i % w;
    if (i >= w && navDist[i - w] === -1 && (i - w === from || passable(i - w))) {
      navDist[i - w] = d;
      navQueue[tail++] = i - w;
    }
    if (x < w - 1 && navDist[i + 1] === -1 && (i + 1 === from || passable(i + 1))) {
      navDist[i + 1] = d;
      navQueue[tail++] = i + 1;
    }
    if (i + w < n && navDist[i + w] === -1 && (i + w === from || passable(i + w))) {
      navDist[i + w] = d;
      navQueue[tail++] = i + w;
    }
    if (x > 0 && navDist[i - 1] === -1 && (i - 1 === from || passable(i - 1))) {
      navDist[i - 1] = d;
      navQueue[tail++] = i - 1;
    }
  }
  const here = navDist[from]!;
  if (here < 0) return -1;
  const x = from % w;
  const want = here - 1;
  if (from >= w && navDist[from - w] === want) return from - w;
  if (x < w - 1 && navDist[from + 1] === want) return from + 1;
  if (from + w < n && navDist[from + w] === want) return from + w;
  if (x > 0 && navDist[from - 1] === want) return from - 1;
  return -1;
}

/** Steps on the shortest path from `from` to `to` (see `nextTile`), or -1 when there is no way. */
export function pathLength(level: Level, doors: DoorOpen, from: number, to: number, closedDoors = false): number {
  if (from === to) return 0;
  return nextTile(level, doors, from, to, closedDoors) < 0 ? -1 : navDist[from]!;
}

/** The middle of a tile, in fixed point. */
export function tileCentre(t: number): Fixed {
  return ((t << 16) | 0x8000) | 0;
}
