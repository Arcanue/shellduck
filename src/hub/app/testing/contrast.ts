/** Test help: how well the words on a screen read where they land, over a moving picture. */

import type { Color, ColorDepth } from '../../../engine/contracts/index.js';
import { createQuantizer } from '../../../engine/render/index.js';
import { contrastRatio } from '../../../tui/index.js';
import type { TestUi } from '../../../tui/testing/render.js';

/** Half blocks and frames are the picture, not words. */
const PICTURE = /[▀▄█▌▐▖▗▘▝▚▞▙▛▜▟─│╭╮╰╯]/;

/** A word where it stands. */
export interface Word {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  /** Contrast of its hardest letter to read. */
  readonly ratio: number;
}

/** Every word on the screen, in the colours a terminal of `depth` shows. It must be drawn with its pictures: on plain cells every word reads. */
export function wordsOn(ui: TestUi, width: number, height: number, depth: ColorDepth = 'truecolor'): Word[] {
  const { quantize } = createQuantizer(depth);
  const out: Word[] = [];
  let picture = false;
  for (let y = 0; y < height; y++) {
    let text = '';
    let ratio = 99;
    for (let x = 0; x <= width; x++) {
      const c = x < width ? ui.cell(x, y) : undefined;
      if (c?.char === '▀') picture = true;
      if (c === undefined || c.char.trim() === '' || PICTURE.test(c.char)) {
        if (text !== '') out.push({ text, x: x - text.length, y, ratio });
        text = '';
        ratio = 99;
        continue;
      }
      text += c.char;
      ratio = Math.min(ratio, contrastRatio(quantize(c.fg as Color), quantize(c.bg as Color)) ?? 0);
    }
  }
  if (!picture) throw new Error('no picture behind the words: render at glyph tier 1 or higher');
  return out;
}

/** The words with less contrast than `min`, as `"word" 2.41 at 12,7`. */
export function faintWords(ui: TestUi, width: number, height: number, min: number, depth: ColorDepth = 'truecolor'): string[] {
  return wordsOn(ui, width, height, depth)
    .filter((w) => w.ratio < min)
    .map((w) => `"${w.text}" ${w.ratio.toFixed(2)} at ${w.x},${w.y}`);
}
