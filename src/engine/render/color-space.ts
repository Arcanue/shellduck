/**
 * Colour maths for quantization, dithering and the pixel fit: sRGB → Oklab, luma, and a cached
 * nearest-colour lookup.
 *
 * Why Oklab: nearest-colour search in plain RGB picks visibly wrong greys and muddy hues (blue and
 * purple are close in RGB but far apart to the eye). Oklab is a perceptual space where Euclidean
 * distance tracks perceived difference well, and it costs three cube roots per colour, which the
 * lookup table below pays once per colour bin rather than once per cell.
 */

import * as colorContract from '../contracts/color.js';
import type { Color } from '../contracts/color.js';

// Imported values are copied to module constants once, here. Imported bindings are live, and
// module runners that rewrite ESM for tests (vitest) compile every read of one into a getter call:
// in a loop over a 160×48 frame that is a 10× slowdown, which would make tests and benchmarks lie.
// Bundled and native-ESM builds are unaffected either way.
const { ColorKind, XTERM_ANSI16, xterm256Rgb } = colorContract;

// ─── sRGB and Oklab ──────────────────────────────────────────────────────────────────────────────

/** sRGB byte → linear light, precomputed. */
const LINEAR: Float64Array = (() => {
  const t = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    t[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
  return t;
})();

/**
 * Converts a 0xRRGGBB value to Oklab and writes L, a, b to `out[offset..offset+2]`. Allocation-free
 * so it can run inside lookup-table fills.
 */
export function rgbToOklab(rgb24: number, out: Float64Array, offset = 0): void {
  const r = LINEAR[(rgb24 >>> 16) & 0xff]!;
  const g = LINEAR[(rgb24 >>> 8) & 0xff]!;
  const b = LINEAR[rgb24 & 0xff]!;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  out[offset] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[offset + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[offset + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}

const labA = new Float64Array(3);
const labB = new Float64Array(3);

/** Perceptual distance between two 0xRRGGBB values (Euclidean in Oklab; 0 = identical). */
export function rgbDistance(a: number, b: number): number {
  rgbToOklab(a, labA);
  rgbToOklab(b, labB);
  const dl = labA[0]! - labB[0]!;
  const da = labA[1]! - labB[1]!;
  const db = labA[2]! - labB[2]!;
  return Math.sqrt(dl * dl + da * da + db * db);
}

/** Rec. 709 luma of a 0xRRGGBB value, 0–255 (gamma-encoded, which is what "mean luma" splits want). */
export function rgbLuma(rgb24: number): number {
  return (((rgb24 >>> 16) & 0xff) * 2126 + ((rgb24 >>> 8) & 0xff) * 7152 + (rgb24 & 0xff) * 722) / 10000;
}

/**
 * The 0xRRGGBB a colour shows as, resolving palette colours through `ansi16` (xterm defaults when
 * unknown), or -1 for Default, Transparent and malformed colours. Like contracts `resolveRgb` but
 * returns a number, so hot loops do not branch on `undefined`.
 */
export function colorRgb(c: Color, ansi16: readonly number[] = XTERM_ANSI16): number {
  switch (c >>> 24) {
    case ColorKind.Rgb:
      return c & 0xffffff;
    case ColorKind.Ansi16:
      return xterm256Rgb(c & 0x0f, ansi16);
    case ColorKind.Indexed:
      return xterm256Rgb(c & 0xff, ansi16);
    default:
      return -1;
  }
}

/** Luma of any colour (palette colours resolved with xterm defaults), or -1 when it has no RGB. */
export function colorLuma(c: Color): number {
  const v = colorRgb(c);
  return v < 0 ? -1 : rgbLuma(v);
}

// ─── Nearest-colour lookup ───────────────────────────────────────────────────────────────────────

/** Bits per channel of the lookup table index: 6 bits = 262 144 bins, error ≤ 2 per channel. */
const LUT_BITS = 6;
const LUT_SIZE = 1 << (3 * LUT_BITS);
const LUT_EMPTY = 0xffff;

/** Oklab chroma below which an entry is a grey, and from which a colour has a hue worth keeping. */
const GREY = 0.02;
const CLEAR_HUE = 0.04;
/** How far a colour may move to keep its hue: in lightness, and in hue (cosine of 34°). */
const HUE_MAX_LIGHTER = 0.17;
const HUE_MIN_COS = 0.83;
const BROWN_MIN_COS = 0.98;

/**
 * Finds the perceptually nearest entry of a fixed RGB palette, caching answers in a lazily filled
 * 6-bit-per-channel table (512 KB, allocated on first use). After warm-up a lookup is one array
 * read, so quantizing every changed cell of a frame stays well under the encode budget.
 *
 * Exact palette colours always map to their own index (checked before binning), so palette art
 * survives quantization to its own palette unchanged.
 *
 * `keepHue` is for the 256 colours: the cube has next to no dark shades, so the nearest entry to a
 * night blue or a felt green is a grey, and a dusky picture turns to ash. A colour with a clear hue
 * whose nearest entry has none then takes the best entry of about its own hue and lightness, if
 * there is one. Near-greys (panels, quiet text) and everything that lands on a colour stay as they are.
 */
export class NearestRgbLut {
  /** The palette, as 0xRRGGBB values. */
  readonly palette: readonly number[];
  readonly #lab: Float64Array;
  readonly #exact = new Map<number, number>();
  #lut: Uint16Array | undefined;
  readonly #probe = new Float64Array(3);

  readonly #keepHue: boolean;

  constructor(palette: readonly number[], options: { readonly keepHue?: boolean } = {}) {
    this.#keepHue = options.keepHue === true;
    if (palette.length === 0 || palette.length > LUT_EMPTY) throw new RangeError(`palette needs 1..${LUT_EMPTY} colours, got ${palette.length}`);
    this.palette = Object.freeze(palette.map((v) => v & 0xffffff));
    this.#lab = new Float64Array(this.palette.length * 3);
    this.palette.forEach((v, i) => {
      rgbToOklab(v, this.#lab, i * 3);
      if (!this.#exact.has(v)) this.#exact.set(v, i);
    });
  }

  /** Index into `palette` of the entry nearest to a 0xRRGGBB value. */
  nearestIndex(rgb24: number): number {
    const v = rgb24 & 0xffffff;
    const exact = this.#exact.get(v);
    if (exact !== undefined) return exact;
    const shift = 8 - LUT_BITS;
    const key = (((v >>> (16 + shift)) & 0x3f) << (2 * LUT_BITS)) | (((v >>> (8 + shift)) & 0x3f) << LUT_BITS) | ((v >>> shift) & 0x3f);
    const lut = (this.#lut ??= new Uint16Array(LUT_SIZE).fill(LUT_EMPTY));
    let idx = lut[key]!;
    if (idx === LUT_EMPTY) {
      // Answer for the bin centre, so the result never depends on which colour filled the bin first.
      const keep = 0xff & ~((1 << shift) - 1);
      const half = 1 << (shift - 1);
      const r = ((v >>> 16) & keep) | half;
      const g = ((v >>> 8) & keep) | half;
      const b = (v & keep) | half;
      idx = this.#search((r << 16) | (g << 8) | b);
      lut[key] = idx;
    }
    return idx;
  }

  /** Brute-force nearest search, used to fill the table. */
  #search(rgb24: number): number {
    const p = this.#probe;
    rgbToOklab(rgb24, p);
    const lab = this.#lab;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0, o = 0; i < this.palette.length; i++, o += 3) {
      const dl = lab[o]! - p[0]!;
      const da = lab[o + 1]! - p[1]!;
      const db = lab[o + 2]! - p[2]!;
      const d = dl * dl + da * da + db * db;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return this.#keepHue ? this.#sameHue(best) : best;
  }

  /** `nearest`, or the entry that keeps the hue of the probed colour when `nearest` is a grey. */
  #sameHue(nearest: number): number {
    const [l, a, b] = this.#probe as unknown as readonly [number, number, number];
    const lab = this.#lab;
    const chroma = Math.hypot(a, b);
    if (chroma < CLEAR_HUE || Math.hypot(lab[nearest * 3 + 1]!, lab[nearest * 3 + 2]!) > GREY) return nearest;
    // The only dark shade near a brown is a red, which shouts: a brown stays grey.
    const minCos = a > 0 && b > 0 ? BROWN_MIN_COS : HUE_MIN_COS;
    let best = nearest;
    let bestD = Infinity;
    for (let i = 0, o = 0; i < this.palette.length; i++, o += 3) {
      const c = Math.hypot(lab[o + 1]!, lab[o + 2]!);
      const dl = lab[o]! - l;
      if (c <= GREY || Math.abs(dl) > HUE_MAX_LIGHTER) continue;
      const cos = (lab[o + 1]! * a + lab[o + 2]! * b) / (c * chroma);
      if (cos < minCos) continue;
      // Lightness first, then the hue (the chord between the two), then not much louder than asked.
      const hue = 0.12 * Math.sqrt(Math.max(0, 2 - 2 * cos));
      const loud = 0.8 * Math.max(0, c - chroma - 0.03);
      const d = dl * dl + hue * hue + loud * loud;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }
}
