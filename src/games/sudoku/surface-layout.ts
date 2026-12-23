/**
 * Where everything goes in a view of any size: the grid (five cell sizes, the largest that fits) in
 * the middle of the view, a small panel beside it (the clock, the mistakes, a number pad like a
 * phone's and the tools), or on narrow views a HUD row above the grid and a pad row under it. Messages
 * go on the row right under the grid, where the player is looking. And the difficulty menu.
 *
 * Pure in the view size and independent of the glyph tier and colour depth, so the step can resolve a
 * click (sent as view coordinates) to exactly the cell, pad key, button or menu row the renderer drew
 * there.
 */

import type { Rect } from '../../engine/contracts/index.js';
import { DIFFICULTIES } from './logic.js';
import { TITLE_PX } from './title.js';

/** Side panel width, the gap before it included. */
export const PANEL_W = 26;
/** Gap between the grid and the panel. */
export const PANEL_GAP = 3;
/** Rows the panel needs. */
export const PANEL_MIN_ROWS = 17;

/** Rows of the panel's parts, from its top: two-row keys, or three-row ones where the panel is tall. */
export interface PanelRows {
  readonly title: number;
  readonly mistakes: number;
  readonly pad: number;
  /** Rows of a pad key; keys stand one row apart. */
  readonly keyRows: number;
  readonly tools: number;
  readonly toolRows: number;
  readonly system: number;
}

const PANEL_SMALL: PanelRows = Object.freeze({ title: 0, mistakes: 1, pad: 3, keyRows: 2, tools: 12, toolRows: 1, system: 16 });
const PANEL_TALL: PanelRows = Object.freeze({ title: 0, mistakes: 1, pad: 3, keyRows: 3, tools: 15, toolRows: 3, system: 23 });
/** Rows from which the panel has the tall keys. */
const PANEL_TALL_ROWS = 24;

export type ButtonId = 'notes' | 'erase' | 'hint' | 'undo' | 'errors' | 'new' | 'menu';

export interface SudokuButton {
  readonly id: ButtonId;
  /** What it says. The renderer adds the hints left, or a state word. */
  readonly label: string;
  readonly rect: Rect;
}

/** A digit key of the number pad. */
export interface PadKey {
  readonly digit: number;
  readonly rect: Rect;
}

/** One cell size the grid can be drawn at. */
interface Scale {
  /** Columns and rows per cell. */
  readonly cw: number;
  readonly ch: number;
  /** A thin line between cells inside a box (the 1-row layout, where digits would run together). */
  readonly thin: boolean;
}

const SCALES: readonly Scale[] = Object.freeze([
  { cw: 11, ch: 5, thin: false },
  { cw: 9, ch: 4, thin: false },
  { cw: 7, ch: 3, thin: false },
  { cw: 5, ch: 2, thin: false },
  { cw: 3, ch: 1, thin: true },
]);

export interface SudokuLayout {
  readonly cols: number;
  readonly rows: number;
  readonly cw: number;
  readonly ch: number;
  readonly thin: boolean;
  /** The grid's outer rect, its lines included. */
  readonly frame: Rect;
  /** Left column of each grid column, top row of each grid row (view cells). */
  readonly cellX: readonly number[];
  readonly cellY: readonly number[];
  readonly panel: Rect | undefined;
  /** Where the panel's parts are (with a panel). */
  readonly panelRows: PanelRows;
  /** The HUD row when there is no panel. */
  readonly hud: number | undefined;
  /** The columns the HUD's facts are spread over (the grid's). */
  readonly hudSpan: { readonly x: number; readonly width: number };
  /** The pad row under the grid when there is no panel. */
  readonly padRow: number | undefined;
  /** The message row under the grid (and the pad row). */
  readonly status: number | undefined;
  readonly pad: readonly PadKey[];
  readonly buttons: readonly SudokuButton[];
}

function gridSize(s: Scale): { w: number; h: number } {
  return { w: 9 * s.cw + 4 + (s.thin ? 6 : 0), h: 9 * s.ch + 4 };
}

