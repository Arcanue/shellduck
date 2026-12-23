/**
 * Where everything clickable is, as a pure function of the view's size: the step hit-tests clicks
 * with it and the renderer draws from it, so what is drawn is what is clicked. Cells, not pixels.
 */

import { MODES } from './modes.js';

/** A clickable rectangle. */
export interface Spot {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Spot ids. Ranges: an index is added to the first id of a range. */
export const Hot = Object.freeze({
  NONE: -1,
  MODE: 100,
  CONTROLS: 150,
  FIGHTER: 200,
  FOE: 210,
  STAGE: 220,
  LEVEL: 230,
  START: 240,
  BACK: 241,
  /** The dots of the select screen: back to a step already made (Row). */
  STEP: 250,
  REMATCH: 300,
  CHANGE: 301,
  TO_MENU: 302,
  RESUME: 400,
  PAUSE_CONTROLS: 401,
  /** The move list (training/move-list.ts), for either fighter. */
  MOVES: 402,
  LEAVE: 403,
  CLOSE: 500,
} as const);

export const FIGHTER_COUNT = 4;
export const STAGE_COUNT = 2;
export const LEVEL_NAMES: readonly string[] = Object.freeze(['Easy', 'Normal', 'Hard']);
export const FOE_NAMES: readonly string[] = Object.freeze(['Random', 'Quill', 'Bruna', 'Zip', 'Mandy']);
export const STAGE_NAMES: readonly string[] = Object.freeze(['Pond Dock', 'Mill Roof']);
export const RESULT_ITEMS: readonly string[] = Object.freeze(['Rematch', 'Change fighters', 'Mode menu']);
/** In the order of their spot ids, from Hot.RESUME. */
export const PAUSE_ITEMS: readonly string[] = Object.freeze(['Resume', 'Controls', 'Move list', 'Leave the match']);

/**
 * Sprite scale for a view: 1 pixel per world pixel, 2 from 152 × 46 cells (where two fighters as
 * far apart as they get still fit at twice the size).
 */
export function scaleFor(w: number, h: number): number {
  return w >= 152 && h >= 46 ? 2 : 1;
}

/**
 * Rows the HUD takes at the top of the fight. From 92 × 34 it is drawn into the sky as a picture
 * (portraits, thick bars, big digits); below that it is two or three rows of text.
 */
export function hudRows(w: number, h: number): number {
  return w >= 92 && h >= 34 ? 7 : h >= 26 ? 3 : 2;
}

export interface MenuLayout {
  /** Top pixel row of the logo, and its scale (0: plain text). */
  readonly logoY: number;
  readonly logoScale: number;
  /** The panel behind the items. */
  readonly panel: Spot;
  readonly items: readonly Spot[];
  readonly controls: Spot;
  /** Row of the chosen mode's one line. */
  readonly blurbY: number;
  /** Size of the two ducks at the sides (0: no room for them), and the row their floor starts. */
  readonly ducks: number;
  readonly floorRow: number;
}

/** Widest logo at each scale ("BEAK BRAWL" in the 7-pixel face). */
const LOGO_WIDTH = 58;
/** The same in the 5-pixel face, for a narrow window. */
const LOGO_WIDTH_SMALL = 42;

export function menuLayout(w: number, h: number): MenuLayout {
  const logoScale = w >= LOGO_WIDTH * 2 + 4 && h >= 34 ? 2 : w >= LOGO_WIDTH_SMALL + 4 && h >= 14 ? 1 : 0;
  const logoRows = logoScale === 0 ? 1 : 4 * logoScale + 1;
  const count = MODES.length + 1;
  const iw = Math.max(10, Math.min(w - 4, h >= 34 ? 26 : 20));
  const x = Math.max(0, (w - iw) >> 1);
  const gap = h >= logoRows + count * 2 + 8 ? 2 : 1;
  const listH = (count - 1) * gap + 1;
  const free = h - logoRows - listH - 3;
  const top = logoRows + Math.max(1, Math.min(h >= 34 ? 5 : 2, free >> 1));
  const items = MODES.map((_, i) => ({ id: Hot.MODE + i, x, y: top + i * gap, w: iw, h: 1 }));
  const controls = { id: Hot.CONTROLS, x, y: top + MODES.length * gap, w: iw, h: 1 };
  const pad = gap === 2 ? 1 : 0;
  const panel = { id: Hot.NONE, x: Math.max(0, x - 2), y: top - pad, w: Math.min(w, iw + 4), h: listH + 2 * pad };
  const side = (w - panel.w) >> 1;
  const ducks = side >= 50 && h >= 40 ? 3 : side >= 34 && h >= 30 ? 2 : side >= 18 && h >= 16 ? 1 : 0;
  return { logoY: h >= 34 ? 4 : 1, logoScale, panel, items, controls, blurbY: h - (h >= 30 ? 3 : 1), ducks, floorRow: h - Math.max(2, Math.min(5, h >> 3)) };
}

/** Steps of the select screen, in order: you, the rival, the stage, the level. */
export const SELECT_STEPS = 4;

export interface SelectLayout {
  /** Size of the two fighters facing each other, and the row the floor under them starts. */
  readonly scale: number;
  readonly floorRow: number;
  /** The dots that say which step this is; an earlier one can be clicked. */
  readonly steps: readonly Spot[];
  /** What there is to choose in this step, and whether each is a picture with its name under it. */
  readonly tiles: readonly Spot[];
  readonly pictures: boolean;
  readonly start: Spot;
  readonly back: Spot;
}

const TILE_NAMES: readonly (readonly string[])[] = Object.freeze([FOE_NAMES.slice(1), FOE_NAMES, STAGE_NAMES, LEVEL_NAMES]);
const TILE_IDS: readonly number[] = Object.freeze([Hot.FIGHTER, Hot.FOE, Hot.STAGE, Hot.LEVEL]);

/** The names of the tiles of a step. */
export function tileNames(row: number): readonly string[] {
  return TILE_NAMES[row] ?? TILE_NAMES[0]!;
}

export function selectLayout(w: number, h: number, row: number): SelectLayout {
  const names = tileNames(row);
  const first = TILE_IDS[row] ?? Hot.FIGHTER;
  const pictures = w >= 104 && h >= 34;
  const buttonY = pictures ? h - 2 : h - 1;
  const tileH = pictures ? 10 : 1;
  const tileY = Math.max(0, buttonY - (pictures ? 1 : 2) - tileH);
  const gap = pictures ? 2 : 1;
  const wide = pictures ? (row === 2 ? 34 : Math.min(20, Math.trunc((w - 10) / names.length) - gap)) : Math.min(12, Math.max(8, Math.trunc((w - 2) / names.length) - gap));
  const total = names.length * wide + (names.length - 1) * gap;
  const x0 = Math.max(0, (w - total) >> 1);
  const tiles = names.map((_, i) => ({ id: first + i, x: x0 + i * (wide + gap), y: tileY, w: wide, h: tileH }));
  // Between the floor and the tiles: the names in a small window, and one line about the fighter.
  const floorRow = Math.max(1, tileY - (pictures ? 3 : 4));
  const scale = w >= 150 && floorRow >= 28 ? 3 : w >= 100 && floorRow >= 20 ? 2 : 1;
  const steps = Array.from({ length: SELECT_STEPS }, (_, i) => ({ id: Hot.STEP + i, x: ((w - SELECT_STEPS * 3) >> 1) + i * 3, y: buttonY, w: 2, h: 1 }));
  const bw = 15;
  const at = Math.max(1, Math.min(x0, (w >> 1) - 34));
  const back = { id: Hot.BACK, x: at, y: buttonY, w: 11, h: 1 };
  const start = { id: Hot.START, x: Math.max(0, w - at - bw), y: buttonY, w: bw, h: 1 };
  return { scale, floorRow, steps, tiles, pictures, start, back };
}

export interface ResultLayout {
  readonly scale: number;
  /** Top pixel row of the headline, and its scale (0: plain text). */
  readonly headY: number;
  readonly headScale: number;
  /** The row the floor under the two fighters starts, and the first row of the numbers between them. */
  readonly floorRow: number;
  readonly statsY: number;
  /** Cells of the table with the numbers: never so wide that it covers the ducks. */
  readonly statsW: number;
  readonly items: readonly Spot[];
}

/** Cells of the result's table, and of the one with short words for a narrow window. */
export const STATS_W = 32;
const STATS_W_SMALL = 15;
/** Cells a duck takes to each side of where it stands, at scale 1: lying down is the widest. */
const DUCK_HALF = 10;

export function resultLayout(w: number, h: number): ResultLayout {
  const floorRow = Math.max(1, h - (h >= 30 ? 7 : 4));
  const scale = w >= 150 && h >= 40 ? 3 : w >= 100 && h >= 30 ? 2 : 1;
  const headScale = w >= 130 && h >= 30 ? 2 : w >= 50 && h >= 16 ? 1 : 0;
  const widest = Math.max(...RESULT_ITEMS.map((s) => s.length));
  const iw = Math.max(widest + 2, Math.min(widest + 4, Math.trunc((w - 4) / RESULT_ITEMS.length)));
  const total = iw * RESULT_ITEMS.length + (RESULT_ITEMS.length - 1) * 2;
  const x0 = Math.max(0, (w - total) >> 1);
  const y = h - (h >= 30 ? 3 : 2);
  const items = RESULT_ITEMS.map((_, i) => ({ id: Hot.REMATCH + i, x: x0 + i * (iw + 2), y, w: iw, h: 1 }));
  const headRows = headScale === 0 ? 2 : headScale * 4 + 2;
  // The ducks stand 18 parts of 100 in from the edges (surface-menus.ts `drawResult`).
  const statsW = w - 2 * (Math.max(11 * scale, Math.trunc((w * 18 + 50) / 100)) + DUCK_HALF * scale) >= STATS_W - 6 ? STATS_W : STATS_W_SMALL;
  return { scale, headY: h >= 30 ? 4 : 1, headScale, floorRow, statsW, statsY: headRows + Math.max(1, Math.min(6, (floorRow - headRows - 8) >> 1)), items };
}

export interface CardLayout {
  readonly box: Spot;
  readonly items: readonly Spot[];
}

export function pauseLayout(w: number, h: number): CardLayout {
  const bw = Math.min(w, 32);
  const bh = Math.min(h, 9);
  const x = (w - bw) >> 1;
  const y = (h - bh) >> 1;
  const items = PAUSE_ITEMS.map((_, i) => ({ id: Hot.RESUME + i, x: x + 3, y: y + 3 + i, w: bw - 6, h: 1 }));
  return { box: { id: Hot.NONE, x, y, w: bw, h: bh }, items };
}

export function helpLayout(w: number, h: number): CardLayout {
  const bw = Math.min(w, 74);
  const bh = Math.min(h, 21);
  const x = (w - bw) >> 1;
  const y = (h - bh) >> 1;
  const close = { id: Hot.CLOSE, x: x + bw - 11, y: y + bh - 2, w: 9, h: 1 };
  return { box: { id: Hot.NONE, x, y, w: bw, h: bh }, items: [close] };
}

/** The id of the spot at a cell, or Hot.NONE. Later spots win, so cards list their box first. */
export function spotAt(spots: readonly Spot[], x: number, y: number): number {
  let found: number = Hot.NONE;
  for (const s of spots) if (s.id !== Hot.NONE && x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h) found = s.id;
  return found;
}
