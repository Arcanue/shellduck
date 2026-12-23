/**
 * The call's letters ("SHOOT!", "CLAUDE WINS"): five pixels tall, drawn in half blocks at one or two
 * columns a pixel. Names come from outside, so a text with a letter that is not here is drawn as plain
 * text instead (`callWidth` gives undefined).
 */

import type { Color, Surface } from '../../engine/contracts/index.js';

const GLYPHS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  A: ['.##.', '#..#', '####', '#..#', '#..#'],
  B: ['###.', '#..#', '###.', '#..#', '###.'],
  C: ['.###', '#...', '#...', '#...', '.###'],
  D: ['###.', '#..#', '#..#', '#..#', '###.'],
  E: ['####', '#...', '###.', '#...', '####'],
  F: ['####', '#...', '###.', '#...', '#...'],
  G: ['.###', '#...', '#.##', '#..#', '.###'],
  H: ['#..#', '#..#', '####', '#..#', '#..#'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
  J: ['..##', '...#', '...#', '#..#', '.##.'],
  K: ['#..#', '#.#.', '##..', '#.#.', '#..#'],
  L: ['#...', '#...', '#...', '#...', '####'],
  M: ['#...#', '##.##', '#.#.#', '#...#', '#...#'],
  N: ['#..#', '##.#', '#.##', '#..#', '#..#'],
  O: ['.##.', '#..#', '#..#', '#..#', '.##.'],
  P: ['###.', '#..#', '###.', '#...', '#...'],
  Q: ['.##.', '#..#', '#..#', '#.#.', '.#.#'],
  R: ['###.', '#..#', '###.', '#.#.', '#..#'],
  S: ['.###', '#...', '.##.', '...#', '###.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..'],
  U: ['#..#', '#..#', '#..#', '#..#', '.##.'],
  V: ['#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '.#.#.', '..#..', '.#.#.', '#...#'],
  Y: ['#...#', '.#.#.', '..#..', '..#..', '..#..'],
  Z: ['####', '..#.', '.#..', '#...', '####'],
  '0': ['.##.', '#..#', '#..#', '#..#', '.##.'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###.', '...#', '.##.', '#...', '####'],
  '3': ['###.', '...#', '.##.', '...#', '###.'],
  '4': ['#..#', '#..#', '####', '...#', '...#'],
  '5': ['####', '#...', '###.', '...#', '###.'],
  '6': ['.##.', '#...', '###.', '#..#', '.##.'],
  '7': ['####', '...#', '..#.', '.#..', '.#..'],
  '8': ['.##.', '#..#', '.##.', '#..#', '.##.'],
  '9': ['.##.', '#..#', '.###', '...#', '.##.'],
  '!': ['#', '#', '#', '.', '#'],
  '-': ['...', '...', '###', '...', '...'],
  ' ': ['..', '..', '..', '..', '..'],
});

/** Pixels `text` is wide, one between letters, or undefined when a letter is missing. */
export function callWidth(text: string): number | undefined {
  let w = -1;
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (g === undefined) return undefined;
    w += g[0]!.length + 1;
  }
  return w > 0 ? w : undefined;
}

/** Draws `text` with its top left at view cell (x, y): `scale` columns by `scale / 2` rows a pixel. */
export function drawLetters(view: Surface, x: number, y: number, text: string, scale: 1 | 2, ink: Color): void {
  let px = 0;
  for (const ch of text) {
    const g = GLYPHS[ch]!;
    g.forEach((row, py) => {
      for (let k = 0; k < row.length; k++) if (row[k] === '#') view.fillPixels({ x: x + (px + k) * scale, y: y * 2 + py * scale, width: scale, height: scale }, ink);
    });
    px += g[0]!.length + 1;
  }
}