/** The layout for a `cols × rows` view. */
export function sudokuLayout(cols: number, rows: number): SudokuLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const status = r >= 8 ? r - 1 : undefined;
  const below = status === undefined ? 0 : 1;
  const avail = r - below;
  // A panel beside the grid, at the largest size that fits.
  if (avail >= PANEL_MIN_ROWS) {
    for (const s of SCALES) {
      const g = gridSize(s);
      if (g.w + PANEL_W <= c && g.h <= avail) return withPanel(c, r, s, status, avail);
    }
  }
  // HUD row above, pad row below.
  for (const s of SCALES) {
    const g = gridSize(s);
    if (g.w <= c && g.h + 2 <= avail) return withoutPanel(c, r, s, status, avail, true, true);
  }
  // Too small for the rows: drop the HUD, then the pad (keys still work; the host shows its
  // "make it bigger" card below meta.minCols × minRows anyway).
  const s = SCALES[SCALES.length - 1]!;
  const g = gridSize(s);
  if (g.h + 1 <= avail) return withoutPanel(c, r, s, status, avail, false, true);
  return withoutPanel(c, r, s, status, avail, false, false);
}

function positions(x0: number, y0: number, s: Scale): { xs: number[]; ys: number[] } {
  const xs: number[] = [];
  const ys: number[] = [];
  let x = x0;
  let y = y0;
  for (let k = 0; k < 9; k++) {
    if (k % 3 === 0) x++;
    else if (s.thin) x++;
    xs.push(x);
    x += s.cw;
    if (k % 3 === 0) y++;
    ys.push(y);
    y += s.ch;
  }
  return { xs, ys };
}

/** The message row: a blank row under `bottom` when there is one to spare, else right under it. */
const messageRow = (status: number | undefined, bottom: number): number | undefined => (status === undefined ? undefined : Math.min(status, bottom + 1));

function withPanel(cols: number, rows: number, s: Scale, status: number | undefined, avail: number): SudokuLayout {
  const g = gridSize(s);
  const tall = Math.max(g.h, PANEL_MIN_ROWS) >= PANEL_TALL_ROWS;
  const pr = tall ? PANEL_TALL : PANEL_SMALL;
  const ph = Math.min(avail, Math.max(g.h, PANEL_MIN_ROWS));
  const top = Math.max(0, Math.floor((avail - ph) / 2));
  // The grid stands in the middle of the view; where the panel would not fit beside it, both do.
  const middle = Math.floor((cols - g.w) / 2);
  const x = middle + g.w + PANEL_W <= cols ? middle : Math.max(0, Math.floor((cols - g.w - PANEL_W) / 2));
  const frame: Rect = { x, y: top + Math.floor((ph - g.h) / 2), width: g.w, height: g.h };
  const panel: Rect = { x: x + g.w + PANEL_GAP, y: top, width: PANEL_W - PANEL_GAP, height: ph };
  const { xs, ys } = positions(frame.x, frame.y, s);
  const pad: PadKey[] = [];
  for (let d = 1; d <= 9; d++) {
    const k = d - 1;
    pad.push({ digit: d, rect: { x: panel.x + (k % 3) * 8, y: panel.y + pr.pad + Math.floor(k / 3) * (pr.keyRows + 1), width: 7, height: pr.keyRows } });
  }
  const buttons: SudokuButton[] = TOOLS.map(([id, label], k) => ({
    id,
    label,
    rect: { x: panel.x + (k % 2) * 12, y: panel.y + pr.tools + Math.floor(k / 2) * (pr.toolRows + 1), width: 11, height: pr.toolRows },
  }));
  buttons.push({ id: 'errors', label: 'Mistakes', rect: { x: panel.x, y: panel.y + pr.mistakes, width: panel.width, height: 1 } });
  buttons.push(...systemRow(panel.x, panel.y + pr.system));
  return { cols, rows, cw: s.cw, ch: s.ch, thin: s.thin, frame, cellX: xs, cellY: ys, panel, panelRows: pr, hud: undefined, hudSpan: { x: frame.x, width: g.w }, padRow: undefined, status: messageRow(status, frame.y + g.h), pad, buttons };
}

