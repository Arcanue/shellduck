/**
 * Pictures on a terminal with 256 colours (Terminal before macOS 26). Its dark shades are nearly all
 * greys, so the nearest colour to a dusky blue or a deep teal is a grey, and a whole scene turns to
 * ash. For a colour that has a hue, this picks among the palette's coloured entries instead, by
 * lightness and hue; greys stay greys.
 */

import { ColorKind, colorKind, rgb, xterm256Rgb, type Color } from '../../engine/contracts/index.js';
import { rgbToOklab } from '../../engine/render/index.js';

/** Below this the eye sees a grey (Oklab chroma). */
const GREY = 0.018;
/** What hue weighs against lightness. */
const HUE = 0.12;

interface Entry {
  readonly color: Color;
  readonly l: number;
  readonly a: number;
  readonly b: number;
  readonly chroma: number;
}

const lab = new Float64Array(3);
let entries: readonly Entry[] | undefined;

/** The coloured entries of the 6×6×6 cube, as the RGB they show. */
function cube(): readonly Entry[] {
  const out: Entry[] = [];
  for (let i = 16; i < 232; i++) {
    const v = xterm256Rgb(i);
    rgbToOklab(v, lab);
    const chroma = Math.hypot(lab[1]!, lab[2]!);
    if (chroma > GREY) out.push({ color: rgb((v >> 16) & 255, (v >> 8) & 255, v & 255), l: lab[0]!, a: lab[1]! / chroma, b: lab[2]! / chroma, chroma });
  }
  return out;
}

const known = new Map<number, Map<Color, Color>>();

/**
 * The colour of the 256 that keeps `c`'s hue, as RGB; `c` itself when it is a grey or no RGB colour.
 * `louder` is how much more colourful than `c` it may be before that counts against it: little for
 * a large calm area, more for a thing that should stand out.
 */
export function fit256(c: Color, louder = 0.03): Color {
  if (colorKind(c) !== ColorKind.Rgb) return c;
  let fits = known.get(louder);
  if (fits === undefined) known.set(louder, (fits = new Map()));
  const seen = fits.get(c);
  if (seen !== undefined) return seen;
  rgbToOklab(c & 0xffffff, lab);
  const l = lab[0]!;
  const chroma = Math.hypot(lab[1]!, lab[2]!);
  let best = c;
  if (chroma > GREY) {
    const a = lab[1]! / chroma;
    const b = lab[2]! / chroma;
    let least = Infinity;
    for (const e of (entries ??= cube())) {
      // Chord between the two hues (0 the same, 2 opposite), and how much louder the entry is.
      const hue = Math.hypot(e.a - a, e.b - b) * HUE;
      const loud = Math.max(0, e.chroma - chroma - louder);
      const d = (e.l - l) ** 2 + hue ** 2 + loud ** 2;
      if (d < least) {
        least = d;
        best = e.color;
      }
    }
  }
  if (fits.size > 512) fits.clear();
  fits.set(c, best);
  return best;
}
