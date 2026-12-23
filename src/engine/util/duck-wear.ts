/**
 * What a duck can wear: the pictures of the shop's things and where they sit. (Their names and prices
 * are the shop's: src/hub/duck/shop.ts. `duck-art.ts` puts them on the duck.)
 *
 * A thing is drawn once, in the measures of a `Fit`: where the head, the eye, the neck and the torso
 * of a stage are. Hats, glasses and knots are small sprites stamped there; clothes dye the duck's own
 * pixels, so they have its shape at every stage and in every pose. A duck grows, its things fit.
 *
 * Everything is in pixels of the grown duck's picture: (0, 0) is its top left, and a thing may go past
 * every edge (a hat rises over it, a cape blows past the tail).
 */

import type { Color, DuckStageId, DuckWear, ThemeTokens, WearSlot } from '../contracts/index.js';
import { readableOn } from './contrast.js';
import { c } from './pixkit.js';

/** The places, in the order they are put on: a scarf goes over a coat, a hat over the glasses. */
export const WEAR_SLOTS: readonly WearSlot[] = Object.freeze(['body', 'neck', 'eyes', 'head']);

/** A run of pixels: row, first column, last column. */
type Run = readonly [y: number, from: number, to: number];

/** Where things go on a stage. */
interface Fit {
  /** The head: its left edge and width, and the row a hat's lowest row lies on. */
  readonly head: { readonly x: number; readonly width: number; readonly brim: number };
  /** Top left of the eye (2 × 2). */
  readonly eye: { readonly x: number; readonly y: number };
  /** The rows a scarf goes round. */
  readonly neck: readonly [Run, Run];
  /** Where a knot, a bell or a medal hangs. */
  readonly throat: { readonly x: number; readonly y: number };
  /** The torso without the tail: first and last column, and its top row. */
  readonly torso: { readonly from: number; readonly to: number; readonly top: number };
  /** Where trousers begin, and the row of a band round the belly. */
  readonly waist: number;
  readonly belt: number;
  /** First column of a shirt's front, from the torso's top row down. */
  readonly front: readonly number[];
  /** What a cape covers, from the shoulders down. */
  readonly drape: readonly Run[];
  /** The lower right corner of a backpack. */
  readonly pack: { readonly x: number; readonly y: number };
  /** The first row under water when it swims. */
  readonly water: number;
}

const DUCKLING: Fit = {
  head: { x: 3, width: 10, brim: 3 },
  eye: { x: 9, y: 5 },
  neck: [[9, 4, 11], [10, 4, 11]],
  throat: { x: 10, y: 10 },
  torso: { from: 3, to: 13, top: 10 },
  waist: 11,
  belt: 12,
  front: [10, 10, 11, 11, 11],
  drape: [[10, 1, 6], [11, -1, 6], [12, -2, 5], [13, -3, 3]],
  pack: { x: 3, y: 12 },
  water: 13,
};

const FLEDGLING: Fit = {
  head: { x: 12, width: 8, brim: 1 },
  eye: { x: 17, y: 3 },
  neck: [[8, 13, 18], [9, 12, 18]],
  throat: { x: 17, y: 9 },
  torso: { from: 5, to: 19, top: 10 },
  waist: 12,
  belt: 13,
  front: [16, 16, 16, 17, 17, 17, 17],
  drape: [[10, 8, 14], [11, 4, 14], [12, 1, 13], [13, -1, 11], [14, -2, 8]],
  pack: { x: 11, y: 11 },
  water: 15,
};

const GROWN: Fit = {
  head: { x: 15, width: 9, brim: 1 },
  eye: { x: 21, y: 3 },
  neck: [[8, 16, 21], [9, 15, 22]],
  throat: { x: 21, y: 9 },
  torso: { from: 6, to: 24, top: 10 },
  waist: 12,
  belt: 14,
  front: [21, 20, 20, 21, 21, 22, 22, 22],
  drape: [[10, 10, 17], [11, 5, 17], [12, 1, 16], [13, -1, 14], [14, -2, 12], [15, -3, 9]],
  pack: { x: 14, y: 11 },
  water: 16,
};

const FITS: Readonly<Record<DuckStageId, Fit>> = { egg: DUCKLING, duckling: DUCKLING, fledgling: FLEDGLING, grown: GROWN, seasoned: GROWN, legend: GROWN };

/** The duck a thing is put on. */
export interface Dresser {
  /** The letter of the duck itself at a pixel; '.' beside it. */
  at(x: number, y: number): string;
  /** Draws a pixel of the thing. A raised wing stays in front of it. */
  set(x: number, y: number, letter: string): void;
  /** The duck's own pixels, for clothes: its letter is given, and whether it belongs to a raised wing. */
  dye(paint: (x: number, y: number, letter: string) => string | undefined): void;
}