const TOOLS: readonly (readonly [ButtonId, string])[] = Object.freeze([
  ['notes', 'Notes'],
  ['erase', 'Erase'],
  ['hint', 'Hint'],
  ['undo', 'Undo'],
]);

const SYSTEM: readonly (readonly [ButtonId, string])[] = Object.freeze([
  ['new', 'New'],
  ['menu', 'Levels'],
]);

/** Columns of the system words, three apart. */
const SYSTEM_W = SYSTEM.reduce((n, [, l]) => n + l.length + 3, -3);

function systemRow(x0: number, y: number): SudokuButton[] {
  let x = x0;
  return SYSTEM.map(([id, label]) => {
    const rect = { x, y, width: label.length, height: 1 };
    x += label.length + 3;
    return { id, label, rect };
  });
}

/** Columns of the clickable mistakes counter in the HUD. */
export const HUD_ERRORS_W = 10;

function withoutPanel(cols: number, rows: number, s: Scale, status: number | undefined, avail: number, hud: boolean, padRow: boolean): SudokuLayout {
  const g = gridSize(s);
  const used = g.h + (hud ? 1 : 0) + (padRow ? 1 : 0);
  const top = (hud ? 1 : 0) + Math.max(0, Math.floor((avail - used) / 2));
  const frame: Rect = { x: Math.max(0, Math.floor((cols - g.w) / 2)), y: top, width: g.w, height: g.h };
  const { xs, ys } = positions(frame.x, frame.y, s);
  const pad: PadKey[] = [];
  const buttons: SudokuButton[] = [];
  let span = { x: frame.x, width: g.w };
  const py = frame.y + g.h;
  if (padRow && py < (status ?? rows)) {
    // Digits, then the tools: gapped when there is room, packed otherwise, tools dropped last.
    const gapped = cols >= 52;
    const step = gapped ? 4 : 3;
    const digitsW = gapped ? 35 : 27;
    const toolsW = gapped ? 15 : 12;
    const withTools = cols >= digitsW + 1 + toolsW;
    const total = digitsW + (withTools ? (gapped ? 2 : 1) + toolsW : 0);
    let x = Math.max(0, Math.floor((cols - total) / 2));
    for (let d = 1; d <= 9; d++) {
      pad.push({ digit: d, rect: { x, y: py, width: 3, height: 1 } });
      x += step;
    }
    if (withTools) {
      x += gapped ? 1 : 0;
      for (const id of ['notes', 'erase', 'hint', 'undo'] as const) {
        buttons.push({ id, label: id, rect: { x, y: py, width: 3, height: 1 } });
        x += step;
      }
    }
  }
  if (hud) {
    // The system words stand at the right; where they would reach over the grid, the HUD moves left.
    const sx = cols - SYSTEM_W - 1;
    if (cols >= 60) {
      if (sx < frame.x + g.w + 2) span = { x: 1, width: sx - 4 };
      buttons.push(...systemRow(sx, frame.y - 1));
    }
    buttons.push({ id: 'errors', label: 'Mistakes', rect: { x: span.x + Math.floor((span.width - HUD_ERRORS_W) / 2), y: frame.y - 1, width: HUD_ERRORS_W, height: 1 } });
  }
  return {
    cols,
    rows,
    cw: s.cw,
    ch: s.ch,
    thin: s.thin,
    frame,
    cellX: xs,
    cellY: ys,
    panel: undefined,
    panelRows: PANEL_SMALL,
    hud: hud ? frame.y - 1 : undefined,
    hudSpan: span,
    padRow: pad.length > 0 ? py : undefined,
    status: messageRow(status, pad.length > 0 ? py + 1 : py),
    pad,
    buttons,
  };
}

