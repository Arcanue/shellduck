/**
 * Where everything goes at the pond table, for a view of any size. Pure in (view size, players, the
 * local seat), so a click maps back to the control that was drawn there without knowing the glyph
 * tier or the state.
 *
 * Full layout (56×18 and up, so that it fits the play view of a 60×20 window):
 *
 *   the other ducks behind the far edge of the table: a bubble, the duck, its cup, name and dice left
 *   the felt in the middle: the bid on the table, whose turn, the reveal and the verdict
 *   the near rail: your dice on the left, the bid wheel and the buttons on the right
 *
 * The table is at most TABLE_W wide and stands in the middle of a wider view. From 100×36 the ducks,
 * the dice and the bid are drawn large. Below 56×18 (picker previews, a squeezed window) the compact
 * layout lists the seats one per row instead.
 */

import type { Rect } from '../../engine/contracts/index.js';
import { rectContains } from '../../engine/contracts/index.js';

/** The widest the table gets, in columns. */
export const TABLE_W = 176;

/** The smallest view that gets the table (meta.minCols × meta.minRows). */
export const MIN_TABLE_W = 56;
export const MIN_TABLE_H = 18;

export type DieSize = 'tiny' | 'small' | 'medium' | 'large';

/** One seat's card on the top row. */
export interface SeatCard {
  readonly seat: number;
  readonly rect: Rect;
  /** Rows inside the card. */
  readonly bubble: Rect;
  readonly hatY: number;
  readonly headY: number;
  readonly cupY: number;
  readonly cupH: number;
  /** Where the revealed dice lie. */
  readonly diceY: number;
  readonly countY: number;
}

/** The bid wheel's hit targets. */
export interface Wheel {
  readonly rect: Rect;
  readonly qtyUp: Rect;
  readonly qty: Rect;
  readonly qtyDown: Rect;
  readonly faceUp: Rect;
  readonly face: Rect;
  readonly faceDown: Rect;
  readonly bid: Rect;
  readonly bluff: Rect;
  readonly exact: Rect;
  /** All three buttons and the gaps between them: one wide button when there is nothing to bid. */
  readonly wide: Rect;
  /** True when the buttons use their short labels. */
  readonly short: boolean;
  /** The three button labels as drawn (bid, call, exact). */
  readonly labels: readonly [string, string, string];
}

export interface QbLayout {
  readonly cols: number;
  readonly rows: number;
  readonly compact: boolean;
  readonly big: boolean;
  readonly cards: readonly SeatCard[];
  /** The pond in the middle. */
  readonly pond: Rect;
  /** Your duck and dice (undefined when nobody local sits, e.g. attract). */
  readonly hand: Rect | undefined;
  readonly handDie: DieSize;
  /** Columns between your dice (0 only when that is what lets five small dice fit). */
  readonly handGap: number;
  readonly cardDie: DieSize;
  readonly wheel: Wheel | undefined;
  /** The [?] help chip (top-right of the pond). */
  readonly help: Rect | undefined;
}

/** Columns a row of `count` dice of `size` takes (`gap` columns between them: 1, or 0 for small dice). */
export function diceWidth(count: number, size: DieSize, gap = size === 'small' ? 0 : 1): number {
  if (count <= 0) return 0;
  return count * dieWidth(size) + (count - 1) * gap;
}

export function dieWidth(size: DieSize): number {
  return size === 'large' ? 10 : size === 'medium' ? 5 : size === 'small' ? 3 : 1;
}

export function dieHeight(size: DieSize): number {
  return size === 'large' ? 5 : size === 'medium' ? 3 : 1;
}

/** The tallest the pond gets, in rows. */
export const POND_MAX_H = 24;

/** Seats on the top row: everyone but `local`, clockwise from the seat after it. */
export function topSeats(n: number, local: number): number[] {
  const out: number[] = [];
  const start = local >= 0 && local < n ? local : -1;
  for (let k = 1; k <= n; k++) {
    const s = (start + k + n) % n;
    if (s !== local) out.push(s);
  }
  return out;
}

