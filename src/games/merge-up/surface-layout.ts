/**
 * Where everything goes in a view of any size: the pond (the 4×4 board with its rim), the score
 * beside or above it, the two buttons, the line of words under it, and the card that covers the
 * board at the goal and at the end.
 *
 * Tiles are `cw` columns by `ch` rows with `cw = 2·ch + 2` (about square on a 1:2 terminal cell),
 * separated by `gx` columns and `gy` rows of pond. Wide views put a small panel (score, best,
 * buttons) right of the board, level with its top; the board keeps the middle of the view when the
 * panel fits beside it. Narrow ones put the score above the board and the buttons under it.
 *
 * Pure in the view size, so a click maps back to what was drawn there without knowing the glyph
 * tier or the state (`pointAt`).
 */

import type { Rect } from '../../engine/contracts/index.js';
import { SIZE, type Dir } from './logic.js';

/** Panel width, and the columns between it and the board. */
export const PANEL_W = 20;
export const PANEL_GAP = 3;
/** Largest tile height in rows. */
export const MAX_CH = 12;

/** A clickable button outside the board. */
export type ButtonId = 'undo' | 'new';

export interface ButtonSpot {
  readonly id: ButtonId;
  readonly rect: Rect;
}

/** Panel rows (absolute view rows). The score has three, for its pixel digits. */
export interface PanelRows {
  readonly label: number;
  readonly score: number;
  readonly best: number;
}

/** The card over the board: its rect, text rows and the two button halves of its last row. */
export interface CardSpot {
  readonly rect: Rect;
  readonly framed: boolean;
  readonly title: number;
  /** Row of the card's line of text (left out on tiny boards). */
  readonly line: number | undefined;
  readonly buttons: number;
  readonly go: Rect;
  readonly new: Rect;
}

export interface MergeLayout {
  readonly cols: number;
  readonly rows: number;
  /** Tile size and the pond between tiles. */
  readonly cw: number;
  readonly ch: number;
  readonly gx: number;
  readonly gy: number;
  /** The pond: the 4×4 tiles plus the rim around them. */
  readonly board: Rect;
  /** Narrow views: the score line above the board and the button row under it. */
  readonly header: number | undefined;
  readonly footer: number | undefined;
  /** The line of words under the board; undefined when no row is left for it (they join the footer). */
  readonly status: number | undefined;
  /** Wide views: the panel right of the board. */
  readonly panel: Rect | undefined;
  readonly panelRows: PanelRows | undefined;
  readonly buttons: readonly ButtonSpot[];
  readonly card: CardSpot;
}

const gapX = (ch: number): number => (ch >= 3 ? 2 : 1);
const boardW = (ch: number): number => SIZE * (2 * ch + 2) + (SIZE + 1) * gapX(ch);
const boardH = (ch: number): number => SIZE * ch + SIZE + 1;

/** The largest tile height whose board fits `w × h`, or 0. */
function fit(w: number, h: number): number {
  for (let ch = MAX_CH; ch >= 1; ch--) if (boardW(ch) <= w && boardH(ch) <= h) return ch;
  return 0;
}

/** Rows a view needs for the panel: a board of two-row tiles, which is taller than the panel. */
export const PANEL_MIN_ROWS = boardH(2);

/** The layout for a `cols × rows` view. */
export function mergeLayout(cols: number, rows: number): MergeLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const lines = r >= 11 ? 2 : 0;
  const ch = fit(c, r - lines);
  const withPanel = r >= PANEL_MIN_ROWS ? fit(c - PANEL_W - PANEL_GAP, r) : 0;
  if (withPanel >= 2 && withPanel >= ch) return beside(c, r, withPanel);
  if (ch >= 1) return stacked(c, r, ch, lines > 0);
  return tiny(c, r);
}

/** Board and panel side by side, the words under the board. */
function beside(cols: number, rows: number, ch: number): MergeLayout {
  const bw = boardW(ch);
  const bh = boardH(ch);
  const middle = Math.floor((cols - bw) / 2);
  const x = middle >= PANEL_W + PANEL_GAP ? middle : Math.floor((cols - bw - PANEL_GAP - PANEL_W) / 2);
  const words = rows > bh;
  const airy = rows >= bh + 3 ? 1 : 0;
  const y = Math.ceil((rows - bh - (words ? 1 + airy : 0)) / 2);
  const board: Rect = { x, y, width: bw, height: bh };
  const panel: Rect = { x: x + bw + PANEL_GAP, y, width: PANEL_W, height: bh };
  // Label, digits, best, then the buttons: a spacer on either side of the best when there is room.
  const gap = bh >= 13 ? 1 : 0;
  const best = y + 4 + gap;
  const button = (id: ButtonId, row: number): ButtonSpot => ({ id, rect: { x: panel.x, y: row, width: BUTTON_W[id], height: 1 } });
  return {
    cols,
    rows,
    cw: 2 * ch + 2,
    ch,
    gx: gapX(ch),
    gy: 1,
    board,
    header: undefined,
    footer: undefined,
    status: words ? y + bh + airy : undefined,
    panel,
    panelRows: { label: y, score: y + 1, best },
    buttons: [button('undo', best + 2 + gap), button('new', best + 3 + gap)],
    card: cardFor(board),
  };
}

