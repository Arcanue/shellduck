/**
 * The menu's title in pixel letters: a font of five by five or fewer pixels with only the letters the
 * title needs. A pixel is two columns by one row where there is room, one column by half a row where
 * there is less.
 */

import type { Color, Style, Surface } from '../../engine/contracts/index.js';

const GLYPHS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  B: ['###.', '#..#', '###.', '#..#', '###.'],
  U: ['#..#', '#..#', '#..#', '#..#', '.##.'],
  G: ['.###', '#...', '#.##', '#..#', '.###'],
  S: ['.###', '#...', '.##.', '...#', '###.'],
  W: ['#..#', '#..#', '####', '####', '#..#'],
  E: ['####', '#...', '###.', '#...', '####'],
  P: ['###.', '#..#', '###.', '#...', '#...'],
  R: ['###.', '#..#', '###.', '#.#.', '#..#'],
});

export const TITLE = 'BUG SWEEPER';
/** Pixels of the title: letters of four, one apart. */
export const TITLE_PX = TITLE.length * 5 - 1;

/** Is pixel (px, py) of the title ink? */
const ink = (px: number, py: number): boolean => GLYPHS[TITLE[Math.floor(px / 5)] ?? '']?.[py]?.[px % 5] === '#';

/**
 * Draws the title with its middle at column `cx`, from row `y`, in `rows` rows (5, 3 or 1; 3 needs half
 * blocks). `at(px)` is the ink of a pixel column, `glyph` what fills a whole cell without colour.
 */
export function drawTitle(view: Surface, cx: number, y: number, rows: number, at: (px: number) => Color, style: Style, glyph = ' '): void {
  if (rows >= 5) {
    const x0 = cx - TITLE_PX;
    for (let py = 0; py < 5; py++) for (let px = 0; px < TITLE_PX; px++) if (ink(px, py)) view.fill({ x: x0 + px * 2, y: y + py, width: 2, height: 1 }, glyph === ' ' ? { bg: at(px) } : style, glyph);
    return;
  }
  if (rows >= 3 && view.caps.glyphTier >= 1 && view.caps.colorDepth !== 'mono') {
    const x0 = cx - Math.floor(TITLE_PX / 2);
    for (let py = 0; py < 5; py++) for (let px = 0; px < TITLE_PX; px++) if (ink(px, py)) view.plot(x0 + px, y * 2 + py, at(px));
    return;
  }
  view.text(cx - Math.floor(TITLE.length / 2), y + Math.floor(rows / 2), TITLE, style);
}
