/**
 * Where everything goes in a view of any size, as a pure function of the size: the renderer draws
 * by it and the input side maps a click back to what was drawn there, without knowing the glyph
 * tier or the state.
 *
 * Top to bottom: a header (the rival, the round, the timer), the picture (far bank, pond, near bank),
 * and the player's own panel: feathers and pellets, and the five things to press. What is said in
 * words stands over the pond. Views too small for that (picker previews) get the picture with a
 * caption above and below.
 *
 * The ducks' five columns are `spotW` cells wide from `spotX[i]`.
 *
 * The drill has two more things to press: the chips under its first card and `Skip the drill` in the
 * header. They have places of their own, the same whatever the glyphs, so a click finds them.
 */

import type { Rect } from '../../engine/contracts/index.js';
import { SPOTS } from './rules.js';
import type { DrillChip, TapZone } from './module-state.js';

/** Smallest view the full layout fits (meta.minCols × meta.minRows). */
export const MIN_COLS = 40;
export const MIN_ROWS = 14;

export interface SplatLayout {
  readonly cols: number;
  readonly rows: number;
  /** Picture and captions only (previews). */
  readonly mini: boolean;
  /** Room for icons and buttons drawn in pixels. */
  readonly big: boolean;
  /** The header's top row and rows, or -1 when the view has none. */
  readonly header: number;
  readonly headerRows: number;
  /** The row of the player's own line (feathers, pellets, Charge), or -1. */
  readonly nearHud: number;
  /** The panel under the picture (no rows in mini views). */
  readonly panel: Rect;
  /** The caption under a mini picture, or -1. */
  readonly status: number;
  /** The picture and its three bands, in cells. */
  readonly scene: Rect;
  readonly farBank: Rect;
  readonly pond: Rect;
  readonly nearBank: Rect;
  /** Left cell and width of each spot's column. */
  readonly spotX: readonly number[];
  readonly spotW: number;
  /** Shoot, Brace, Reload, Lob and the button that goes on (empty in mini views). */
  readonly buttons: readonly Rect[];
  /** The first card's chips, `Drill` and `Skip it`, and the header's way out of the drill (none in mini views). */
  readonly chips: readonly Rect[];
  readonly skip: Rect | undefined;
}

/** The first card's chips: a key and what it does. */
export const CHIP_WORDS: readonly (readonly [key: string, what: string])[] = Object.freeze([
  ['Enter', 'Drill'],
  ['X', 'Skip it'],
] as const);
const CHIP_GAP = 3;
/** Cells a chip takes: a lit key and its word, each with a cell on either side. */
export const chipWidth = ([key, what]: readonly [string, string]): number => key.length + what.length + 4;

/** The header's way out of the drill, as long as the window allows. */
export const skipText = (cols: number): string => (cols >= 64 ? 'X  Skip the drill' : 'X Skip');

/** Button words and their keys, in the order of `buttons`. */
export const BUTTON_WORDS: readonly string[] = Object.freeze(['Shoot', 'Brace', 'Reload', 'Lob', 'LOCK IN']);
export const BUTTON_KEYS: readonly string[] = Object.freeze(['F', 'B', 'R', 'L', 'Enter']);

/** Cells the player's icons take at the left of a big panel. */
export const ICONS_W = 43;

function buttonRects(c: number, big: boolean, y: number, height: number): Rect[] {
  const place = (widths: readonly number[], gap: number, from: number, room: number): Rect[] => {
    const total = widths.reduce((a, b) => a + b, 0) + gap * 4;
    let x = from + Math.max(0, Math.floor((room - total) / 2));
    return widths.map((width) => {
      const r = { x, y, width, height };
      x += width + gap;
      return r;
    });
  };
  if (big) {
    const room = c - ICONS_W - 2;
    const w = Math.min(18, Math.floor((room - 8) / 5.4));
    return place([w, w, w, w, Math.min(24, room - 8 - 4 * w)], 2, ICONS_W, room);
  }
  // One row each: the key and the word side by side; three rows: the word over the key.
  if (height === 1) return place(BUTTON_WORDS.map((word, i) => (i === 4 ? 5 : word.length + 2)), c >= 46 ? 2 : 1, 0, c);
  const spare = Math.min(4, Math.max(0, Math.floor((c - 4 - 40) / 5)));
  return place([7, 7, 8, 5 + Math.min(2, spare), 9].map((w) => w + spare), 1, 0, c);
}