/** The score over the board, the words and the buttons under it. */
function stacked(cols: number, rows: number, ch: number, lines: boolean): MergeLayout {
  const bw = boardW(ch);
  const bh = boardH(ch);
  const words = lines && rows >= bh + 3;
  const used = bh + (lines ? 2 : 0) + (words ? 1 : 0);
  const y0 = Math.floor((rows - used) / 2);
  const board: Rect = { x: Math.floor((cols - bw) / 2), y: y0 + (lines ? 1 : 0), width: bw, height: bh };
  const under = board.y + bh;
  const footer = lines ? under + (words ? 1 : 0) : undefined;
  return {
    cols,
    rows,
    cw: 2 * ch + 2,
    ch,
    gx: gapX(ch),
    gy: 1,
    board,
    header: lines ? y0 : undefined,
    footer,
    status: words ? under : undefined,
    panel: undefined,
    panelRows: undefined,
    buttons: footer === undefined ? [] : footerButtons(board, footer),
    card: cardFor(board),
  };
}

/** Button labels, long and short forms, and their widths with the key chip (" U  Undo"). */
export const LABELS: Readonly<Record<ButtonId, readonly [string, string]>> = Object.freeze({
  undo: ['Undo', 'Undo'],
  new: ['New game', 'New'],
});
const BUTTON_W: Readonly<Record<ButtonId, number>> = Object.freeze({ undo: 8, new: 12 });

/** The buttons under the board, from its left edge: " U  Undo   R  New game", short when narrow. */
function footerButtons(board: Rect, y: number): ButtonSpot[] {
  const long = board.width >= BUTTON_W.undo + 2 + BUTTON_W.new;
  return [
    { id: 'undo', rect: { x: board.x, y, width: BUTTON_W.undo, height: 1 } },
    { id: 'new', rect: { x: board.x + BUTTON_W.undo + 2, y, width: long ? BUTTON_W.new : 7, height: 1 } },
  ];
}

function cardFor(board: Rect): CardSpot {
  if (board.height >= 9 && board.width >= 22) {
    const tall = board.height >= 11;
    const h = tall ? 7 : 5;
    const w = Math.min(board.width - 2, 36);
    const rect = { x: board.x + Math.floor((board.width - w) / 2), y: board.y + Math.floor((board.height - h) / 2), width: w, height: h };
    const buttons = rect.y + h - 2;
    const line = rect.y + (tall ? 3 : 2);
    return { rect, framed: true, title: rect.y + 1, line, buttons, ...halves(rect.x + 1, buttons, w - 2) };
  }
  // Small boards: the card is the board itself, unframed: a title, a line if there is room, the buttons.
  const rect = { ...board };
  const title = board.y;
  const buttons = board.y + Math.max(0, board.height - 1);
  const line = board.height >= 3 ? board.y + 1 : undefined;
  return { rect, framed: false, title, line, buttons, ...halves(board.x, buttons, board.width) };
}

function halves(x: number, y: number, w: number): { go: Rect; new: Rect } {
  const left = Math.ceil(w / 2);
  return { go: { x, y, width: left, height: 1 }, new: { x: x + left, y, width: w - left, height: 1 } };
}

function tiny(cols: number, rows: number): MergeLayout {
  const gx = 1;
  const cw = Math.max(1, Math.min(4, Math.floor((cols - (SIZE + 1) * gx) / SIZE)));
  const gy = rows >= 9 ? 1 : 0;
  const bw = SIZE * cw + (SIZE + 1) * gx;
  const bh = SIZE + (SIZE + 1) * gy;
  const board = { x: Math.max(0, Math.floor((cols - bw) / 2)), y: Math.max(0, Math.floor((rows - bh) / 2)), width: bw, height: bh };
  return { cols, rows, cw, ch: 1, gx, gy, board, header: undefined, footer: undefined, status: undefined, panel: undefined, panelRows: undefined, buttons: [], card: cardFor(board) };
}

/** The rect of tile cell `i` (0–15, row-major). */
export function tileRect(lay: MergeLayout, i: number): Rect {
  return tileAt(lay, i % SIZE, Math.floor(i / SIZE));
}

/** The rect of a tile at a (possibly fractional) column and row, rounded to whole cells. */
export function tileAt(lay: MergeLayout, col: number, row: number): Rect {
  return {
    x: lay.board.x + lay.gx + Math.round(col * (lay.cw + lay.gx)),
    y: lay.board.y + lay.gy + Math.round(row * (lay.ch + lay.gy)),
    width: lay.cw,
    height: lay.ch,
  };
}

const inside = (r: Rect, x: number, y: number): boolean => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;

/** What a click at view cell (x, y) points at: a button, or the board with a slide direction. */
export type PointTarget = { readonly kind: 'button'; readonly id: ButtonId } | { readonly kind: 'board'; readonly dir: Dir; readonly card?: 'go' | 'new' };

/**
 * The target under view cell (x, y), or undefined. A board click slides towards the edge it is
 * nearest to (the board cut into four triangles by its diagonals, scaled so a tall or a wide board
 * splits evenly); it also names the card button there, for when a card covers the board.
 */
export function pointAt(lay: MergeLayout, x: number, y: number): PointTarget | undefined {
  for (const b of lay.buttons) if (inside(b.rect, x, y)) return { kind: 'button', id: b.id };
  const r = lay.board;
  if (!inside(r, x, y)) return undefined;
  const nx = (x + 0.5 - (r.x + r.width / 2)) / (r.width / 2);
  const ny = (y + 0.5 - (r.y + r.height / 2)) / (r.height / 2);
  const dir: Dir = Math.abs(nx) > Math.abs(ny) ? (nx > 0 ? 'right' : 'left') : ny > 0 ? 'down' : 'up';
  const card = inside(lay.card.go, x, y) ? 'go' : inside(lay.card.new, x, y) ? 'new' : undefined;
  return card === undefined ? { kind: 'board', dir } : { kind: 'board', dir, card };
}
