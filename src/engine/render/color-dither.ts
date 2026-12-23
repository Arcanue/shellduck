/**
 * Palette fitting and ordered dithering for pixel art.
 *
 * Games author art in a small palette (≤64 colours, report 05 §2.8 #1) and draw gradients, fog and
 * light levels by mapping computed colours back onto it. Plain nearest-colour mapping bands
 * gradients; **ordered (Bayer) dithering** breaks the bands with a fixed screen-anchored pattern.
 * Error diffusion looks smoother on a still image but shimmers frame to frame when the camera moves
 * (report 05 §2.3 #5), so it is deliberately not offered.
 *
 * Everything here is allocation-free per pixel: the matcher caches answers in a lookup table and
 * the dither loop works in place on `Uint32Array`s.
 */

import * as colorContract from '../contracts/color.js';
import type { Color } from '../contracts/color.js';
import type { Rect } from '../contracts/geometry.js';
import type { PixelBuffer } from '../contracts/surface.js';
import * as colorSpace from './color-space.js';

// Imported values are copied to module constants once, here. Imported bindings are live, and
// module runners that rewrite ESM for tests (vitest) compile every read of one into a getter call:
// in a loop over a 160×48 frame that is a 10× slowdown, which would make tests and benchmarks lie.
// Bundled and native-ESM builds are unaffected either way.
const { ColorKind, DEFAULT_COLOR, TRANSPARENT } = colorContract;
const { NearestRgbLut, colorRgb } = colorSpace;

/** Fits colours to a fixed palette by perceptual distance. */
export interface PaletteMatcher {
  /** The palette, as given (any colour kind that has an RGB value). */
  readonly palette: readonly Color[];
  /**
   * Typical distance between neighbouring palette entries, in RGB units: the median over entries
   * of the distance to the nearest other entry. Ordered dithering spreads thresholds over this.
   */
  readonly spread: number;
  /** The 0xRRGGBB a colour resolves to under this matcher's terminal palette, or -1 without one. */
  resolve(c: Color): number;
  /** Index of the nearest palette entry, or -1 for Default, Transparent and malformed colours. */
  nearestIndex(c: Color): number;
  /** The nearest palette entry. Default and Transparent pass through unchanged. */
  nearest(c: Color): Color;
}

/** Options for `createPaletteMatcher`. */
export interface PaletteMatcherOptions {
  /** Terminal palette used to resolve Ansi16/Indexed colours (xterm defaults when omitted). */
  readonly ansi16?: readonly number[];
}

/**
 * Builds a matcher for `palette`. Throws on an empty palette or on entries without an RGB value
 * (Default, Transparent): a palette is a list of real colours.
 */
export function createPaletteMatcher(palette: readonly Color[], options: PaletteMatcherOptions = {}): PaletteMatcher {
  const ansi16 = options.ansi16;
  const rgbs = palette.map((c, i) => {
    const v = ansi16 === undefined ? colorRgb(c) : colorRgb(c, ansi16);
    if (v < 0) throw new RangeError(`palette entry ${i} has no RGB value`);
    return v;
  });
  const lut = new NearestRgbLut(rgbs);
  const frozen = Object.freeze([...palette]);
  const spread = medianNeighbourDistance(rgbs);
  const resolve = ansi16 === undefined ? (c: Color) => colorRgb(c) : (c: Color) => colorRgb(c, ansi16);
  return Object.freeze({
    palette: frozen,
    spread,
    resolve,
    nearestIndex(c: Color): number {
      const v = resolve(c);
      return v < 0 ? -1 : lut.nearestIndex(v);
    },
    nearest(c: Color): Color {
      const v = resolve(c);
      return v < 0 ? (c === TRANSPARENT ? c : DEFAULT_COLOR) : frozen[lut.nearestIndex(v)]!;
    },
  });
}

function medianNeighbourDistance(rgbs: readonly number[]): number {
  if (rgbs.length < 2) return 0;
  const nearest = rgbs.map((a, i) => {
    let best = Infinity;
    rgbs.forEach((b, j) => {
      if (i === j || a === b) return;
      const dr = ((a >>> 16) & 0xff) - ((b >>> 16) & 0xff);
      const dg = ((a >>> 8) & 0xff) - ((b >>> 8) & 0xff);
      const db = (a & 0xff) - (b & 0xff);
      best = Math.min(best, Math.sqrt(dr * dr + dg * dg + db * db));
    });
    return best;
  });
  const finite = nearest.filter(Number.isFinite).sort((x, y) => x - y);
  return finite.length === 0 ? 0 : finite[Math.floor(finite.length / 2)]!;
}

