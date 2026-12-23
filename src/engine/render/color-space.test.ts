import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR, TRANSPARENT, ansi, indexed, rgb } from '../contracts/color.js';
import { NearestRgbLut, colorLuma, colorRgb, rgbDistance, rgbLuma, rgbToOklab } from './color-space.js';

describe('rgbToOklab()', () => {
  it('maps black and white to the ends of the lightness axis', () => {
    const out = new Float64Array(6);
    rgbToOklab(0x000000, out, 0);
    rgbToOklab(0xffffff, out, 3);
    expect(out[0]).toBeCloseTo(0, 6);
    expect(out[3]).toBeCloseTo(1, 3);
    // Greys have no chroma.
    expect(Math.abs(out[4]!)).toBeLessThan(1e-3);
    expect(Math.abs(out[5]!)).toBeLessThan(1e-3);
  });

  it('matches the reference value for sRGB red', () => {
    const out = new Float64Array(3);
    rgbToOklab(0xff0000, out);
    expect(out[0]).toBeCloseTo(0.628, 3);
    expect(out[1]).toBeCloseTo(0.2249, 3);
    expect(out[2]).toBeCloseTo(0.1258, 3);
  });
});

describe('rgbDistance()', () => {
  it('is zero for equal colours and symmetric', () => {
    expect(rgbDistance(0x123456, 0x123456)).toBe(0);
    expect(rgbDistance(0x102030, 0x405060)).toBeCloseTo(rgbDistance(0x405060, 0x102030), 12);
  });

  it('is perceptual: equal RGB steps are not equally visible', () => {
    // The same +64 RGB step is a much bigger visible change in the darks than in the lights.
    expect(rgbDistance(0x000000, 0x404040)).toBeGreaterThan(1.5 * rgbDistance(0xbfbfbf, 0xffffff));
    expect(rgbDistance(0x808080, 0x818181)).toBeLessThan(0.01);
    expect(rgbDistance(0x202020, 0x606060)).toBeGreaterThan(0.15);
  });
});

describe('luma', () => {
  it('weights green most and blue least (Rec. 709)', () => {
    expect(rgbLuma(0xffffff)).toBeCloseTo(255, 6);
    expect(rgbLuma(0x000000)).toBe(0);
    expect(rgbLuma(0x00ff00)).toBeGreaterThan(rgbLuma(0xff0000));
    expect(rgbLuma(0xff0000)).toBeGreaterThan(rgbLuma(0x0000ff));
  });

  it('resolves palette colours and has no value for Default and Transparent', () => {
    expect(colorLuma(rgb(255, 255, 255))).toBeCloseTo(255, 6);
    expect(colorLuma(ansi(15))).toBeCloseTo(255, 6);
    expect(colorLuma(DEFAULT_COLOR)).toBe(-1);
    expect(colorLuma(TRANSPARENT)).toBe(-1);
  });
});

describe('colorRgb()', () => {
  it('resolves every colour kind', () => {
    expect(colorRgb(rgb(1, 2, 3))).toBe(0x010203);
    expect(colorRgb(ansi(1))).toBe(0xcd0000);
    expect(colorRgb(indexed(196))).toBe(0xff0000);
    expect(colorRgb(indexed(232))).toBe(0x080808);
    expect(colorRgb(DEFAULT_COLOR)).toBe(-1);
    expect(colorRgb(TRANSPARENT)).toBe(-1);
    expect(colorRgb(0x7f000000)).toBe(-1);
  });

  it('uses the given terminal palette for the first 16 colours', () => {
    const theme = Array.from({ length: 16 }, (_, i) => i * 0x010101);
    expect(colorRgb(ansi(3), theme)).toBe(0x030303);
    expect(colorRgb(indexed(5), theme)).toBe(0x050505);
    expect(colorRgb(indexed(16), theme)).toBe(0x000000);
  });
});

describe('NearestRgbLut', () => {
  it('maps palette colours to their own index exactly', () => {
    const palette = [0x000000, 0x010101, 0x020202, 0xffffff];
    const lut = new NearestRgbLut(palette);
    palette.forEach((v, i) => expect(lut.nearestIndex(v)).toBe(i));
  });

  it('maps duplicates to the first occurrence', () => {
    expect(new NearestRgbLut([0x111111, 0x222222, 0x111111]).nearestIndex(0x111111)).toBe(0);
  });

  it('agrees with a brute-force perceptual search', () => {
    const palette = [0x000000, 0xff0000, 0x00ff00, 0x0000ff, 0xffff00, 0x808080, 0xffffff, 0x804000];
    const lut = new NearestRgbLut(palette);
    let seed = 1;
    for (let k = 0; k < 500; k++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      const v = seed & 0xffffff;
      const got = lut.nearestIndex(v);
      const best = Math.min(...palette.map((p) => rgbDistance(v, p)));
      // The table answers for the 6-bit bin centre, so allow the bin's worth of error.
      expect(rgbDistance(v, palette[got]!) - best).toBeLessThan(0.02);
    }
  });

  it('gives the same answer for every colour in a bin, whatever filled it first', () => {
    const palette = [0x000000, 0x070707];
    const a = new NearestRgbLut(palette);
    const b = new NearestRgbLut(palette);
    const first = a.nearestIndex(0x030303);
    b.nearestIndex(0x000002);
    expect(b.nearestIndex(0x030303)).toBe(first);
  });

  it('rejects empty and oversized palettes', () => {
    expect(() => new NearestRgbLut([])).toThrow(RangeError);
    expect(() => new NearestRgbLut(new Array<number>(0x10000).fill(0))).toThrow(RangeError);
  });
});
