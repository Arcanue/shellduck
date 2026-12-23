/**
 * Everything small enough to be drawn as a sprite: vehicles, ducks, trees, signs.
 *
 * A vehicle is one drawing, seen from above and facing right, one character a unit. At load it is
 * turned to HEADINGS headings and scaled to the tile size in use, so the same drawing serves a small
 * window and a large one. Turned sprites hold **roles**, not colours (body, glass, lamps): one set
 * of sprites paints every colour a van comes in. Light and shade are put on after turning, so the
 * upper left edge is always the bright one, whichever way the car points.
 */

import { TILE } from './city-types.js';
import { C, HUE, NONE } from './palette.js';

export const HEADINGS = 32;
/** Angle units per heading step. */
export const HEADING_UNITS = 4096 / HEADINGS;

export interface Sprite {
  readonly w: number;
  readonly h: number;
  /** The sprite's middle, in its own pixels. */
  readonly ox: number;
  readonly oy: number;
  /** Roles (vehicles) or codes (everything else); 0xffff is empty. */
  readonly data: Uint16Array;
}

// ─── Vehicles ────────────────────────────────────────────────────────────────────────────────────

/** Roles in a vehicle drawing. Body and trim come in three tones. */
const ROLE = Object.freeze({ BODY: 0, BODY_L: 1, BODY_D: 2, TRIM: 3, TRIM_L: 4, TRIM_D: 5, GLASS: 6, GLASS_L: 7, TYRE: 8, HEAD: 9, TAIL: 10, BEACON_A: 11, BEACON_B: 12, LOAF: 13, LOAF_L: 14, DARK: 15, WHITE: 16, DUCK: 17, BEAK: 18, CONE: 19 });
export const ROLES = 20;

const ROLE_OF: Readonly<Record<string, number>> = Object.freeze({
  b: ROLE.BODY,
  t: ROLE.TRIM,
  g: ROLE.GLASS,
  h: ROLE.GLASS_L,
  k: ROLE.TYRE,
  y: ROLE.HEAD,
  r: ROLE.TAIL,
  1: ROLE.BEACON_A,
  2: ROLE.BEACON_B,
  o: ROLE.LOAF,
  l: ROLE.LOAF_L,
  d: ROLE.DARK,
  w: ROLE.WHITE,
  D: ROLE.DUCK,
  B: ROLE.BEAK,
  c: ROLE.CONE,
});

/** The drawings, by vehicle kind (cars.ts CAR), facing right. */
const DRAWINGS: readonly (readonly string[])[] = Object.freeze([
  // Scooter, with its rider.
  [
    '....d....', //
    'rbbDDdbky',
    'rbbDDBbky',
    '....d....',
  ],
  // Bread van: a loaf on the roof.
  [
    '.bbbbbbbbbbbb.', //
    'rtttttttttbggby',
    'btoolooltbghgb.',
    'btololoolbghgb.',
    'btoolooltbghgb.',
    'rtttttttttbggby',
    '.bbbbbbbbbbbb.',
  ],
  // Taxi: a checked stripe and a sign.
  [
    '.bbbbbbbbbbb.', //
    'rbbgtttthgbby',
    'bbbgtwwthgbbb',
    'bdwgtwwthgbwd',
    'rbbgtttthgbby',
    '.bbbbbbbbbbb.',
  ],
  // Coupe: long nose, stripe down the middle.
  [
    '.bbbbbbbbbb..', //
    'rbbggbbghbbby',
    'btttgbbghtttb',
    'btttgbbghtttb',
    'rbbggbbghbbby',
    '.bbbbbbbbbb..',
  ],
  // Tractor: big wheels behind, small in front.
  [
    'kkkk...kk..', //
    'kkkkbbbkk..',
    '.bttbbbbbby',
    '.bttbdbbbby',
    '.bttbbbbbby',
    'kkkkbbbkk..',
    'kkkk...kk..',
  ],
  // Garbage truck.
  [
    '.bbbbbbbbbbb.ttt.', //
    'rdbdbdbdbdbbtggty',
    'bdbdbdbdbdbbtghtt',
    'bdbdbdbdbdbbtghtt',
    'bdbdbdbdbdbbtghtt',
    'bdbdbdbdbdbbtghtt',
    'rdbdbdbdbdbbtggty',
    '.bbbbbbbbbbb.ttt.',
  ],
  // Ice-cream truck: a cone on the roof.
  [
    '.bbbbbbbbbbbb.', //
    'rttttttttbggby',
    'btwwtttttbghgb',
    'btwwwccctbghgb',
    'btwwtttttbghgb',
    'rttttttttbggby',
    '.bbbbbbbbbbbb.',
  ],
  // Goose Patrol cruiser: white and teal, two beacons.
  [
    '.bbbttttbbbb.', //
    'rbbgb11bhgbby',
    'bbbgbbbbhgbbb',
    'bbbgbbbbhgbbb',
    'rbbgb22bhgbby',
    '.bbbttttbbbb.',
  ],
  // The Duchess's limousine.
  [
    '.bbbbbbbbbbbbbbbb.', //
    'rbbgbbbbbbbbbhgbby',
    'bttgbdbdbdbdbhgttb',
    'bttgbdbdbdbdbhgttb',
    'rbbgbbbbbbbbbhgbby',
    '.bbbbbbbbbbbbbbbb.',
  ],
]);

