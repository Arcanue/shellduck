/**
 * The cards of Wake Riders with something to click: the setup card (rivals, skill, pond, rounds,
 * Start) and the match-end card (Play again, Change setup).
 *
 * A card's layout is a pure function of the view's size, shared by the renderer (which draws it) and
 * the input side (which turns a click into the control under it, module-keymap.ts). The simulation
 * never sees a layout: it gets the control's number.
 */

import { ARENAS } from './arena.js';
import { END_AGAIN, END_SETUP, SETUP_POND, SETUP_RIVALS, SETUP_SKILL, SETUP_START, SETUP_TARGET, SETUP_TOUR } from './module-input.js';
import { POND_TOUR, ROW_POND, ROW_RIVALS, ROW_SKILL, ROW_TARGET, TARGETS, type WakeState } from './module-state.js';

/** One choice of a setup row. */
export interface Choice {
  /** What the chip says. */
  readonly text: string;
  /** The setup control a click on it sends. */
  readonly command: number;
}

/** One row of the setup card. */
export interface SetupRow {
  readonly row: number;
  readonly label: string;
  readonly choices: readonly Choice[];
}

/** Short pond names for the chips (the pond itself is behind the card). */
const POND_CHIP: Readonly<Record<string, string>> = Object.freeze({ open: 'Open', isles: 'Isles', narrows: 'Narrows', stones: 'Stones', puddle: 'Puddle' });

export const SETUP_ROWS: readonly SetupRow[] = Object.freeze([
  { row: ROW_RIVALS, label: 'Rivals', choices: [1, 2, 3].map((n) => ({ text: String(n), command: SETUP_RIVALS + n - 1 })) },
  { row: ROW_SKILL, label: 'Skill', choices: ['Easy', 'Normal', 'Hard'].map((text, i) => ({ text, command: SETUP_SKILL + i })) },
  {
    row: ROW_POND,
    label: 'Pond',
    choices: [{ text: 'Tour', command: SETUP_TOUR }, ...ARENAS.map((a) => ({ text: POND_CHIP[a.id] ?? a.name, command: SETUP_POND + a.index }))],
  },
  { row: ROW_TARGET, label: 'First to', choices: TARGETS.map((n, i) => ({ text: String(n), command: SETUP_TARGET + i })) },
]);

/** The setup control that is on for `state` in row `row` (what the card highlights). */
export function chosenCommand(state: Pick<WakeState, 'riders' | 'level' | 'pond' | 'target'>, row: number): number {
  if (row === ROW_RIVALS) return SETUP_RIVALS + state.riders - 2;
  if (row === ROW_SKILL) return SETUP_SKILL + state.level;
  if (row === ROW_POND) return state.pond === POND_TOUR ? SETUP_TOUR : SETUP_POND + state.pond;
  if (row === ROW_TARGET) return SETUP_TARGET + Math.max(0, TARGETS.indexOf(state.target));
  return SETUP_START;
}

/** Something to click, in view cells. */
export interface Hit {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly command: number;
  readonly text: string;
}

/** The key that starts and confirms, as the buttons print it. */
export const GO_KEY = 'Space';
const START_TEXT = 'Start';
const LABEL_W = 10;
/** Cells kept on each side of a row's choices for the arrows that change it. */
const ARROW_W = 2;

/** Views this tall get a large title, a tall button and the winner's picture. */
const TALL_ROWS = 34;
const tall = (cols: number, rows: number): boolean => rows >= TALL_ROWS && cols >= 70;
/** Views this tall have an empty line between the rows of the setup card. */
const SPACED_ROWS = 20;

/** Width of a chip: its text and a cell of padding each side. */
function chipWidth(text: string): number {
  return text.length + 2;
}

/** Width of a button: its key in a chip, its word, and a cell of padding each side. */
function buttonWidth(text: string): number {
  return GO_KEY.length + 2 + text.length + 4;
}

/** Cells between two chips of a row, so each reads as a choice of its own. */
const CHIP_GAP = 1;

function rowWidth(choices: readonly Choice[]): number {
  return choices.reduce((w, c) => w + chipWidth(c.text) + CHIP_GAP, -CHIP_GAP);
}

/** Panel width with every row on one line: a cell of padding around the widest row. */
const SETUP_WIDE = Math.max(...SETUP_ROWS.map((r) => LABEL_W + 2 * ARROW_W + rowWidth(r.choices))) + 2;
/** A narrower view has the ponds, the longest row, on two lines of this many. */
const POND_LINE = 3;

/** The setup screen in a view of `cols` × `rows`: the title, and under it a panel with the choices. */
export interface SetupCard {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** First row of the title and the rows it may use. */
  readonly titleY: number;
  readonly titleRows: number;
  /** Per setup row: where its label starts and its chips. */
  readonly rows: readonly { readonly row: number; readonly label: string; readonly x: number; readonly y: number; readonly chips: readonly Hit[]; /** Where the arrows that change the row stand: before its first chip and after its last. */ readonly arrows: readonly [number, number] }[];
  readonly start: Hit;
}