/** One thing to wear. */
interface WearArt {
  readonly slot: WearSlot;
  /** Colours of its letters. */
  readonly colors: Readonly<Record<string, number>>;
  readonly draw: (d: Dresser, f: Fit) => void;
}

// ─── Dyes ────────────────────────────────────────────────────────────────────────────────────────

/** One small box of colours for everything; `wearColors` keeps each off the theme's background. */
const RED = 0xd9443c;
const WINE = 0x9c2b35;
const ORANGE = 0xf58220;
const GOLD = 0xf5bd3d;
const BRASS = 0xb87a1e;
const STRAW = 0xecd08a;
const WICKER = 0xb68f4a;
const LIME = 0xe2f04f;
const GREEN = 0x47ab5c;
const FOREST = 0x2b7a47;
const SKY = 0x8ed3ee;
const BLUE = 0x3d7fd0;
const NAVY = 0x294a86;
const VIOLET = 0x7c55cc;
const PLUM = 0x543694;
const PINK = 0xf283b6;
const ROSE = 0xc4568c;
const BROWN = 0x8c5b36;
const WHITE = 0xf6f3ea;
const CLOUD = 0xc3c8d2;
const STEEL = 0x8d93a3;
const COAL = 0x2d2c3a;
const SLATE = 0x4b4a5e;

// ─── Hats ────────────────────────────────────────────────────────────────────────────────────────

const each = (rows: readonly string[], x: number, y: number, d: Dresser): void =>
  rows.forEach((r, i) => [...r].forEach((ch, k) => ch !== '.' && d.set(x + k, y + i, ch)));

/**
 * A hat: its last row (`rows.length - 1 - under`) lies on the brim's row, its middle on the head's.
 * `seam` is a column that is left out on a head of even width and doubled on a wide one, so that the
 * hat always sits in the middle.
 */
const hat = (rows: readonly string[], o: { readonly seam?: number; readonly under?: number; readonly dx?: number } = {}) => (d: Dresser, f: Fit): void => {
  const { seam } = o;
  const wide = f.head.width - 9;
  const s = seam === undefined || wide === 0 ? rows : rows.map((r) => (wide < 0 ? r.slice(0, seam) + r.slice(seam + 1) : r.slice(0, seam + 1) + r.slice(seam)));
  const width = Math.max(...s.map((r) => r.length));
  const x = Math.round(f.head.x + (f.head.width - width) / 2) + (o.dx ?? 0);
  each(s, x, f.head.brim - (s.length - 1) + (o.under ?? 0), d);
};

const BEANIE = hat(
  [
    '....www....',
    '....wwW....',
    '...RRRRR...',
    '..RRrRRrR..',
    '.RRrRRrRRr.',
    '.WwWwWwWwW.',
    '.wWwWwWwWw.',
  ],
  { seam: 5, under: 1 },
);

const PARTY = hat([
  '...WWW...',
  '...WWW...',
  '....P....',
  '...PPT...',
  '...PTT...',
  '..TTTPP..',
  '..TPPPP..',
  '.PPPPTTT.',
]);

const STRAW_HAT = hat(
  [
    '....SSSSS....',
    '...SSsSSsS...',
    '...SsSSsSS...',
    '...RRRRRRR...',
    '.SSSSSSSSSSS.',
    'SsSsSsSsSsSsS',
  ],
  { seam: 6 },
);

const PROPELLER = hat(
  [
    'RRRRgBBBB..',
    '....g......',
    '...RYYBB...',
    '..RRYYYBB..',
    '.RRRYYYBBB.',
    '.RRRYYYBBBGG',
  ],
  { dx: 1 },
);

const PIRATE = hat(
  [
    '....KKKKK....',
    '..KKKWWWKKK..',
    '.KKKWKWKWKKK.',
    'KKKKKWWWKKKKK',
    'KKKKKWKWKKKKK',
    '.GGGGGGGGGGG.',
  ],
  { seam: 2 },
);

const WIZARD = hat(
  [
    '..VVV........',
    '..vVVVV......',
    '....VVVV.....',
    '...VsVVVV....',
    '...VVVVsV....',
    '..vVsVVVVV...',
    '..GGGGGGGGG..',
    'vVVVVVVVVVVVv',
  ],
  { seam: 9 },
);

const TOP_HAT = hat(
  [
    '..KkKKKKK..',
    '..KkKKKKK..',
    '..KkKKKKK..',
    '..KkKKKKK..',
    '..RRRRRRR..',
    'KKKKKKKKKKK',
  ],
  { seam: 6 },
);

