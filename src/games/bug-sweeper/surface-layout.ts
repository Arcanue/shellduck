/**
 * Where everything goes in a view of any size: the board (at five tile sizes, or scrolling when even
 * the smallest does not fit) in the middle of the view, a small panel beside it on roomy views, a HUD
 * row over it on narrow ones, the message row right under it, the clickable buttons, and the menu.
 *
 * Pure in the view size and the board size, and independent of the glyph tier, so the step can
 * resolve a click (sent as view coordinates) to exactly the tile, button or menu row the renderer
 * drew there. Tiles are `2·s` columns by `s` rows (about square on 1:2 terminal cells).
 */

import type { Rect } from '../../engine/contracts/index.js';
import { DIFFICULTIES } from './difficulty.js';
import { TITLE_PX } from './title.js';

/** Side panel width, the gap before it included. */
export const PANEL_W = 25;
/** Rows of the panel. */
export const PANEL_ROWS = 9;
/** Gap between the board frame and the panel. */
const PANEL_GAP = 3;

export type ButtonId = 'new' | 'menu';

export interface SweepButton {
  readonly id: ButtonId;
  /** What it says. */
  readonly label: string;
  readonly rect: Rect;
}

export interface SweepLayout {
  readonly cols: number;
  readonly rows: number;
  /** Tile scale: tiles are `cw = 2·s` columns by `ch = s` rows. */
  readonly s: number;
  readonly cw: number;
  readonly ch: number;
  /** A border is drawn around the board (it holds the scroll arrows and the end banner). */
  readonly border: boolean;
  /** The board's outer rect, border included. */
  readonly frame: Rect;
  /** Where tiles are drawn: `visCols × visRows` tiles. */
  readonly area: Rect;
  readonly visCols: number;
  readonly visRows: number;
  /** The board does not fit whole: a camera picks the visible part. */
  readonly scroll: boolean;
  readonly panel: Rect | undefined;
  /** The HUD row (bugs left, time) when there is no panel. */
  readonly hud: number | undefined;
  /** The columns the HUD's facts are spread over (the board's). */
  readonly hudSpan: { readonly x: number; readonly width: number };
  /** The message row under the board. */
  readonly status: number | undefined;
  readonly buttons: readonly SweepButton[];
}

/** The layout for a `cols × rows` view showing a `bw × bh` board. */
export function sweepLayout(cols: number, rows: number, bw: number, bh: number): SweepLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const status = r >= 8 ? r - 1 : undefined;
  const below = status === undefined ? 0 : 1;
  const panelOk = r >= 14 && c >= 50;
  for (const panel of panelOk ? [true, false] : [false]) {
    const hud = !panel && r >= 10 ? 1 : 0;
    const availW = c - (panel ? PANEL_W : 0);
    const availH = r - below - hud;
    for (const s of [5, 4, 3, 2, 1]) {
      // The large tiles never cost the frame (it holds the end's banner).
      for (const border of s > 3 ? [true] : [true, false]) {
        const e = border ? 2 : 0;
        const w = bw * 2 * s + e;
        const h = bh * s + e;
        if (w <= availW && h <= availH) return place(c, r, bw, bh, s, border, panel, hud === 1, status, w, h, availW, availH, false);
      }
    }
  }
  // Scrolling at the smallest tiles.
  const hud = r >= 10 ? 1 : 0;
  const availH = r - below - hud;
  const border = c >= 12 && availH >= 5;
  const e = border ? 2 : 0;
  const visCols = Math.max(1, Math.min(bw, Math.floor((c - e) / 2)));
  const visRows = Math.max(1, Math.min(bh, availH - e));
  return place(c, r, bw, bh, 1, border, false, hud === 1, status, visCols * 2 + e, visRows + e, c, availH, visCols < bw || visRows < bh);
}

function place(
  cols: number,
  rows: number,
  bw: number,
  bh: number,
  s: number,
  border: boolean,
  panel: boolean,
  hud: boolean,
  status: number | undefined,
  w: number,
  h: number,
  availW: number,
  availH: number,
  scroll: boolean,
): SweepLayout {
  const e = border ? 1 : 0;
  const top = hud ? 1 : 0;
  // The board stands in the middle of the view; where the panel would not fit beside it, both do.
  const middle = Math.floor((cols - w) / 2);
  const x = Math.max(0, panel && middle + w + PANEL_W > cols ? Math.floor((availW - w) / 2) : middle);
  const y = top + Math.max(0, Math.floor((availH - h) / 2));
  const frame: Rect = { x, y, width: w, height: h };
  const area: Rect = { x: x + e, y: y + e, width: w - 2 * e, height: h - 2 * e };
  const visCols = Math.min(bw, Math.floor(area.width / (2 * s)));
  const visRows = Math.min(bh, Math.floor(area.height / s));
  const panelRect: Rect | undefined = panel ? { x: x + w + PANEL_GAP, y, width: PANEL_W - PANEL_GAP, height: Math.max(1, Math.min((status ?? rows) - y, PANEL_ROWS)) } : undefined;
  // On a narrow view the facts and the buttons share the row over the board.
  const hudY = y - 1;
  const sx = cols - SYSTEM_W - 1;
  const span = panelRect === undefined && cols >= 60 && sx < x + w + 2 ? { x: Math.min(x, 1), width: sx - 3 - Math.min(x, 1) } : { x, width: w };
  const buttons = panelRect !== undefined ? (panelRect.height < PANEL_ROWS ? [] : buttonRow(panelRect.x, panelRect.y + PANEL_BUTTON_ROW)) : hud && cols >= 60 ? buttonRow(sx, hudY) : [];
  return {
    cols,
    rows,
    s,
    cw: 2 * s,
    ch: s,
    border,
    frame,
    area,
    visCols,
    visRows,
    scroll,
    panel: panelRect,
    hud: hud ? hudY : undefined,
    hudSpan: span,
    // A blank row between the board and the message where there is one to spare.
    status: status === undefined ? undefined : Math.min(status, y + h + 1),
    buttons,
  };
}

