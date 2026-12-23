/**
 * Where the pond and its side panel go in a view of any size. Every rect is a pure function of the
 * view, so `input()` maps a click with the same numbers `render()` drew with.
 *
 * - **Half blocks** (G1 and up): a pond cell is `s` columns by `s` half-rows, about square on a 1:2
 *   terminal cell. `s` is 6 down to 2 or, in the smallest views, 1. At the even scales a cell is whole
 *   text rows and the glyph layout below matches it cell for cell.
 * - **Glyph cells** (ASCII terminals, monochrome): a pond cell is `2k` columns by `k` rows (k = 3, 2,
 *   1), the same rects as half-block scale `2k`. Below that, one column by one row per cell, and a
 *   window of rows that follows the falling piece when even that is too tall (`crop`).
 * - **The bank** (the frame) goes round the pond where there is room. A view one or two rows too low
 *   for it keeps the larger pond and loses the bank's top edge, then its bottom one.
 * - **The side panel** sits right of the pond when it fits, level with its top: the next piece, the two
 *   after it, the pocket (a click uses it) and the score. Sections that do not fit are left out from
 *   the bottom up; without a panel the score goes in the frame. The pond keeps the middle of the view
 *   when the panel fits beside it.
 */

import type { Rect } from '../../engine/contracts/index.js';
import { POND_H, POND_W } from './rules.js';

/** Scales tried, largest first: half blocks take them all, glyph cells the even ones. */
export const HALF_SCALES: readonly number[] = Object.freeze([6, 5, 4, 3, 2]);
/** Panel widths: normal and wide (from scale 4 up). */
export const PANEL_W = 14;
export const PANEL_W_WIDE = 18;

/** The side panel's sections (absent when they do not fit). */
export interface PanelLayout {
  readonly rect: Rect;
  /** "Next" label row and the next piece's box. */
  readonly next?: Rect;
  /** The two pieces after the next one, small (two rows). */
  readonly later?: Rect;
  /** The pocket's box (label row plus piece); a click uses the pocket. */
  readonly pocket?: Rect;
  /** Score, lines, depth and best, one per row. */
  readonly stats?: Rect;
}

/** One view's layout. */
export interface PondLayout {
  readonly cols: number;
  readonly rows: number;
  /** Half-block pixels (true) or whole glyph cells (false). */
  readonly halfBlocks: boolean;
  /** Columns per pond cell. */
  readonly cw: number;
  /** Half-rows per pond cell (2 per text row; 1 only at half-block scale 1). */
  readonly chHalf: number;
  /** The pond's interior, in view cells. */
  readonly pond: Rect;
  /** The frame around it, or undefined when there is no room. */
  readonly frame: Rect | undefined;
  /** Pond rows shown (all of them unless cropped). */
  readonly visH: number;
  /** The pond shows a window of rows that follows the piece. */
  readonly crop: boolean;
  readonly panel: PanelLayout | undefined;
}

function panelFor(x: number, y: number, w: number, h: number, wide: boolean): PanelLayout | undefined {
  if (w < 10 || h < 4) return undefined;
  let row = y;
  const end = y + h;
  const take = (n: number): Rect | undefined => {
    if (row + n > end) return undefined;
    const r = { x, y: row, width: w, height: n };
    row += n;
    return r;
  };
  // Label row plus two rows of piece (four rows when the panel is wide).
  const pieceRows = wide ? 4 : 2;
  // Blank rows between sections only when every section fits with them.
  const gaps = h >= 2 * (1 + pieceRows) + 2 + 4 + 3 ? 1 : 0;
  const next = take(1 + pieceRows);
  if (next !== undefined) row += gaps;
  const later = next !== undefined ? take(2) : undefined;
  if (later !== undefined) row += gaps;
  const pocket = later !== undefined ? take(1 + pieceRows) : undefined;
  if (pocket !== undefined) row += gaps;
  const stats = pocket !== undefined ? take(4) : undefined;
  return {
    rect: { x, y, width: w, height: h },
    ...(next !== undefined ? { next } : {}),
    ...(later !== undefined ? { later } : {}),
    ...(pocket !== undefined ? { pocket } : {}),
    ...(stats !== undefined ? { stats } : {}),
  };
}

function place(cols: number, rows: number, halfBlocks: boolean, cw: number, chHalf: number, visH: number, crop: boolean, withPanel: boolean, wide: boolean): PondLayout {
  const w = POND_W * cw;
  const h = Math.ceil((visH * chHalf) / 2);
  // The bank, whole or (large ponds in low views) without the edges that have no row.
  const border = cols >= w + 2 && (rows >= h + 2 || (cw >= 2 && !crop));
  const b = border ? 1 : 0;
  const pw = withPanel ? (wide ? PANEL_W_WIDE : PANEL_W) : 0;
  const middle = Math.floor((cols - w - 2 * b) / 2);
  const gap = wide ? 3 : middle === pw + 1 ? 1 : 2;
  const total = w + 2 * b + (pw > 0 ? pw + gap : 0);
  const x0 = pw > 0 && middle < pw + gap ? Math.max(0, Math.floor((cols - total) / 2)) : Math.max(0, middle);
  // Over a view too low for the whole bank, the top edge goes first.
  const y0 = rows >= h + 2 * b ? Math.floor((rows - h - 2 * b) / 2) : border ? -1 : 0;
  const pond = { x: x0 + b, y: y0 + b, width: w, height: h };
  const frame = border ? { x: x0, y: y0, width: w + 2, height: h + 2 } : undefined;
  // The panel may run taller than a small pond so its score still fits.
  const ph = Math.min(rows, Math.max(h, PANEL_ROWS));
  const py = Math.max(0, Math.min(pond.y, rows - ph));
  const panel = pw > 0 ? panelFor(x0 + w + 2 * b + gap, py, pw, ph, wide) : undefined;
  return { cols, rows, halfBlocks, cw, chHalf, pond, frame, visH, crop, panel };
}
/** Rows of a narrow panel with everything in it. */
const PANEL_ROWS = 15;