const CROWN = hat(
  [
    'G...G...G',
    'GG.GGG.GG',
    'GGGGGGGGG',
    'GRGGBGGRG',
    'gggggggggg'.slice(0, 9),
  ],
  { seam: 1 },
);

const CHEF = hat(
  [
    '..WWW.WWW..',
    '.WWWWWWWWW.',
    'WWWwWWWwWWW',
    'WWWwWWWwWWW',
    '.WWWWWWWWW.',
    '..WWWWWWW..',
    '..wwwwwww..',
  ],
  { seam: 5 },
);

const FLOWERS = hat(
  [
    '.PP..WW..SS.',
    'PYYPWYYWSYYS',
    'LPPLLWWLLSSL',
    '.LLLLLLLLLL.',
  ],
  { under: 1 },
);

/** The band runs over the top of the head down to the cup on the ear. */
const headphones = (d: Dresser, f: Fit): void => {
  const { x, width, brim } = f.head;
  for (let i = 2; i < width - 2; i++) d.set(x + i, brim - 2, 'K');
  for (let i = 1; i < width - 1; i++) d.set(x + i, brim - 1, i < 3 || i > width - 3 ? 'K' : 'k');
  for (let y = brim; y < f.eye.y - 1; y++) for (let i = 0; i < 2; i++) d.set(x + 1 + i, y, 'K');
  each(['.KKK.', 'KRRRK', 'KRrRK', 'KRRRK', '.KKK.'], x - 1 + (width > 9 ? 1 : 0), f.eye.y - 1, d);
};

// ─── Glasses ─────────────────────────────────────────────────────────────────────────────────────

/** The arm of a pair of glasses: from `from` back to the ear. */
const arm = (d: Dresser, f: Fit, y: number, from: number, letter: string): void => {
  for (let x = f.head.x + 1; x < from; x++) d.set(x, y, letter);
};

const roundGlasses = (d: Dresser, f: Fit): void => {
  const { x, y } = f.eye;
  each(['.KKK.', 'K...K', 'K...K', 'K...K', '.KKK.'], x - 2, y - 1, d);
  for (const [px, py] of [[x - 1, y], [x - 1, y + 1], [x - 1, y + 2], [x, y + 2], [x + 1, y + 2]] as const) d.set(px, py, 'L');
  arm(d, f, y, x - 2, 'K');
};

const shades = (d: Dresser, f: Fit): void => {
  const { x, y } = f.eye;
  each(['KKKKKKKK', 'KkWKKKKK', '.KkKKK..', '..KKK...'], x - 3, y - 1, d);
  arm(d, f, y - 1, x - 3, 'K');
};

const threeD = (d: Dresser, f: Fit): void => {
  const { x, y } = f.eye;
  each(['WWWWWWW', 'WRRRWBB', 'WRRRWBB', 'WWWWW..'], x - 2, y - 1, d);
  arm(d, f, y - 1, x - 2, 'W');
};

const heartGlasses = (d: Dresser, f: Fit): void => {
  const { x, y } = f.eye;
  each(['PP.PP..', 'PWPPPpP', 'PPPPP..', '.PPP...', '..P....'], x - 2, y - 1, d);
  arm(d, f, y, x - 2, 'p');
};

const monocle = (d: Dresser, f: Fit): void => {
  const { x, y } = f.eye;
  each(['.ggg.', 'g...g', 'g...g', 'g...g', '.ggg.'], x - 2, y - 1, d);
  for (const [px, py] of [[x - 1, y], [x - 1, y + 1], [x - 1, y + 2], [x, y + 2], [x + 1, y + 2]] as const) d.set(px, py, 'L');
  // Its chain hangs down to the breast.
  for (const [i, px] of [x - 2, x - 3, x - 3, x - 4, x - 4].entries()) d.set(px, y + 3 + i, i % 2 === 0 ? 'G' : 'g');
};

const eyePatch = (d: Dresser, f: Fit): void => {
  const { x, y } = f.eye;
  each(['..KK', 'KKKK', 'KkKK', '.KK.'], x - 1, y - 1, d);
  // The strap: over the brow, and down round the back of the head.
  d.set(x + 1, y - 2, 'K');
  for (let i = 0; x - 2 - i >= f.head.x; i++) d.set(x - 2 - i, y + 1 + (i >> 1), 'K');
};

