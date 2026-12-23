/**
 * Where the board, the side panel, the buttons and the setup card go in a view of any size.
 *
 * A square is `sw` columns by `sh` rows with `sw = 2·sh`, so it is square in half-block pixels
 * (`sw × sw`). The largest size that fits is used, from 14 × 7 (a 200 × 60 window) down to 2 × 1
 * (a picker thumbnail). Squares two rows tall are drawn half a row down, so that the piece glyph
 * sits on a row of its own in the middle of its square; that board is seventeen rows tall.
 *
 * The board stands in the middle of the view. Beside it, when the view is wide enough: a panel as tall
 * as the board (a player at each end with clock and captures, the score sheet between, the buttons).
 * Otherwise a header row above the board. Right under the board: one line of words, always.
 *
 * Everything here is pure in the view size and independent of the glyph tier and colour depth, so a
 * click maps back to what was drawn there without the input side knowing how it was drawn.
 */

import type { Rect } from '../../engine/contracts/index.js';
import { BUTTONS, CLOCKS, LEVELS, OPT_NEXT, OPT_PREV, OPT_START, SIDES, optCode, type SetupField } from './module-state.js';

/** Square widths tried, largest first (the height is half of it). */
export const SQUARE_WIDTHS: readonly number[] = Object.freeze([14, 12, 10, 8, 6, 4, 2]);
/** Narrowest and widest side panel. */
export const PANEL_MIN = 16;
export const PANEL_MAX = 33;
/** Panel width from which the board keeps the middle of the view; narrower ones push it aside. */
const PANEL_BESIDE = 22;
/** Columns between the board and the panel. */
export const PANEL_GAP = 3;
/** Columns the rank labels take left of the board. */
export const RANK_W = 2;

export interface ChessLayout {
  readonly cols: number;
  readonly rows: number;
  /** Square size in columns and rows. */
  readonly sw: number;
  readonly sh: number;
  /** Squares start half a row down (two-row squares only). */
  readonly shift: boolean;
  /** The 64 squares (for `shift`, one row taller than 8 × sh). */
  readonly board: Rect;
  /** Column of the rank labels, or -1. */
  readonly rankX: number;
  /** Row of the file labels, or -1. */
  readonly fileY: number;
  /** The side panel, or undefined. */
  readonly panel: Rect | undefined;
  /** Row of the header (views without a panel), or -1. */
  readonly header: number;
  /** Row of the line of words under the board, or -1. */
  readonly status: number;
  /** The buttons (undo, flip, resign), in BUTTONS order; empty when there is no room. */
  readonly buttons: readonly Rect[];
}

const boardRows = (sh: number): number => 8 * sh + (sh === 2 ? 1 : 0);

/** The order the buttons stand in: the take-back last, as it comes and goes. */
const BUTTON_ORDER: readonly number[] = Object.freeze([1, 2, 0]);

/**
 * The buttons in a row at `y`, with their key ("T Flip"); on a narrow panel in two rows, the second
 * at `y`; in a single narrow row (`above` false) the bare words.
 */
function buttonRects(x: number, y: number, width: number, above: boolean): Rect[] {
  const wide = [8, 8, 11];
  const out: Rect[] = new Array<Rect>(BUTTONS.length);
  if (width >= wide.reduce((a, b) => a + b, 0) + 2) {
    let cx = x;
    for (const i of BUTTON_ORDER) {
      out[i] = { x: cx, y, width: wide[i]!, height: 1 };
      cx += wide[i]! + 1;
    }
    return out;
  }
  if (above && width >= 16) {
    out[1] = { x, y: y - 1, width: 8, height: 1 };
    out[0] = { x: x + 9, y: y - 1, width: Math.min(8, width - 9), height: 1 };
    out[2] = { x, y, width: 11, height: 1 };
    return out;
  }
  const narrow = [4, 4, 6];
  if (width < 16) return [];
  let cx = x;
  for (const i of BUTTON_ORDER) {
    out[i] = { x: cx, y, width: narrow[i]!, height: 1 };
    cx += narrow[i]! + 1;
  }
  return out;
}

