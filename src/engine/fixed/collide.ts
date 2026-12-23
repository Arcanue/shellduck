/**
 * The small collision set the planned real-time games need, all on Q16.16 int32 and exact or
 * deterministically floored:
 *
 * - point in box, point in circle, circle against circle, box against box, circle against box;
 * - segment against box (Liang–Barsky slabs), returning the entry time and the face's normal;
 * - segment or ray against a grid of cells (the DDA of a raycaster), returning the first solid cell,
 *   the side crossed, the time and the hit point.
 *
 * Conventions: a `Box` is half-open for containment (minX ≤ x < maxX), so a point on the shared edge
 * of two tiles is in exactly one of them; "overlap" means sharing interior points, so touching shapes
 * do not overlap; segment tests treat the box as closed, so a segment that ends exactly on a face
 * hits it. Distances are compared exactly (no square root, no overflow for any int32 input).
 * Times `t` are Q16.16 fractions of the segment (0 at its start, FIXED_ONE at its end), floored.
 */

import { type Fixed, FIXED_ONE, fixedMul } from '../contracts/fixed.js';
import { compareProducts, compareSumOfSquares } from './scalar.js';

/** An axis-aligned box in Q16.16: [minX, maxX) × [minY, maxY). */
export interface Box {
  readonly minX: Fixed;
  readonly minY: Fixed;
  readonly maxX: Fixed;
  readonly maxY: Fixed;
}

/** A box from its corner and size (sizes ≥ 0; the far edges wrap like int32). */
export function boxAt(x: Fixed, y: Fixed, w: Fixed, h: Fixed): Box {
  return { minX: x | 0, minY: y | 0, maxX: (x + w) | 0, maxY: (y + h) | 0 };
}

/** minX ≤ px < maxX and minY ≤ py < maxY. */
export function pointInBox(px: Fixed, py: Fixed, box: Box): boolean {
  return px >= box.minX && px < box.maxX && py >= box.minY && py < box.maxY;
}

/** The point is inside the circle or on its edge: (px−cx)² + (py−cy)² ≤ r². Exact. */
export function pointInCircle(px: Fixed, py: Fixed, cx: Fixed, cy: Fixed, r: Fixed): boolean {
  return compareSumOfSquares(px - cx, py - cy, r) <= 0;
}

/** The circles share interior points: distance < ra + rb (touching is not overlapping). Exact. */
export function circlesOverlap(ax: Fixed, ay: Fixed, ar: Fixed, bx: Fixed, by: Fixed, br: Fixed): boolean {
  return compareSumOfSquares(ax - bx, ay - by, ar + br) < 0;
}

/**
 * The boxes share interior points (touching edges do not overlap). An empty box (zero width or
 * height) has no interior and overlaps nothing.
 */
export function boxesOverlap(a: Box, b: Box): boolean {
  const lowX = a.minX > b.minX ? a.minX : b.minX;
  const highX = a.maxX < b.maxX ? a.maxX : b.maxX;
  const lowY = a.minY > b.minY ? a.minY : b.minY;
  const highY = a.maxY < b.maxY ? a.maxY : b.maxY;
  return lowX < highX && lowY < highY;
}

/** The circle and the box share interior points: the box's nearest point is closer than r. Exact. */
export function circleBoxOverlap(cx: Fixed, cy: Fixed, r: Fixed, box: Box): boolean {
  const nx = cx < box.minX ? box.minX : cx > box.maxX ? box.maxX : cx;
  const ny = cy < box.minY ? box.minY : cy > box.maxY ? box.maxY : cy;
  return compareSumOfSquares(cx - nx, cy - ny, r) < 0;
}

/** Where a segment enters a box (filled in by segmentBox). */
export interface SegmentHit {
  /** Entry time in [0, FIXED_ONE]: 0 when the segment starts inside or on the box. */
  t: Fixed;
  /** Normal of the entered face: −1, 0 or 1 per axis; (0, 0) when the segment starts inside. */
  nx: number;
  ny: number;
}

/** A fresh SegmentHit to reuse across calls. */
export function segmentHit(): SegmentHit {
  return { t: 0, nx: 0, ny: 0 };
}

/** Beyond every reachable time (times stay below 2^49). */
const NEVER = Number.MAX_SAFE_INTEGER;