const goggles = (d: Dresser, f: Fit): void => {
  const { x, y } = f.eye;
  each(['.OOOOO', 'OBBBBO', 'OBWBBO', 'ObbbbO', '.OOOOO'].map((r) => r), x - 2, y - 1, d);
  for (let px = f.head.x; px < x - 2; px++) {
    d.set(px, y, 'K');
    d.set(px, y + 1, 'k');
  }
};

// ─── Round the neck ──────────────────────────────────────────────────────────────────────────────

/** A band round the neck; `letter` picks the thread at a pixel. */
const band = (d: Dresser, f: Fit, letter: (x: number, y: number) => string): void => {
  f.neck.forEach(([y, from, to], i) => {
    for (let x = from; x <= to; x++) d.set(x, y, letter(to - x, i));
  });
};

/** A scarf: the band, a knot at the throat and an end that hangs over the breast. */
const scarf = (thread: (x: number, y: number) => string, fringe: string) => (d: Dresser, f: Fit): void => {
  band(d, f, thread);
  const [, , to] = f.neck[1];
  const x = to - 3;
  const y = f.neck[1][0] + 1;
  const long = f === DUCKLING ? 2 : 3;
  for (let i = 0; i < long; i++) for (let k = 0; k < 3; k++) d.set(x + k, y + i, thread(k, i + 2));
  for (let k = 0; k < 3; k += 2) d.set(x + k, y + long, fringe);
};

const collar = (d: Dresser, f: Fit, letter: string): void => {
  const [y, from, to] = f.neck[1];
  for (let x = from; x <= to; x++) d.set(x, y, letter);
};

const bowTie = (d: Dresser, f: Fit): void => {
  collar(d, f, 'k');
  each(['RR...RR', 'RrRkRrR', 'RrRkRrR', 'RR...RR'], f.throat.x - 3, f.throat.y - 1, d);
};

const bandana = (d: Dresser, f: Fit): void => {
  band(d, f, () => 'R');
  const [y, , to] = f.neck[1];
  each(['RRRRRR', '.RRRR.', '..RR..'], to - 6, y + 1, d);
  for (const [px, py] of [[to - 5, y], [to - 2, y], [to - 4, y + 1], [to - 1, y - 1], [to - 3, y + 2]] as const) d.set(px, py, 'W');
};

const bell = (d: Dresser, f: Fit): void => {
  collar(d, f, 'R');
  each(['.SS.', 'SWSs', 'SSSs', 'sKKs'], f.throat.x - 2, f.throat.y + 1, d);
};

const chain = (d: Dresser, f: Fit): void => {
  band(d, f, (x, y) => ((x + y) % 2 === 0 ? 'G' : 'b'));
  each(['.bbb.', 'bGWGb', 'bGGGb', '.bbb.'], f.throat.x - 3, f.throat.y + 1, d);
};

const medal = (d: Dresser, f: Fit): void => {
  const { x, y } = f.throat;
  const [, from] = f.neck[1];
  for (let px = from; px < x - 2; px++) d.set(px, y, 'B');
  // The disc has to end above the water.
  const room = f.water - y;
  each(room >= 7 ? ['BB..RR', 'BBWRR.', '.BWR..', '.bbb..', 'bGGGb.', 'bGWGb.', '.bbb..'] : ['BBWRR.', '.bbb..', 'bGWGb.', '.bbb..'], x - 3, y, d);
};

// ─── Clothes ─────────────────────────────────────────────────────────────────────────────────────

const SKIN = /[YyBF]/;
const WING = /[Ww]/;

/** Dyes the torso; `sleeve` is what the wing gets (nothing: it stays bare, in front of the cloth). */
const cloth = (d: Dresser, f: Fit, from: number, paint: (x: number, y: number) => string | undefined, sleeve?: (x: number, y: number, letter: string) => string): void =>
  d.dye((x, y, ch) => {
    if (WING.test(ch)) return sleeve?.(x, y, ch);
    return y >= f.torso.top && x >= from && SKIN.test(ch) ? paint(x, y) : undefined;
  });

const frontOf = (f: Fit, y: number): number => f.front[Math.min(f.front.length - 1, Math.max(0, y - f.torso.top))]!;

const trousers = (d: Dresser, f: Fit): void => {
  cloth(d, f, f.torso.from - 2, (_x, y) => (y < f.waist ? undefined : y === f.waist ? 'n' : 'D'));
  // The braces: one over the shoulder to the breast, one down the back. A button holds each.
  const x = frontOf(f, f.waist);
  for (let i = 1; i <= 3; i++) for (let k = 0; k < 2; k++) d.set(x - i + k, f.waist - i, 'R');
  d.set(x, f.waist, 'G');
  d.set(x - 1, f.waist, 'G');
  const back = f.torso.from + 4;
  for (let y = f.torso.top; y < f.waist; y++) for (let k = 0; k < 2; k++) if (d.at(back + k + (f.waist - y - 1), y) !== '.') d.set(back + k + (f.waist - y - 1), y, 'R');
};

