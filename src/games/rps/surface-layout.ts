/**
 * Where everything goes in a view of any size, in one column in the middle: the names with their round
 * pips, the call in large letters ("ROCK", "SHOOT!", "YOU WIN"), the two hands reaching in from the
 * sides of the view, a tag under each hand, and the three throw buttons with a line under them.
 *
 * Hands come in three sizes: pixel art (30×10 cells, half blocks, twice that on big views), ASCII art
 * (18×7) and a boxed word (10×3 or one row). Pixel hands may stand a few columns over the view's edge:
 * only the sleeve is cut. Views too low for the letters say the call in the gap between the hands.
 *
 * The layout is pure in the view size, so a click maps back to the button that was drawn there without
 * knowing the glyph tier; the renderer draws ASCII art in a pixel-sized slot when the terminal has no
 * half blocks.
 */

import type { Rect } from '../../engine/contracts/index.js';

/** Hand slot sizes in cells. */
export const PIXEL_HAND = Object.freeze({ width: 30, height: 10 });
export const ASCII_HAND = Object.freeze({ width: 18, height: 7 });
export const WORD_HAND = Object.freeze({ width: 10, height: 3 });
/** Columns of a pixel hand (at 1×) that may stand over the view's edge: sleeve, never cuff or hand. */
export const SLEEVE_CUT = 4;

export type HandSize = 'pixel' | 'ascii' | 'word';
export type ButtonLabels = 'full' | 'letter';

export interface RpsLayout {
  readonly cols: number;
  readonly rows: number;
  /** Row of the names and round pips (two rows of it with `bigPips`). */
  readonly header: number | undefined;
  readonly bigPips: boolean;
  /** Row of the matches won, on tall views. */
  readonly sub: number | undefined;
  readonly hand: HandSize;
  /** Pixel hands drawn at 1× or 2× (big views). */
  readonly scale: 1 | 2;
  /** The two hand slots: seat 0 left, seat 1 right. */
  readonly hands: readonly [Rect, Rect];
  /** Row of the tags under the hands ("locked in", the throw's name), or undefined. */
  readonly tags: number | undefined;
  /** Where the call is drawn: over the hands, or two rows in the gap between them. */
  readonly call: Rect;
  /** Letter size of the call over the hands: 2 (five rows) or 1 (three rows); 0 is plain text. */
  readonly letters: 0 | 1 | 2;
  /** The three throw buttons (rock, paper, scissors); empty on tiny views. */
  readonly buttons: readonly Rect[];
  /** Buttons drawn as boxes (three rows) rather than one row. */
  readonly boxed: boolean;
  readonly labels: ButtonLabels;
  readonly status: number | undefined;
}

const clampSize = (n: number): number => Math.max(1, Math.floor(n));

/** The layout for a `cols × rows` view. */
export function rpsLayout(cols: number, rows: number): RpsLayout {
  const c = clampSize(cols);
  const r = clampSize(rows);
  return stage(c, r, 2) ?? stage(c, r, 1) ?? small(c, r);
}

/** Pixel hands at `scale` under a call in letters, or undefined where they do not fit. */
function stage(c: number, r: number, scale: 1 | 2): RpsLayout | undefined {
  const w = PIXEL_HAND.width * scale;
  const h = PIXEL_HAND.height * scale;
  const gap = Math.min(16, c - 2 * w);
  // Hands over the edge keep a finger's breadth between them.
  const cut = gap < 4 * scale ? Math.ceil((2 * w + 4 * scale - c) / 2) : 0;
  if (cut > SLEEVE_CUT * scale) return undefined;
  const roomy = scale === 2;
  const boxed = r >= 22;
  const letters = roomy ? 5 : 3;
  // Rows that must be there: names, call, hands, tags, buttons, the line under them.
  const need = (roomy ? 3 : 1) + letters + h + 1 + (boxed ? 3 : 1) + 1;
  if (r < need) return undefined;
  // Spare rows go between the parts first, then around everything.
  let spare = r - need;
  const take = (n: number): number => {
    const got = Math.min(n, spare);
    spare -= got;
    return got;
  };
  const g1 = take(1);
  const g2 = take(1);
  const g3 = roomy ? take(1) : 0;
  const g4 = take(1);
  const g5 = roomy ? take(1) : 0;
  let y = Math.floor(spare / 2);
  const header = y;
  const sub = roomy ? y + 2 : undefined;
  y += (roomy ? 3 : 1) + g1;
  const call: Rect = { x: 0, y, width: c, height: letters };
  y += letters + g3;
  const left = cut > 0 ? -cut : Math.floor((c - 2 * w - gap) / 2);
  const hands: [Rect, Rect] = [
    { x: left, y, width: w, height: h },
    { x: c - left - w, y, width: w, height: h },
  ];
  const tags = y + h;
  y = tags + 1 + g2 + g5;
  const height = boxed ? 3 : 1;
  const buttons = buttonRow(c, y, height, 18);
  return { cols: c, rows: r, header, bigPips: roomy, sub, hand: 'pixel', scale, hands, tags, call, letters: scale, buttons, boxed, labels: 'full', status: y + height + g4 };
}

