/**
 * Where Wake Riders' pond goes in a view of any size.
 *
 * The pond is a fixed grid (arena.ts); only its scale follows the window.
 *
 * With half blocks the pond fills the view: a pond cell is `scale` pixels square (not a whole number:
 * cell edges are rounded to pixels, `edgeX`/`edgeY`), a strip on top holds the HUD, and what is left
 * over around the water is its bank. Without half blocks (ASCII, monochrome) the pond stands in a
 * frame with the HUD in its edges, and a cell is two columns of one row (`k = 2`) or, in small windows,
 * half of one cell: two pond cells stacked per terminal cell, told apart by the glyph (`k = 1`).
 *
 * A view smaller than the pond (a picker preview) shows the middle of it. The camera never moves: a
 * moving camera repaints every cell, and previews have a small byte budget.
 */

import type { Rect } from '../../engine/contracts/index.js';
import type { Arena } from './arena.js';

/** Largest scale: beyond it the picture is only bigger, not clearer. */
const MAX_SCALE = 5;
/** Below this a pond cell is one pixel: a few doubled columns would only look uneven. */
const MIN_STRETCH = 1.12;
/** A view this large has room for the pictured HUD, three rows high. */
const BIG_COLS = 100;
const BIG_ROWS = 34;

export interface WakeLayout {
  /** Half-block pixels (true) or glyph cells. */
  readonly half: boolean;
  /** Glyphs: columns per pond cell. Pixels: 1. */
  readonly k: number;
  /** Pixels: pixels per pond cell, 1 or more. Glyphs: `k`. */
  readonly scale: number;
  /** Rows of the HUD strip on top (pixels only). */
  readonly hudRows: number;
  /** The frame around the pond in view cells, with the HUD in its edges (glyphs only, when it fits). */
  readonly frame: Rect | undefined;
  /** The view cells that show water. */
  readonly board: Rect;
  /** Pixels: where the water starts, in half-block pixels of the view. */
  readonly px: number;
  readonly py: number;
  /** The pond cell at the board's top-left corner, and how many cells the board shows. */
  readonly camX: number;
  readonly camY: number;
  readonly visW: number;
  readonly visH: number;
}

/** View rows `cells` pond rows take at scale `k` without half blocks. */
function rowsFor(cells: number, k: number): number {
  return k === 2 ? cells : Math.ceil(cells / 2);
}

/** The layout of `bounds` (an arena's water box) in a view of `cols` × `rows`; `hud` false keeps no strip for the HUD. */
export function wakeLayout(cols: number, rows: number, half: boolean, bounds: Arena['bounds'], hud = true): WakeLayout {
  return half ? pixelLayout(cols, rows, bounds, hud) : glyphLayout(cols, rows, bounds);
}

function pixelLayout(cols: number, rows: number, bounds: Arena['bounds'], hud: boolean): WakeLayout {
  const hudRows = !hud || rows < 12 ? 0 : rows >= BIG_ROWS && cols >= BIG_COLS ? 3 : 1;
  const high = Math.max(1, (rows - hudRows) * 2);
  // A pixel of bank on every side where there is room for it.
  let scale = Math.min(MAX_SCALE, (cols - 2) / bounds.w, (high - 2) / bounds.h);
  if (scale < MIN_STRETCH) scale = 1;
  const visW = Math.max(1, Math.min(bounds.w, cols));
  const visH = Math.max(1, Math.min(bounds.h, high));
  const w = Math.round(visW * scale);
  const h = Math.round(visH * scale);
  const px = Math.max(0, (cols - w) >> 1);
  const py = hudRows * 2 + Math.max(0, (high - h) >> 1);
  const top = py >> 1;
  return {
    half: true,
    k: 1,
    scale,
    hudRows,
    frame: undefined,
    board: { x: px, y: top, width: w, height: Math.min(rows, Math.ceil((py + h) / 2)) - top },
    px,
    py,
    camX: bounds.x + ((bounds.w - visW) >> 1),
    camY: bounds.y + ((bounds.h - visH) >> 1),
    visW,
    visH,
  };
}

function glyphLayout(cols: number, rows: number, bounds: Arena['bounds']): WakeLayout {
  for (let k = 2; k >= 1; k--) {
    const w = bounds.w * k;
    const h = rowsFor(bounds.h, k);
    if (w > cols || h + 2 > rows) continue;
    // In a view barely as wide as the pond the frame keeps only its top and bottom edge, which carry the HUD.
    const side = w + 2 <= cols ? 1 : 0;
    const frame = { x: Math.floor((cols - w - 2 * side) / 2), y: Math.floor((rows - h - 2) / 2), width: w + 2 * side, height: h + 2 };
    return { half: false, k, scale: k, hudRows: 0, frame, board: { x: frame.x + side, y: frame.y + 1, width: w, height: h }, px: 0, py: 0, camX: bounds.x, camY: bounds.y, visW: bounds.w, visH: bounds.h };
  }
  // No room for the frame: the pond alone, or the middle of it. Whole rows of two pond cells only.
  const visW = Math.max(1, Math.min(bounds.w, cols));
  const h = Math.max(1, Math.min(rowsFor(bounds.h, 1), rows));
  const visH = Math.min(bounds.h, h * 2);
  return {
    half: false,
    k: 1,
    scale: 1,
    hudRows: 0,
    frame: undefined,
    board: { x: Math.max(0, Math.floor((cols - visW) / 2)), y: Math.max(0, Math.floor((rows - h) / 2)), width: visW, height: h },
    px: 0,
    py: 0,
    camX: bounds.x + Math.floor((bounds.w - visW) / 2),
    camY: bounds.y + (Math.floor((bounds.h - visH) / 2) & ~1),
    visW,
    visH,
  };
}

/** Pixels: the left edge of pond column `x` (which may be a fraction), in pixels of the view. */
export function edgeX(lay: WakeLayout, x: number): number {
  return lay.px + Math.round((x - lay.camX) * lay.scale);
}

/** Pixels: the top edge of pond row `y`. */
export function edgeY(lay: WakeLayout, y: number): number {
  return lay.py + Math.round((y - lay.camY) * lay.scale);
}

/** The view cell that shows the middle of pond cell (x, y), or undefined when it is outside the board. */
export function cellToView(lay: WakeLayout, x: number, y: number): { readonly x: number; readonly y: number } | undefined {
  const cx = x - lay.camX;
  const cy = y - lay.camY;
  if (cx < 0 || cy < 0 || cx >= lay.visW || cy >= lay.visH) return undefined;
  if (lay.half) return { x: (edgeX(lay, x) + edgeX(lay, x + 1) - 1) >> 1, y: (edgeY(lay, y) + edgeY(lay, y + 1) - 1) >> 2 };
  return { x: lay.board.x + cx * lay.k, y: lay.board.y + (lay.k === 2 ? cy : cy >> 1) };
}