const hiVis = (d: Dresser, f: Fit): void => {
  const x0 = frontOf(f, f.belt) - 2;
  cloth(d, f, f.torso.from, (x, y) => (y === f.belt || x === x0 || x === x0 + 1 ? 'L' : 'O'));
};

const sailor = (d: Dresser, f: Fit): void => {
  const thread = (_x: number, y: number): string => ((y - f.torso.top) % 2 === 0 ? 'W' : 'N');
  cloth(d, f, f.torso.from - 1, thread, (_x, y, ch) => (ch === 'w' ? 'n' : (y - f.torso.top) % 2 === 0 ? 'N' : 'W'));
  const [y, from, to] = f.neck[1];
  for (let x = from; x <= to; x++) d.set(x, y, 'N');
};

const raincoat = (d: Dresser, f: Fit): void => {
  cloth(d, f, f.torso.from - 1, (x, y) => (x === frontOf(f, y) - 1 ? 'g' : x === frontOf(f, y) + 1 && y % 2 === 0 ? 'W' : 'G'), (_x, _y, ch) => (ch === 'w' ? 'd' : 'g'));
  // The hood lies on the shoulders.
  const [y, from] = f.neck[1];
  each(['.GGG', 'GGgG', '.GGG'], from - 3, y - 1, d);
};

const tuxedo = (d: Dresser, f: Fit): void => {
  cloth(
    d,
    f,
    f.torso.from - 1,
    (x, y) => {
      const front = frontOf(f, y);
      if (x < front) return x === front - 1 && y < f.belt ? 'k' : 'K';
      return x === f.throat.x + 1 && (y === f.waist || y === f.waist + 2) ? 'K' : 'W';
    },
    (_x, _y, ch) => (ch === 'w' ? 'K' : 'k'),
  );
  // Its own small tie, for a neck with nothing on.
  each(['K.K', 'KKK', 'K.K'], f.throat.x - 1, f.throat.y - 1, d);
};

const cape = (d: Dresser, f: Fit): void => {
  f.drape.forEach(([y, from, to], i) => {
    for (let x = from; x <= to; x++) d.set(x, y, x >= to - 1 || (x + i) % 5 === 0 ? 'r' : 'R');
  });
  const [y, from, to] = f.neck[1];
  for (let x = from; x <= to; x++) d.set(x, y, 'R');
  d.set(to - 1, y, 'G');
};

const backpack = (d: Dresser, f: Fit): void => {
  const { x, y } = f.pack;
  each(['..BBBB..', '.BBBBBB.', '.BGGGGB.', '.BBBBBB.', 'NBNNNNBN', 'NBNBBNBN', '.BNNNNB.', '.bbbbbb.'], x - 7, y - 7, d);
  // A strap over the shoulder and down the breast.
  const top = f.torso.top;
  for (let i = 0; i < 3; i++) d.set(x + 2 + i, top + i, 'N');
  d.set(x + 1, top, 'N');
};

/** Seen from the side a swim ring is a tube with round ends. */
const swimRing = (d: Dresser, f: Fit): void => {
  const from = f.torso.from - 6;
  const to = f.torso.to + 2;
  const top = f.water - 4;
  for (let i = 0; i < 5; i++) {
    const cut = i === 0 || i === 4 ? 2 : i === 1 ? 1 : 0;
    for (let x = from + cut; x <= to - cut; x++) {
      const red = Math.floor((to - x + 1) / 5) % 2 === 0;
      d.set(x, top + i, i === 0 ? (red ? 'P' : 'W') : i >= 3 ? (red ? 'r' : 'w') : red ? 'R' : 'W');
    }
  }
};

// ─── Pictures of a thing alone ───────────────────────────────────────────────────────────────────

