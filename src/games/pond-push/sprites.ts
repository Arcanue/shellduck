/**
 * Pond Push's rubber ducks as pixel maps in colour letters, standing on the ice, in three sizes and
 * three views (to the right, towards the viewer, away). Left is the right view mirrored. Every seat
 * has its own headgear as well as its own colour, so no two teams differ by hue alone.
 *
 *   Y body   y body in shade   h body in light   O beak   K eye   . nothing
 */

export interface DuckSprite {
  readonly width: number;
  readonly height: number;
  readonly rows: readonly string[];
  /** Middle of the head (column) and its top row: where a hat goes. */
  readonly headX: number;
  /** The row between head and body, its first column and its width: where a scarf goes. */
  readonly neck: readonly [row: number, from: number, width: number];
}

const sprite = (headX: number, neck: readonly [number, number, number], ...rows: string[]): DuckSprite =>
  Object.freeze({ width: rows[0]!.length, height: rows.length, rows: Object.freeze(rows), headX, neck });

const mirror = (s: DuckSprite): DuckSprite =>
  sprite(s.width - 1 - s.headX, [s.neck[0], s.width - s.neck[1] - s.neck[2], s.neck[2]], ...s.rows.map((r) => [...r].reverse().join('')));

interface Views {
  readonly right: DuckSprite;
  readonly left: DuckSprite;
  readonly front: DuckSprite;
  readonly back: DuckSprite;
}

const views = (right: DuckSprite, front: DuckSprite, back: DuckSprite): Views => Object.freeze({ right, left: mirror(right), front, back });

const SMALL = views(sprite(1, [2, 0, 3], '.YY.', '.YKO', 'YYY.', 'yYy.'), sprite(1, [2, 0, 3], 'YYY', 'KOK', 'YYY', 'yYy'), sprite(1, [2, 0, 3], 'YYY', 'YYY', 'yYy', 'yyy'));

const MIDDLE = views(
  sprite(3, [3, 2, 3], '..YYY..', '..YKYO.', '..YYYO.', 'YYYYYY.', 'YyyYYYy', '.YYYYy.'),
  sprite(2, [3, 1, 3], '.YYY.', '.KYK.', '.YOY.', 'YYYYY', 'YYYYY', '.yyy.'),
  sprite(2, [3, 1, 3], '.YYY.', '.YYY.', '.YYY.', 'YYyYY', 'YyyyY', '.YYY.'),
);

const LARGE = views(
  sprite(5, [5, 3, 5], '...YYYY....', '..YhYYYY...', '..YYYKYY...', '..YYYYYOOO.', '..YYYYYOO..', 'Y..YYYYY...', 'YYYYYYYYYY.', 'YYyyyYYYYY.', '.YYYYYYYYy.', '..yyyyyyy..'),
  sprite(4, [5, 2, 5], '..YYYYY..', '.YhYYYYY.', '.YKYYYKY.', '.YYOOOYY.', '..YYOYY..', '.YYYYYYY.', 'YYYYYYYYY', 'YYYhhhYYY', '.YYYYYYY.', '..yyyyy..'),
  sprite(4, [5, 2, 5], '..YYYYY..', '.YYYYYYY.', '.YYYYYYY.', '.YYYYYYY.', '..YYYYY..', '.YYYYYYY.', 'YYYyyyYYY', 'YYYYyYYYY', '.YYYYYYY.', '..yyyyy..'),
);

/** The duck for a pond of `scale` pixels per unit (a duck is two units wide), facing direction `dir` (0..15, 0 = east, clockwise). */
export function duckSprite(dir: number, scale: number): DuckSprite {
  // At its smallest a duck is only known by its beak: it always shows one side or the other.
  if (scale < 2) return dir > 4 && dir < 12 ? SMALL.left : SMALL.right;
  const of = scale < 3.6 ? MIDDLE : LARGE;
  // Only the four directions nearest straight down or up show the face or the back.
  if (dir >= 3 && dir <= 5) return of.front;
  if (dir >= 11 && dir <= 13) return of.back;
  return dir > 5 && dir < 11 ? of.left : of.right;
}

/** A duck's outline at a scale, whichever way it looks: cells across at its head and at its body, rows from top to foot, and the row its body starts on. */
export function duckShape(scale: number): { readonly head: number; readonly body: number; readonly height: number; readonly neck: number } {
  return scale < 2 ? { head: 4, body: 4, height: 4, neck: 2 } : scale < 3.6 ? { head: 5, body: 7, height: 6, neck: 3 } : { head: 9, body: 11, height: 10, neck: 5 };
}

/** Rows a seat's headgear stands over its duck's head (the large ducks alone wear any). */
export const HAT_ROWS: readonly number[] = Object.freeze([0, 3, 0, 4]);

/** The large duck looking right: the end card. */
export const PORTRAIT: DuckSprite = LARGE.right;
/** The duck of the HUD's rows. */
export const PIP_DUCK: DuckSprite = SMALL.right;