export function setupCard(cols: number, rows: number): SetupCard {
  const big = tall(cols, rows);
  const step = rows >= SPACED_ROWS ? 2 : 1;
  const wide = cols >= SETUP_WIDE;
  const perLine = (r: SetupRow): number => (wide || r.row !== ROW_POND ? r.choices.length : POND_LINE);
  const lines = SETUP_ROWS.reduce((n, r) => n + Math.ceil(r.choices.length / perLine(r)), 0);
  const width = wide ? SETUP_WIDE : LABEL_W + 2 * ARROW_W + 2 + Math.max(...SETUP_ROWS.map((r) => Math.max(rowWidth(r.choices.slice(0, perLine(r))), rowWidth(r.choices.slice(-perLine(r))))));
  const titleRows = big ? 12 : 4;
  const buttonRows = big ? 3 : 1;
  const height = 1 + lines * step + (step === 2 ? 0 : 1) + buttonRows + 1;
  const x = Math.max(0, Math.floor((cols - width) / 2));
  const titleY = Math.max(0, Math.floor((rows - height - titleRows) / 2));
  const y = titleY + titleRows;
  const left = x + 1;
  const firstX = left + LABEL_W + ARROW_W;
  let rowY = y + 1;
  const laid = SETUP_ROWS.map((r) => {
    const top = rowY;
    let cx = firstX;
    const chips = r.choices.map((c, i): Hit => {
      if (i > 0 && i % perLine(r) === 0) {
        cx = firstX;
        rowY += step;
      }
      const hit = { x: cx, y: rowY, width: chipWidth(c.text), height: 1, command: c.command, text: c.text };
      cx += hit.width + CHIP_GAP;
      return hit;
    });
    rowY += step;
    return { row: r.row, label: r.label, x: left, y: top, chips, arrows: [firstX - ARROW_W, cx - CHIP_GAP + ARROW_W - 1] as const };
  });
  const startW = buttonWidth(START_TEXT) + (big ? 6 : 2);
  return {
    x,
    y,
    width,
    height,
    titleY,
    titleRows,
    rows: laid,
    start: { x: x + Math.floor((width - startW) / 2), y: y + height - 1 - buttonRows, width: startW, height: buttonRows, command: SETUP_START, text: START_TEXT },
  };
}

/** The setup control at view cell (x, y), or 0. */
export function setupHit(cols: number, rows: number, x: number, y: number): number {
  const card = setupCard(cols, rows);
  if (inHit(card.start, x, y)) return SETUP_START;
  for (const r of card.rows) for (const chip of r.chips) if (inHit(chip, x, y)) return chip.command;
  return 0;
}

const AGAIN_TEXT = 'Play again';
const SETUP_TEXT = 'Change setup';
const BUTTON_GAP = 2;
export const END_W = buttonWidth(AGAIN_TEXT) + BUTTON_GAP + buttonWidth(SETUP_TEXT) + 4;

/** The match-end screen in a view of `cols` × `rows`: the title, the winner where there is room, and a panel with the scores. */
export interface EndCard {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly titleY: number;
  readonly titleRows: number;
  /** Rows of the winner's picture under the title (0: no room). */
  readonly pictureRows: number;
  /** First of the four score rows. */
  readonly scoresY: number;
  readonly again: Hit;
  readonly setup: Hit;
}

export function endCard(cols: number, rows: number): EndCard {
  const big = tall(cols, rows);
  const titleRows = big ? 9 : 4;
  const pictureRows = big ? 13 : 0;
  const buttonRows = big ? 3 : 1;
  const height = 1 + 4 + 1 + buttonRows + 1;
  const x = Math.max(0, Math.floor((cols - END_W) / 2));
  const titleY = Math.max(0, Math.floor((rows - height - titleRows - pictureRows) / 2));
  const y = titleY + titleRows + pictureRows;
  const againW = buttonWidth(AGAIN_TEXT);
  const by = y + 6;
  return {
    x,
    y,
    width: END_W,
    height,
    titleY,
    titleRows,
    pictureRows,
    scoresY: y + 1,
    again: { x: x + 2, y: by, width: againW, height: buttonRows, command: END_AGAIN, text: AGAIN_TEXT },
    setup: { x: x + 2 + againW + BUTTON_GAP, y: by, width: buttonWidth(SETUP_TEXT), height: buttonRows, command: END_SETUP, text: SETUP_TEXT },
  };
}

/** The match-end button at view cell (x, y), or 0. */
export function endHit(cols: number, rows: number, x: number, y: number): number {
  const card = endCard(cols, rows);
  if (inHit(card.again, x, y)) return END_AGAIN;
  if (inHit(card.setup, x, y)) return END_SETUP;
  return 0;
}

function inHit(hit: Hit, x: number, y: number): boolean {
  return y >= hit.y && y < hit.y + hit.height && x >= hit.x && x < hit.x + hit.width;
}
