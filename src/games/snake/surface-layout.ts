/**
 * Where the garden goes in a view of any size: how many columns and half-rows each world cell
 * gets, where the border sits, and (for views too small for the whole garden) which part shows.
 *
 * Every size is a pure function of the view, so `input()` can map a click to a world cell with the
 * same numbers `render()` drew with. Two families:
 * - **Half blocks** (G1 and up): a world cell is `s` columns by `s` half-rows, which is about square
 *   on a 1:2 terminal cell. `s` goes from 1 (the 30×11 minimum) up to 8; odd sizes are fine because
 *   the pixel layer works in half rows.
 * - **Glyph cells** (ASCII terminals, monochrome): whole text cells only, so a world cell is
 *   `2k × k` cells (square-ish) or, when even 2×1 does not fit, a stretched 1×1.
 * A view a row or two short of the next size drops the hedge's sides and bottom and keeps its top edge
 * (`low`): at 60×20 that doubles the garden.
 * When even the smallest size does not fit, the view shows a window of the garden that follows the
 * head (`crop`); picker previews can be that small, live sessions cannot (meta.minCols/minRows).
 */

import type { Rect } from '../../engine/contracts/index.js';
import { WORLD_H, WORLD_W } from './module-state.js';

/** The largest half-block scale tried. */
export const MAX_SCALE = 8;

/** One view's layout. */
export interface SnakeLayout {
  readonly cols: number;
  readonly rows: number;
  /** Half-block pixels (true) or whole glyph cells (false). */
  readonly halfBlocks: boolean;
  /** Columns per world cell. */
  readonly cw: number;
  /** Half-rows per world cell (even in glyph mode, so every world row is whole text rows). */
  readonly chHalf: number;
  /** The garden's interior, in view cells. */
  readonly board: Rect;
  /** The border around it (one cell all round), or undefined when there is no room for one. */
  readonly frame: Rect | undefined;
  /** No room for a border, but the row above the board is free: the hedge's top edge, with the HUD. */
  readonly low: boolean;
  /** World cells across and down the board. */
  readonly visW: number;
  readonly visH: number;
  /** The board shows part of the garden, following the head (see `cameraFor`). */
  readonly crop: boolean;
}

function place(cols: number, rows: number, halfBlocks: boolean, cw: number, chHalf: number, visW: number, visH: number, border: boolean, crop: boolean): SnakeLayout {
  const w = visW * cw;
  const h = Math.ceil((visH * chHalf) / 2);
  const b = border ? 1 : 0;
  const x = Math.max(0, Math.floor((cols - w - 2 * b) / 2)) + b;
  const y = Math.max(0, Math.floor((rows - h - 2 * b) / 2)) + b;
  return {
    cols,
    rows,
    halfBlocks,
    cw,
    chHalf,
    board: { x, y, width: w, height: h },
    frame: border ? { x: x - 1, y: y - 1, width: w + 2, height: h + 2 } : undefined,
    visW,
    visH,
    crop,
    low: false,
  };
}

/** The whole garden with only the hedge's top edge over it, centred. */
function placeLow(cols: number, rows: number, halfBlocks: boolean, cw: number, chHalf: number): SnakeLayout {
  const lay = place(cols, rows - 1, halfBlocks, cw, chHalf, WORLD_W, WORLD_H, false, false);
  return { ...lay, rows, low: true, board: { ...lay.board, y: lay.board.y + 1 } };
}

/** The layout for a `cols × rows` view. `halfBlocks`: the surface can draw half-block pixels. */
export function snakeLayout(cols: number, rows: number, halfBlocks: boolean): SnakeLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  if (halfBlocks) {
    for (let s = MAX_SCALE; s >= 1; s--) {
      if (WORLD_W * s + 2 <= c && (WORLD_H * s) / 2 + 2 <= r) return place(c, r, true, s, s, WORLD_W, WORLD_H, true, false);
      if (s >= 2 && WORLD_W * s <= c && (WORLD_H * s) / 2 + 1 <= r) return placeLow(c, r, true, s, s);
    }
    if (WORLD_W <= c && WORLD_H / 2 <= r) return place(c, r, true, 1, 1, WORLD_W, WORLD_H, false, false);
    const border = c >= 12 && r >= 6;
    const b = border ? 2 : 0;
    return place(c, r, true, 1, 1, Math.min(WORLD_W, c - b), Math.min(WORLD_H, (r - b) * 2), border, true);
  }
  for (let k = 4; k >= 1; k--) {
    if (WORLD_W * 2 * k + 2 <= c && WORLD_H * k + 2 <= r) return place(c, r, false, 2 * k, 2 * k, WORLD_W, WORLD_H, true, false);
    if (WORLD_W * 2 * k <= c && WORLD_H * k + 1 <= r) return placeLow(c, r, false, 2 * k, 2 * k);
  }
  if (WORLD_W + 2 <= c && WORLD_H + 2 <= r) return place(c, r, false, 1, 2, WORLD_W, WORLD_H, true, false);
  if (WORLD_W <= c && WORLD_H <= r) return place(c, r, false, 1, 2, WORLD_W, WORLD_H, false, false);
  const border = c >= 12 && r >= 6;
  const b = border ? 2 : 0;
  return place(c, r, false, 1, 2, Math.max(1, Math.min(WORLD_W, c - b)), Math.max(1, Math.min(WORLD_H, r - b)), border, true);
}

/** The world cell at the top-left of the board: (0, 0) unless cropped, then centred on `head`. */
export function cameraFor(layout: SnakeLayout, head: { readonly x: number; readonly y: number }): { readonly x: number; readonly y: number } {
  if (!layout.crop) return { x: 0, y: 0 };
  const clamp = (v: number, max: number): number => Math.max(0, Math.min(max, v));
  return { x: clamp(head.x - Math.floor(layout.visW / 2), WORLD_W - layout.visW), y: clamp(head.y - Math.floor(layout.visH / 2), WORLD_H - layout.visH) };
}

/** The world cell under view cell (x, y) of an uncropped layout, or undefined (outside, or cropped). */
export function worldAt(layout: SnakeLayout, x: number, y: number): { readonly x: number; readonly y: number } | undefined {
  if (layout.crop) return undefined;
  const lx = x - layout.board.x;
  const ly = y - layout.board.y;
  if (lx < 0 || ly < 0 || lx >= layout.board.width || ly >= layout.board.height) return undefined;
  const wx = Math.floor(lx / layout.cw);
  // A text row may straddle two world rows at odd half-block scales: its centre decides.
  const wy = Math.floor((ly * 2 + 1) / layout.chHalf);
  if (wx >= WORLD_W || wy >= WORLD_H) return undefined;
  return { x: wx, y: wy };
}

/** The view cell at the centre of world cell (x, y) given the camera, possibly outside the board. */
export function cellOf(layout: SnakeLayout, cam: { readonly x: number; readonly y: number }, x: number, y: number): { readonly x: number; readonly y: number } {
  return {
    x: layout.board.x + Math.floor((x - cam.x) * layout.cw + layout.cw / 2),
    y: layout.board.y + Math.floor(((y - cam.y) * layout.chHalf + layout.chHalf / 2) / 2),
  };
}