/** The layout for a `cols × rows` view. `bare` leaves the lines and the panel out at any size (attract previews). */
export function splatLayout(cols: number, rows: number, bare = false): SplatLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const mini = bare || c < MIN_COLS || r < MIN_ROWS;
  const big = !mini && c >= 100 && r >= 34;
  const spotW = Math.max(1, Math.floor(c / SPOTS));
  const left = Math.max(0, Math.floor((c - spotW * SPOTS) / 2));
  const spotX = Array.from({ length: SPOTS }, (_, i) => left + i * spotW);

  let header = -1;
  let headerRows = 0;
  let status = -1;
  let nearHud = -1;
  let buttons: Rect[] = [];
  let bottom = r;
  if (mini) {
    if (r >= 7) (header = 0), (headerRows = 1);
    if (r >= 9) status = --bottom;
  } else {
    header = 0;
    headerRows = big ? 3 : 1;
    const height = big ? 5 : r >= 20 ? 3 : 1;
    bottom -= height + 1;
    nearHud = bottom + (big ? 1 : 0);
    buttons = buttonRects(c, big, bottom + 1, height);
  }
  const top = headerRows;
  const sceneRows = Math.max(1, bottom - top);
  const farRows = Math.max(1, Math.round(sceneRows * 0.36));
  const nearRows = sceneRows >= 3 ? Math.max(1, Math.round(sceneRows * 0.37)) : 0;
  const pondRows = Math.max(0, sceneRows - farRows - nearRows);
  const pondTop = top + farRows;
  // The chips stand at the foot of the pond, under a title, two lines and a gap: in a low window that is a row further down.
  const chipsY = Math.min(bottom - 1, pondTop + Math.max(4, pondRows - (pondRows >= 8 ? 2 : 1)));
  const widths = CHIP_WORDS.map(chipWidth);
  let chipX = Math.max(0, (c - widths.reduce((a, b) => a + b + CHIP_GAP, -CHIP_GAP)) >> 1);
  const chips = widths.map((width) => {
    const at = { x: chipX, y: chipsY, width, height: 1 };
    chipX += width + CHIP_GAP;
    return at;
  });
  const skipW = skipText(c).length + 2;
  return {
    cols: c,
    rows: r,
    mini,
    big,
    header,
    headerRows,
    nearHud,
    panel: { x: 0, y: bottom, width: c, height: mini ? 0 : r - bottom },
    status,
    scene: { x: 0, y: top, width: c, height: sceneRows },
    farBank: { x: 0, y: top, width: c, height: farRows },
    pond: { x: 0, y: top + farRows, width: c, height: pondRows },
    nearBank: { x: 0, y: top + farRows + pondRows, width: c, height: nearRows },
    spotX,
    spotW,
    buttons,
    chips,
    skip: mini ? undefined : { x: c - skipW - (big ? 1 : 0), y: 0, width: skipW + (big ? 1 : 0), height: headerRows },
  };
}

const inside = (r: Rect, x: number, y: number): boolean => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;

/** The drill's chip at view cell (x, y), if one is drawn there: the step knows whether it is on screen. */
export function chipAt(lay: SplatLayout, x: number, y: number): DrillChip | undefined {
  if (lay.skip === undefined) return undefined;
  if (inside(lay.skip, x, y)) return 'leave';
  const i = lay.chips.findIndex((r) => inside(r, x, y));
  return i < 0 ? undefined : i === 0 ? 'drill' : 'skip';
}

/** What is at view cell (x, y): a near or far spot (its column, on that bank), a button, or nothing. */
export function zoneAt(lay: SplatLayout, x: number, y: number): { zone: TapZone; index: number } {
  for (let i = 0; i < lay.buttons.length; i++) {
    if (inside(lay.buttons[i]!, x, y)) return i === 4 ? { zone: 'lock', index: 0 } : { zone: 'action', index: i };
  }
  const col = Math.floor((x - lay.spotX[0]!) / lay.spotW);
  if (col >= 0 && col < SPOTS) {
    if (y >= lay.farBank.y && y < lay.farBank.y + lay.farBank.height) return { zone: 'far', index: col };
    if (y >= lay.nearBank.y && y < lay.nearBank.y + lay.nearBank.height) return { zone: 'near', index: col };
  }
  return { zone: 'none', index: 0 };
}

/** `zoneAt` and `chipAt` for a view size (the input side's entry point). */
export function zoneAtView(cols: number, rows: number, x: number, y: number): { zone: TapZone; index: number; chip?: DrillChip } {
  const lay = splatLayout(cols, rows);
  const chip = chipAt(lay, x, y);
  return chip === undefined ? zoneAt(lay, x, y) : { ...zoneAt(lay, x, y), chip };
}
