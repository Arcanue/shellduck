import { describe, expect, it } from 'vitest';
import {
  Ansi,
  ColorKind,
  DEFAULT_COLOR,
  TRANSPARENT,
  XTERM_ANSI16,
  ansi,
  MIN_GLYPH_CONTRAST,
  MIN_TEXT_CONTRAST,
  blue,
  colorContrast,
  colorKind,
  colorToString,
  colorValue,
  green,
  hex,
  indexed,
  legibleOn,
  mix,
  red,
  resolveRgb,
  rgb,
  xterm256Rgb,
} from './color.js';

describe('packed colour encoding', () => {
  it('uses 0 for the terminal default, so zero-filled storage is blank', () => {
    expect(DEFAULT_COLOR).toBe(0);
    expect(colorKind(DEFAULT_COLOR)).toBe(ColorKind.Default);
  });

  it('packs RGB with kind 3 in the top byte and round-trips channels', () => {
    const c = rgb(0xff, 0x9a, 0x4d);
    expect(c).toBe(0x03ff9a4d);
    expect(colorKind(c)).toBe(ColorKind.Rgb);
    expect([red(c), green(c), blue(c)]).toEqual([0xff, 0x9a, 0x4d]);
    expect(colorValue(c)).toBe(0xff9a4d);
  });

  it('keeps RGB colours positive so they survive bitwise maths and Uint32Array round trips', () => {
    const c = rgb(255, 255, 255);
    expect(c).toBeGreaterThan(0);
    expect(new Uint32Array([c])[0]).toBe(c);
    expect(new Uint32Array([TRANSPARENT])[0]).toBe(TRANSPARENT);
  });

  it('rounds and clamps RGB channels', () => {
    expect(rgb(-10, 300, 127.6)).toBe(rgb(0, 255, 128));
  });

  it('keeps ANSI-16 and indexed colours distinct even for the same slot', () => {
    expect(ansi(Ansi.Red)).toBe(0x01000001);
    expect(indexed(1)).toBe(0x02000001);
    expect(ansi(1)).not.toBe(indexed(1));
    expect(colorKind(indexed(208))).toBe(ColorKind.Indexed);
    expect(colorValue(indexed(208))).toBe(208);
  });

  it('rejects out-of-range palette indexes', () => {
    expect(() => ansi(16)).toThrow(RangeError);
    expect(() => ansi(-1)).toThrow(RangeError);
    expect(() => ansi(1.5)).toThrow(RangeError);
    expect(() => indexed(256)).toThrow(RangeError);
  });

  it('marks transparent with kind 0xFE', () => {
    expect(colorKind(TRANSPARENT)).toBe(ColorKind.Transparent);
  });
});

describe('hex()', () => {
  it('parses #rrggbb, rrggbb and #rgb', () => {
    expect(hex('#FF9A4D')).toBe(rgb(0xff, 0x9a, 0x4d));
    expect(hex('ff9a4d')).toBe(rgb(0xff, 0x9a, 0x4d));
    expect(hex('#f80')).toBe(rgb(0xff, 0x88, 0x00));
  });

  it('throws on malformed input instead of rendering black', () => {
    for (const bad of ['', '#', '#12', '#12345', '#gggggg', 'red', '#1234567']) expect(() => hex(bad)).toThrow(SyntaxError);
  });
});

describe('xterm256Rgb()', () => {
  it('maps the 16 theme slots through the given palette, defaulting to xterm', () => {
    expect(xterm256Rgb(1)).toBe(XTERM_ANSI16[1]);
    const custom = Array.from({ length: 16 }, (_, i) => i * 0x010101);
    expect(xterm256Rgb(5, custom)).toBe(0x050505);
  });

  it('maps the 6×6×6 cube', () => {
    expect(xterm256Rgb(16)).toBe(0x000000);
    expect(xterm256Rgb(196)).toBe(0xff0000);
    expect(xterm256Rgb(208)).toBe(0xff8700);
    expect(xterm256Rgb(231)).toBe(0xffffff);
  });

  it('maps the grey ramp', () => {
    expect(xterm256Rgb(232)).toBe(0x080808);
    expect(xterm256Rgb(255)).toBe(0xeeeeee);
  });
});

