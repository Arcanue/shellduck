/**
 * Where the pond and the HUD go in a view of any size, from the 30×13 minimum to 200×60 and beyond.
 *
 * The pond is the 13×11 cells inside the bank; the bank itself is drawn as a thin edge, so the cells
 * can be as large as the view allows. Two families:
 * - **Pixels** (colour, G1 and up, half blocks): a pond cell is `s` half-block pixels square, `s`
 *   from 3 up. An 80×24 terminal gets 4, 120×40 gets 6, 200×60 gets 10.
 * - **Glyph cells** (ASCII terminals, no colour, or views too small for 3-pixel cells): a pond cell is
 *   `cw × ch` text cells with a mark in it, inside a one-cell frame.
 *
 * The HUD goes beside the pond when there is room for a panel, else in a row above and below it.
 * Where the panel is wide enough it also holds the cards (setup, pause, the end), so the pond stays in
 * full view beside them (`cardPanel`).
 * A smaller cell with room for the HUD is preferred to a larger one without; only when no cell size
 * leaves room does the HUD shrink: to one row above the pixel pond, or (glyph cells at the minimum
 * size) into the frame's own edges.
 */

import type { Rect } from '../../engine/contracts/index.js';
import { GRID_H, GRID_W } from './rules.js';

/** Pond cells across and down, without the bank. */
export const POND_W = GRID_W - 2;
export const POND_H = GRID_H - 2;

/** The largest cell tried, in pixels. */
export const MAX_SCALE = 16;
/** The smallest cell the pixel art exists for. */
export const MIN_SCALE = 3;
/** Side panel width: at least and at most. */
export const PANEL_MIN = 14;
export const PANEL_MAX = 44;
/** A panel this wide in a view this tall holds a card of rows beside the pond, which then stays in full view. */
export const CARD_PANEL_W = 30;
export const CARD_PANEL_ROWS = 28;

export interface SplashLayout {
  readonly cols: number;
  readonly rows: number;
  /** Half-block pixels (true) or glyph cells (false). */
  readonly pixels: boolean;
  /** Pixels: the size of a pond cell, and the bank's thickness, in pixels. */
  readonly s: number;
  readonly bank: number;
  /** Glyph cells: columns and rows per pond cell, and 1 when there is a frame around the pond. */
  readonly cw: number;
  readonly ch: number;
  readonly frame: number;
  /** Everything the pond covers (bank or frame included), in view cells. */
  readonly pond: Rect;
  /** The side panel, or undefined. */
  readonly panel: Rect | undefined;
  /** The HUD rows above and below the pond (-1: none). With glyph cells they may be the frame's own edges. */
  readonly top: number;
  readonly bottom: number;
  /** The HUD rows are the frame's edges. */
  readonly inFrame: boolean;
}

function place(cols: number, rows: number, w: number, h: number, hud: 'panel' | 'rows' | 'top' | 'none', part: Omit<SplashLayout, 'cols' | 'rows' | 'pond' | 'panel' | 'top' | 'bottom' | 'inFrame'>): SplashLayout {
  if (hud === 'panel') {
    const pw = Math.min(PANEL_MAX, cols - w - 1);
    const x = Math.max(0, Math.floor((cols - w - 1 - pw) / 2));
    const y = Math.max(0, Math.floor((rows - h) / 2));
    return { cols, rows, ...part, pond: { x, y, width: w, height: h }, panel: { x: x + w + 1, y: 0, width: pw, height: rows }, top: -1, bottom: -1, inFrame: false };
  }
  const above = hud === 'rows' || hud === 'top' ? 1 : 0;
  const below = hud === 'rows' ? 1 : 0;
  const x = Math.max(0, Math.floor((cols - w) / 2));
  const y = Math.max(0, Math.floor((rows - h - above - below) / 2)) + above;
  return { cols, rows, ...part, pond: { x, y, width: w, height: h }, panel: undefined, top: above === 1 ? y - 1 : -1, bottom: below === 1 ? y + h : -1, inFrame: false };
}

/**
 * The panel that holds a card beside the pond, where the view has room for one: the same for a pond
 * of pixels and a pond of glyph cells, because a click knows the size of the view and nothing else.
 */
