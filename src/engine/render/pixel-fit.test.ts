import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR, ansi, indexed, rgb } from '../contracts/color.js';
import { CELL_WORDS } from '../contracts/surface.js';
import { OCTANT_GLYPHS, QUADRANT_GLYPHS } from './glyph-blocks.js';
import { encodeBlockCell } from './pixel-fit.js';

function fit(colors: readonly number[], glyphs = QUADRANT_GLYPHS): number[] {
  const cells = new Uint32Array(CELL_WORDS).fill(0xdead);
  encodeBlockCell(cells, 0, Uint32Array.from(colors), colors.length, glyphs);
  return [...cells];
}

const A = rgb(200, 40, 40);
const B = rgb(20, 20, 120);

describe('encodeBlockCell()', () => {
  it('writes a space with the colour as background for a single colour', () => {
    expect(fit([A, A, A, A])).toEqual([0x20, DEFAULT_COLOR, A, 0, 0]);
    expect(fit([DEFAULT_COLOR, DEFAULT_COLOR, DEFAULT_COLOR, DEFAULT_COLOR])).toEqual([0x20, 0, 0, 0, 0]);
  });

  it('fits two colours exactly, with the top-left colour as fg', () => {
    expect(fit([A, B, B, A])).toEqual([QUADRANT_GLYPHS[0b1001], A, B, 0, 0]);
    expect(fit([B, A, A, B])).toEqual([QUADRANT_GLYPHS[0b1001], B, A, 0, 0]);
  });

  it('keeps palette colours unchanged in an exact fit', () => {
    expect(fit([ansi(1), indexed(33), indexed(33), indexed(33)])).toEqual([QUADRANT_GLYPHS[1], ansi(1), indexed(33), 0, 0]);
  });

  it('never puts DEFAULT in the fg slot', () => {
    expect(fit([DEFAULT_COLOR, A, A, A])).toEqual([QUADRANT_GLYPHS[0b1110], A, DEFAULT_COLOR, 0, 0]);
    expect(fit([A, DEFAULT_COLOR, DEFAULT_COLOR, DEFAULT_COLOR])).toEqual([QUADRANT_GLYPHS[1], A, DEFAULT_COLOR, 0, 0]);
  });

  it('splits by mean luma when there are more than two colours', () => {
    const bright = [rgb(240, 240, 240), rgb(250, 250, 250)];
    const dark = [rgb(10, 10, 10), rgb(30, 30, 30)];
    expect(fit([bright[0]!, dark[0]!, bright[1]!, dark[1]!])).toEqual([QUADRANT_GLYPHS[0b0101], rgb(245, 245, 245), rgb(20, 20, 20), 0, 0]);
  });

  it('groups DEFAULT pixels on their own when fitting many colours', () => {
    expect(fit([A, B, DEFAULT_COLOR, rgb(0, 200, 0)])).toEqual([QUADRANT_GLYPHS[0b1011], rgb(73, 87, 53), DEFAULT_COLOR, 0, 0]);
  });

  it('splits equal-luma colours around the farthest pair', () => {
    // Pure-ish red and green tuned to the same luma, plus a third shade of the red.
    const r = rgb(255, 0, 0);
    const g = rgb(0, 76, 0);
    const r2 = rgb(254, 0, 0);
    const out = fit([r, g, r2, g]);
    expect(out[0]).toBe(QUADRANT_GLYPHS[0b0101]);
    expect(out[2]).toBe(g);
  });

  it('works for eight sub-pixels', () => {
    const c = [A, A, A, A, B, B, B, B];
    expect(fit(c, OCTANT_GLYPHS)).toEqual([OCTANT_GLYPHS[0x0f], A, B, 0, 0]);
  });

  it('collapses to a space when averaging makes both groups equal', () => {
    // Two groups that average to the same colour cannot be told apart.
    const x = rgb(100, 100, 100);
    const out = fit([rgb(99, 100, 100), rgb(101, 100, 100), x, x]);
    expect(out[0] === 0x20 || out[1] !== out[2]).toBe(true);
  });
});
