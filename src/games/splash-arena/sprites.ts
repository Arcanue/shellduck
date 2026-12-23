/**
 * Splash Arena's pixel art: small hand-drawn sprites (ducks, seeds, power-ups) in three sizes, and the
 * canvas they are stamped on. A pond cell is `s` half-block pixels square, with
 * `s` anywhere from 3 up, so every sprite exists at 3, 5 and 7 pixels and is drawn whole-number
 * times larger in bigger cells.
 *
 * All of it is the game's own: a duck seen from above, a seed that fills with water, a plus, a
 * chevron, an arrow and a ring.
 */

import type { Color } from '../../engine/contracts/index.js';
import { Pix } from '../../engine/util/pixkit.js';
import { Item } from './rules.js';

/** A square sprite: `size × size` role numbers, row-major; 0 is see-through. */
export interface Sprite {
  readonly size: number;
  readonly data: Uint8Array;
}

function sprite(roles: string, rows: readonly string[]): Sprite {
  const size = rows.length;
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    const row = rows[y]!;
    for (let x = 0; x < size; x++) {
      const at = roles.indexOf(row[x] ?? '.');
      data[y * size + x] = at < 0 ? 0 : at;
    }
  }
  return { size, data };
}

/** `art` (drawn facing right) turned to face `dir` (1 up, 2 right, 3 down, 4 left). */
function turned(art: Sprite, dir: number): Sprite {
  if (dir === 2) return art;
  const n = art.size;
  const data = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const sx = dir === 4 ? n - 1 - x : dir === 3 ? y : n - 1 - y;
      const sy = dir === 4 ? y : dir === 3 ? n - 1 - x : x;
      data[y * n + x] = art.data[sy * n + sx]!;
    }
  }
  return { size: n, data };
}

// ─── Ducks (roles: 1 body, 2 head, 3 wing, 4 bill, 5 eye) ────────────────────────────────────────

export const DUCK_BODY = 1;
export const DUCK_HEAD = 2;
export const DUCK_WING = 3;
export const DUCK_BILL = 4;
export const DUCK_EYE = 5;

const DUCK_ROLES = '.BHWOE';
const DUCK_ART: readonly Sprite[] = [
  sprite(DUCK_ROLES, ['BB.', 'BHO', 'BB.']),
  sprite(DUCK_ROLES, ['.BB.', 'BBHO', 'BBHO', '.BB.']),
  sprite(DUCK_ROLES, ['.BBB.', 'BBBEH', 'BWBHO', 'BBBEH', '.BBB.']),
  sprite(DUCK_ROLES, ['.BBBB..', 'BBBBHH.', 'BWWBHEH', 'BWWBHHO', 'BWWBHEH', 'BBBBHH.', '.BBBB..']),
];

/** Every duck drawing turned to face dir 1..4 (index 0 faces down, like 3). */
const DUCKS: readonly (readonly Sprite[])[] = DUCK_ART.map((art) => [turned(art, 3), turned(art, 1), art, turned(art, 3), turned(art, 4)]);

/**
 * The duck for a cell of `s` pixels: its drawings by facing, how many times larger they are drawn,
 * and the pixels they cover. Ducks have a drawing of their own for 4-pixel cells (an 80×24 terminal).
 */
export function duckFor(s: number): { readonly faces: readonly Sprite[]; readonly m: number; readonly size: number } {
  if (s < 4) return { faces: DUCKS[0]!, m: 1, size: 3 };
  if (s < 5) return { faces: DUCKS[1]!, m: 1, size: 4 };
  if (s < 7) return { faces: DUCKS[2]!, m: 1, size: 5 };
  if (s < 10) return { faces: DUCKS[3]!, m: 1, size: 7 };
  if (s < 14) return { faces: DUCKS[2]!, m: 2, size: 10 };
  const m = Math.floor(s / 7);
  return { faces: DUCKS[3]!, m, size: 7 * m };
}