/** Seen from the front, as they would lie on a shelf; hats need none, they are cut from the duck. */
const ICONS: Readonly<Record<string, readonly string[]>> = {
  headphones: ['...KKKKK...', '..KkkkkkK..', '.KK.....KK.', '.K.......K.', 'RRK.....KRR', 'RrK.....KrR', 'RRK.....KRR'],
  'round-glasses': ['.KKK...KKK.', 'KLL.K.KLL.K', 'KL..KKKL..K', 'K...K.K...K', '.KKK...KKK.'],
  'eye-patch': ['K.........K', '.KK.....KK.', '...KKKKK...', '...KkKKK...', '...KKKKK...', '....KKK....'],
  '3d-glasses': ['WWWWWWWWWWW', 'WRRRWWWBBBW', 'WRRRW.WBBBW', 'WWWWW.WWWWW'],
  shades: ['KKKKKKKKKKK', 'KkWKKKKkWKK', 'KkKKK.KkKKK', '.KKK...KKK.'],
  'heart-glasses': ['PP.PP.PP.PP', 'PWPPPpPWPPP', 'PPPPP.PPPPP', '.PPP...PPP.', '..P.....P..'],
  goggles: ['..OOOOOOOOO..', 'KOBBBBBBBBBOK', 'kOBWBBBBBWBOk', 'KObbbbObbbbOK', '..OOOO.OOOO..'],
  monocle: ['.GGG...', 'GLL.G..', 'GL..G..', 'G...Gg.', '.GGG..G', '......g', '.....G.', '......g'],
  'red-scarf': ['..RRRRRRR..', '.RRrrrrrRR.', '.RRRRRRRRR.', '..RRRRRRR..', '.....RRR...', '.....RRR...', '.....RRR...', '.....r.r...'],
  'striped-scarf': ['..BBWWBBW..', '.BBWWBBWWB.', '.BBWWBBWWB.', '..BWWBBWW..', '.....BBB...', '.....WWW...', '.....BBB...', '.....W.W...'],
  'check-scarf': ['..GDGDGDG..', '.GDGDGDGDG.', '.DGDGDGDGD.', '..GDGDGDG..', '.....DGD...', '.....GDG...', '.....DGD...', '.....L.L...'],
  bandana: ['RR.......RR', '.RRRRRRRRR.', '.RWRRWRRWR.', '..RRRRRRR..', '...RWRWR...', '....RRR....', '.....R.....'],
  'bow-tie': ['RR.....RR', 'RRRR.RRRR', 'RrRRkRRrR', 'RrRRkRRrR', 'RRRR.RRRR', 'RR.....RR'],
  bell: ['RRRRRRR', '...s...', '..SSS..', '.SWSSs.', '.SWSSs.', '.SSSSs.', 'SSSSSSs', '...K...'],
  'gold-chain': ['G.....G', 'b.....b', 'G.....G', '.b...b.', '..GbG..', '.bGGGb.', '.GGWGG.', '.bGGGb.', '...G...'],
  medal: ['BB...RR', 'BBB.RRR', '.BBWRR.', '..BWR..', '..bbb..', '.bGGGb.', '.bGWGb.', '.bGGGb.', '..bbb..'],
  trousers: ['..R.....R..', '..R.....R..', '..R.....R..', '.nGnnnnnGn.', '.DDDDDDDDD.', '.DDDDDDDDD.', '.DDDDnDDDD.', '.DDDD.DDDD.', '.DDDD.DDDD.', '.nnnn.nnnn.'],
  'hi-vis': ['.OO...OO.', 'OOLO.OLOO', 'OOLO.OLOO', 'OOLOOOLOO', 'LLLLOLLLL', 'LLLLOLLLL', 'OOLOOOLOO', 'OOLOOOLOO'],
  'sailor-shirt': ['...NW.WN...', '.WWWNNNWWW.', 'NNNNNNNNNNN', 'WWWWWWWWWWW', 'NN.NNNNN.NN', 'W..WWWWW..W', '...NNNNN...', '...WWWWW...', '...NNNNN...'],
  backpack: ['...NNNN...', '..BBBBBB..', '.BBBBBBBB.', '.BGGGGGGB.', '.BBBBBBBB.', 'NBNNNNNNBN', 'NBNBBBBNBN', 'NBNBGGBNBN', '.BNNNNNNB.', '.bbbbbbbb.'],
  'swim-ring': ['...PPWWWPP...', '.RRRRWWWRRRR.', 'RRRRRWWWRRRRR', 'WWWW.....WWWW', 'WWW.......WWW', 'WWWW.....WWWW', 'RRRRRWWWRRRRR', '.rrrrwwwrrrr.', '...rrwwwrr...'],
  raincoat: ['....GGG....', '...GgggG...', '...GgggG...', '.GGGGgGGGG.', 'GGGGGgGGGGG', 'GG.GWgGG.GG', 'G..GGgGG..G', '...GWgGG...', '..GGGgGGG..', '..GGWgGGG..'],
  cape: ['...RRGRR...', '..RRRRRRR..', '..RRrRrRR..', '.RRRrRrRRR.', '.RRrRRRrRR.', '.RRrRRRrRR.', 'RRrRRRRRrRR', 'RRrRRRRRrRR', 'Rr.RR.RR.rR'],
  tuxedo: ['..kKW.WKk..', '.KKkKWKkKK.', 'KKKkKKKkKKK', 'KKKkKWKkKKK', 'KK.KkWkK.KK', 'KK.KKkKK.KK', 'K..KKKKK..K', '...KKkKK...', '...KK.KK...'],
};

