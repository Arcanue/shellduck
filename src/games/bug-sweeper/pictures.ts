/**
 * What stands on a roomy tile (three rows and up): the numbers, the flag and the bugs in half-block
 * pixels. Two sizes: up to five by five for six-pixel tiles, up to six by six for larger ones.
 */

import type { Color, Rect, Surface } from '../../engine/contracts/index.js';

/** Rows of a picture: `#` the ink, `|` the flag's pole. */
export type Picture = readonly string[];

const SMALL_DIGITS: readonly Picture[] = Object.freeze([
  ['###', '#.#', '#.#', '#.#', '###'],
  ['.#.', '##.', '.#.', '.#.', '###'],
  ['##.', '..#', '.#.', '#..', '###'],
  ['##.', '..#', '.#.', '..#', '##.'],
  ['#.#', '#.#', '###', '..#', '..#'],
  ['###', '#..', '##.', '..#', '##.'],
  ['.##', '#..', '###', '#.#', '###'],
  ['###', '..#', '.#.', '.#.', '.#.'],
  ['###', '#.#', '###', '#.#', '###'],
  ['###', '#.#', '###', '..#', '##.'],
]);
const LARGE_DIGITS: readonly Picture[] = Object.freeze([
  ['.##.', '#..#', '#..#', '#..#', '#..#', '.##.'],
  ['.##.', '###.', '.##.', '.##.', '.##.', '####'],
  ['###.', '..##', '..##', '.##.', '##..', '####'],
  ['###.', '..##', '.##.', '..##', '..##', '###.'],
  ['#.##', '#.##', '#.##', '####', '..##', '..##'],
  ['####', '##..', '###.', '..##', '..##', '###.'],
  ['.###', '##..', '###.', '##.#', '##.#', '.##.'],
  ['####', '..##', '..##', '.##.', '.##.', '.##.'],
  ['.##.', '##.#', '.##.', '##.#', '##.#', '.##.'],
  ['.##.', '#.##', '#.##', '.###', '..##', '###.'],
]);

const SMALL = Object.freeze({
  flag: ['|##.', '|###', '|##.', '|...', '|...'],
  bug: ['#.#.#', '.###.', '#####', '.###.', '#.#.#'],
  wrong: ['#...#', '.#.#.', '..#..', '.#.#.', '#...#'],
});
const LARGE = Object.freeze({
  flag: ['|##..', '|####', '|####', '|##..', '|....', '|....'],
  bug: ['#.##.#', '.####.', '######', '######', '.####.', '#.##.#'],
  wrong: ['##..##', '.####.', '..##..', '..##..', '.####.', '##..##'],
});

export type PictureId = keyof typeof SMALL;

/** The picture of digit `d`, or of a flag, a bug or a wrong flag, for tiles of `rows` rows. */
export function pictureOf(what: number | PictureId, rows: number): Picture {
  const large = rows >= 4;
  return typeof what === 'number' ? (large ? LARGE_DIGITS : SMALL_DIGITS)[what]! : (large ? LARGE : SMALL)[what];
}

/** Draws `pic` in the middle of `r` (view cells), `dy` pixels lower. */
export function drawPicture(view: Surface, r: Rect, pic: Picture, ink: Color, pole: Color, dy = 0): void {
  const w = pic[0]!.length;
  const x0 = r.x + Math.floor((r.width - w) / 2);
  const y0 = r.y * 2 + Math.floor((r.height * 2 - pic.length) / 2) + dy;
  pic.forEach((line, py) => {
    for (let px = 0; px < w; px++) if (line[px] !== '.') view.plot(x0 + px, y0 + py, line[px] === '|' ? pole : ink);
  });
}

/** Draws a whole number in large digits (three rows) with its top left at view cell (x, y). */
export function drawNumber(view: Surface, x: number, y: number, text: string, ink: Color): void {
  for (let k = 0; k < text.length; k++) {
    const d = text.charCodeAt(k) - 48;
    if (d >= 0 && d <= 9) drawPicture(view, { x: x + k * 5, y, width: 4, height: 3 }, LARGE_DIGITS[d]!, ink, ink);
    else if (text[k] === '-') for (let px = 0; px < 3; px++) view.plot(x + k * 5 + px, y * 2 + 3, ink);
  }
}