// ─── Seeds (roles: 1 shell, 2 shine, 3 sprout) ───────────────────────────────────────────────────

export const SEED_SHELL = 1;
export const SEED_SHINE = 2;
export const SEED_SPROUT = 3;

const SEED_ROLES = '.SHG';
export const SEEDS: readonly Sprite[] = [
  sprite(SEED_ROLES, ['.G.', 'HSS', 'SSS']),
  sprite(SEED_ROLES, ['..G..', '.HSS.', 'HSSSS', 'SSSSS', '.SSS.']),
  sprite(SEED_ROLES, ['...G...', '..GG...', '.HHSSS.', 'HHSSSSS', 'HSSSSSS', 'SSSSSSS', '.SSSSS.']),
];

// ─── Power-ups (role 1: the shape; the pad behind it is painted by the renderer) ─────────────────

const SHAPE_ROLES = '.X';
const ITEM_ART: readonly (readonly Sprite[])[] = [
  // Range: a plus (a longer splash).
  [
    sprite(SHAPE_ROLES, ['.X.', 'XXX', '.X.']),
    sprite(SHAPE_ROLES, ['..X..', '..X..', 'XXXXX', '..X..', '..X..']),
    sprite(SHAPE_ROLES, ['...X...', '...X...', '...X...', 'XXXXXXX', '...X...', '...X...', '...X...']),
  ],
  // Seeds: a whole seed (one more to carry).
  [
    sprite(SHAPE_ROLES, ['XXX', 'XXX', 'XXX']),
    sprite(SHAPE_ROLES, ['..X..', '.XXX.', 'XXXXX', 'XXXXX', '.XXX.']),
    sprite(SHAPE_ROLES, ['...X...', '..XX...', '.XXXXX.', 'XXXXXXX', 'XXXXXXX', 'XXXXXXX', '.XXXXX.']),
  ],
  // Flippers: chevrons (faster).
  [
    sprite(SHAPE_ROLES, ['X..', '.X.', 'X..']),
    sprite(SHAPE_ROLES, ['X.X..', '.X.X.', '..X.X', '.X.X.', 'X.X..']),
    sprite(SHAPE_ROLES, ['X..X...', '.X..X..', '..X..X.', '...X..X', '..X..X.', '.X..X..', 'X..X...']),
  ],
  // Kick: an arrow (send a seed sliding).
  [
    sprite(SHAPE_ROLES, ['..X', 'XXX', '..X']),
    sprite(SHAPE_ROLES, ['..X..', '...X.', 'XXXXX', '...X.', '..X..']),
    sprite(SHAPE_ROLES, ['...X...', '....X..', '.....X.', 'XXXXXXX', '.....X.', '....X..', '...X...']),
  ],
  // Rubber-Duck Shield: a ring.
  [
    sprite(SHAPE_ROLES, ['XXX', 'X.X', 'XXX']),
    sprite(SHAPE_ROLES, ['.XXX.', 'X...X', 'X...X', 'X...X', '.XXX.']),
    sprite(SHAPE_ROLES, ['..XXX..', '.X...X.', 'X.....X', 'X.....X', 'X.....X', '.X...X.', '..XXX..']),
  ],
];

/** The shape of power-up `item` (Item.Range..Item.Shield) at art size index `k` (0..2). */
export function itemSprite(item: number, k: number): Sprite {
  const kind = item >= Item.Range && item <= Item.Shield ? item - 1 : 0;
  return ITEM_ART[kind]![k]!;
}

// ─── The duck in profile, for the panel and the end of a match (roles as above, 6 body in shade) ─────