/** Everything there is to wear. */
const ART: ReadonlyMap<string, WearArt> = new Map(
  Object.entries<WearArt>({
    beanie: { slot: 'head', colors: { R: RED, r: WINE, W: WHITE, w: CLOUD }, draw: BEANIE },
    'party-hat': { slot: 'head', colors: { P: PINK, T: BLUE, G: GOLD, W: WHITE }, draw: PARTY },
    'straw-hat': { slot: 'head', colors: { S: STRAW, s: WICKER, R: RED }, draw: STRAW_HAT },
    headphones: { slot: 'head', colors: { K: SLATE, k: STEEL, R: RED, r: WHITE }, draw: headphones },
    'propeller-cap': { slot: 'head', colors: { R: RED, Y: GOLD, B: BLUE, g: STEEL, G: GREEN }, draw: PROPELLER },
    'chef-hat': { slot: 'head', colors: { W: WHITE, w: CLOUD }, draw: CHEF },
    'flower-crown': { slot: 'head', colors: { P: PINK, Y: GOLD, W: WHITE, S: VIOLET, L: GREEN }, draw: FLOWERS },
    'pirate-hat': { slot: 'head', colors: { K: COAL, W: WHITE, G: GOLD }, draw: PIRATE },
    'wizard-hat': { slot: 'head', colors: { V: VIOLET, v: PLUM, s: GOLD, G: GOLD }, draw: WIZARD },
    'top-hat': { slot: 'head', colors: { K: COAL, k: SLATE, R: RED }, draw: TOP_HAT },
    crown: { slot: 'head', colors: { G: GOLD, g: BRASS, R: RED, B: BLUE }, draw: CROWN },

    'round-glasses': { slot: 'eyes', colors: { K: COAL, L: WHITE }, draw: roundGlasses },
    'eye-patch': { slot: 'eyes', colors: { K: COAL, k: SLATE }, draw: eyePatch },
    '3d-glasses': { slot: 'eyes', colors: { W: WHITE, R: RED, B: BLUE }, draw: threeD },
    shades: { slot: 'eyes', colors: { K: COAL, k: STEEL, W: WHITE }, draw: shades },
    'heart-glasses': { slot: 'eyes', colors: { P: PINK, p: ROSE, W: WHITE }, draw: heartGlasses },
    goggles: { slot: 'eyes', colors: { O: ORANGE, B: SKY, b: BLUE, W: WHITE, K: COAL, k: SLATE }, draw: goggles },
    monocle: { slot: 'eyes', colors: { G: GOLD, g: BRASS, L: WHITE }, draw: monocle },

    'red-scarf': { slot: 'neck', colors: { R: RED, r: WINE }, draw: scarf((x, y) => (y === 1 && x % 3 === 0 ? 'r' : 'R'), 'r') },
    'striped-scarf': { slot: 'neck', colors: { B: NAVY, W: WHITE }, draw: scarf((_x, y) => (y % 2 === 0 ? 'B' : 'W'), 'B') },
    'check-scarf': { slot: 'neck', colors: { G: GREEN, D: FOREST, L: LIME }, draw: scarf((x, y) => ((x + y) % 2 === 0 ? 'G' : 'D'), 'L') },
    bandana: { slot: 'neck', colors: { R: RED, W: WHITE }, draw: bandana },
    'bow-tie': { slot: 'neck', colors: { R: RED, r: WINE, k: COAL }, draw: bowTie },
    bell: { slot: 'neck', colors: { R: RED, S: CLOUD, s: STEEL, W: WHITE, K: COAL }, draw: bell },
    'gold-chain': { slot: 'neck', colors: { G: GOLD, b: BROWN, W: WHITE }, draw: chain },
    medal: { slot: 'neck', colors: { B: BLUE, R: RED, G: GOLD, b: BROWN, W: WHITE }, draw: medal },

    trousers: { slot: 'body', colors: { D: BLUE, n: NAVY, R: RED, G: GOLD }, draw: trousers },
    'hi-vis': { slot: 'body', colors: { O: ORANGE, L: LIME }, draw: hiVis },
    'sailor-shirt': { slot: 'body', colors: { W: WHITE, N: NAVY, n: BLUE }, draw: sailor },
    backpack: { slot: 'body', colors: { B: GREEN, b: FOREST, N: BROWN, G: GOLD }, draw: backpack },
    'swim-ring': { slot: 'body', colors: { R: RED, r: WINE, P: PINK, W: WHITE, w: CLOUD }, draw: swimRing },
    raincoat: { slot: 'body', colors: { G: GREEN, g: FOREST, d: FOREST, W: WHITE }, draw: raincoat },
    cape: { slot: 'body', colors: { R: RED, r: WINE, G: GOLD }, draw: cape },
    tuxedo: { slot: 'body', colors: { K: COAL, k: SLATE, W: WHITE }, draw: tuxedo },
  }),
);

