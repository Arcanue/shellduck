/**
 * The ducks of Wake Riders on their jet-skis, in three sizes, as pixel maps in colour letters.
 *
 * A rider is wider than its lane so that it can be seen: the front of the ski (the last column of a
 * map that heads right, the last row of one that heads down) is where the rider is; the rest of it
 * lies over its own wake.
 *
 *   H hull   h lit deck   d underside   Y duck   y duck in shade   O beak   K eye   . nothing
 */

import { LEFT, RIGHT, UP } from './arena.js';

export interface RiderSprite {
  readonly width: number;
  readonly height: number;
  readonly rows: readonly string[];
}

const sprite = (...rows: string[]): RiderSprite => Object.freeze({ width: rows[0]!.length, height: rows.length, rows: Object.freeze(rows) });
const mirror = (s: RiderSprite): RiderSprite => sprite(...s.rows.map((r) => [...r].reverse().join('')));

interface Set4 {
  readonly right: RiderSprite;
  readonly left: RiderSprite;
  readonly down: RiderSprite;
  readonly up: RiderSprite;
}

function set(right: RiderSprite, down: RiderSprite, up: RiderSprite): Set4 {
  return Object.freeze({ right, left: mirror(right), down, up });
}

const SMALL = set(sprite('.Y.', 'HHO'), sprite('.Y.', 'HYH', '.O.'), sprite('.O.', 'HYH', '.H.'));

const MIDDLE = set(
  sprite('..YY..', '..YKO.', 'YYYY.h', 'HHHHHH', '.dddd.'),
  sprite('.YYY.', '.KYK.', '.YOY.', 'HyyyH', 'dHHHd', '..H..'),
  sprite('..h..', '.HHH.', 'HYYYH', '.YYY.', '.yYy.', 'dHHHd'),
);

const LARGE = set(
  sprite('...YYY...', '...YKYO..', '...YYYOO.', '.YYYYY...', '.YYYYY...', 'HHHHHHHHH', '.HHHHHHH.', '..ddddd..'),
  sprite('..YYY..', '..YYY..', '.YKYKY.', '.YOOOY.', '.YYYYY.', 'HYYYYYH', 'HHHHHHH', '.HHHHH.', '..HHH..'),
  sprite('...H...', '..HHH..', '.HHHHH.', 'HYYYYYH', '.YYYYY.', '.YYYYY.', '.YYYYY.', 'HHYYYHH', '.HHHHH.'),
);

/** The rider heading `dir` on a pond of `scale` pixels per cell, and how many pixels one of its pixels takes. */
export function riderSprite(dir: number, scale: number): { readonly sprite: RiderSprite; readonly times: number } {
  const of = scale < 1.6 ? SMALL : scale < 2.3 ? MIDDLE : LARGE;
  return { sprite: dir === RIGHT ? of.right : dir === LEFT ? of.left : dir === UP ? of.up : of.down, times: scale >= 4.6 ? 2 : 1 };
}

/** The large duck heading right: the HUD, the title, the winner. */
export const PORTRAIT: RiderSprite = LARGE.right;

/** A duck without its ski, swimming home. */
export const SWIMMER: RiderSprite = sprite('.YY.', '.YKO', 'YYY.', 'yYYy');
export const SMALL_SWIMMER: RiderSprite = sprite('.Y', 'YO');
