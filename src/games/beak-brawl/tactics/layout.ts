/**
 * Where Tactics puts its panel over the fight, as a pure function of the view's size: the step
 * hit-tests clicks with it and the view draws from it. Cells, not pixels.
 *
 * The panel sits under the HUD, in the sky above the fighters: a status line, the eight options
 * (one row of eight where there is room, else two rows of four), the opponent's line and the last
 * beat's line, and the how-to-play button. In a large view the options are tiles, from about
 * 142 × 44 pictures of your duck making the move, and there is a button for Enter too.
 */

import { OPTION_COUNT } from './rules.js';

/** Spot ids of the panel (module-state.ts keeps hover ids at most 0x3ff). */
export const TacHot = Object.freeze({ OPTION: 700, HOW: 720, LOCK: 721 } as const);

export interface TacSpot {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** The words on the two buttons, and the key that does the same. */
export const HOW_BUTTON = Object.freeze(['How to play', '?'] as const);
export const LOCK_BUTTON = Object.freeze(['Lock in', 'Enter'] as const);

/** How an option is shown: a word in a row of text, a tile with its name, or a tile with a picture. */
export const TileKind = Object.freeze({ TEXT: 0, NAME: 1, PICTURE: 2 } as const);

export interface TacticsLayout {
  readonly kind: number;
  readonly statusY: number;
  readonly options: readonly TacSpot[];
  /** Options per row (8 or 4). */
  readonly perRow: number;
  readonly foeY: number;
  readonly how: TacSpot;
  /** Locks in the highlighted option, as Enter does; undefined where only a row of text fits. */
  readonly lock: TacSpot | undefined;
  readonly lastY: number;
  /** Rows of the last-beat line (it wraps; a narrow terminal needs two). */
  readonly lastH: number;
  /** The reveal card's rows (in place of the options while the beat is shown). */
  readonly revealY: number;
  readonly revealH: number;
}

/** Rows of HUD above the fight (layout.ts `hudRows`, copied: mode files never import layout.ts). */
export function hudRowsOf(w: number, h: number): number {
  return w >= 92 && h >= 34 ? 7 : h >= 26 ? 3 : 2;
}

/** Rows the last-beat line may take. */
export const LAST_ROWS = 2;

export function tacticsLayout(w: number, h: number): TacticsLayout {
  const top = Math.min(hudRowsOf(w, h), Math.max(0, h - 4));
  const perRow = w >= 104 ? 8 : 4;
  const rows = OPTION_COUNT / perRow;
  const x0 = 1;
  const cw = Math.max(6, Math.floor((w - 2) / perRow));
  const statusY = top;
  if (top >= 7) return tileLayout(w, h, top, perRow);
  const optionsY = statusY + 1;
  const options: TacSpot[] = [];
  for (let i = 0; i < OPTION_COUNT; i++) {
    const r = Math.floor(i / perRow);
    const c = i % perRow;
    options.push({ id: TacHot.OPTION + i, x: x0 + c * cw, y: optionsY + r, w: cw - 1, h: 1 });
  }
  const foeY = optionsY + rows;
  const howLabel = 3;
  const how: TacSpot = { id: TacHot.HOW, x: Math.max(0, w - 1 - howLabel), y: foeY, w: howLabel, h: 1 };
  return { kind: TileKind.TEXT, statusY, options, perRow, foeY, how, lock: undefined, lastY: foeY + 1, lastH: LAST_ROWS, revealY: optionsY, revealH: rows + 1 };
}

/** The layout of a large view: tiles in the sky, and the two buttons under them or on the floor. */
function tileLayout(w: number, h: number, top: number, perRow: number): TacticsLayout {
  const picture = w >= 142 && h >= 44;
  const rows = OPTION_COUNT / perRow;
  const tileH = picture ? 10 : 3;
  const cw = Math.min(20, Math.floor((w - 2) / perRow));
  const x0 = (w - cw * perRow + 1) >> 1;
  const optionsY = top + (picture ? 5 : 4);
  const options = Array.from({ length: OPTION_COUNT }, (_, i) => ({
    id: TacHot.OPTION + i,
    x: x0 + (i % perRow) * cw,
    y: optionsY + Math.floor(i / perRow) * tileH,
    w: cw - 1,
    h: tileH,
  }));
  const foeY = optionsY + rows * tileH + 1;
  const wide = (words: readonly [string, string]): number => words[0].length + words[1].length + 4;
  // With pictures the two buttons stand on the floor between the loaves, as on the select screen;
  // in a smaller view, whose floor is all bread, at the two ends of the tiles.
  const y = picture ? h - 2 : top + 2;
  const total = wide(HOW_BUTTON) + 2 + wide(LOCK_BUTTON);
  const how = { id: TacHot.HOW, x: picture ? (w - total) >> 1 : x0, y, w: wide(HOW_BUTTON), h: 1 };
  const lock = { id: TacHot.LOCK, x: picture ? how.x + how.w + 2 : x0 + cw * perRow - 1 - wide(LOCK_BUTTON), y, w: wide(LOCK_BUTTON), h: 1 };
  return { kind: picture ? TileKind.PICTURE : TileKind.NAME, statusY: top + 1, options, perRow, foeY, how, lock, lastY: foeY + 1, lastH: LAST_ROWS, revealY: optionsY, revealH: rows * tileH };
}

/** The first row under both moves and the verdict on them, in a view with tiles. */
export function verdictEnd(w: number, h: number): number {
  const lay = tacticsLayout(w, h);
  return lay.statusY + (lay.kind === TileKind.PICTURE ? 11 : 8);
}

/** The spot under (x, y), or -1. */
export function tacticsSpotAt(spots: readonly TacSpot[], x: number, y: number): number {
  for (let i = spots.length - 1; i >= 0; i--) {
    const s = spots[i]!;
    if (x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h) return s.id;
  }
  return -1;
}

/** Every clickable spot of the panel, for module-state.ts `spotsFor`. */
export function tacticsSpots(w: number, h: number): readonly TacSpot[] {
  const lay = tacticsLayout(w, h);
  return lay.lock === undefined ? [...lay.options, lay.how] : [...lay.options, lay.how, lay.lock];
}