describe('resolveRgb()', () => {
  it('resolves every kind that has a known RGB value', () => {
    expect(resolveRgb(rgb(1, 2, 3))).toBe(0x010203);
    expect(resolveRgb(ansi(Ansi.BrightWhite))).toBe(0xffffff);
    expect(resolveRgb(indexed(196))).toBe(0xff0000);
  });

  it('returns undefined for default and transparent', () => {
    expect(resolveRgb(DEFAULT_COLOR)).toBeUndefined();
    expect(resolveRgb(TRANSPARENT)).toBeUndefined();
  });
});

describe('mix()', () => {
  const black = rgb(0, 0, 0);
  const white = rgb(255, 255, 255);

  it('returns the endpoints at t = 0 and t = 1, clamping outside', () => {
    expect(mix(black, white, 0)).toBe(black);
    expect(mix(black, white, 1)).toBe(white);
    expect(mix(black, white, -2)).toBe(black);
    expect(mix(black, white, 7)).toBe(white);
  });

  it('interpolates each channel', () => {
    expect(mix(black, white, 0.5)).toBe(rgb(128, 128, 128));
    expect(mix(rgb(100, 0, 200), rgb(200, 100, 0), 0.25)).toBe(rgb(125, 25, 150));
  });

  it('resolves palette colours before mixing', () => {
    expect(mix(indexed(16), indexed(231), 1)).toBe(rgb(255, 255, 255));
  });

  it('snaps to the nearer endpoint when a side has no RGB value', () => {
    expect(mix(DEFAULT_COLOR, white, 0.4)).toBe(DEFAULT_COLOR);
    expect(mix(DEFAULT_COLOR, white, 0.6)).toBe(white);
  });
});

describe('colorToString()', () => {
  it('formats every kind readably', () => {
    expect(colorToString(DEFAULT_COLOR)).toBe('default');
    expect(colorToString(ansi(3))).toBe('ansi(3)');
    expect(colorToString(indexed(208))).toBe('idx(208)');
    expect(colorToString(rgb(0, 0x9a, 0x4d))).toBe('#009a4d');
    expect(colorToString(TRANSPARENT)).toBe('transparent');
    expect(colorToString(0x7f000000)).toBe('invalid(0x7f000000)');
  });
});

describe('colorContrast / legibleOn', () => {
  it('measures WCAG contrast, and leaves the terminal’s own colours alone', () => {
    expect(colorContrast(rgb(0, 0, 0), rgb(255, 255, 255))).toBeCloseTo(21, 5);
    expect(colorContrast(rgb(10, 20, 30), rgb(10, 20, 30))).toBeCloseTo(1, 5);
    expect(colorContrast(DEFAULT_COLOR, rgb(0, 0, 0))).toBeUndefined();
    expect(MIN_TEXT_CONTRAST).toBe(4.5);
    expect(MIN_GLYPH_CONTRAST).toBe(3);
  });

  it('keeps a colour that reads, else takes the first fallback that does, else the best one', () => {
    const bg = rgb(0x9b, 0xbc, 0x0f);
    const dark = rgb(0x0f, 0x38, 0x0f);
    const muted = rgb(0x22, 0x4c, 0x22);
    expect(legibleOn(dark, bg, 4.5, [])).toBe(dark);
    expect(legibleOn(muted, rgb(0x8b, 0xac, 0x0f), 4.5, [dark])).toBe(dark);
    const grey = rgb(0x80, 0x80, 0x80);
    expect(legibleOn(grey, rgb(0x70, 0x70, 0x70), 4.5, [rgb(0x90, 0x90, 0x90), rgb(0xff, 0xff, 0xff)])).toBe(rgb(0xff, 0xff, 0xff));
    expect(legibleOn(grey, rgb(0x80, 0x80, 0x80), 21, [rgb(0x60, 0x60, 0x60), rgb(0x10, 0x10, 0x10)])).toBe(rgb(0x10, 0x10, 0x10));
    expect(legibleOn(grey, DEFAULT_COLOR, 4.5, [dark])).toBe(grey);
  });
});
