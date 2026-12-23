/**
 * Where the board goes in a view of any size. A board cell is `cw` columns by `ch` rows with
 * `cw = 2·ch` (square in half-block pixels: `cw × 2·ch`), so discs come out round. The board is
 * seven cells plus a one-column rim on each side; above it a drop zone (where the waiting disc hovers
 * over the cursor's column), below it a base row carrying the column numbers 1–7 (the quick keys).
 *
 * Around the board, which stands in the middle of the view: a header row (the score) over it and a
 * status row (whose turn) under it. Pure in the view size, so a click maps back to the column that
 * was drawn there without knowing the glyph tier.
 */

import type { Rect } from '../../engine/contracts/index.js';
import { COLS, ROWS } from './logic.js';

/** Largest cell height (rows). */
export const MAX_CH = 8;

export interface FiarLayout {
  readonly cols: number;
  readonly rows: number;
  /** Cell size in columns and rows. */
  readonly cw: number;
  readonly ch: number;
  /** Rows of the drop zone above the board. */
  readonly zone: number;
  /** The whole board block: drop zone, six rows of cells and the base row; rims included. */
  readonly board: Rect;
  /** The 7 × 6 cells (no rim, no zone, no base). */
  readonly grid: Rect;
  /** Row of the base (column numbers). */
  readonly base: number;
  /** Row of the score above the board, or undefined. */
  readonly header: number | undefined;
  /** Row of the status line under the board, or undefined. */
  readonly status: number | undefined;
}

/** Drop-zone rows for cell height `ch`. */
function zoneOf(ch: number): number {
  return ch >= 2 ? ch - 1 : 1;
}

/** Board block size for cell height `ch`. */
function blockOf(ch: number): { w: number; h: number } {
  return { w: COLS * 2 * ch + 2, h: zoneOf(ch) + ROWS * ch + 1 };
}

/** The largest cell height whose board fits `w × h`, or 0. */
function fit(w: number, h: number): number {
  for (let ch = MAX_CH; ch >= 1; ch--) {
    const b = blockOf(ch);
    if (b.w <= w && b.h <= h) return ch;
  }
  return 0;
}

/** The layout for a `cols × rows` view. */
export function fiarLayout(cols: number, rows: number): FiarLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const lines = r >= 14 ? 2 : r >= 10 ? 1 : 0;
  const ch = fit(c, r - lines);
  return ch >= 1 ? place(c, r, ch, lines >= 2, lines >= 1) : tiny(c, r);
}

function place(cols: number, rows: number, ch: number, header: boolean, status: boolean): FiarLayout {
  const cw = 2 * ch;
  const zone = zoneOf(ch);
  const b = blockOf(ch);
  // Spare rows open a gap under the board first, then over it.
  const spare = rows - (header ? 1 : 0) - b.h - (status ? 1 : 0);
  const under = status && spare >= 1 ? 1 : 0;
  const over = header && spare >= 2 ? 1 : 0;
  const top = Math.max(0, Math.floor((spare - under - over) / 2));
  const x = Math.max(0, Math.floor((cols - b.w) / 2));
  const y = top + (header ? 1 : 0) + over;
  return {
    cols,
    rows,
    cw,
    ch,
    zone,
    board: { x, y, width: b.w, height: b.h },
    grid: { x: x + 1, y: y + zone, width: COLS * cw, height: ROWS * ch },
    base: y + zone + ROWS * ch,
    header: header ? top : undefined,
    status: status ? Math.min(rows - 1, y + b.h + under) : undefined,
  };
}

/** Tiny views (picker thumbnails): one column and one row per cell, no drop zone, no rim. */
function tiny(cols: number, rows: number): FiarLayout {
  const w = Math.min(COLS, cols);
  const h = Math.min(ROWS, rows);
  const x = Math.max(0, Math.floor((cols - w) / 2));
  const y = Math.max(0, Math.floor((rows - h) / 2));
  return {
    cols,
    rows,
    cw: 1,
    ch: 1,
    zone: 0,
    board: { x, y, width: w, height: h },
    grid: { x, y, width: COLS, height: ROWS },
    base: rows,
    header: undefined,
    status: undefined,
  };
}

/** The rect of board cell `i` (0–41, row-major, row 0 at the top). */
export function cellRect(lay: FiarLayout, i: number): Rect {
  return {
    x: lay.grid.x + (i % COLS) * lay.cw,
    y: lay.grid.y + Math.floor(i / COLS) * lay.ch,
    width: lay.cw,
    height: lay.ch,
  };
}

/** The x of column `col`'s left edge. */
export function colX(lay: FiarLayout, col: number): number {
  return lay.grid.x + col * lay.cw;
}

/**
 * The column under view cell (x, y), or undefined: anywhere in the board block counts (drop zone,
 * cells, base); the rims belong to the outer columns.
 */
export function colAt(lay: FiarLayout, x: number, y: number): number | undefined {
  const b = lay.board;
  if (x < b.x || y < b.y || x >= b.x + b.width || y >= b.y + b.height) return undefined;
  const lx = x - lay.grid.x;
  return Math.max(0, Math.min(COLS - 1, Math.floor(lx / lay.cw)));
}

/** `colAt` for a view size (the input side's entry point). */
export function colAtView(cols: number, rows: number, x: number, y: number): number | undefined {
  return colAt(fiarLayout(cols, rows), x, y);
}
