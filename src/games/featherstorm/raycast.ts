/**
 * The column caster: one ray per screen column through the level's grid (a DDA walk), giving for
 * each column what it hit, how far away, and where along the face. Run once per frame; the wall
 * painter, the sprite clipper and the tests all read the same arrays.
 *
 * Rendering may use floating point (the simulation may not, see sim-grid.ts), with one care: the
 * camera's direction comes from the engine's fixed-point sine table, never `Math.sin`, so every
 * number here is the result of IEEE add, multiply, divide and floor only, and a pose renders to the
 * same pixels on every machine. The golden frames depend on that.
 *
 * Distances are **perpendicular** to the camera plane (the ray parameter, with the ray built as
 * `dir + plane × cameraX`), not the length of the ray: that is what makes a flat wall draw flat
 * instead of bulging towards the viewer (no fisheye).
 *
 * Doors are thin leaves in the middle of their tile that slide sideways as they open, so a ray can
 * pass a door tile through the open part and hit what is behind.
 */

import type { Fixed } from '../../engine/contracts/index.js';
import { fixedCos, fixedSin } from '../../engine/contracts/index.js';
import { T_BRICK, T_DOOR, T_OPEN, type Level } from './level.js';
import { DOOR } from './sim-tuning.js';

/** Half the camera plane's width at distance 1: tan(37.6°), a 75° field of view. */
export const PLANE = 0.77;
/** Rays never walk farther than this many grid lines (a 64×64 map's worst case). */
const MAX_CROSSINGS = 140;
/** What a ray that leaves the map reports (it cannot, the map edge is solid; this is the net). */
const FAR = 64;

/** The viewer for one frame, in tiles. */
export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly planeX: number;
  readonly planeY: number;
}

/** The camera of a fixed-point position and angle (4096 units per turn, 0 = east, clockwise). */
export function cameraAt(x: Fixed, y: Fixed, angle: number): Camera {
  const dirX = fixedCos(angle) / 65536;
  const dirY = fixedSin(angle) / 65536;
  // The plane points to the viewer's right: (-sin, cos) with angles growing clockwise.
  return { x: x / 65536, y: y / 65536, dirX, dirY, planeX: -dirY * PLANE, planeY: dirX * PLANE };
}

/** What every column hit. All arrays are `n` long; they are reused from frame to frame. */
export interface Columns {
  n: number;
  /** Perpendicular distance to the hit, in tiles. */
  readonly dist: Float64Array;
  /** Tile id of the wall or door hit (level.ts T_*). */
  readonly tile: Uint8Array;
  /** Where along the face the ray hit, 0 ≤ u < 1 (anchored to the world, so texels stay put). */
  readonly u: Float64Array;
  /** 0: the face runs north–south (hit while stepping in x); 1: east–west. */
  readonly side: Uint8Array;
  /** 1 / cos of the angle between the ray and the face's normal (≥ 1): how slanted the face is seen. */
  readonly slant: Float64Array;
  /** The face hit: tile index × 4 + the way the ray went (0 east, 1 south, 2 west, 3 north). */
  readonly face: Int32Array;
}

/** Column arrays for up to `n` columns. */
export function createColumns(n: number): Columns {
  return { n, dist: new Float64Array(n), tile: new Uint8Array(n), u: new Float64Array(n), side: new Uint8Array(n), slant: new Float64Array(n), face: new Int32Array(n) };
}

/** The camera-plane coordinate of column `x` of `n`: -1 at the left edge, +1 at the right. */
export function cameraX(x: number, n: number): number {
  return (2 * (x + 0.5)) / n - 1;
}

/** Set by `leaf` when it reports a hit. */
let leafU = 0;

/**
 * Distance at which a ray hits the leaf of door `d` in tile `(tx, ty)`, or -1 when it passes
 * through the open part, leaves the tile first, or the leaf is behind it. Sets `leafU`.
 */
function leaf(level: Level, doorOpen: ArrayLike<number>, d: number, tx: number, ty: number, ox: number, oy: number, rdx: number, rdy: number): number {
  const open = doorOpen[d]! / DOOR.travel;
  if (open >= 1) return -1;
  const eastWest = level.doors[d]!.eastWest;
  // The leaf lies on the line through the middle of the tile, across the passage.
  const t = eastWest ? (rdx === 0 ? -1 : (tx + 0.5 - ox) / rdx) : rdy === 0 ? -1 : (ty + 0.5 - oy) / rdy;
  if (!(t > 0)) return -1;
  const across = eastWest ? oy + t * rdy - ty : ox + t * rdx - tx;
  // The leaf slides towards +1 as it opens: it still covers `open ≤ across < 1`.
  if (across < open || across >= 1) return -1;
  leafU = across - open;
  return t;
}