/** The layout for a `cols × rows` view with `n` players, seen from `local` (-1: nobody local). */
export function qbLayout(cols: number, rows: number, n: number, local: number): QbLayout {
  const w = Math.max(1, Math.floor(cols));
  const h = Math.max(1, Math.floor(rows));
  if (w < MIN_TABLE_W || h < MIN_TABLE_H) return compactLayout(w, h);
  const tw = Math.min(w, TABLE_W);
  const ox = Math.floor((w - tw) / 2);
  const big = h >= 36 && tw >= 100;
  const seats = topSeats(n, local);
  const bubbleH = big ? 4 : 3;
  const cupH = big ? 3 : 2;
  const cardH = big ? 17 : 8;
  const cardW = Math.max(big ? 18 : Math.min(12, Math.floor(tw / Math.max(1, seats.length))), Math.min(big ? 44 : 24, Math.floor((tw - 2) / Math.max(1, seats.length))));
  const rowW = cardW * seats.length;
  const x0 = ox + Math.max(0, Math.floor((tw - rowW) / 2));
  const hasHand = local >= 0;
  const narrow = tw < 74;
  let handDie: DieSize = big ? 'large' : narrow ? 'small' : 'medium';
  const cardDie: DieSize = 'small';
  const handH = hasHand ? (big ? 7 : 5) : 0;
  // On tall views the felt stops growing at POND_MAX_H rows and the table gathers in the middle.
  const free = h - handH - cardH - (big ? 3 : 0);
  const spare = Math.max(0, free - POND_MAX_H);
  const top = (big ? 1 : 0) + Math.floor(spare / 2);
  const cards: SeatCard[] = seats.map((seat, i) => {
    const x = x0 + i * cardW;
    const y = top;
    // The words of a card in a view without pictures sit at its foot.
    const foot = y + cardH - 1;
    return {
      seat,
      rect: { x, y, width: cardW - 1, height: cardH },
      bubble: { x, y, width: cardW - 1, height: bubbleH },
      hatY: foot - cupH - 2,
      headY: foot - cupH - 1,
      cupY: foot - cupH,
      cupH,
      diceY: big ? foot - 3 : foot - 1,
      countY: foot,
    };
  });
  const handY = h - Math.ceil(spare / 2) - handH - (big ? 1 : 0);
  const pondY = top + cardH + (big ? 1 : 0);
  const pond: Rect = { x: ox + 1, y: pondY, width: Math.max(1, tw - 2), height: Math.max(3, handY - pondY) };
  let wheel: Wheel | undefined;
  let hand: Rect | undefined;
  let handGap = 1;
  if (hasHand) {
    const short = tw < 84;
    // Narrow tables (the hub's game area at 80x24 is 60 columns) drop the padding inside the
    // buttons so the hand keeps room for five dice beside the wheel.
    const labels = short ? (narrow ? ['BID', 'BLUFF', 'SPOT ON'] : [' BID ', ' BLUFF ', ' SPOT ON ']) : [' BID ', ' BLUFF! ', ' SPOT ON '];
    const btnW = labels.map((l) => l.length + (big ? 6 : 2));
    // The wheel: a number and a die, each between its two arrows. Large: a big number and a big die.
    const qw = big ? 14 : 6;
    // The number has its arrows above and below, the die has its own at its sides: they are the keys.
    const fw = big ? 10 : 3;
    const side = big ? 3 : 2;
    const ww = qw + side + 1 + fw + side + 2 + btnW.reduce((a, b) => a + b + 1, -1);
    const wx = ox + Math.max(0, tw - ww - (big ? 4 : 1));
    const wy = handY + Math.max(0, Math.floor((handH - (big ? 7 : 5)) / 2));
    const mid = wy + (big ? 3 : 2);
    const vh = big ? 5 : 1;
    const vy = big ? wy + 1 : mid;
    const fx = wx + qw + side + 1;
    const buttons: Rect[] = [];
    let cx = fx + fw + side + 2;
    for (const bw of btnW) {
      buttons.push({ x: cx, y: mid - 1, width: bw, height: 3 });
      cx += bw + 1;
    }
    wheel = {
      rect: { x: wx, y: wy, width: ww, height: big ? 7 : 5 },
      qtyUp: { x: wx, y: vy - 1, width: qw, height: 1 },
      qty: { x: wx, y: vy, width: qw, height: vh },
      qtyDown: { x: wx, y: vy + vh, width: qw, height: 1 },
      faceUp: { x: fx + fw, y: vy, width: side, height: vh },
      face: { x: fx, y: vy, width: fw, height: vh },
      faceDown: { x: fx - side, y: vy, width: side, height: vh },
      bid: buttons[0]!,
      bluff: buttons[1]!,
      exact: buttons[2]!,
      wide: { x: buttons[0]!.x, y: buttons[0]!.y, width: buttons[2]!.x + buttons[2]!.width - buttons[0]!.x, height: buttons[0]!.height },
      short,
      labels: [labels[0]!.trim(), labels[1]!.trim(), labels[2]!.trim()],
    };
    hand = { x: ox + 1, y: handY, width: Math.max(1, wx - ox - 2), height: handH };
    // The biggest dice that fit beside the wheel (the dice start four columns in).
    const room = hand.width - 4;
    while (handDie !== 'small' && diceWidth(5, handDie, 1) > room) handDie = handDie === 'large' ? 'medium' : 'small';
    if (handDie === 'small' && diceWidth(5, 'small', 1) > room) {
      if (diceWidth(5, 'small', 0) <= room) handGap = 0;
      else handDie = 'tiny';
    }
  }
  return {
    cols: w,
    rows: h,
    compact: false,
    big,
    cards,
    pond,
    hand,
    handDie,
    handGap,
    cardDie,
    wheel,
    help: { x: Math.max(0, pond.x + pond.width - 4), y: pond.y, width: 3, height: 1 },
  };
}

