/**
 * Where everything goes in a view of any size, as a pure function of the size, so `input()` maps a
 * click to a tile with the same numbers `render()` drew with.
 *
 * Tile scales, largest first: 3 is the original's big look (a tile is 4×2 cells: chunky neon tubes,
 * pixel-art sprites), 2 is the same pixel art at 3×2 cells (new: it fits beside the hub's sessions
 * sidebar), 1 is the original's small look (2×1 cells: thin rounded neon lines, glyph sprites) and 0
 * is one cell per tile (new: picker previews).
 *
 * Layouts, roomiest first. Pixel art (scale 3, else 2) wherever the maze fits with its score:
 * - **big**: the maze under the score panel across the top. Scale 3 needs 132×39, scale 2 99×39.
 * - **tall**: the maze under a one-row score line, for views a few rows short of 'big' (new: the
 *   original fell back to scale 1 there). Scale 3 needs 132×36, scale 2 99×36.
 * Thin lines only where pixel art does not fit:
 * - **side**: scale 1 with the side panel on the right. Needs 96×18.
 * - **frame**: scale 1 with a score line above and lives in the status row. Needs 65×19.
 * - **miniside**: one cell per tile (new) with a narrower side panel. Needs 59×18: the picker's
 *   large preview slots (60×28, 60×36).
 * - **mini**: one cell per tile (new: the original asked for a bigger terminal here), with the score
 *   line when there is a row for it. Needs 33×18. Picker previews and the hub beside a wide sidebar.
 * - **crop**: smaller still (tiny previews): one cell per tile, a window of the maze that follows
 *   the spark.
 *
 * Every layout has the status row under the maze (level banner, Debugger meter, messages).
 */

import type { Rect } from '../../engine/contracts/index.js';
import { MAZES } from './mazes.js';

/** Maze size in tiles (every maze has the same). */
export const MAZE_W = MAZES[0]!.rows[0]!.length;
export const MAZE_H = MAZES[0]!.rows.length;

/** Width of the side panel (the original's SIDEBAR_W) and the gap before it. */
export const SIDE_W = 28;
export const SIDE_GAP = 3;
/** The narrowest side panel ('miniside'), and its gap after the one-cell maze. */
export const SIDE_MIN_W = 24;
export const MINI_GAP = 2;
/** Rows of the score panel across the top, and the gap under it. */
export const TOP_ROWS = 3;

export type TmMode = 'big' | 'tall' | 'side' | 'frame' | 'miniside' | 'mini' | 'crop';
/** Tile scale: 3 = 4×2 cells, 2 = 3×2 cells (both pixel art), 1 = 2×1 cells, 0 = 1×1 cell. */
export type TmScale = 0 | 1 | 2 | 3;

export interface TmLayout {
  readonly cols: number;
  readonly rows: number;
  readonly mode: TmMode;
  readonly scale: TmScale;
  /** The maze, in view cells (cropped to the view in 'crop'). */
  readonly board: Rect;
  /** The status row under the maze, or -1. */
  readonly statusY: number;
  /** The score panel across the top ('big'), or undefined. */
  readonly top: Rect | undefined;
  /** The one-row score line ('tall', 'frame', 'mini'), or -1. */
  readonly headY: number;
  /** The side panel ('side', 'miniside'), or undefined. */
  readonly side: Rect | undefined;
  /** Tiles shown across and down (the whole maze except in 'crop'). */
  readonly visW: number;
  readonly visH: number;
}

/** Cells a maze takes at a scale (the original's `frameSize`, without the status row). */
export function boardSize(scale: TmScale): { readonly cols: number; readonly rows: number } {
  if (scale === 1) return { cols: MAZE_W * 2 - 1, rows: MAZE_H };
  const t = tileCells(scale);
  return { cols: MAZE_W * t.w, rows: MAZE_H * t.h };
}

const B1 = boardSize(1);
const B0 = boardSize(0);