/**
 * Casts `n` columns from `cam` into `out`. With `stride` 2 every other column is cast and its
 * neighbour copies it (half the rays, for a loaded machine).
 */
export function castColumns(level: Level, doorOpen: ArrayLike<number>, cam: Camera, n: number, out: Columns, stride = 1): void {
  const { w, h, tiles, doorAt } = level;
  out.n = n;
  const startX = Math.floor(cam.x);
  const startY = Math.floor(cam.y);
  const startTile = startX >= 0 && startY >= 0 && startX < w && startY < h ? tiles[startY * w + startX]! : T_OPEN;
  for (let x = 0; x < n; x += stride) {
    // With a stride the ray goes through the middle of the columns it stands for.
    const cx = stride === 1 ? cameraX(x, n) : cameraX(x + (stride - 1) / 2, n);
    const rdx = cam.dirX + cam.planeX * cx;
    const rdy = cam.dirY + cam.planeY * cx;
    const len = Math.sqrt(rdx * rdx + rdy * rdy);
    let mapX = startX;
    let mapY = startY;
    const ddx = rdx === 0 ? 1e30 : Math.abs(1 / rdx);
    const ddy = rdy === 0 ? 1e30 : Math.abs(1 / rdy);
    const stepX = rdx < 0 ? -1 : 1;
    const stepY = rdy < 0 ? -1 : 1;
    let sideX = rdx < 0 ? (cam.x - mapX) * ddx : (mapX + 1 - cam.x) * ddx;
    let sideY = rdy < 0 ? (cam.y - mapY) * ddy : (mapY + 1 - cam.y) * ddy;
    let dist = FAR;
    let tile = T_BRICK;
    let u = 0;
    let side = 0;
    let found = false;
    let hitAt = startY * w + startX;
    // Standing in a doorway: the leaf of the tile the viewer is in.
    if (startTile >= T_DOOR) {
      const d = doorAt[startY * w + startX]!;
      const t = leaf(level, doorOpen, d, startX, startY, cam.x, cam.y, rdx, rdy);
      if (t > 0) {
        dist = t;
        tile = startTile;
        u = leafU;
        side = level.doors[d]!.eastWest ? 0 : 1;
        found = true;
      }
    }
    for (let i = 0; i < MAX_CROSSINGS && !found; i++) {
      if (sideX < sideY) {
        sideX += ddx;
        mapX += stepX;
        side = 0;
      } else {
        sideY += ddy;
        mapY += stepY;
        side = 1;
      }
      if (mapX < 0 || mapY < 0 || mapX >= w || mapY >= h) break;
      const at = mapY * w + mapX;
      const here = tiles[at]!;
      if (here === T_OPEN) continue;
      if (here >= T_DOOR) {
        const d = doorAt[at]!;
        const t = leaf(level, doorOpen, d, mapX, mapY, cam.x, cam.y, rdx, rdy);
        if (t < 0) continue;
        dist = t;
        tile = here;
        u = leafU;
        side = level.doors[d]!.eastWest ? 0 : 1;
        hitAt = at;
        found = true;
        break;
      }
      dist = side === 0 ? sideX - ddx : sideY - ddy;
      const along = side === 0 ? cam.y + dist * rdy : cam.x + dist * rdx;
      u = along - Math.floor(along);
      tile = here;
      hitAt = at;
      found = true;
    }
    if (dist < 0.02) dist = 0.02;
    const facing = side === 0 ? Math.abs(rdx) : Math.abs(rdy);
    const slant = facing < 1e-6 ? 1e6 : len / facing;
    const face = hitAt * 4 + (side === 0 ? (rdx > 0 ? 0 : 2) : rdy > 0 ? 1 : 3);
    for (let k = x; k < x + stride && k < n; k++) {
      out.dist[k] = dist;
      out.tile[k] = tile;
      out.u[k] = u;
      out.side[k] = side;
      out.slant[k] = slant;
      out.face[k] = face;
    }
  }
}