// ─── Ordered dithering ───────────────────────────────────────────────────────────────────────────

/** Builds a Bayer threshold matrix of size 2^k, normalized to offsets in (-0.5, 0.5). */
function bayer(size: 4 | 8): Float32Array {
  let m = [0];
  let n = 1;
  while (n < size) {
    const next = new Array<number>(4 * n * n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const v = 4 * m[y * n + x]!;
        next[y * 2 * n + x] = v;
        next[y * 2 * n + x + n] = v + 2;
        next[(y + n) * 2 * n + x] = v + 3;
        next[(y + n) * 2 * n + x + n] = v + 1;
      }
    }
    m = next;
    n *= 2;
  }
  return Float32Array.from(m, (v) => (v + 0.5) / (size * size) - 0.5);
}

/** 4×4 Bayer offsets in (-0.5, 0.5), row-major. */
export const BAYER4: Float32Array = bayer(4);
/** 8×8 Bayer offsets in (-0.5, 0.5), row-major. */
export const BAYER8: Float32Array = bayer(8);

/** Options for `ditherPixels`. */
export interface DitherOptions {
  /** 'bayer4' (default), 'bayer8' (finer pattern, smoother on large areas) or 'none' (nearest only). */
  readonly method?: 'bayer4' | 'bayer8' | 'none';
  /** Multiplier on `matcher.spread` (default 1). Lower keeps flat areas flatter; 0 disables dithering. */
  readonly strength?: number;
  /**
   * Screen position of the buffer's (0,0), so the pattern stays anchored to the screen when a
   * sprite moves (a pattern that moves with the sprite crawls). Default 0,0.
   */
  readonly originX?: number;
  readonly originY?: number;
  /** Region of `src` to process (default: all of it). The same region of `dst` is written. */
  readonly region?: Rect;
}

/**
 * Maps every pixel of `src` onto the matcher's palette, with ordered dithering, writing `dst`
 * (which may be `src` itself). Default and Transparent pixels are copied unchanged. Only the
 * overlap of `region`, `src` and `dst` is processed. Allocation-free.
 */
export function ditherPixels(src: PixelBuffer, dst: PixelBuffer, matcher: PaletteMatcher, options: DitherOptions = {}): void {
  const method = options.method ?? 'bayer4';
  const amount = matcher.spread * (options.strength ?? 1);
  const matrix = method === 'bayer8' ? BAYER8 : BAYER4;
  const size = method === 'bayer8' ? 8 : 4;
  const mask = size - 1;
  const dither = method !== 'none' && amount > 0;
  const ox = Math.trunc(options.originX ?? 0);
  const oy = Math.trunc(options.originY ?? 0);
  const region = options.region;
  const x0 = Math.max(0, region === undefined ? 0 : Math.trunc(region.x));
  const y0 = Math.max(0, region === undefined ? 0 : Math.trunc(region.y));
  const x1 = Math.min(src.width, dst.width, region === undefined ? Infinity : Math.trunc(region.x + region.width));
  const y1 = Math.min(src.height, dst.height, region === undefined ? Infinity : Math.trunc(region.y + region.height));
  const sd = src.data;
  const dd = dst.data;
  const palette = matcher.palette;
  for (let y = y0; y < y1; y++) {
    const srow = y * src.stride;
    const drow = y * dst.stride;
    const mrow = ((y + oy) & mask) * size;
    for (let x = x0; x < x1; x++) {
      const c = sd[srow + x]!;
      const kind = c >>> 24;
      if (kind !== ColorKind.Rgb && kind !== ColorKind.Ansi16 && kind !== ColorKind.Indexed) {
        dd[drow + x] = c;
        continue;
      }
      if (!dither) {
        dd[drow + x] = palette[matcher.nearestIndex(c)]!;
        continue;
      }
      const v = matcher.resolve(c);
      const off = matrix[mrow + ((x + ox) & mask)]! * amount;
      const r = clampByte(((v >>> 16) & 0xff) + off);
      const g = clampByte(((v >>> 8) & 0xff) + off);
      const b = clampByte((v & 0xff) + off);
      dd[drow + x] = palette[matcher.nearestIndex((ColorKind.Rgb << 24) | (r << 16) | (g << 8) | b)]!;
    }
  }
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0;
}
