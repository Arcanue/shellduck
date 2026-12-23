/**
 * Where everything goes in a view of any size: the picture (the balloon ride), the word, the
 * on-screen keyboard, the word offers and the two action buttons.
 *
 * Pure in the view size, and independent of the terminal's glyphs and colours, so a click maps back
 * to exactly the key that was drawn there on every terminal. The simulation resolves clicks through
 * this file (module-state.ts `point`), the renderer draws into the same rects.
 *
 * Three arrangements:
 * - 'side': the picture on the left, the play column on the right (56 columns or more).
 * - 'stack': the picture on top, the play column under it (narrow views).
 * - 'mini': the picture and the word only (picker previews smaller than the game's minimum).
 *
 * The play column, top to bottom: the score, the clue line, the word, one line for what just happened
 * (or the balloons left), the keyboard (or the six word offers, in the same block), the action row.
 * Keys come in three sizes. Beside the column the picture has the view's full height.
 */

import type { Rect } from '../../engine/contracts/index.js';

/** The on-screen keyboard's rows. */
export const KEY_ROWS: readonly string[] = Object.freeze(['qwertyuiop', 'asdfghjkl', 'zxcvbnm']);
/** Word offers a setter chooses from. */
export const OFFER_SLOTS = 6;

/** Click targets as numbers: a letter is its index (a = 0), then the offers, then the two action slots. */
export const T_NONE = -1;
export const T_OFFER = 32;
export const T_ACTION = 48;

/** What the keyboard block shows, which decides what a click on it means. */
export type BoardPanel = 'keys' | 'offers' | 'none';

export interface HmLayout {
  readonly cols: number;
  readonly rows: number;
  readonly kind: 'side' | 'stack' | 'mini';
  /** Row of the score, over the clue line, or undefined. */
  readonly header: number | undefined;
  /** The picture. */
  readonly scene: Rect;
  /** The play column. */
  readonly main: Rect;
  /** Row of the clue line (category), or undefined. */
  readonly clue: number | undefined;
  /** Rows the word's tiles are centred in. */
  readonly word: Rect;
  /** Row under the word: what just happened, or the balloons left; undefined without a play column. */
  readonly info: number | undefined;
  /** The keyboard block (the offers use the same block). */
  readonly board: Rect;
  /** Key size and spacing. */
  readonly keyW: number;
  readonly keyH: number;
  readonly gapX: number;
  readonly gapY: number;
  /** One rect per letter, index = letter (a = 0). Empty rects in 'mini'. */
  readonly keys: readonly Rect[];
  /** One rect per word offer (two columns, three rows, row-major). */
  readonly offers: readonly Rect[];
  /** The two action buttons under the keyboard. */
  readonly actions: readonly [Rect, Rect];
}

interface Kit {
  readonly keyW: number;
  readonly keyH: number;
  readonly gapX: number;
  readonly gapY: number;
  /** Rows of the word area and of an action button. */
  readonly wordH: number;
  readonly actionH: number;
  /** Blank rows between the column's parts. */
  readonly gap: number;
  /** Width of the play column. */
  readonly mainW: number;
  /** Narrowest picture this kit accepts beside it. */
  readonly sceneMin: number;
}

const kit = (keyW: number, keyH: number, gapX: number, gapY: number, wordH: number, actionH: number, gap: number, mainW: number, sceneMin: number): Kit =>
  Object.freeze({ keyW, keyH, gapX, gapY, wordH, actionH, gap, mainW, sceneMin });

/** Large keys (7×3), a five-row word in the pixel font. */
const KIT_L = kit(7, 3, 2, 1, 5, 3, 1, 92, 40);
/** Medium keys (5×3), boxed letters. */
const KIT_M = kit(5, 3, 1, 0, 3, 1, 1, 63, 30);
/** Small keys with air between the rows, wide and narrow columns. */
const KIT_S = kit(3, 1, 1, 1, 2, 1, 1, 47, 22);
const KIT_S_NARROW = kit(3, 1, 1, 1, 2, 1, 1, 39, 16);
/** Small keys packed tight, for short views. */
const KIT_XS = kit(3, 1, 1, 0, 1, 1, 0, 47, 22);
const KIT_XS_NARROW = kit(3, 1, 1, 0, 1, 1, 0, 39, 16);

const SIDE_KITS: readonly Kit[] = Object.freeze([KIT_L, KIT_M, KIT_S, KIT_S_NARROW, KIT_XS, KIT_XS_NARROW]);

