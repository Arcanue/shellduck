/**
 * Bread Lobbers' small pictures as maps of colour letters: the ducks on the bank, and the six kinds
 * of bread for the slots under the picture.
 */

import type { Color } from '../../engine/contracts/index.js';
import type { LobArt } from './palette.js';
import type { Pix } from '../../engine/util/pixkit.js';

/** One picture: rows of colour letters, `.` for nothing. */
export type Sprite = readonly string[];

const sprite = (...rows: string[]): Sprite => Object.freeze(rows);

// ─── Bread ───────────────────────────────────────────────────────────────────────────────────────
// R crust, C crumb, S pale shell, D dark, N nut, L cap, W water, h light, F feather, f its shade.

/** The six kinds of bread in rules.ts order, at most 5 × 4 pixels. */
export const BREAD_SMALL: readonly Sprite[] = Object.freeze([
  sprite('RRRRR', 'RCCCR', '.CCC.', '.RRR.'),
  sprite('..S..', '..S..', 'S...S', 'S...S'),
  sprite('.LLL.', 'LLLLL', 'NNNNN', '.NNN.'),
  sprite('..W..', '.WWW.', '.hWW.', '.WWW.'),
  sprite('.....', '.RRRR', 'RSRSR', 'RRRR.'),
  sprite('...FF', '..FfF', '.FfF.', 'f....'),
]);

/** And at most 10 × 8. */
export const BREAD_LARGE: readonly Sprite[] = Object.freeze([
  sprite('.RRRRRR.', 'RCCCCCCR', 'RCCCCCCR', '.RCCCCR.', '.RCCCCR.', '.RCCCCR.', '.RRRRRR.'),
  sprite('...SSS...', '...SDS...', '...SDS...', '....S....', 'SSS...SSS', 'SDS...SDS', 'SDS...SDS', '.S.....S.'),
  sprite('...L...', '.LLLLL.', 'LLLLLLL', 'LLLLLLL', '.NNNNN.', '.NhNNN.', '.NNNNN.', '...N...'),
  sprite('...W...', '...W...', '..WWW..', '.WWWWW.', 'WWWWWWW', 'WhWWWWW', '.WhhWW.', '..WWW..'),
  sprite('...RRRRRR.', '.RRRSRRSRR', 'RRRSRRSRRR', 'RRSRRSRRRR', '.RRRRRRR..'),
  sprite('......FF', '....FFFF', '...FFFfF', '..FFFfF.', '.FFFfF..', '.FFfF...', '.fFF....', 'f.......'),
]);

const breadInk = (art: LobArt, ch: string): Color => {
  switch (ch) {
    case 'R':
      return art.crust;
    case 'C':
      return art.crumb;
    case 'S':
      return art.sandTop;
    case 'D':
      return art.seed;
    case 'N':
      return art.puffHot;
    case 'L':
      return art.claySpeck;
    case 'W':
      return art.drop;
    case 'h':
      return art.spray;
    case 'f':
      return art.wet;
    default:
      return art.feather;
  }
};

/** Draws bread `kind` with its middle at (`cx`, `cy`); `fade` pulls it towards `ground`. */
export function paintBread(pix: Pix, kind: number, cx: number, cy: number, large: boolean, art: LobArt, tint: (c: Color) => Color = (c) => c): void {
  const rows = (large ? BREAD_LARGE : BREAD_SMALL)[kind]!;
  const x0 = Math.round(cx - rows[0]!.length / 2);
  const y0 = Math.round(cy - rows.length / 2);
  for (let r = 0; r < rows.length; r++) for (let k = 0; k < rows[r]!.length; k++) if (rows[r]![k] !== '.') pix.set(x0 + k, y0 + r, tint(breadInk(art, rows[r]![k]!)));
}

// ─── Ducks ───────────────────────────────────────────────────────────────────────────────────────

/**
 * A duck facing right. `B` body, `D` wing and shade, `E` eye, `O` beak, `.` nothing. `cx` is the
 * column that sits on the duck's middle; the bottom row sits on the ground.
 */
export interface DuckSprite {
  readonly cx: number;
  readonly rows: Sprite;
}

export const DUCK_SMALL: DuckSprite = Object.freeze({ cx: 1, rows: sprite('..BB.', '..BEO', 'BBBB.', '.DDD.') });
export const DUCK_MEDIUM: DuckSprite = Object.freeze({ cx: 2, rows: sprite('...BB.', '...BEO', 'B.BBB.', 'BDDBB.', '.DDD..') });
export const DUCK_LARGE: DuckSprite = Object.freeze({ cx: 3, rows: sprite('....BBB.', '....BEBO', '....BBBO', 'B.BBBBB.', 'BBDDBBB.', '.BBDBBB.', '..DDDD..') });

export interface DuckInk {
  readonly body: Color;
  readonly wing: Color;
  readonly eye: Color;
  readonly beak: Color;
}

/** Draws a duck standing with its middle at column `x` and its lowest row at `y`. */
export function paintDuckSprite(pix: Pix, duck: DuckSprite, x: number, y: number, ink: DuckInk, o: { readonly left?: boolean; readonly flip?: boolean; readonly zoom?: number } = {}): void {
  const { rows, cx } = duck;
  const z = o.zoom ?? 1;
  const n = rows.length;
  for (let r = 0; r < n; r++) {
    const row = rows[o.flip === true ? n - 1 - r : r]!;
    for (let k = 0; k < row.length; k++) {
      const ch = row[k]!;
      if (ch === '.') continue;
      const color = ch === 'B' ? ink.body : ch === 'D' ? ink.wing : ch === 'E' ? ink.eye : ink.beak;
      const at = (k - cx) * z;
      pix.rect(o.left === true ? x - at - (z - 1) : x + at, y - (n - r) * z + 1, z, z, color);
    }
  }
}