export function cardPanel(cols: number, rows: number): Rect | undefined {
  if (rows < CARD_PANEL_ROWS) return undefined;
  const a = fit(cols, rows, true, true);
  const b = fit(cols, rows, false, true);
  if (a.panel === undefined || b.panel === undefined) return undefined;
  const most = Math.max(a.pond.width, b.pond.width);
  const width = Math.min(PANEL_MAX, cols - 1 - most);
  if (width < CARD_PANEL_W) return undefined;
  const x = Math.floor((cols - 1 - most - width) / 2);
  return { x: x + most + 1, y: 0, width, height: rows };
}

/**
 * The layout for a `cols × rows` view. `pixels`: the surface can draw half-block pixels in colour.
 * `hud`: leave room for the HUD (a picker preview asks for none).
 */
export function splashLayout(cols: number, rows: number, pixels: boolean, hud = true): SplashLayout {
  const lay = fit(cols, rows, pixels, hud);
  const panel = hud ? cardPanel(lay.cols, lay.rows) : undefined;
  if (panel === undefined) return lay;
  // The pond stands in the middle of what the shared panel leaves.
  const x = panel.x - 1 - lay.pond.width;
  const margin = lay.cols - panel.x - panel.width;
  return { ...lay, panel, pond: { ...lay.pond, x: margin + Math.floor((x - margin) / 2) } };
}

/** The largest pond of one family that fits, and its HUD. */
function fit(cols: number, rows: number, pixels: boolean, hud: boolean): SplashLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  let bare: SplashLayout | undefined;
  if (pixels) {
    let oneRow: SplashLayout | undefined;
    for (let s = MAX_SCALE; s >= MIN_SCALE; s--) {
      for (const bank of s >= 6 ? [2, 1, 0] : [1, 0]) {
        const w = POND_W * s + 2 * bank;
        const h = Math.ceil((POND_H * s + 2 * bank) / 2);
        if (w > c || h > r) continue;
        const part = { pixels: true, s, bank, cw: s, ch: 0, frame: 0 };
        if (!hud) return place(c, r, w, h, 'none', part);
        if (w + 1 + PANEL_MIN <= c) return place(c, r, w, h, 'panel', part);
        if (h + 2 <= r) return place(c, r, w, h, 'rows', part);
        if (h + 1 <= r) oneRow ??= place(c, r, w, h, 'top', part);
        bare ??= place(c, r, w, h, 'none', part);
      }
    }
    // No cell size leaves room for the whole HUD: one row of it (the clock and the scores) is kept
    // where it fits. Where not even that fits, glyph cells (which can carry the HUD in their frame)
    // come before a picture with no clock.
    if (oneRow !== undefined) return oneRow;
  }
  // Marks need no more room than this: in a wide view the panel gets the rest, so that it is as wide
  // beside a pond of marks as beside the picture (`cardPanel`).
  const panelMin = c >= 150 ? 40 : PANEL_MIN;
  let inFrame: SplashLayout | undefined;
  for (let ch = 4; ch >= 1; ch--) {
    for (let cw = Math.min(9, 2 * ch + 1); cw >= 2; cw--) {
      // Cells stay about square: a text cell is twice as tall as it is wide.
      if (ch > 1 && cw < 2 * ch - 1) break;
      const w = POND_W * cw + 2;
      const h = POND_H * ch + 2;
      if (w > c || h > r) continue;
      const part = { pixels: false, s: 0, bank: 0, cw, ch, frame: 1 };
      if (!hud) return place(c, r, w, h, 'none', part);
      if (w + 1 + panelMin <= c) return place(c, r, w, h, 'panel', part);
      if (h + 2 <= r) return place(c, r, w, h, 'rows', part);
      if (inFrame === undefined) {
        const lay = place(c, r, w, h, 'none', part);
        inFrame = { ...lay, top: lay.pond.y, bottom: lay.pond.y + h - 1, inFrame: true };
      }
    }
  }
  // No room beside or around at any cell size: the HUD goes into the frame's top and bottom edges.
  if (inFrame !== undefined) return inFrame;
  // Smaller than the minimum, and the picture fits: the picture.
  if (bare !== undefined) return bare;
  // Smaller than the minimum (a tiny preview): two columns a cell, no frame, whatever fits is shown.
  const part = { pixels: false, s: 0, bank: 0, cw: c >= POND_W * 2 ? 2 : 1, ch: 1, frame: 0 };
  return place(c, r, Math.min(c, POND_W * part.cw), Math.min(r, POND_H), 'none', part);
}