/** The layout for a `cols × rows` view. `halfBlocks`: the surface can draw half-block pixels. */
export function pondLayout(cols: number, rows: number, halfBlocks: boolean): PondLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  for (const s of HALF_SCALES) {
    if (!halfBlocks && s % 2 !== 0) continue;
    const w = POND_W * s + 2;
    const h = (POND_H * s) / 2;
    if (h > r) continue;
    const wide = s >= 4;
    if (wide && w + 3 + PANEL_W_WIDE <= c) return place(c, r, halfBlocks, s, s, POND_H, false, true, true);
    if (w + 2 + PANEL_W <= c) return place(c, r, halfBlocks, s, s, POND_H, false, true, false);
    if (w <= c) return place(c, r, halfBlocks, s, s, POND_H, false, false, false);
  }
  if (halfBlocks) {
    const panel = POND_W + 2 + 2 + PANEL_W <= c;
    if (POND_H / 2 <= r) return place(c, r, true, 1, 1, POND_H, false, panel && POND_H / 2 + 2 <= r, false);
    return place(c, r, true, 1, 1, Math.max(1, Math.min(POND_H, r * 2)), true, false, false);
  }
  const panel = POND_W + 2 + 2 + PANEL_W <= c;
  if (POND_H <= r) return place(c, r, false, 1, 2, POND_H, false, panel && POND_H + 2 <= r, false);
  const visH = Math.max(1, Math.min(POND_H, r >= 6 ? r - 2 : r));
  return place(c, r, false, 1, 2, visH, true, panel && r >= 6, false);
}

/** The first pond row of a `visH`-row window around `focusY`, clamped to the pond. */
export function windowTop(visH: number, focusY: number): number {
  return Math.max(0, Math.min(POND_H - visH, Math.floor(focusY - visH / 2)));
}

/** The pond row a cropped window follows: just below the falling piece's top, else mid-pond. */
export function cameraFocus(piece: { readonly y: number } | null): number {
  return piece !== null ? piece.y + 1 : 9;
}

/** The first pond row shown: 0 unless cropped, then a window around `focusY`, clamped to the pond. */
export function cameraRow(layout: PondLayout, focusY: number): number {
  if (!layout.crop) return 0;
  return windowTop(layout.visH, focusY);
}

/**
 * Whether the last frame drew half blocks (true) or glyph cells (false). `input()` gets only the
 * view size, not the terminal's glyph tier, and the two layouts differ in small views (a glyph pond
 * needs a text row per pond row), so the renderer notes its mode here and clicks map with the same
 * layout that was drawn. The tier is a property of the terminal, so one value serves every view.
 * Presentation only: clicks become resolved `aim` inputs before they reach the simulation, so
 * replays and saves never depend on it.
 */
let drawnHalfBlocks = true;

/** Called by the renderer with the mode it drew in. */
export function noteDrawMode(halfBlocks: boolean): void {
  drawnHalfBlocks = halfBlocks;
}

/** The mode the last frame was drawn in (half blocks until the first frame). */
export function drawnMode(): boolean {
  return drawnHalfBlocks;
}

/** The pond cell under view cell (x, y), or undefined (outside the pond). Rows above it are -1. */
export function pondAt(layout: PondLayout, x: number, y: number, camRow = 0): { readonly x: number; readonly y: number } | undefined {
  const p = layout.pond;
  const lx = x - p.x;
  const ly = y - p.y;
  if (lx < 0 || lx >= p.width || ly >= p.height) return undefined;
  // A click on the frame's top edge (or above the pond) aims the column with no row.
  if (ly < 0) return ly >= -1 ? { x: Math.floor(lx / layout.cw), y: -1 } : undefined;
  const cx = Math.floor(lx / layout.cw);
  // At one half-row per cell a text row holds two pond rows: its lower one decides.
  const cy = Math.floor((ly * 2 + (layout.chHalf === 1 ? 1 : 0)) / layout.chHalf) + camRow;
  if (cx >= POND_W || cy >= POND_H) return undefined;
  return { x: cx, y: cy };
}

/** The view rect of pond cell (x, y) in text cells (its top-left and size), given the camera row. */
export function cellRect(layout: PondLayout, x: number, y: number, camRow = 0): Rect {
  const p = layout.pond;
  const half = (y - camRow) * layout.chHalf;
  // Where a cell starts mid-row (odd scales) its first whole row counts.
  return { x: p.x + x * layout.cw, y: p.y + (layout.chHalf === 1 ? half >> 1 : Math.ceil(half / 2)), width: layout.cw, height: Math.max(1, layout.chHalf >> 1) };
}

/** True when (x, y) lies in `r`. */
export function inRect(r: Rect | undefined, x: number, y: number): boolean {
  return r !== undefined && x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
}
