import { describe, expect, it } from 'vitest';
import { ColorKind, DEFAULT_COLOR, TRANSPARENT, ansi, colorKind, indexed, rgb, xterm256Rgb } from '../contracts/color.js';
import { rgbDistance } from './color-space.js';
import { createQuantizer, nearestXterm256, pictureColor256, reduceRgbBits } from './color-quantize.js';

describe('reduceRgbBits()', () => {
  it('rounds each channel and expands back to 0–255', () => {
    expect(reduceRgbBits(rgb(255, 0, 128), 4)).toBe(rgb(255, 0, 136));
    expect(reduceRgbBits(rgb(7, 8, 9), 5)).toBe(rgb(8, 8, 8));
    expect(reduceRgbBits(rgb(1, 2, 3), 8)).toBe(rgb(1, 2, 3));
  });

  it('is idempotent and leaves other kinds alone', () => {
    for (const bits of [4, 5, 6] as const) {
      for (let v = 0; v < 256; v += 5) {
        const once = reduceRgbBits(rgb(v, 255 - v, v ^ 0x55), bits);
        expect(reduceRgbBits(once, bits)).toBe(once);
      }
    }
    expect(reduceRgbBits(ansi(3), 4)).toBe(ansi(3));
    expect(reduceRgbBits(TRANSPARENT, 4)).toBe(TRANSPARENT);
  });
});

describe('pictureColor256()', () => {
  const hex = (v: number) => rgb(v >> 16, (v >> 8) & 255, v & 255);
  const isGrey = (c: number): boolean => ((c >> 16) & 255) === ((c >> 8) & 255) && ((c >> 8) & 255) === (c & 255);

  it('keeps the hue of a dusky colour whose nearest entry is a grey, and leaves everything else to the nearest', () => {
    // A night sky, water at night, a card table: all of them greys otherwise.
    for (const v of [0x1f2247, 0x1f3a5c, 0x164a3f]) {
      expect(isGrey(xterm256Rgb(nearestXterm256(v))), v.toString(16)).toBe(true);
      expect(isGrey(pictureColor256(hex(v))), v.toString(16)).toBe(false);
    }
    for (const v of [0x12242b, 0x101b20, 0x7a8080, 0xff8800, 0x3a90d0, 0xffffff]) expect(pictureColor256(hex(v)) & 0xffffff, v.toString(16)).toBe(xterm256Rgb(nearestXterm256(v)));
  });

  it('gives what the quantizer then keeps, and leaves other kinds alone', () => {
    const { quantize } = createQuantizer('256');
    for (let v = 0; v < 0x1000000; v += 0x070b0d) {
      const c = pictureColor256(hex(v));
      expect(pictureColor256(c)).toBe(c);
      expect(xterm256Rgb(quantize(c) & 255)).toBe(c & 0xffffff);
    }
    for (const c of [DEFAULT_COLOR, TRANSPARENT, ansi(3), indexed(99)]) expect(pictureColor256(c)).toBe(c);
  });
});

describe('nearestXterm256()', () => {
  it('finds exact cube and grey-ramp entries', () => {
    expect(nearestXterm256(0xff0000)).toBe(196);
    expect(nearestXterm256(0x5f87af)).toBe(67);
    expect(nearestXterm256(0x080808)).toBe(232);
    expect(nearestXterm256(0xeeeeee)).toBe(255);
  });

  it('never returns one of the 16 themeable colours', () => {
    for (let v = 0; v < 0x1000000; v += 0x0f0f0f) expect(nearestXterm256(v)).toBeGreaterThanOrEqual(16);
  });

  it('prefers the grey ramp for near-greys', () => {
    expect(nearestXterm256(0x7a7a7a)).toBeGreaterThanOrEqual(232);
  });
});

describe('createQuantizer()', () => {
  const samples = [rgb(10, 200, 30), ansi(4), indexed(100), DEFAULT_COLOR, TRANSPARENT];

  it('truecolor keeps everything, optionally reducing RGB precision', () => {
    const q = createQuantizer('truecolor');
    expect(q.depth).toBe('truecolor');
    expect(q.rgbBits).toBe(8);
    for (const c of samples) expect(q.quantize(c)).toBe(c);
    const q4 = createQuantizer('truecolor', { rgbBits: 4 });
    expect(q4.rgbBits).toBe(4);
    expect(q4.quantize(rgb(255, 0, 128))).toBe(rgb(255, 0, 136));
    expect(q4.quantize(indexed(100))).toBe(indexed(100));
  });

  it('256 maps RGB onto indexes 16–255 and keeps palette colours', () => {
    const q = createQuantizer('256');
    expect(q.quantize(rgb(255, 0, 0))).toBe(indexed(196));
    expect(q.quantize(ansi(4))).toBe(ansi(4));
    expect(q.quantize(indexed(100))).toBe(indexed(100));
    expect(q.quantize(DEFAULT_COLOR)).toBe(DEFAULT_COLOR);
    expect(q.quantize(TRANSPARENT)).toBe(TRANSPARENT);
    const out = q.quantize(rgb(10, 200, 30));
    expect(colorKind(out)).toBe(ColorKind.Indexed);
    expect(rgbDistance(xterm256Rgb(out & 0xff), 0x0ac81e)).toBeLessThan(0.08);
  });

  it('16 fits to the terminal palette when known', () => {
    const q = createQuantizer('16');
    expect(q.quantize(rgb(205, 0, 0))).toBe(ansi(1));
    expect(q.quantize(rgb(250, 250, 250))).toBe(ansi(15));
    expect(q.quantize(indexed(9))).toBe(ansi(9));
    expect(q.quantize(indexed(196))).toBe(ansi(9));
    expect(q.quantize(ansi(4))).toBe(ansi(4));
    // A theme where slot 2 is the closest match for orange.
    const theme = Array.from({ length: 16 }, () => 0x000000);
    theme[2] = 0xff8800;
    const themed = createQuantizer('16', { ansi16: theme });
    expect(themed.quantize(rgb(250, 130, 10))).toBe(ansi(2));
  });

  it('16 falls back to xterm defaults for missing or bad theme entries', () => {
    const q = createQuantizer('16', { ansi16: [0x000000, -5, 1.5] });
    expect(q.quantize(rgb(205, 0, 0))).toBe(ansi(1));
  });

  it('mono drops every colour but keeps TRANSPARENT', () => {
    const q = createQuantizer('mono');
    for (const c of samples.slice(0, 4)) expect(q.quantize(c)).toBe(DEFAULT_COLOR);
    expect(q.quantize(TRANSPARENT)).toBe(TRANSPARENT);
  });

  it('turns malformed colours into DEFAULT at every depth', () => {
    for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
      expect(createQuantizer(depth).quantize(0x7f123456)).toBe(DEFAULT_COLOR);
    }
  });

  it('is idempotent at every depth', () => {
    for (const depth of ['truecolor', '256', '16', 'mono'] as const) {
      const q = createQuantizer(depth, { rgbBits: 5 });
      for (let v = 0; v < 0x1000000; v += 0x070b0d) {
        const once = q.quantize(rgb(v >>> 16, (v >>> 8) & 0xff, v & 0xff));
        expect(q.quantize(once)).toBe(once);
      }
    }
  });

  it('rejects unknown depths', () => {
    expect(() => createQuantizer('vga' as never)).toThrow(RangeError);
  });
});