/** Which roles win a pixel that several fall in: lamps and beacons are one unit wide, they must not vanish. */
const WEIGHT = new Float64Array(ROLES).fill(1);
WEIGHT[ROLE.HEAD] = 2.4;
WEIGHT[ROLE.TAIL] = 2.2;
WEIGHT[ROLE.BEACON_A] = 1.9;
WEIGHT[ROLE.BEACON_B] = 1.9;
WEIGHT[ROLE.GLASS] = 1.25;
WEIGHT[ROLE.GLASS_L] = 1.1;
WEIGHT[ROLE.BEAK] = 1.6;

/** Samples along a side of a pixel when a drawing is turned. */
const SUB = 5;

function turned(drawing: readonly string[], heading: number, scale: number): Sprite {
  const len = Math.max(...drawing.map((r) => r.length));
  const wid = drawing.length;
  const a = (heading / HEADINGS) * Math.PI * 2;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const reach = Math.ceil((Math.sqrt(len * len + wid * wid) / 2) * scale) + 1;
  const size = reach * 2;
  const role = new Uint16Array(size * size).fill(NONE);
  const votes = new Float64Array(ROLES);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      votes.fill(0);
      let empty = 0;
      for (let sy = 0; sy < SUB; sy++) {
        for (let sx = 0; sx < SUB; sx++) {
          const x = (px + (sx + 0.5) / SUB - reach) / scale;
          const y = (py + (sy + 0.5) / SUB - reach) / scale;
          // Back into the drawing's frame.
          const u = Math.floor(x * cos + y * sin + len / 2);
          const v = Math.floor(-x * sin + y * cos + wid / 2);
          const ch = v >= 0 && v < wid && u >= 0 ? drawing[v]![u] : undefined;
          const r = ch === undefined ? undefined : ROLE_OF[ch];
          if (r === undefined) empty++;
          else votes[r]! += WEIGHT[r]!;
        }
      }
      if (empty > (SUB * SUB) / 2) continue;
      let best = 0;
      for (let r = 1; r < ROLES; r++) if (votes[r]! > votes[best]!) best = r;
      role[py * size + px] = best;
    }
  }
  // Light from the upper left: the first pixels on that side are lit, the last on the other shaded.
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= size || y >= size ? NONE : role[y * size + x]!);
  const lit = role.slice();
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = at(x, y);
      if (r !== ROLE.BODY && r !== ROLE.TRIM) continue;
      const dark = at(x, y + 1) === NONE || at(x + 1, y) === NONE;
      const light = at(x, y - 1) === NONE || at(x - 1, y) === NONE;
      if (dark) lit[y * size + x] = r + 2;
      else if (light) lit[y * size + x] = r + 1;
    }
  }
  return { w: size, h: size, ox: reach, oy: reach, data: lit };
}