/** The layout for a `cols × rows` view. */
export function chessLayout(cols: number, rows: number): ChessLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  // Words first: every size that leaves room for the labels and the status line is tried before any
  // without them (a 36 × 12 or 44 × 18 game must still say whose move it is); only views too small
  // for words (picker thumbnails) get a bare board.
  for (const labels of [true, false]) {
    for (const sw of SQUARE_WIDTHS) {
      const sh = sw / 2;
      const bh = boardRows(sh);
      const bw = 8 * sw;
      // With a panel: rank labels, board, gap, panel; under the board the file labels and the words.
      if (labels && sw >= 4 && RANK_W + bw + PANEL_GAP + PANEL_MIN <= c && bh + 2 <= r) {
        const middle = Math.floor((c - bw) / 2);
        const beside = c - (middle + bw + PANEL_GAP);
        const panelW = Math.min(PANEL_MAX, beside >= PANEL_BESIDE ? beside : c - RANK_W - bw - PANEL_GAP);
        const x0 = beside >= PANEL_BESIDE ? middle - RANK_W : Math.floor((c - RANK_W - bw - PANEL_GAP - panelW) / 2);
        // A blank row over the words where there is one to spare.
        const airy = bh + 3 <= r ? 1 : 0;
        const y0 = Math.floor((r - (bh + 2 + airy)) / 2);
        const panel: Rect = { x: x0 + RANK_W + bw + PANEL_GAP, y: y0, width: panelW, height: bh + 1 };
        return {
          cols: c,
          rows: r,
          sw,
          sh,
          shift: sh === 2,
          board: { x: x0 + RANK_W, y: y0, width: bw, height: bh },
          rankX: x0,
          fileY: y0 + bh,
          panel,
          header: -1,
          status: y0 + bh + 1 + airy,
          buttons: buttonRects(panel.x, panel.y + bh, panel.width, true),
        };
      }
      // Without a panel: header, board, file labels, the words, then the buttons.
      {
        const extra = labels ? 3 : 0; // header + file labels + words
        if ((labels ? RANK_W : 0) + bw <= c && bh + extra <= r) {
          const buttonRow = labels && c >= 36 && r - bh - extra >= 1;
          const y0 = Math.floor((r - bh - extra - (buttonRow ? 1 : 0)) / 2);
          const left = labels ? RANK_W : 0;
          const x0 = Math.floor((c - left - bw) / 2);
          const by = y0 + (labels ? 1 : 0);
          return {
            cols: c,
            rows: r,
            sw,
            sh,
            shift: sh === 2,
            board: { x: x0 + left, y: by, width: bw, height: bh },
            rankX: labels ? x0 : -1,
            fileY: labels ? by + bh : -1,
            panel: undefined,
            header: labels ? y0 : -1,
            status: labels ? by + bh + 1 : -1,
            buttons: buttonRow ? buttonRects(Math.floor((c - 16) / 2), by + bh + 2, 16, false) : [],
          };
        }
      }
    }
  }
  // Smaller than the smallest board: one column and one row a square, cropped to the view.
  const w = Math.min(8, c);
  const h = Math.min(8, r);
  return {
    cols: c,
    rows: r,
    sw: 1,
    sh: 1,
    shift: false,
    board: {
      x: Math.floor((c - w) / 2),
      y: Math.floor((r - h) / 2),
      width: w,
      height: h,
    },
    rankX: -1,
    fileY: -1,
    panel: undefined,
    header: -1,
    status: -1,
    buttons: [],
  };
}

/** The cell rect of board cell `cell` (row × 8 + column, from the top left as drawn). */
export function cellRect(lay: ChessLayout, cell: number): Rect {
  const col = cell & 7;
  const row = cell >> 3;
  return {
    x: lay.board.x + col * lay.sw,
    y: lay.board.y + row * lay.sh,
    width: lay.sw,
    height: lay.sh + (lay.shift ? 1 : 0),
  };
}

/**
 * The board cell under view cell (x, y), or -1. On a shifted board every square owns the two rows
 * from its top edge (the half row it shares with the square above, and its glyph row); the last,
 * seventeenth row belongs to the bottom rank.
 */
export function cellAt(lay: ChessLayout, x: number, y: number): number {
  const b = lay.board;
  if (x < b.x || y < b.y || x >= b.x + b.width || y >= b.y + b.height) return -1;
  const col = Math.min(7, Math.floor((x - b.x) / lay.sw));
  const row = Math.min(7, Math.floor((y - b.y) / lay.sh));
  return row * 8 + col;
}

/** The button under (x, y), as an index into BUTTONS, or -1. */
export function buttonAt(lay: ChessLayout, x: number, y: number): number {
  return lay.buttons.findIndex((b) => x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height);
}

// ─── The setup card ──────────────────────────────────────────────────────────────────────────────

/** Labels of the setup values, by field. */
export const SETUP_LABELS: Readonly<Record<SetupField, readonly string[]>> = Object.freeze({
  side: Object.freeze(SIDES.map((s) => s.charAt(0).toUpperCase() + s.slice(1))),
  level: Object.freeze(LEVELS.map((s) => s.charAt(0).toUpperCase() + s.slice(1))),
  clock: Object.freeze(CLOCKS.map((c) => c.label)),
});
/** Row titles on the card. */
export const SETUP_TITLES: Readonly<Record<SetupField, string>> = Object.freeze({ side: 'Side', level: 'Bot', clock: 'Clock' });
const FIELDS: readonly SetupField[] = Object.freeze(['side', 'level', 'clock']);
const TITLE_W = 7;
/** Width of the value area in the compact form: "< 15 min +10 s >". */
const CYCLE_W = 18;

