/**
 * Where things are in a Featherstorm view: the 3D viewport, the panel under it and the mouse pad.
 *
 * A pure function of the view size, shared by the renderer (which draws the pad) and by the input
 * side (which asks what the pointer is over): the two can never disagree about where a button is.
 *
 * A large view has a panel four rows high with pictures in it; a smaller one has a single row of
 * text, and a narrow one a second row for the pad, so the mouse alone is enough at every size; a
 * tiny one gives everything to the world.
 *
 * The cards' buttons stand on one row (`goRow`), whatever else a card says, so that the input side
 * finds the pause card's two without knowing the card.
 */

/** One button of the mouse pad, at the right end of the panel. */
export interface PadButton {
  readonly id: 'turn-left' | 'forward' | 'back' | 'turn-right' | 'use' | 'swap' | 'map';
  /** Its arrow, or its word and its key. */
  readonly word: string;
  readonly key: string;
  /** Cells it covers. */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface FsLayout {
  readonly cols: number;
  readonly rows: number;
  /** Rows of the 3D viewport (it starts at row 0 and is `cols` wide). */
  readonly viewRows: number;
  /** Rows of the panel under the viewport: 0 (a tiny view), 1 (a row of text), 2 (the pad under it) or 4 (pictures). */
  readonly hudRows: number;
  /** First row of the panel, or -1. */
  readonly statusRow: number;
  /** The mouse pad (empty when the view is too small for it). */
  readonly pad: readonly PadButton[];
  /** Columns left of the pad (the whole row when the pad is not in it). */
  readonly statusWidth: number;
  /** The row of a card's buttons. */
  readonly goRow: number;
}

const PAD: readonly (readonly [id: PadButton['id'], word: string, key: string])[] = Object.freeze([
  ['turn-left', '◄', ''],
  ['forward', '▲', ''],
  ['back', '▼', ''],
  ['turn-right', '►', ''],
  ['use', 'Use', 'E'],
  ['swap', 'Swap', 'C'],
  ['map', 'Map', 'M'],
]);

/** Narrowest view that shows the mouse pad next to the player's numbers. */
export const PAD_MIN_COLS = 72;
/** Smallest view that shows it on a row of its own under them. */
export const PAD_ROW_MIN_COLS = 36;
export const PAD_ROW_MIN_ROWS = 14;
/** Smallest view with the pictured panel. */
export const PANEL_MIN_COLS = 100;
export const PANEL_MIN_ROWS = 34;
const PANEL_ROWS = 4;

/**
 * The layout of a `cols × rows` view. `hud: false` gives the whole view to the 3D viewport; without
 * `play` (a preview) no row is kept for the pad.
 */
export function featherstormLayout(cols: number, rows: number, hud = true, play = true): FsLayout {
  const big = cols >= PANEL_MIN_COLS && rows >= PANEL_MIN_ROWS;
  const padRow = play && cols < PAD_MIN_COLS && cols >= PAD_ROW_MIN_COLS && rows >= PAD_ROW_MIN_ROWS;
  const hudRows = !hud || rows < 8 ? 0 : big ? PANEL_ROWS : padRow ? 2 : 1;
  const viewRows = Math.max(0, rows - hudRows);
  const statusRow = hudRows >= 1 ? viewRows : -1;
  const pad: PadButton[] = [];
  let statusWidth = cols;
  const widthOf = (word: string, key: string): number => (big ? (key === '' ? 4 : 6) : key === '' ? 3 : word.length + 2);
  if (hudRows === 2) {
    // The row is the pad's alone: the buttons share all of it.
    const least = PAD.reduce((n, [, word, key]) => n + widthOf(word, key) + 1, -1);
    const spare = cols - least;
    let x = 0;
    PAD.forEach(([id, word, key], i) => {
      const w = widthOf(word, key) + Math.floor((spare * (i + 1)) / PAD.length) - Math.floor((spare * i) / PAD.length);
      pad.push(Object.freeze({ id, word, key, x, y: statusRow + 1, w, h: 1 }));
      x += w + 1;
    });
  } else if (statusRow >= 0 && cols >= PAD_MIN_COLS) {
    let x = cols;
    for (const [, word, key] of PAD) x -= widthOf(word, key) + 1;
    statusWidth = x - 1;
    for (const [id, word, key] of PAD) {
      const w = widthOf(word, key);
      pad.push(Object.freeze({ id, word, key, x, y: statusRow, w, h: hudRows }));
      x += w + 1;
    }
  }
  // Two thirds down, a row of the card below it: low enough for a title and four lines over it.
  const goRow = Math.max(Math.min(1, viewRows - 1), viewRows - 2 - Math.floor(Math.max(0, viewRows - 12) * 0.42));
  return Object.freeze({ cols, rows, viewRows, hudRows, statusRow, pad: Object.freeze(pad), statusWidth, goRow });
}

/** Keys and what they do, side by side. */
export type Chips = readonly (readonly [key: string, does: string])[];

/** The pause card's buttons. */
export const PAUSE_GO: Chips = Object.freeze([['P', 'Go on'], ['R', 'Start again']] as const);

/** Cells one chip takes: ` key ` and ` does `. */
export const chipWidth = ([key, does]: readonly [string, string]): number => key.length + does.length + 4;
export const chipsWidth = (chips: Chips, gap = 0): number => chips.reduce((n, chip) => n + chipWidth(chip) + gap, -gap);
/** Cells between two buttons, so they do not read as one. */
export const BUTTON_GAP = 2;

/** Which of the pause card's buttons view cell `(x, y)` is on (0: Go on, 1: Start again), or -1. */
export function pauseChipAt(layout: FsLayout, x: number, y: number): number {
  if (y !== layout.goRow) return -1;
  let left = (layout.cols - chipsWidth(PAUSE_GO, BUTTON_GAP)) >> 1;
  for (let i = 0; i < PAUSE_GO.length; i++) {
    const w = chipWidth(PAUSE_GO[i]!);
    if (x >= left && x < left + w) return i;
    left += w + BUTTON_GAP;
  }
  return -1;
}

/** The pad button under view cell `(x, y)`, if any. */
export function padButtonAt(layout: FsLayout, x: number, y: number): PadButton | undefined {
  for (const b of layout.pad) if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) return b;
  return undefined;
}