/** The rect of cell `i` (0..80) in view cells. */
export function cellRect(lay: SudokuLayout, i: number): Rect {
  return { x: lay.cellX[i % 9]!, y: lay.cellY[Math.floor(i / 9)]!, width: lay.cw, height: lay.ch };
}

/** The cell under view cell (x, y), or undefined (lines between boxes belong to no cell). */
export function cellAt(lay: SudokuLayout, x: number, y: number): number | undefined {
  let c = -1;
  let r = -1;
  for (let k = 0; k < 9; k++) {
    if (x >= lay.cellX[k]! && x < lay.cellX[k]! + lay.cw) c = k;
    if (y >= lay.cellY[k]! && y < lay.cellY[k]! + lay.ch) r = k;
  }
  return c >= 0 && r >= 0 ? r * 9 + c : undefined;
}

/** The pad digit under view cell (x, y). */
export function padAt(lay: SudokuLayout, x: number, y: number): number | undefined {
  for (const k of lay.pad) if (y >= k.rect.y && y < k.rect.y + k.rect.height && x >= k.rect.x && x < k.rect.x + k.rect.width) return k.digit;
  return undefined;
}

/** The button under view cell (x, y). */
export function buttonAt(lay: SudokuLayout, x: number, y: number): ButtonId | undefined {
  for (const b of lay.buttons) if (y >= b.rect.y && y < b.rect.y + b.rect.height && x >= b.rect.x && x < b.rect.x + b.rect.width) return b.id;
  return undefined;
}

// ─── The difficulty menu ─────────────────────────────────────────────────────────────────────────

export interface MenuLayout {
  /** Top row of the title, or undefined when there is no room. */
  readonly title: number | undefined;
  /** Rows of the title: TITLE_H, 3 or 1 (title.ts). */
  readonly titleRows: number;
  /** One rect per difficulty (three rows each when roomy). */
  readonly entries: readonly Rect[];
  /** Rows per entry (1 or 3). */
  readonly entryRows: number;
  /** The row that describes the highlighted difficulty, or undefined. */
  readonly blurb: number | undefined;
  /** The row of keys to begin with, or undefined. */
  readonly keys: number | undefined;
}

/** Rows of the title in large pixel letters. */
export const TITLE_H = 5;

/** The difficulty menu in a `cols × rows` view (the last row stays free). */
export function menuLayout(cols: number, rows: number): MenuLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const n = DIFFICULTIES.length;
  const usable = r >= 8 ? r - 1 : r;
  const entryRows = usable >= n * 3 + TITLE_H + 6 ? 3 : 1;
  const body = n * entryRows;
  // The title: large pixel letters, small ones, or a word.
  const titleRows = c >= 2 * TITLE_PX + 4 && usable >= body + TITLE_H + 5 ? TITLE_H : c >= TITLE_PX + 4 && usable >= body + 8 ? 3 : 1;
  const head = titleRows > 1 ? titleRows + 2 : usable >= body + 4 ? 2 : 0;
  const foot = usable >= body + head + 4 ? 4 : usable >= body + head + 2 ? 2 : 0;
  const top = Math.max(0, Math.floor((usable - body - head - foot) / 2));
  const width = Math.max(1, Math.min(c - 2, entryRows === 3 ? 40 : 32));
  const x = Math.max(0, Math.floor((c - width) / 2));
  const entries: Rect[] = [];
  for (let i = 0; i < n; i++) entries.push({ x, y: top + head + i * entryRows, width, height: entryRows });
  return { title: head > 0 ? top : undefined, titleRows, entries, entryRows, blurb: foot > 0 ? top + head + body + 1 : undefined, keys: foot > 2 ? top + head + body + 3 : undefined };
}

/** The menu entry under view cell (x, y). */
export function menuEntryAt(m: MenuLayout, x: number, y: number): number | undefined {
  const i = m.entries.findIndex((e) => x >= e.x && x < e.x + e.width && y >= e.y && y < e.y + e.height);
  return i >= 0 ? i : undefined;
}