/** One row of the card: where its values are and what a click there picks. */
export interface SetupRow {
  readonly field: SetupField;
  readonly y: number;
  /** Every value side by side, or one value between two arrows. */
  readonly form: 'segments' | 'cycle';
  /** Click targets: a value (segments), or the previous and next arrows (cycle; value -1 and -2). */
  readonly items: readonly {
    readonly x: number;
    readonly width: number;
    readonly value: number;
  }[];
}

export interface SetupLayout {
  /** The card, or undefined when the view is too small for one. */
  readonly card: Rect | undefined;
  readonly titleY: number;
  readonly rows: readonly SetupRow[];
  readonly start: Rect;
  readonly hintY: number;
}

/** `value` of a cycle row's arrows. */
export const CYCLE_PREV = -1;
export const CYCLE_NEXT = -2;

/** The setup card for a `cols × rows` view. */
export function setupLayout(cols: number, rows: number): SetupLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const segW = (field: SetupField): number => SETUP_LABELS[field].reduce((a, l) => a + l.length + 2, 0) + (SETUP_LABELS[field].length - 1);
  const wideW = TITLE_W + Math.max(...FIELDS.map(segW)) + 4;
  const form: SetupRow['form'] = c >= wideW + 2 ? 'segments' : 'cycle';
  const width = Math.min(c, form === 'segments' ? wideW : TITLE_W + CYCLE_W + 4);
  // Title, a gap, three rows, a gap, Start, the key hint: nine rows with the border; fewer when tight.
  const roomy = r >= 11;
  const height = Math.min(r, roomy ? 10 : 7);
  if (c < TITLE_W + CYCLE_W + 2 || r < 6) {
    return {
      card: undefined,
      titleY: -1,
      rows: [],
      start: { x: 0, y: 0, width: 0, height: 0 },
      hintY: -1,
    };
  }
  const x = Math.floor((c - width) / 2);
  const y = Math.floor((r - height) / 2);
  const inner = x + 2;
  const firstRow = roomy ? y + 3 : y + 2;
  const rowsOut: SetupRow[] = FIELDS.map((field, i) => {
    const rowY = firstRow + i;
    const vx = inner + TITLE_W;
    if (form === 'segments') {
      let cx = vx;
      const items = SETUP_LABELS[field].map((label, value) => {
        const item = { x: cx, width: label.length + 2, value };
        cx += label.length + 3;
        return item;
      });
      return { field, y: rowY, form, items };
    }
    return {
      field,
      y: rowY,
      form,
      items: [
        { x: vx, width: 3, value: CYCLE_PREV },
        { x: vx + 3, width: CYCLE_W - 6, value: CYCLE_NEXT },
        { x: vx + CYCLE_W - 3, width: 3, value: CYCLE_NEXT },
      ],
    };
  });
  const startY = firstRow + FIELDS.length + (roomy ? 1 : 0);
  const startW = 11;
  return {
    card: { x, y, width, height },
    titleY: y + 1,
    rows: rowsOut,
    start: {
      x: Math.floor(x + (width - startW) / 2),
      y: startY,
      width: startW,
      height: 1,
    },
    hintY: roomy ? startY + 1 : -1,
  };
}

/**
 * What a click at (x, y) picks on the setup card, as a pointer `opt` code: `OPT_START`, a value
 * (`optCode(field, value)`), a step to the previous or next value (`optCode(field, OPT_PREV)`,
 * `optCode(field, OPT_NEXT)`), or -1 for nothing.
 */
export function setupAt(cols: number, rows: number, x: number, y: number): number {
  const lay = setupLayout(cols, rows);
  if (lay.card === undefined) return -1;
  const s = lay.start;
  if (y === s.y && x >= s.x && x < s.x + s.width) return OPT_START;
  for (const row of lay.rows) {
    if (row.y !== y) continue;
    for (const item of row.items) {
      if (x < item.x || x >= item.x + item.width) continue;
      return optCode(row.field, item.value >= 0 ? item.value : item.value === CYCLE_PREV ? OPT_PREV : OPT_NEXT);
    }
  }
  return -1;
}

/** Everything under a view cell, for the input side: the board cell, the setup option and the button. */
export function hitAt(cols: number, rows: number, x: number, y: number): { readonly cell: number; readonly opt: number; readonly btn: number } {
  const lay = chessLayout(cols, rows);
  return {
    cell: cellAt(lay, x, y),
    opt: setupAt(cols, rows, x, y),
    btn: buttonAt(lay, x, y),
  };
}
