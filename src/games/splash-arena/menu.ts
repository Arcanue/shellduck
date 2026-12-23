/**
 * Where Splash Arena's cards (setup, pause, the end) put what can be picked, and their few words. The
 * renderer draws from this, and the input side turns a click into the line it hit, so the two can
 * never disagree about where a row is.
 *
 * Every card uses the same places, worked out from the view size alone: `input()` and `sample()` do
 * not see the state, so a click is reported as "line l, left or right half" and the simulation decides
 * what that line is on the card that is up. Lines 0 to 4 are rows, line 5 is the button (START, AGAIN)
 * and line 6 the smaller choice beside it.
 */

import type { Rect } from '../../engine/contracts/index.js';
import { BEST_OF, LAYOUT_NAMES, LEVELS, MATCH_ROW_LINE, Mode, PICK_ELSEWHERE, ROW_ARENA, ROW_LEVEL, ROW_MODE, ROW_RIVALS, ROW_ROUNDS, ROW_START, type SplashState } from './rules.js';
import { cardPanel } from './surface-layout.js';

/** Rows a card has for settings and choices. */
export const CARD_ROWS = 5;
/** Widest a card gets over the pond. */
export const CARD_MAX_W = 40;
/** The room a row has for its value, the arrows at its ends included. */
export const STEPPER_W = 19;

export interface CardBox {
  /** The card, in view cells. Beside the pond this is the panel itself. */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** The card has the panel beside the pond to itself. */
  readonly beside: boolean;
  /** Where the title's rows start, and how many it has. */
  readonly titleY: number;
  readonly titleRows: number;
  /** Lines 0 to 4: where line 0 is, the rows from one to the next, their left end and width. */
  readonly lineX: number;
  readonly lineY: number;
  readonly lineW: number;
  readonly step: number;
  /** The row for one more line of words, between the rows and the buttons. */
  readonly noteY: number;
  /** Line 5 and line 6. */
  readonly main: Rect;
  readonly side: Rect;
}

/** The card's places in a view of `cols` × `rows`: in the panel beside the pond, else over its middle. */
export function cardBox(cols: number, rows: number): CardBox {
  const panel = cardPanel(cols, rows);
  if (panel !== undefined) {
    const lineX = panel.x + 2;
    const lineW = panel.width - 4;
    const above = rows >= 34 ? 13 : 10;
    const titleY = Math.max(1, (rows - above - CARD_ROWS * 2 - 5) >> 1);
    const lineY = titleY + above;
    const y = lineY + CARD_ROWS * 2 + 2;
    return { x: panel.x, y: 0, w: panel.width, h: rows, beside: true, titleY, titleRows: above - 1, lineX, lineY, lineW, step: 2, noteY: y - 2, ...buttons(lineX, y, lineW, 3) };
  }
  const w = Math.max(8, Math.min(CARD_MAX_W, cols));
  // One row for each line, with air between them where the view has it.
  const airy = rows >= 26;
  const step = airy ? 2 : 1;
  const tall = rows >= 18 ? 3 : 1;
  const h = Math.min(rows, 1 + CARD_ROWS * step + (airy ? 2 : 1) + tall + 1);
  const titleRows = rows - h >= 6 ? 5 : rows - h >= 2 ? 1 : 0;
  const titleY = Math.max(0, (rows - h - titleRows) >> 1);
  const y = titleY + titleRows;
  const x = Math.max(0, (cols - w) >> 1);
  const lineX = x + 2;
  const lineW = Math.max(1, w - 4);
  return { x, y, w, h, beside: false, titleY, titleRows, lineX, lineY: y + 1, lineW, step, noteY: y + h - (airy ? 3 : 2) - tall, ...buttons(lineX, y + h - 1 - tall, lineW, tall) };
}

function buttons(x: number, y: number, width: number, height: number): { readonly main: Rect; readonly side: Rect } {
  const main = Math.ceil((width * 3) / 5);
  return { main: { x, y, width: main, height }, side: { x: x + main + 1, y, width: Math.max(1, width - main - 1), height } };
}

const within = (r: Rect, x: number, y: number): boolean => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;

/**
 * The card line under view cell (x, y) and the side of its value it is on: `{ line, side }` with line
 * PICK_ELSEWHERE for a click that is on no line. The left arrow and everything left of the value is
 * side 0 (the choice before), the rest side 1 (the next).
 */
export function lineAt(cols: number, rows: number, x: number, y: number): { line: number; side: number } {
  const box = cardBox(cols, rows);
  const side = x < box.lineX + box.lineW - STEPPER_W / 2 ? 0 : 1;
  if (within(box.main, x, y)) return { line: ROW_START, side };
  if (within(box.side, x, y)) return { line: ROW_START + 1, side };
  const line = Math.floor((Math.floor(y) - box.lineY) / box.step);
  const on = line >= 0 && line < CARD_ROWS && Math.floor(y) === box.lineY + line * box.step && x >= box.lineX && x < box.lineX + box.lineW;
  return { line: on ? line : PICK_ELSEWHERE, side };
}

export const LEVEL_LABELS: readonly string[] = Object.freeze(['Easy', 'Normal', 'Hard']);
export const MODE_LABELS: readonly string[] = Object.freeze(['Classic', 'Party']);

/** The name of setup row `row` ('' for the buttons). */
export function setupLabel(row: number): string {
  switch (row) {
    case ROW_RIVALS:
      return 'Rivals';
    case ROW_LEVEL:
      return 'Bots';
    case ROW_MODE:
      return 'Mode';
    case ROW_ROUNDS:
      return 'Rounds';
    case ROW_ARENA:
      return 'Pond';
    default:
      return '';
  }
}

/** What setup row `row` is set to ('' for the rows that are not settings). */
export function setupValue(state: Pick<SplashState, 'ducksN' | 'level' | 'mode' | 'rounds' | 'arenaPick'>, row: number): string {
  switch (row) {
    case ROW_RIVALS:
      return String(state.ducksN - 1);
    case ROW_LEVEL:
      return LEVEL_LABELS[state.level] ?? LEVELS[1];
    case ROW_MODE:
      return MODE_LABELS[state.mode === Mode.Party ? 1 : 0]!;
    case ROW_ROUNDS:
      return `Best of ${BEST_OF[state.rounds] ?? 3}`;
    case ROW_ARENA:
      return state.arenaPick === 0 ? 'Random' : (LAYOUT_NAMES[state.arenaPick - 1] ?? 'Random');
    default:
      return '';
  }
}

/** What wins a round in this mode, in as few words as it takes. */
export function modeBlurb(mode: number): string {
  return mode === Mode.Party ? 'Most soaks wins.' : 'Last dry duck wins.';
}

/** The card line of match-card row `row`. */
export function matchRowLine(row: number): number {
  return MATCH_ROW_LINE + row;
}

/** What each power-up does, by item number (0 unused). */
export const POWERS: readonly string[] = Object.freeze(['', 'longer splash', 'one more seed', 'swim faster', 'kick a seed', 'stay dry once']);