/** Panel row of the buttons (over them: the level and clock, blank, the count in three rows, the score). */
export const PANEL_BUTTON_ROW = 8;

const BUTTONS: readonly (readonly [ButtonId, string])[] = Object.freeze([
  ['new', 'New'],
  ['menu', 'Boards'],
]);

/** Columns of the buttons, three apart. */
const SYSTEM_W = BUTTONS.reduce((n, [, l]) => n + l.length + 3, -3);

function buttonRow(x0: number, y: number): SweepButton[] {
  let x = x0;
  return BUTTONS.map(([id, label]) => {
    const rect = { x, y, width: label.length, height: 1 };
    x += label.length + 3;
    return { id, label, rect };
  });
}

/** Top-left tile of the camera, clamped so it never shows past the board's edges. */
export function clampCamera(lay: Pick<SweepLayout, 'visCols' | 'visRows'>, bw: number, bh: number, camX: number, camY: number): { x: number; y: number } {
  return {
    x: Math.max(0, Math.min(bw - lay.visCols, Math.floor(camX))),
    y: Math.max(0, Math.min(bh - lay.visRows, Math.floor(camY))),
  };
}

/** The camera after the cursor moved: unchanged while the cursor is inside it with `margin` tiles to spare. */
export function followCamera(lay: Pick<SweepLayout, 'visCols' | 'visRows'>, bw: number, bh: number, camX: number, camY: number, cx: number, cy: number): { x: number; y: number } {
  const mx = Math.min(2, Math.floor((lay.visCols - 1) / 2));
  const my = Math.min(2, Math.floor((lay.visRows - 1) / 2));
  let x = camX;
  let y = camY;
  if (cx < x + mx) x = cx - mx;
  if (cx > x + lay.visCols - 1 - mx) x = cx - lay.visCols + 1 + mx;
  if (cy < y + my) y = cy - my;
  if (cy > y + lay.visRows - 1 - my) y = cy - lay.visRows + 1 + my;
  return clampCamera(lay, bw, bh, x, y);
}

/** The rect of board tile (tx, ty) in view cells, or undefined when the camera does not show it. */
export function tileRect(lay: SweepLayout, cam: { x: number; y: number }, tx: number, ty: number): Rect | undefined {
  const vx = tx - cam.x;
  const vy = ty - cam.y;
  if (vx < 0 || vy < 0 || vx >= lay.visCols || vy >= lay.visRows) return undefined;
  return { x: lay.area.x + vx * lay.cw, y: lay.area.y + vy * lay.ch, width: lay.cw, height: lay.ch };
}

/** The board tile under view cell (x, y), as [tx, ty], or undefined. */
export function tileAt(lay: SweepLayout, cam: { x: number; y: number }, x: number, y: number): readonly [number, number] | undefined {
  const lx = x - lay.area.x;
  const ly = y - lay.area.y;
  if (lx < 0 || ly < 0) return undefined;
  const vx = Math.floor(lx / lay.cw);
  const vy = Math.floor(ly / lay.ch);
  if (vx >= lay.visCols || vy >= lay.visRows) return undefined;
  return [cam.x + vx, cam.y + vy];
}

/** The button under view cell (x, y). */
export function buttonAt(lay: SweepLayout, x: number, y: number): ButtonId | undefined {
  for (const b of lay.buttons) if (y === b.rect.y && x >= b.rect.x && x < b.rect.x + b.rect.width) return b.id;
  return undefined;
}

// ─── The difficulty menu ─────────────────────────────────────────────────────────────────────────

export interface MenuLayout {
  /** Top row of the title, or undefined when there is no room. */
  readonly title: number | undefined;
  /** Rows of the title: TITLE_H, 3 or 1 (title.ts). */
  readonly titleRows: number;
  /** One rect per board (three rows each when roomy). */
  readonly entries: readonly Rect[];
  /** Rows per entry (1 or 3). */
  readonly entryRows: number;
  /** The row that describes the highlighted board, or undefined. */
  readonly blurb: number | undefined;
  /** The row of keys to begin with, or undefined. */
  readonly keys: number | undefined;
}

/** Rows of the title in large pixel letters. */
export const TITLE_H = 5;

/** The menu of boards in a `cols × rows` view (the last row stays free). */
export function menuLayout(cols: number, rows: number): MenuLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const n = DIFFICULTIES.length;
  const usable = r >= 8 ? r - 1 : r;
  const entryRows = usable >= n * 3 + TITLE_H + 6 ? 3 : 1;
  const body = n * entryRows;
  // The title: large pixel letters, small ones, or a word.
  const titleRows = c >= 2 * TITLE_PX + 4 && usable >= body + TITLE_H + 5 ? TITLE_H : c >= TITLE_PX + 2 && usable >= body + 8 ? 3 : 1;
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