const boardW = (k: Kit): number => 10 * k.keyW + 9 * k.gapX;
const boardH = (k: Kit): number => 3 * k.keyH + 2 * k.gapY;
/** Rows of the play column: clue, word, info, keyboard, actions, with the kit's gaps between. */
const mainH = (k: Kit): number => 1 + k.wordH + 1 + boardH(k) + k.actionH + 4 * k.gap;
/**
 * Rows kept above and below the column: the score's, and air. Clicks reach the simulation as cells of
 * the view, also from the other side of a LAN match, so these stay as they are.
 */
const chrome = (k: Kit): number => (k.gap > 0 ? 2 : 1);

const EMPTY: Rect = Object.freeze({ x: 0, y: 0, width: 0, height: 0 });
const NO_KEYS: readonly Rect[] = Object.freeze(Array.from({ length: 26 }, () => EMPTY));
const NO_OFFERS: readonly Rect[] = Object.freeze(Array.from({ length: OFFER_SLOTS }, () => EMPTY));

const A = 97;

/** The play column's parts for `k`, with the column's top-left at (x, y). */
function column(k: Kit, x: number, y: number, width: number): Pick<HmLayout, 'main' | 'clue' | 'word' | 'info' | 'board' | 'keyW' | 'keyH' | 'gapX' | 'gapY' | 'keys' | 'offers' | 'actions'> {
  const bw = boardW(k);
  const bh = boardH(k);
  const bx = x + Math.max(0, Math.floor((width - bw) / 2));
  const clue = y;
  const wordY = clue + 1 + k.gap;
  const info = wordY + k.wordH + k.gap;
  const by = info + 1 + k.gap;
  const ay = by + bh + k.gap;
  const keys: Rect[] = new Array<Rect>(26);
  KEY_ROWS.forEach((row, r) => {
    const rowW = row.length * k.keyW + (row.length - 1) * k.gapX;
    const rx = bx + Math.floor((bw - rowW) / 2);
    for (let i = 0; i < row.length; i++) {
      keys[row.charCodeAt(i) - A] = Object.freeze({ x: rx + i * (k.keyW + k.gapX), y: by + r * (k.keyH + k.gapY), width: k.keyW, height: k.keyH });
    }
  });
  const half = Math.floor((bw - 1) / 2);
  const offers: Rect[] = [];
  for (let i = 0; i < OFFER_SLOTS; i++) {
    offers.push(Object.freeze({ x: bx + (i % 2) * (half + 1), y: by + Math.floor(i / 2) * (k.keyH + k.gapY), width: half, height: k.keyH }));
  }
  const actions: [Rect, Rect] = [Object.freeze({ x: bx, y: ay, width: half, height: k.actionH }), Object.freeze({ x: bx + half + 1, y: ay, width: half, height: k.actionH })];
  return {
    main: Object.freeze({ x, y, width, height: mainH(k) }),
    clue,
    word: Object.freeze({ x, y: wordY, width, height: k.wordH }),
    info,
    board: Object.freeze({ x: bx, y: by, width: bw, height: bh }),
    keyW: k.keyW,
    keyH: k.keyH,
    gapX: k.gapX,
    gapY: k.gapY,
    keys: Object.freeze(keys),
    offers: Object.freeze(offers),
    actions: Object.freeze(actions) as readonly [Rect, Rect],
  };
}

function side(cols: number, rows: number, k: Kit): HmLayout {
  // Short views have the score only when a row is spare.
  const top = k.gap > 0 ? 2 : rows >= mainH(k) + 2 ? 1 : 0;
  const bottom = chrome(k);
  const availH = rows - top - bottom;
  const room = cols - k.mainW - 1;
  // A very wide window does not stretch the picture into a panorama: the spare columns go outside.
  const sceneW = Math.min(room, Math.max(k.sceneMin, Math.round(availH * 2.6)));
  const margin = Math.floor((room - sceneW) / 2);
  const mainY = top + Math.floor((availH - mainH(k)) / 2);
  return Object.freeze({
    cols,
    rows,
    kind: 'side' as const,
    header: top > 0 ? Math.max(0, mainY - 2) : undefined,
    scene: Object.freeze({ x: margin, y: 0, width: sceneW, height: rows }),
    ...column(k, margin + sceneW + 1, mainY, k.mainW),
  });
}