/** Three buttons `width` wide (less on narrow views) from row `y`, in the middle. */
function buttonRow(c: number, y: number, height: number, width: number): Rect[] {
  const bw = Math.max(3, Math.min(width, Math.floor((c - 4) / 3)));
  const bx = Math.max(0, Math.floor((c - 3 * bw - 4) / 2));
  return [0, 1, 2].map((i) => ({ x: bx + i * (bw + 2), y, width: bw, height }));
}

/** ASCII hands or boxed words, with the call between them (or under them where the gap is narrow). */
function small(c: number, r: number): RpsLayout {
  const tall = r >= 20;
  let top = 0;
  const header = r >= 5 ? top++ : undefined;
  if (tall) top++;
  const status = r >= 10 ? r - 1 : undefined;
  const buttonRows = tall ? 3 : r >= 8 ? 1 : 0;
  // Bottom stack: status, a gap above it (tall views), the buttons, a gap above them (from 8 rows).
  const bottom = (status === undefined ? 0 : 1) + (tall ? 1 : 0) + buttonRows + (buttonRows > 0 ? 1 : 0);
  const arenaH = Math.max(1, r - top - bottom);
  // The tag row sits under the hands when there is room for it.
  const withTags = arenaH >= 4;
  const handRoom = arenaH - (withTags ? 1 : 0);
  let hand: HandSize = 'word';
  let callBelow = false;
  if (c >= 2 * ASCII_HAND.width + 10 && handRoom >= ASCII_HAND.height) hand = 'ascii';
  else if (withTags && c >= 2 * ASCII_HAND.width + 4 && handRoom >= ASCII_HAND.height + 2) {
    hand = 'ascii';
    callBelow = true;
  }
  const size = hand === 'ascii' ? ASCII_HAND : { width: Math.min(WORD_HAND.width, Math.max(1, Math.floor((c - 2) / 3))), height: Math.min(WORD_HAND.height, handRoom) };
  const gap = Math.max(1, Math.min(34, c - 2 * size.width - 4));
  const left = Math.max(0, Math.floor((c - (2 * size.width + gap)) / 2));
  const block = size.height + (callBelow ? 2 : 0);
  const handY = top + Math.max(0, Math.floor((handRoom - block) / 2));
  const hands: [Rect, Rect] = [
    { x: left, y: handY, width: size.width, height: size.height },
    { x: left + size.width + gap, y: handY, width: size.width, height: size.height },
  ];
  const callY = handY + Math.max(0, Math.floor((size.height - 2) / 2));
  const call: Rect = callBelow ? { x: 0, y: handY + size.height + 1, width: c, height: 2 } : { x: left + size.width, y: callY, width: gap, height: Math.min(2, size.height) };
  const buttons = buttonRows > 0 ? buttonRow(c, r - (status === undefined ? 0 : 1) - (tall ? 1 : 0) - buttonRows, buttonRows, 18) : [];
  return {
    cols: c,
    rows: r,
    header,
    bigPips: false,
    sub: undefined,
    hand,
    scale: 1,
    hands,
    tags: withTags ? Math.min(r - 1, handY + size.height) : undefined,
    call,
    letters: 0,
    buttons,
    boxed: tall,
    labels: buttons.length > 0 && buttons[0]!.width >= 10 ? 'full' : 'letter',
    status,
  };
}

/** The throw button under view cell (x, y) (0 rock, 1 paper, 2 scissors), or undefined. */
export function buttonAt(lay: RpsLayout, x: number, y: number): number | undefined {
  for (let i = 0; i < lay.buttons.length; i++) {
    const b = lay.buttons[i]!;
    if (x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height) return i;
  }
  return undefined;
}

/** `buttonAt` for a view size (the input side's entry point). */
export function buttonAtView(cols: number, rows: number, x: number, y: number): number | undefined {
  return buttonAt(rpsLayout(cols, rows), x, y);
}