const carCache = new Map<number, Sprite[][]>();

/** Every vehicle at every heading for a tile size: `[kind][heading]`. Built on first use, then kept. */
export function carSprites(ts: number): readonly (readonly Sprite[])[] {
  let set = carCache.get(ts);
  if (set === undefined) {
    if (carCache.size >= 4) carCache.delete(carCache.keys().next().value!);
    set = DRAWINGS.map((d) => Array.from({ length: HEADINGS }, (_, h) => turned(d, h, ts / TILE)));
    carCache.set(ts, set);
  }
  return set;
}

/** Body and trim colours by vehicle kind; several bodies for the kinds that come in many. */
const PAINT_JOBS: readonly (readonly (readonly [body: number, trim: number])[])[] = Object.freeze([
  [[HUE.MINT, HUE.CREAMR], [HUE.RED, HUE.CREAMR], [HUE.SKY, HUE.CREAMR], [HUE.ORANGE, HUE.CREAMR]],
  [[HUE.CREAMR, HUE.ORANGE], [HUE.WHITER, HUE.RED], [HUE.CREAMR, HUE.MINT], [HUE.WHITER, HUE.BLUE]],
  [[HUE.GOLDR, HUE.GOLDR]],
  [[HUE.RED, HUE.WHITER], [HUE.BLUE, HUE.WHITER], [HUE.MINT, HUE.NAVY], [HUE.PLUM, HUE.GOLDR], [HUE.ORANGE, HUE.NAVY], [HUE.WHITER, HUE.RED], [HUE.PINK, HUE.WHITER], [HUE.NAVY, HUE.GOLDR]],
  [[HUE.MOSS, HUE.CREAMR], [HUE.RED, HUE.CREAMR]],
  [[HUE.SAGE, HUE.MUSTARD], [HUE.TEALM, HUE.CREAMR]],
  [[HUE.PINK, HUE.WHITER]],
  [[HUE.WHITER, HUE.TEALM]],
  [[HUE.PLUM, HUE.GOLDR]],
]);

const tableCache = new Map<number, Uint16Array>();

/** Colour ids by role for a vehicle in a paint job. `flash`: which beacon is lit (0 or 1). */
export function carColors(kind: number, paint: number, flash: number): Uint16Array {
  const jobs = PAINT_JOBS[kind]!;
  // Paint jobs from 8 up are the Pond Spa's: any vehicle in any coupe colour.
  const job = paint >= 8 ? [PAINT_JOBS[3]![(paint - 8) % 8]![0], jobs[0]![1]] as const : jobs[paint % jobs.length]!;
  const key = (kind << 12) | (paint << 4) | (flash & 1);
  let t = tableCache.get(key);
  if (t === undefined) {
    if (tableCache.size > 400) tableCache.clear();
    t = Uint16Array.of(job[0], job[0] + 1, job[0] + 2, job[1], job[1] + 1, job[1] + 2, C.SCREEN, C.SCREEN_L, C.TYRE, C.HEAD, C.TAIL, flash === 0 ? C.BEACON_A : C.INK_2, flash === 0 ? C.INK_2 : C.BEACON_B, C.LOAF, C.LOAF_L, C.INK_2, C.WHITE, C.DUCK, C.BEAK, C.LOAF);
    tableCache.set(key, t);
  }
  return t;
}

/** The dominant colour id of a vehicle, for the map and the glyph renderer. */
export function carBody(kind: number, paint: number): number {
  return carColors(kind, paint, 0)[0]!;
}