function stack(cols: number, rows: number): HmLayout {
  const top = rows >= 16 ? 1 : 0;
  // The roomier column once the picture still keeps eight rows above it.
  const k = rows - top - 1 - mainH(KIT_S_NARROW) >= 8 ? KIT_S_NARROW : KIT_XS_NARROW;
  const sceneH = rows - top - 1 - mainH(k);
  return Object.freeze({
    cols,
    rows,
    kind: 'stack' as const,
    header: top > 0 ? 0 : undefined,
    scene: Object.freeze({ x: 0, y: top, width: cols, height: sceneH }),
    ...column(k, Math.floor((cols - k.mainW) / 2), top + sceneH, k.mainW),
  });
}

function mini(cols: number, rows: number): HmLayout {
  const wordRow = rows >= 3 && cols >= 8;
  return Object.freeze({
    cols,
    rows,
    kind: 'mini' as const,
    header: undefined,
    scene: Object.freeze({ x: 0, y: 0, width: cols, height: wordRow ? rows - 1 : rows }),
    main: EMPTY,
    clue: undefined,
    word: wordRow ? Object.freeze({ x: 0, y: rows - 1, width: cols, height: 1 }) : EMPTY,
    info: undefined,
    board: EMPTY,
    keyW: 0,
    keyH: 0,
    gapX: 0,
    gapY: 0,
    keys: NO_KEYS,
    offers: NO_OFFERS,
    actions: Object.freeze([EMPTY, EMPTY]) as readonly [Rect, Rect],
  });
}

function build(cols: number, rows: number): HmLayout {
  for (const k of SIDE_KITS) {
    const needRows = mainH(k) + (k.gap > 0 ? 2 * chrome(k) : 1);
    if (cols >= k.mainW + 1 + k.sceneMin && rows >= needRows) return side(cols, rows, k);
  }
  if (cols >= KIT_XS_NARROW.mainW && rows >= mainH(KIT_XS_NARROW) + 1 + 4) return stack(cols, rows);
  return mini(cols, rows);
}

/** A few recent layouts, by size: a pure memo (the same size always gives the same frozen layout). */
const MEMO = new Map<number, HmLayout>();
const MEMO_MAX = 8;

/** The layout for a `cols × rows` view. */
export function hmLayout(cols: number, rows: number): HmLayout {
  const c = Math.max(1, Math.min(4096, Math.floor(cols) || 1));
  const r = Math.max(1, Math.min(4096, Math.floor(rows) || 1));
  const key = c * 8192 + r;
  const hit = MEMO.get(key);
  if (hit !== undefined) return hit;
  const lay = build(c, r);
  if (MEMO.size >= MEMO_MAX) MEMO.delete(MEMO.keys().next().value as number);
  MEMO.set(key, lay);
  return lay;
}

function inside(r: Rect, x: number, y: number): boolean {
  return r.width > 0 && r.height > 0 && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
}

/**
 * The target under view cell (x, y): a letter (0–25) when the block shows the keyboard, an offer
 * (`T_OFFER + i`) when it shows the offers, an action slot (`T_ACTION + 0 | 1`), or `T_NONE`.
 */
export function targetAt(lay: HmLayout, panel: BoardPanel, x: number, y: number): number {
  if (inside(lay.actions[0], x, y)) return T_ACTION;
  if (inside(lay.actions[1], x, y)) return T_ACTION + 1;
  if (panel === 'keys') {
    for (let i = 0; i < 26; i++) if (inside(lay.keys[i]!, x, y)) return i;
  } else if (panel === 'offers') {
    for (let i = 0; i < OFFER_SLOTS; i++) if (inside(lay.offers[i]!, x, y)) return T_OFFER + i;
  }
  return T_NONE;
}

/** The largest tile (width, height, gap) in which a word of `length` letters fits the word area. */
export function tileFor(lay: Pick<HmLayout, 'word'>, length: number, big: boolean): { readonly w: number; readonly h: number; readonly gap: number } {
  const n = Math.max(1, length);
  const fits = (w: number, gap: number): boolean => n * w + (n - 1) * gap <= lay.word.width;
  if (big && lay.word.height >= 5) for (const [w, gap] of [[7, 2], [7, 1], [6, 1]] as const) if (fits(w, gap)) return { w, h: 5, gap };
  if (lay.word.height >= 3 && fits(5, 1)) return { w: 5, h: 3, gap: 1 };
  if (lay.word.height >= 2 && fits(3, 1)) return { w: 3, h: 2, gap: 1 };
  if (fits(3, 1)) return { w: 3, h: 1, gap: 1 };
  if (fits(1, 1)) return { w: 1, h: 1, gap: 1 };
  return { w: 1, h: 1, gap: 0 };
}