/**
 * ⌊num·2^16 / den⌋ for integers with |num·2^16| < 2^53 and den ≠ 0. Exact: below 2^53 a correctly
 * rounded quotient of integers is never rounded across an integer, so the floor is the true floor.
 */
const timeOf = (num: number, den: number): number => Math.floor((num * FIXED_ONE) / den) + 0; // + 0: no −0

/** num·2^16 − q·den for q = timeOf(num, den): what the floor cut off, times den (exact below 2^53). */
const remOf = (num: number, den: number, q: number): number => num * FIXED_ONE - q * den;

/**
 * Does the segment from (ax, ay) to (bx, by) touch the closed box? On a hit, `out` gets the entry
 * time (floored) and the entered face's normal. A zero-length segment hits when its point is in the
 * closed box.
 *
 * The decision is exact: slab times are kept as fractions num/den (den = |d| > 0, |num| and den below
 * 2^33) and compared by exact cross-multiplication (compareProducts), never after flooring, so a
 * segment that stops a single raw unit short of a face misses. Only the reported `t` is floored.
 * When both axes are entered at exactly the same time (a corner), the x face is reported.
 */
export function segmentBox(ax: Fixed, ay: Fixed, bx: Fixed, by: Fixed, box: Box, out: SegmentHit): boolean {
  // enter = enterNum / enterDen (latest slab entry), exit = exitNum / exitDen (earliest slab exit).
  let entered = false;
  let enterNum = 0;
  let enterDen = 1;
  let exitNum = 0;
  let exitDen = 1;
  let nx = 0;
  let ny = 0;
  const dx = bx - ax;
  const dy = by - ay;
  if (dx === 0) {
    if (ax < box.minX || ax > box.maxX) return false;
  } else {
    entered = true;
    enterDen = exitDen = dx > 0 ? dx : -dx;
    enterNum = dx > 0 ? box.minX - ax : ax - box.maxX;
    exitNum = dx > 0 ? box.maxX - ax : ax - box.minX;
    nx = dx > 0 ? -1 : 1;
  }
  if (dy === 0) {
    if (ay < box.minY || ay > box.maxY) return false;
  } else {
    const den = dy > 0 ? dy : -dy;
    const near = dy > 0 ? box.minY - ay : ay - box.maxY;
    const far = dy > 0 ? box.maxY - ay : ay - box.minY;
    if (!entered) {
      entered = true;
      enterNum = near;
      enterDen = den;
      exitNum = far;
      exitDen = den;
      ny = dy > 0 ? -1 : 1;
    } else {
      if (compareProducts(near, enterDen, enterNum, den) > 0) {
        enterNum = near;
        enterDen = den;
        nx = 0;
        ny = dy > 0 ? -1 : 1;
      }
      if (compareProducts(far, exitDen, exitNum, den) < 0) {
        exitNum = far;
        exitDen = den;
      }
    }
  }
  if (!entered) {
    // A point inside the closed box.
    out.t = 0;
    out.nx = 0;
    out.ny = 0;
    return true;
  }
  // Miss when the slabs do not overlap (enter > exit), the box is behind (exit < 0) or beyond the
  // end (enter > 1). Denominators are positive, so signs and `num > den` decide the last two.
  if (exitNum < 0 || enterNum > enterDen) return false;
  if (compareProducts(enterNum, exitDen, exitNum, enterDen) > 0) return false;
  if (enterNum < 0) {
    out.t = 0;
    out.nx = 0;
    out.ny = 0;
  } else {
    out.t = timeOf(enterNum, enterDen); // 0 ≤ enterNum ≤ enterDen < 2^32: the numerator is < 2^48
    out.nx = nx;
    out.ny = ny;
  }
  return true;
}

/** The first solid cell a ray or segment reaches (filled in by gridRaycast). */
export interface GridHit {
  /** The solid cell. */
  cellX: number;
  cellY: number;
  /**
   * 0: entered across a vertical grid line (an x step), 1: across a horizontal one (a y step),
   * −1: the start cell itself is solid (t is 0).
   */
  side: number;
  /**
   * The time of the crossing in Q16.16 multiples of (dx, dy). With a camera ray `dir + plane·k`,
   * this is the perpendicular wall distance a raycaster draws with (no fish-eye correction needed).
   */
  t: Fixed;
  /** The hit point, origin + (dx, dy)·t (products floored). */
  x: Fixed;
  y: Fixed;
}