function compactLayout(w: number, h: number): QbLayout {
  return {
    cols: w,
    rows: h,
    compact: true,
    big: false,
    cards: [],
    pond: { x: 0, y: 0, width: w, height: h },
    hand: undefined,
    handDie: 'small',
    handGap: 1,
    cardDie: 'small',
    wheel: undefined,
    help: undefined,
  };
}

/** True when view cell (x, y) is inside `r`. */
export function inside(r: Rect | undefined, x: number, y: number): boolean {
  return r !== undefined && rectContains(r, x, y);
}

/** What a click at (x, y) hits. */
export type Hit = 'qty-up' | 'qty-down' | 'qty' | 'face-up' | 'face-down' | 'face' | 'bid' | 'bluff' | 'exact' | 'wide' | 'help' | 'pond' | undefined;

/** The control under view cell (x, y). */
export function hitAt(lay: QbLayout, x: number, y: number): Hit {
  const wh = lay.wheel;
  if (wh !== undefined) {
    if (inside(wh.qtyUp, x, y)) return 'qty-up';
    if (inside(wh.qtyDown, x, y)) return 'qty-down';
    if (inside(wh.qty, x, y)) return 'qty';
    if (inside(wh.faceUp, x, y)) return 'face-up';
    if (inside(wh.faceDown, x, y)) return 'face-down';
    if (inside(wh.face, x, y)) return 'face';
    if (inside(wh.bid, x, y)) return 'bid';
    if (inside(wh.bluff, x, y)) return 'bluff';
    if (inside(wh.exact, x, y)) return 'exact';
    if (inside(wh.wide, x, y)) return 'wide';
  }
  if (inside(lay.help, x, y)) return 'help';
  if (inside(lay.pond, x, y)) return 'pond';
  return undefined;
}