/** Every id there is a picture for, with its place. */
export const WEAR_IDS: readonly { readonly id: string; readonly slot: WearSlot }[] = Object.freeze([...ART].map(([id, a]) => Object.freeze({ id, slot: a.slot })));

// ─── On the duck ─────────────────────────────────────────────────────────────────────────────────

/** The things of `wear` this build has a picture for, in the order they are put on. */
export function wornThings(wear: DuckWear | undefined): readonly { readonly slot: WearSlot; readonly id: string }[] {
  if (wear === undefined) return [];
  return WEAR_SLOTS.flatMap((slot) => {
    const id = wear[slot];
    return id !== undefined && ART.get(id)?.slot === slot ? [{ slot, id }] : [];
  });
}

/** A thing's letter in the picture of a dressed duck: the four places never share one with each other or with the duck. */
const stitched = (slot: WearSlot, letter: string): string => String.fromCharCode(0xe000 + WEAR_SLOTS.indexOf(slot) * 128 + letter.charCodeAt(0));

/** Puts `id` on: `set` draws one stitched pixel, `at` reads the duck's own letters, `up` says where a raised wing is. */
export function putOn(id: string, stage: DuckStageId, duck: { readonly at: (x: number, y: number) => string; readonly up: (x: number, y: number) => boolean; readonly pixels: readonly (readonly [number, number])[]; readonly set: (x: number, y: number, letter: string) => void }): void {
  const art = ART.get(id);
  if (art === undefined) return;
  const { slot } = art;
  const put = (x: number, y: number, letter: string): void => duck.set(x, y, stitched(slot, letter));
  const behind = slot === 'body' || slot === 'neck';
  art.draw(
    {
      at: duck.at,
      set: (x, y, letter) => {
        if (!behind || !duck.up(x, y)) put(x, y, letter);
      },
      dye: (paint) => {
        for (const [x, y] of duck.pixels) {
          const letter = paint(x, y, duck.at(x, y));
          if (letter !== undefined) put(x, y, letter);
        }
      },
    },
    FITS[stage],
  );
}

/** How far a colour of a thing is kept from the background: enough to see where it ends. */
const SEEN = 1.7;

/** The colours of what `wear` puts into the picture of a dressed duck, kept off the ground it is drawn on. */
export function wearColors(t: ThemeTokens, wear: DuckWear | undefined, ground: Color = t.surface.base, seen: number = SEEN): Readonly<Record<string, Color>> {
  const out: Record<string, Color> = {};
  for (const { slot, id } of wornThings(wear)) {
    for (const [letter, dye] of Object.entries(ART.get(id)!.colors)) out[stitched(slot, letter)] = readableOn(c(dye), ground, t.text.primary, seen) ?? c(dye);
  }
  return out;
}

const icons = new Map<string, readonly string[]>();

/** The picture of a thing alone (at most 13 × 10); its colours are `wearColors(t, { [slot]: id })`. */
export function wearIcon(id: string): readonly string[] {
  const art = ART.get(id);
  if (art === undefined) return [];
  let rows = icons.get(id);
  if (rows === undefined) {
    const drawn = Object.hasOwn(ICONS, id) ? ICONS[id]! : cutOut(art);
    icons.set(id, (rows = drawn.map((r) => [...r].map((ch) => (ch === '.' ? ch : stitched(art.slot, ch))).join(''))));
  }
  return rows;
}

/** A thing's own pixels on the grown duck, cut to their edges. */
function cutOut(art: WearArt): readonly string[] {
  const px = new Map<string, string>();
  const [xs, ys]: [number[], number[]] = [[], []];
  const set = (x: number, y: number, letter: string): void => {
    px.set(`${x},${y}`, letter);
    xs.push(x);
    ys.push(y);
  };
  art.draw({ at: () => '.', set, dye: () => {} }, GROWN);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  return Array.from({ length: Math.max(...ys) - y0 + 1 }, (_, y) => Array.from({ length: Math.max(...xs) - x0 + 1 }, (_, x) => px.get(`${x + x0},${y + y0}`) ?? '.').join(''));
}
