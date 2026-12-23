import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR, TRANSPARENT, ansi, indexed, rgb } from '../contracts/color.js';
import { createPixelBuffer } from '../contracts/surface.js';
import { BAYER4, BAYER8, createPaletteMatcher, ditherPixels } from './color-dither.js';

const BLACK = rgb(0, 0, 0);
const WHITE = rgb(255, 255, 255);

describe('Bayer matrices', () => {
  it('hold each threshold once, centred on zero', () => {
    for (const [m, n] of [[BAYER4, 16], [BAYER8, 64]] as const) {
      expect(m).toHaveLength(n);
      const sorted = [...m].sort((a, b) => a - b);
      sorted.forEach((v, i) => expect(v).toBeCloseTo((i + 0.5) / n - 0.5, 6));
      expect(sorted.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 5);
    }
  });
});

describe('createPaletteMatcher()', () => {
  it('maps to the nearest entry and keeps exact entries', () => {
    const m = createPaletteMatcher([BLACK, WHITE, rgb(255, 0, 0)]);
    expect(m.nearest(rgb(20, 20, 20))).toBe(BLACK);
    expect(m.nearest(rgb(230, 30, 30))).toBe(rgb(255, 0, 0));
    expect(m.nearestIndex(WHITE)).toBe(1);
    expect(m.palette).toEqual([BLACK, WHITE, rgb(255, 0, 0)]);
  });

  it('accepts palette colours and resolves them through the terminal palette', () => {
    const m = createPaletteMatcher([ansi(0), ansi(15)]);
    expect(m.nearest(rgb(240, 240, 240))).toBe(ansi(15));
    const theme = Array.from({ length: 16 }, (_, i) => (i === 0 ? 0xffffff : 0x000000));
    const themed = createPaletteMatcher([ansi(0), ansi(1)], { ansi16: theme });
    expect(themed.nearest(rgb(250, 250, 250))).toBe(ansi(0));
    expect(themed.resolve(indexed(0))).toBe(0xffffff);
  });

  it('passes Default and Transparent through', () => {
    const m = createPaletteMatcher([BLACK]);
    expect(m.nearest(DEFAULT_COLOR)).toBe(DEFAULT_COLOR);
    expect(m.nearest(TRANSPARENT)).toBe(TRANSPARENT);
    expect(m.nearestIndex(DEFAULT_COLOR)).toBe(-1);
  });

  it('measures the typical spacing between entries', () => {
    expect(createPaletteMatcher([BLACK, rgb(30, 0, 0), rgb(60, 0, 0)]).spread).toBe(30);
    expect(createPaletteMatcher([BLACK]).spread).toBe(0);
  });

  it('rejects palettes with entries that have no colour', () => {
    expect(() => createPaletteMatcher([])).toThrow(RangeError);
    expect(() => createPaletteMatcher([BLACK, DEFAULT_COLOR])).toThrow(/entry 1/);
  });
});

describe('ditherPixels()', () => {
  const grey = createPaletteMatcher([BLACK, rgb(128, 128, 128), WHITE]);

  it('maps exactly without dithering', () => {
    const src = createPixelBuffer(4, 1);
    src.data.set([rgb(10, 10, 10), rgb(120, 120, 120), rgb(250, 250, 250), TRANSPARENT]);
    const dst = createPixelBuffer(4, 1);
    ditherPixels(src, dst, grey, { method: 'none' });
    expect([...dst.data]).toEqual([BLACK, rgb(128, 128, 128), WHITE, TRANSPARENT]);
  });

  it('turns a flat in-between colour into a pattern of its two neighbours', () => {
    const src = createPixelBuffer(8, 8, rgb(64, 64, 64));
    const dst = createPixelBuffer(8, 8);
    ditherPixels(src, dst, grey, { method: 'bayer8' });
    const counts = new Map<number, number>();
    for (const c of dst.data) counts.set(c, (counts.get(c) ?? 0) + 1);
    expect([...counts.keys()].sort()).toEqual([BLACK, rgb(128, 128, 128)].sort());
    // Roughly half and half for a colour halfway between.
    expect(counts.get(BLACK)!).toBeGreaterThan(16);
    expect(counts.get(BLACK)!).toBeLessThan(48);
  });

  it('keeps palette colours stable (flat areas stay flat at low strength)', () => {
    const src = createPixelBuffer(4, 4, rgb(128, 128, 128));
    const dst = createPixelBuffer(4, 4);
    ditherPixels(src, dst, grey, { strength: 0.5 });
    expect(new Set(dst.data)).toEqual(new Set([rgb(128, 128, 128)]));
  });

  it('is deterministic and anchored to the screen origin', () => {
    const src = createPixelBuffer(8, 4, rgb(70, 70, 70));
    const a = createPixelBuffer(8, 4);
    const b = createPixelBuffer(8, 4);
    ditherPixels(src, a, grey);
    ditherPixels(src, b, grey);
    expect(a.data).toEqual(b.data);
    // Moving the sprite by one pixel and telling the ditherer moves the pattern with the screen.
    const shifted = createPixelBuffer(8, 4);
    ditherPixels(src, shifted, grey, { originX: 1 });
    for (let y = 0; y < 4; y++) for (let x = 0; x < 7; x++) expect(shifted.data[y * 8 + x]).toBe(a.data[y * 8 + x + 1]);
  });

  it('works in place and only inside the region', () => {
    const buf = createPixelBuffer(4, 2, rgb(250, 250, 250));
    ditherPixels(buf, buf, grey, { method: 'none', region: { x: 1, y: 1, width: 2, height: 5 } });
    expect([...buf.data]).toEqual([...new Array<number>(5).fill(rgb(250, 250, 250)), WHITE, WHITE, rgb(250, 250, 250)]);
  });

  it('respects the stride of buffer views', () => {
    const src = { width: 2, height: 2, stride: 3, data: Uint32Array.of(rgb(5, 5, 5), rgb(5, 5, 5), 123, rgb(250, 250, 250), rgb(250, 250, 250), 456) };
    const dst = { width: 2, height: 2, stride: 3, data: new Uint32Array(6) };
    ditherPixels(src, dst, grey, { method: 'none' });
    expect([...dst.data]).toEqual([BLACK, BLACK, 0, WHITE, WHITE, 0]);
  });
});