/** The layout for a `cols × rows` view. */
export function tmLayout(cols: number, rows: number): TmLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const centre = (w: number, total: number): number => Math.max(0, Math.floor((total - w) / 2));

  // Pixel art: the largest scale whose maze fits under the score panel, else under a score line.
  for (const scale of [3, 2] as const) {
    const B = boardSize(scale);
    if (c >= B.cols && r >= TOP_ROWS + 1 + B.rows + 1) {
      // Score panel, a blank row, the maze, the status row.
      const h = TOP_ROWS + 1 + B.rows + 1;
      const y0 = centre(h, r);
      const board = { x: centre(B.cols, c), y: y0 + TOP_ROWS + 1, width: B.cols, height: B.rows };
      const statusY = board.y + board.height;
      return { cols: c, rows: r, mode: 'big', scale, board, statusY, top: { x: board.x, y: y0, width: B.cols, height: TOP_ROWS }, headY: -1, side: undefined, visW: MAZE_W, visH: MAZE_H };
    }
  }
  for (const scale of [3, 2] as const) {
    const B = boardSize(scale);
    if (c >= B.cols && r >= 1 + B.rows + 1) {
      const y0 = centre(B.rows + 2, r);
      const board = { x: centre(B.cols, c), y: y0 + 1, width: B.cols, height: B.rows };
      const statusY = board.y + board.height;
      return { cols: c, rows: r, mode: 'tall', scale, board, statusY, top: undefined, headY: y0, side: undefined, visW: MAZE_W, visH: MAZE_H };
    }
  }
  if (c >= B1.cols + SIDE_GAP + SIDE_W && r >= B1.rows + 1) {
    const w = B1.cols + SIDE_GAP + SIDE_W;
    const x0 = centre(w, c);
    const board = { x: x0, y: centre(B1.rows + 1, r), width: B1.cols, height: B1.rows };
    const sideH = r >= 29 ? 29 : 16;
    const side = { x: x0 + B1.cols + SIDE_GAP, y: centre(sideH, r), width: SIDE_W, height: sideH };
    const statusY = board.y + board.height;
    return { cols: c, rows: r, mode: 'side', scale: 1, board, statusY, top: undefined, headY: -1, side, visW: MAZE_W, visH: MAZE_H };
  }
  if (c >= B1.cols && r >= B1.rows + 2) {
    const y0 = centre(B1.rows + 2, r);
    const board = { x: centre(B1.cols, c), y: y0 + 1, width: B1.cols, height: B1.rows };
    return { cols: c, rows: r, mode: 'frame', scale: 1, board, statusY: board.y + board.height, top: undefined, headY: y0, side: undefined, visW: MAZE_W, visH: MAZE_H };
  }
  if (c >= B0.cols + MINI_GAP + SIDE_MIN_W && r >= B0.rows + 1) {
    const sw = Math.min(SIDE_W, c - B0.cols - MINI_GAP);
    const x0 = centre(B0.cols + MINI_GAP + sw, c);
    const board = { x: x0, y: centre(B0.rows + 1, r), width: B0.cols, height: B0.rows };
    const sideH = r >= 29 ? 29 : Math.min(r, 16);
    const side = { x: x0 + B0.cols + MINI_GAP, y: centre(sideH, r), width: sw, height: sideH };
    return { cols: c, rows: r, mode: 'miniside', scale: 0, board, statusY: board.y + board.height, top: undefined, headY: -1, side, visW: MAZE_W, visH: MAZE_H };
  }
  if (c >= B0.cols && r >= B0.rows + 1) {
    const head = r >= B0.rows + 2 ? 1 : 0;
    const y0 = centre(B0.rows + 1 + head, r);
    const board = { x: centre(B0.cols, c), y: y0 + head, width: B0.cols, height: B0.rows };
    return { cols: c, rows: r, mode: 'mini', scale: 0, board, statusY: board.y + board.height, top: undefined, headY: head ? y0 : -1, side: undefined, visW: MAZE_W, visH: MAZE_H };
  }
  // Tiny previews: a window of the maze, plus the status row when there are rows to spare.
  const visW = Math.min(MAZE_W, c);
  const status = r >= 6 ? 1 : 0;
  const visH = Math.min(MAZE_H, r - status);
  const board = { x: centre(visW, c), y: centre(visH + status, r), width: visW, height: visH };
  return { cols: c, rows: r, mode: 'crop', scale: 0, board, statusY: status ? board.y + visH : -1, top: undefined, headY: -1, side: undefined, visW, visH };
}

/** The tile at the top-left of the shown window: (0, 0) unless cropped, then centred on `at`. */
export function cameraFor(layout: TmLayout, at: { readonly x: number; readonly y: number }): { readonly x: number; readonly y: number } {
  if (layout.mode !== 'crop') return { x: 0, y: 0 };
  const clamp = (v: number, max: number): number => Math.max(0, Math.min(max, v));
  return { x: clamp(at.x - Math.floor(layout.visW / 2), MAZE_W - layout.visW), y: clamp(at.y - Math.floor(layout.visH / 2), MAZE_H - layout.visH) };
}

/** Columns and rows a tile takes at a scale. */
export function tileCells(scale: TmScale): { readonly w: number; readonly h: number } {
  return scale === 3 ? { w: 4, h: 2 } : scale === 2 ? { w: 3, h: 2 } : scale === 1 ? { w: 2, h: 1 } : { w: 1, h: 1 };
}

/** The maze tile under view cell (x, y), or undefined (cropped views take no clicks on tiles). */
export function tileUnder(layout: TmLayout, x: number, y: number): { readonly x: number; readonly y: number } | undefined {
  if (layout.mode === 'crop') return undefined;
  const lx = x - layout.board.x;
  const ly = y - layout.board.y;
  if (lx < 0 || ly < 0 || lx >= layout.board.width || ly >= layout.board.height) return undefined;
  const t = tileCells(layout.scale);
  return { x: Math.floor(lx / t.w), y: Math.floor(ly / t.h) };
}

/** The view cell at the top-left of tile (x, y) of an uncropped layout. */
export function cellOf(layout: TmLayout, x: number, y: number): { readonly x: number; readonly y: number } {
  const t = tileCells(layout.scale);
  return { x: layout.board.x + x * t.w, y: layout.board.y + y * t.h };
}
