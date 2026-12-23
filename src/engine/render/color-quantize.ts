/**
 * Quantizers: map any packed Color to one the terminal's colour depth can show (contracts
 * `QuantizerFactory`). The presenter calls `quantize` on every changed cell's fg, bg and underline
 * colour, so each call is a few integer operations or one cached table read.
 *
 * | depth       | Rgb colours become                         | palette colours            |
 * |-------------|--------------------------------------------|----------------------------|
 * | `truecolor` | themselves, reduced to `rgbBits` per channel | unchanged                  |
 * | `256`       | the nearest xterm index 16–255 (Oklab)     | unchanged                  |
 * | `16`        | the nearest of the user's 16 (Oklab)       | indexed → nearest of the 16 |
 * | `mono`      | DEFAULT                                     | DEFAULT                    |
 *
 * Why 256 skips indexes 0–15: those slots belong to the user's theme and can be anything (report 02
 * §7 #17), so a truecolor orange must not land on "whatever slot 3 is today". The cube and the grey
 * ramp have fixed values everywhere.
 *
 * Why `rgbBits` is applied here: dropping low bits makes neighbouring cells share SGR codes (report
 * 05 §2.8 #3, −20% bytes on textured scenes). The reduction rounds to the nearest representable
 * level and expands back to 8 bits, so it is idempotent: a presenter that applies it again changes
 * nothing.
 */

import * as colorContract from '../contracts/color.js';
import type { Color, ColorDepth, QuantizeFn, Quantizer, QuantizerFactory } from '../contracts/color.js';
import type { Rect } from '../contracts/geometry.js';
import type { Surface } from '../contracts/surface.js';
import { NearestRgbLut } from './color-space.js';

// Imported values are copied to module constants once, here. Imported bindings are live, and
// module runners that rewrite ESM for tests (vitest) compile every read of one into a getter call:
// in a loop over a 160×48 frame that is a 10× slowdown, which would make tests and benchmarks lie.
// Bundled and native-ESM builds are unaffected either way.
const { ColorKind, DEFAULT_COLOR, TRANSPARENT, XTERM_ANSI16, xterm256Rgb } = colorContract;

/** Valid `rgbBits` values. */
export type RgbBits = 4 | 5 | 6 | 8;

/** Per-bit-count tables: byte → byte rounded to `bits` and expanded back to 8 bits. */
const REDUCE: Readonly<Record<RgbBits, Uint8Array>> = (() => {
  const make = (bits: number): Uint8Array => {
    const t = new Uint8Array(256);
    const levels = (1 << bits) - 1;
    for (let v = 0; v < 256; v++) {
      const q = Math.round((v * levels) / 255);
      t[v] = Math.round((q * 255) / levels);
    }
    return t;
  };
  return { 4: make(4), 5: make(5), 6: make(6), 8: make(8) };
})();

/**
 * Rounds each channel of an Rgb colour to `bits` bits (expanded back to 0–255). Other kinds pass
 * through. Idempotent.
 */
export function reduceRgbBits(c: Color, bits: RgbBits): Color {
  if (bits === 8 || c >>> 24 !== ColorKind.Rgb) return c;
  const t = REDUCE[bits];
  return (ColorKind.Rgb << 24) | (t[(c >>> 16) & 0xff]! << 16) | (t[(c >>> 8) & 0xff]! << 8) | t[c & 0xff]!;
}

/** xterm indexes 16–255 as RGB, the 256-colour quantizer's candidates. */
let cube: NearestRgbLut | undefined;
function cubeLut(): NearestRgbLut {
  cube ??= new NearestRgbLut(Array.from({ length: 240 }, (_, i) => xterm256Rgb(16 + i)));
  return cube;
}

/** The nearest xterm-256 index (16–255) to a 0xRRGGBB value, by perceptual distance. */
export function nearestXterm256(rgb24: number): number {
  return 16 + cubeLut().nearestIndex(rgb24);
}

let hues: NearestRgbLut | undefined;

/**
 * A colour of a picture for a terminal with 256 colours: the entry it will be shown as, chosen so
 * that a dusky colour keeps its hue instead of turning grey (`NearestRgbLut` keepHue). For the
 * pictures of games; the hub's words and panels take the nearest colour, which keeps them readable.
 * The quantizer leaves the answer as it is, so passing a colour through twice changes nothing.
 */
