/**
 * Where the board goes in a view of any size: in the middle, as large as it fits. Cells are `cw`
 * columns by `ch` rows with `cw = 2·ch + 1` (about square on a 1:2 terminal cell, and odd so a mark
 * centres exactly), separated by one-cell grid lines. Right over it stands the score, as wide as the
 * board where that is wide enough to read; right under it one line (whose turn, or how it ended).
 * Pure in the view size, so a click maps back to the cell that was drawn there without knowing the
 * glyph tier.
 */

import type { Rect } from '../../engine/contracts/index.js';

/** The largest cell, in rows: marks beyond it stop looking like a board. */
const MAX_CH = 12;
/** The score line spans the board, or this much where the board is narrower. */
const SCORE_W = 36;

export interface TttLayout {
  readonly cols: number;
  readonly rows: number;
  /** Cell size in columns and rows. */
  readonly cw: number;
  readonly ch: number;
  /** The 3×3 grid, inner lines included: (3·cw + 2) × (3·ch + 2). */
  readonly board: Rect;
  /** Row of the score above the board, or undefined. */
  readonly header: number | undefined;
  /** Row of the status line under the board, or undefined. */
  readonly status: number | undefined;
  /** Columns the score is spread over. */
  readonly score: { readonly x: number; readonly width: number };
}

/** The largest cell size (ch) whose board fits `w × h`, or 0. */
function fit(w: number, h: number): number {
  for (let ch = MAX_CH; ch >= 1; ch--) if (3 * (2 * ch + 1) + 2 <= w && 3 * ch + 2 <= h) return ch;
  return 0;
}

/** The layout for a `cols × rows` view. */
export function tttLayout(cols: number, rows: number): TttLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const lines = r >= 9 ? 2 : r >= 7 ? 1 : 0;
  const ch = fit(c - 2, r - 2 * lines);
  // Tiny views (picker previews): one column per cell, no lines around.
  return ch >= 1 ? place(c, r, ch, lines >= 2, lines >= 1) : tiny(c, r);
}

function place(cols: number, rows: number, ch: number, header: boolean, status: boolean): TttLayout {
  const cw = 2 * ch + 1;
  const bw = 3 * cw + 2;
  const bh = 3 * ch + 2;
  const above = header ? 2 : 0;
  const total = above + bh + (status ? 2 : 0);
  const x = Math.max(0, Math.floor((cols - bw) / 2));
  const y = Math.max(0, Math.floor((rows - total) / 2)) + above;
  const width = Math.min(cols, Math.max(bw, SCORE_W));
  return {
    cols,
    rows,
    cw,
    ch,
    board: { x, y, width: bw, height: bh },
    header: header ? Math.max(0, y - 2) : undefined,
    status: status ? Math.min(rows - 1, y + bh + 1) : undefined,
    score: { x: Math.floor((cols - width) / 2), width },
  };
}

function tiny(cols: number, rows: number): TttLayout {
  const bw = Math.min(5, cols);
  const bh = Math.min(5, rows);
  return {
    cols,
    rows,
    cw: 1,
    ch: 1,
    board: { x: Math.max(0, Math.floor((cols - bw) / 2)), y: Math.max(0, Math.floor((rows - bh) / 2)), width: bw, height: bh },
    header: undefined,
    status: undefined,
    score: { x: 0, width: cols },
  };
}

/** The rect of cell `i` (0–8, row-major). */
export function cellRect(lay: TttLayout, i: number): Rect {
  return {
    x: lay.board.x + (i % 3) * (lay.cw + 1),
    y: lay.board.y + Math.floor(i / 3) * (lay.ch + 1),
    width: lay.cw,
    height: lay.ch,
  };
}

/** The cell under view cell (x, y), or undefined (grid lines count as the cell before them). */
export function cellAt(lay: TttLayout, x: number, y: number): number | undefined {
  const lx = x - lay.board.x;
  const ly = y - lay.board.y;
  if (lx < 0 || ly < 0 || lx >= lay.board.width || ly >= lay.board.height) return undefined;
  const cx = Math.min(2, Math.floor(lx / (lay.cw + 1)));
  const cy = Math.min(2, Math.floor(ly / (lay.ch + 1)));
  return cy * 3 + cx;
}

/** `cellAt` for a view size (the input side's entry point). */
export function cellAtView(cols: number, rows: number, x: number, y: number): number | undefined {
  return cellAt(tttLayout(cols, rows), x, y);
}