/** `width × height` role numbers, row-major. */
export interface Picture {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

function picture(roles: string, rows: readonly string[]): Picture {
  const width = rows[0]!.length;
  return { width, height: rows.length, data: Uint8Array.from(rows.flatMap((row) => [...row].map((ch) => Math.max(0, roles.indexOf(ch))))) };
}

/** A duck afloat, looking right. */
export const PORTRAIT: Picture = picture('.BHWOEL', [
  '...HHHB....',
  '..HHBBBB...',
  '..BBBEBB...',
  '..BBBBBOOO.',
  '..BBBBBOO..',
  'B..BBBBB...',
  'BBBBBBBBBB.',
  'BBWWWBBBBB.',
  '.BWWBBBBBL.',
  '..LLLLLLL..',
]);

/** Paints `art` with its corner at (x, y), each of its pixels `m × m`; `colors[role]` paints a role. */
export function paint(cv: Pix, art: Picture, x: number, y: number, m: number, colors: readonly Color[]): void {
  for (let i = 0; i < art.data.length; i++) {
    const role = art.data[i]!;
    if (role !== 0) cv.rect(x + (i % art.width) * m, y + Math.floor(i / art.width) * m, m, m, colors[role]!);
  }
}

// ─── Sizes ───────────────────────────────────────────────────────────────────────────────────────

/** Which art fits a cell of `s` pixels: the art index (0..2 for 3, 5, 7 pixels) and how many times larger it is drawn. */
export function artFor(s: number): { readonly k: number; readonly m: number } {
  if (s < 5) return { k: 0, m: 1 };
  if (s < 7) return { k: 1, m: 1 };
  if (s < 10) return { k: 2, m: 1 };
  if (s < 14) return { k: 1, m: 2 };
  return { k: 2, m: Math.floor(s / 7) };
}

// ─── The canvas ──────────────────────────────────────────────────────────────────────────────────

const scratch = new Pix(1, 1);

/**
 * A canvas of `w × h` pixels filled with `fill`. The pixels are module-level scratch, reused every
 * frame: rendering is synchronous and nothing keeps the canvas past its blit, so a match and a picker
 * preview can share it. No game state lives here.
 */
export function canvas(w: number, h: number, fill: Color): Pix {
  scratch.resize(w, h).fill(fill);
  return scratch;
}

/** Fills the rectangle (x, y, w, h) of whole pixels, clipped to the canvas. */
export function fillRect(cv: Pix, x: number, y: number, w: number, h: number, color: Color): void {
  const x0 = x < 0 ? 0 : x;
  const y0 = y < 0 ? 0 : y;
  const x1 = x + w > cv.width ? cv.width : x + w;
  const y1 = y + h > cv.height ? cv.height : y + h;
  if (x1 <= x0) return;
  for (let py = y0; py < y1; py++) cv.data.fill(color, py * cv.width + x0, py * cv.width + x1);
}

/** Sets one pixel, when it is on the canvas. */
export function dot(cv: Pix, x: number, y: number, color: Color): void {
  if (x >= 0 && y >= 0 && x < cv.width && y < cv.height) cv.data[y * cv.width + x] = color;
}

/** The outline of the square (x, y, size), one pixel thick, without its corners when `round`. */
export function ring(cv: Pix, x: number, y: number, size: number, color: Color, round: boolean): void {
  const far = size - 1;
  for (let k = round ? 1 : 0; k < size - (round ? 1 : 0); k++) {
    dot(cv, x + k, y, color);
    dot(cv, x + k, y + far, color);
    dot(cv, x, y + k, color);
    dot(cv, x + far, y + k, color);
  }
}

/** Stamps `sp` with its corner at (x, y), each sprite pixel `m × m` canvas pixels; `colors[role]` paints a role. */
export function stamp(cv: Pix, sp: Sprite, x: number, y: number, m: number, colors: readonly Color[]): void {
  const n = sp.size;
  for (let sy = 0; sy < n; sy++) {
    for (let sx = 0; sx < n; sx++) {
      const role = sp.data[sy * n + sx]!;
      if (role === 0) continue;
      const color = colors[role]!;
      if (m === 1) dot(cv, x + sx, y + sy, color);
      else fillRect(cv, x + sx * m, y + sy * m, m, m, color);
    }
  }
}