export function pictureColor256(c: Color): Color {
  if (c >>> 24 !== ColorKind.Rgb) return c;
  hues ??= new NearestRgbLut(cubeLut().palette, { keepHue: true });
  return ((ColorKind.Rgb << 24) | hues.palette[hues.nearestIndex(c & 0xffffff)]!) as Color;
}

/** Normalizes a palette read from the terminal: 16 entries, xterm defaults for missing ones. */
function normalizeAnsi16(ansi16: readonly number[] | undefined): readonly number[] {
  if (ansi16 === undefined) return XTERM_ANSI16;
  return Array.from({ length: 16 }, (_, i) => {
    const v = ansi16[i];
    return v !== undefined && Number.isInteger(v) && v >= 0 && v <= 0xffffff ? v : XTERM_ANSI16[i]!;
  });
}

/** Keeps Default and Transparent, and turns malformed kinds into Default (never sent raw). */
function passOrDefault(c: Color): Color {
  const kind = c >>> 24;
  return kind === ColorKind.Default || c === TRANSPARENT ? c : DEFAULT_COLOR;
}

function truecolor(bits: RgbBits): QuantizeFn {
  return (c) => {
    const kind = c >>> 24;
    if (kind === ColorKind.Rgb) return bits === 8 ? c : reduceRgbBits(c, bits);
    if (kind === ColorKind.Ansi16 || kind === ColorKind.Indexed) return c;
    return passOrDefault(c);
  };
}

function to256(): QuantizeFn {
  const lut = cubeLut();
  return (c) => {
    const kind = c >>> 24;
    if (kind === ColorKind.Rgb) return (ColorKind.Indexed << 24) | (16 + lut.nearestIndex(c & 0xffffff));
    if (kind === ColorKind.Ansi16 || kind === ColorKind.Indexed) return c;
    return passOrDefault(c);
  };
}

function to16(palette: readonly number[]): QuantizeFn {
  const lut = new NearestRgbLut(palette);
  return (c) => {
    const kind = c >>> 24;
    if (kind === ColorKind.Ansi16) return c;
    if (kind === ColorKind.Rgb) return (ColorKind.Ansi16 << 24) | lut.nearestIndex(c & 0xffffff);
    if (kind === ColorKind.Indexed) {
      const i = c & 0xff;
      return i < 16 ? (ColorKind.Ansi16 << 24) | i : (ColorKind.Ansi16 << 24) | lut.nearestIndex(xterm256Rgb(i, palette));
    }
    return passOrDefault(c);
  };
}

const mono: QuantizeFn = (c) => (c === TRANSPARENT ? c : DEFAULT_COLOR);

/**
 * Builds the quantizer for a colour depth. `ansi16` is the terminal's palette (OSC 4) when known;
 * the 16-colour quantizer fits to it, so colours stay recognisable under the user's own theme.
 * `rgbBits` (default 8) applies only to truecolor.
 */
export const createQuantizer: QuantizerFactory = (depth: ColorDepth, options) => {
  switch (depth) {
    case 'truecolor': {
      const bits: RgbBits = options?.rgbBits ?? 8;
      return Object.freeze({ depth, quantize: truecolor(bits), rgbBits: bits }) satisfies Quantizer;
    }
    case '256':
      return Object.freeze({ depth, quantize: to256(), rgbBits: 8 }) satisfies Quantizer;
    case '16':
      return Object.freeze({ depth, quantize: to16(normalizeAnsi16(options?.ansi16)), rgbBits: 8 }) satisfies Quantizer;
    case 'mono':
      return Object.freeze({ depth, quantize: mono, rgbBits: 8 }) satisfies Quantizer;
    default: {
      const unknown: never = depth;
      throw new RangeError(`unknown colour depth: ${String(unknown)}`);
    }
  }
};

/** Fits the picture a game drew in `rect` to a terminal with 256 colours; nothing to do on any other. */
export function fitPicture(surface: Surface, rect: Rect): void {
  if (surface.caps.colorDepth === '256') surface.recolor(rect, pictureColor256);
}