// ─── Small drawings ──────────────────────────────────────────────────────────────────────────────

const INKS: Readonly<Record<string, number>> = Object.freeze({
  y: C.DUCK,
  Y: C.DUCK_D,
  o: C.BEAK,
  r: C.CAP,
  b: C.BAG,
  g: C.FROG,
  G: C.FROG_D,
  s: C.SHELL,
  S: C.SHELL_D,
  w: C.GOOSE,
  k: C.INK,
  t: HUE.TEALM,
  p: HUE.PINK,
  n: HUE.NAVY,
  c: C.CREAM,
  m: HUE.MUSTARD,
});

/** A sprite from rows of characters (`.` empty), its middle in the middle. */
export function drawing(rows: readonly string[], inks: Readonly<Record<string, number>> = INKS): Sprite {
  const w = Math.max(...rows.map((r) => r.length));
  const h = rows.length;
  const data = new Uint16Array(w * h).fill(NONE);
  rows.forEach((r, y) => {
    for (let x = 0; x < r.length; x++) {
      const id = inks[r[x]!];
      if (id !== undefined) data[y * w + x] = id;
    }
  });
  return { w, h, ox: w >> 1, oy: h >> 1, data };
}

const mirror = (s: Sprite): Sprite => {
  const data = new Uint16Array(s.data.length);
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) data[y * s.w + x] = s.data[y * s.w + s.w - 1 - x]!;
  return { ...s, ox: s.w - 1 - s.ox, data };
};

/** A walker in four directions (right, down, left, up) and two steps, plus one lying on its back. */
export interface Walker {
  readonly steps: readonly (readonly Sprite[])[];
  readonly down: Sprite;
}

function walker(right: readonly (readonly string[])[], down: readonly (readonly string[])[], up: readonly (readonly string[])[], flat: readonly string[]): Walker {
  const r = right.map((d) => drawing(d));
  return { steps: [r, down.map((d) => drawing(d)), r.map(mirror), up.map((d) => drawing(d))], down: drawing(flat) };
}

/** The player on foot: a duck in a red courier's cap with a satchel. */
const HERO_BIG = walker(
  [
    ['.rrr..', '.ryky.', 'byyyoo', 'byyy..', '.o.o..'],
    ['.rrr..', '.ryky.', 'byyyoo', 'byyy..', '..oo..'],
  ],
  [
    ['.rrr.', '.yyy.', 'byoyy', '.yyyy', '.o.o.'],
    ['.rrr.', '.yyy.', 'byoyy', '.yyyy', '..oo.'],
  ],
  [
    ['.rrr.', '.rrr.', 'yyyyb', 'yYYyb', '.o.o.'],
    ['.rrr.', '.rrr.', 'yyyyb', 'yYYyb', '.oo..'],
  ],
  ['y.yyo', 'yyyrr', 'y.yyo'],
);
const HERO_SMALL = walker([['.rr.', 'byyo', '.yy.'], ['.rr.', 'byyo', '.oy.']], [['.rr.', 'byoy', '.yy.'], ['.rr.', 'byoy', '.oy.']], [['.rr.', 'yyyb', '.yy.'], ['.rr.', 'yyyb', '.yo.']], ['yyo', 'yyr']);

const plain = (body: string, dark: string, nose: string, big: boolean): Walker =>
  big
    ? walker(
        [[`.${body}${body}.`, `${body}${body}${body}${nose}`, `${dark}${body}${body}.`], [`.${body}${body}.`, `${body}${body}${body}${nose}`, `.${dark}${body}.`]],
        [[`${body}${body}${body}`, `${body}${nose}${body}`, `.${dark}${dark}`], [`${body}${body}${body}`, `${body}${nose}${body}`, `${dark}${dark}.`]],
        [[`${body}${body}${body}`, `${body}${body}${body}`, `.${dark}${dark}`], [`${body}${body}${body}`, `${body}${body}${body}`, `${dark}${dark}.`]],
        [`${body}.${body}`, `${body}${body}${nose}`],
      )
    : walker([[`${body}${nose}`, `${dark}${body}`], [`${body}${nose}`, `${body}${dark}`]], [[`${body}${body}`, `${dark}${nose}`], [`${body}${body}`, `${nose}${dark}`]], [[`${body}${body}`, `${body}${dark}`], [`${body}${body}`, `${dark}${body}`]], [`${body}${nose}`]);