/** A fresh GridHit to reuse across calls. */
export function gridHit(): GridHit {
  return { cellX: 0, cellY: 0, side: 0, t: 0, x: 0, y: 0 };
}

/** Whether a grid cell blocks. Return true outside the map so every ray stops. */
export type CellTest = (cellX: number, cellY: number) => boolean;

/** The largest maxSteps gridRaycast accepts (keeps every crossing time's numerator below 2^53). */
export const GRID_MAX_STEPS = 1 << 20;

/**
 * Walks the cells (1 cell = FIXED_ONE) from (ox, oy) along (dx, dy), up to time maxT (FIXED_ONE for
 * a segment to (ox + dx, oy + dy)) and at most maxSteps cell crossings, and reports the first cell
 * for which `isSolid` is true. Crossing times are computed fresh for every crossing, so they do not
 * drift over long rays, and every decision is exact: which line is crossed first and whether a
 * crossing is still within maxT are decided on the true rational times (the floored time plus its
 * remainder), never on floored times alone, so a segment that stops one raw unit short of a wall
 * misses it and no cell is skipped. Only the reported `t` (and the hit point) is floored. Exact ties
 * (a ray through a grid corner) step x first.
 * Returns false when nothing solid is reached; `out` is then left unchanged.
 */
export function gridRaycast(
  ox: Fixed,
  oy: Fixed,
  dx: Fixed,
  dy: Fixed,
  maxT: Fixed,
  isSolid: CellTest,
  out: GridHit,
  maxSteps = 1024,
): boolean {
  let cellX = ox >> 16;
  let cellY = oy >> 16;
  if (isSolid(cellX, cellY)) {
    out.cellX = cellX;
    out.cellY = cellY;
    out.side = -1;
    out.t = 0;
    out.x = ox;
    out.y = oy;
    return true;
  }
  const steps = maxSteps < GRID_MAX_STEPS ? maxSteps : GRID_MAX_STEPS;
  const stepX = dx < 0 ? -1 : 1;
  const stepY = dy < 0 ? -1 : 1;
  const adx = dx < 0 ? -dx : dx;
  const ady = dy < 0 ? -dy : dy;
  // Distance (Q16.16) from the origin to the first grid line in each direction of travel.
  const firstX = dx < 0 ? ox & 0xffff : FIXED_ONE - (ox & 0xffff);
  const firstY = dy < 0 ? oy & 0xffff : FIXED_ONE - (oy & 0xffff);
  let crossedX = 0;
  let crossedY = 0;
  let tX = adx === 0 ? NEVER : timeOf(firstX, adx);
  let tY = ady === 0 ? NEVER : timeOf(firstY, ady);
  // Remainders of the floored times (true time = floor + rem/ad, 0 <= rem < ad < 2^31).
  let rX = adx === 0 ? 0 : remOf(firstX, adx, tX);
  let rY = ady === 0 ? 0 : remOf(firstY, ady, tY);
  for (let i = 0; i < steps; i++) {
    let t: number;
    let side: number;
    // x first when its true time is earlier, or the same (a corner): equal floors are settled by
    // the remainders, rX/adx against rY/ady, cross-multiplied exactly.
    const xFirst = tX < tY || (tX === tY && (adx === 0 || ady === 0 || compareProducts(rX, ady, rY, adx) <= 0));
    if (xFirst) {
      t = tX;
      if (t > maxT || (t === maxT && rX > 0)) return false;
      cellX += stepX;
      crossedX++;
      const num = firstX + crossedX * FIXED_ONE;
      tX = timeOf(num, adx);
      rX = remOf(num, adx, tX);
      side = 0;
    } else {
      t = tY;
      if (t > maxT || (t === maxT && rY > 0)) return false;
      cellY += stepY;
      crossedY++;
      const num = firstY + crossedY * FIXED_ONE;
      tY = timeOf(num, ady);
      rY = remOf(num, ady, tY);
      side = 1;
    }
    if (isSolid(cellX, cellY)) {
      out.cellX = cellX;
      out.cellY = cellY;
      out.side = side;
      out.t = t;
      out.x = (ox + fixedMul(dx, t)) | 0;
      out.y = (oy + fixedMul(dy, t)) | 0;
      return true;
    }
  }
  return false;
}