/** Townsfolk by kind: ducks (two colours), a frog, a turtle. */
export interface Folk {
  readonly hero: Walker;
  readonly people: readonly Walker[];
}
const FOLK_BIG: Folk = { hero: HERO_BIG, people: [plain('y', 'Y', 'o', true), plain('g', 'G', 'G', true), plain('s', 'S', 'g', true), plain('w', 'c', 'o', true), plain('p', 'Y', 'o', true), plain('t', 'Y', 'o', true)] };
const FOLK_SMALL: Folk = { hero: HERO_SMALL, people: [plain('y', 'Y', 'o', false), plain('g', 'G', 'G', false), plain('s', 'S', 'g', false), plain('w', 'c', 'o', false), plain('p', 'Y', 'o', false), plain('t', 'Y', 'o', false)] };

export function folkFor(ts: number): Folk {
  return ts >= 7 ? FOLK_BIG : FOLK_SMALL;
}

// ─── Trees ───────────────────────────────────────────────────────────────────────────────────────

const LEAVES = [C.LEAF, C.PINE, C.LEAF, C.BLOSSOM, C.LEAF, C.AMBER, C.PINE, C.LEAF] as const;
const treeCache = new Map<number, Sprite>();

/** A canopy seen from above: a ragged disc, lit from the upper left. */
export function treeSprite(radius: number, v: number): Sprite {
  const r = Math.max(2, Math.round(radius));
  const key = r * 16 + (v & 7);
  const hit = treeCache.get(key);
  if (hit !== undefined) return hit;
  const hue = LEAVES[v & 7]!;
  const size = r * 2 + 1;
  const data = new Uint16Array(size * size).fill(NONE);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - r;
      const dy = y - r;
      // Five soft lobes, turned a little per variety.
      const lobe = r > 2 ? Math.cos(Math.atan2(dy, dx) * 5 + v * 1.7) * 0.45 : 0;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > r + 0.1 + lobe) continue;
      const k = dx * 0.62 + dy * 0.78;
      data[y * size + x] = k < -r * 0.28 ? hue + 1 : k > r * 0.52 ? hue + 2 : hue;
    }
  }
  const sprite: Sprite = { w: size, h: size, ox: r, oy: r, data };
  treeCache.set(key, sprite);
  return sprite;
}

/** A parasol: slices in two colours. */
export function parasolSprite(radius: number, v: number): Sprite {
  const r = Math.max(2, Math.round(radius));
  const key = 10_000 + r * 16 + (v & 7);
  const hit = treeCache.get(key);
  if (hit !== undefined) return hit;
  const hue = [HUE.RED, HUE.BLUE, HUE.MUSTARD, HUE.MINT][v & 3]!;
  const size = r * 2 + 1;
  const data = new Uint16Array(size * size).fill(NONE);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - r;
      const dy = y - r;
      if (dx * dx + dy * dy > r * r + 0.6) continue;
      const slice = Math.floor(((Math.atan2(dy, dx) + Math.PI) / (Math.PI * 2)) * 8) & 1;
      data[y * size + x] = dx === 0 && dy === 0 ? C.INK_2 : slice === 0 ? hue + (dx + dy > r * 0.8 ? 2 : 0) : dx + dy > r * 0.8 ? C.CREAM : C.WHITE;
    }
  }
  const sprite: Sprite = { w: size, h: size, ox: r, oy: r, data };
  treeCache.set(key, sprite);
  return sprite;
}
