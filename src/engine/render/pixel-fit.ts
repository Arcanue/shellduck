/**
 * The two-colour fit: turns the 4, 6 or 8 sub-pixel colours of one cell into a block glyph, an fg
 * and a bg, in a canonical encoding so equal pixels always produce equal words.
 *
 * A cell shows at most two colours. When the sub-pixels hold one or two distinct colours the fit
 * is exact (and palette colours stay palette colours). With more, the sub-pixels are split by mean
 * luma (report 05 §2.2) and each group is averaged; DEFAULT pixels (the terminal background) always
 * form the background group on their own, so sprites over the terminal background keep crisp edges
 * instead of being averaged with a colour nobody knows.
 *
 * Canonical form (extends `encodeHalfCell` to every block mode):
 * 1. one colour → a space with that colour as bg and fg DEFAULT;
 * 2. a DEFAULT colour always goes in the bg slot (DEFAULT in the fg slot would mean the terminal's
 *    default *foreground*);
 * 3. otherwise the top-left sub-pixel's colour is the fg.
 * For a half-block pattern drawn in quadrant mode this yields exactly what `encodeHalfCell` writes
 * (`▀` with fg = top, or `▄` when the top is DEFAULT), so switching modes does not repaint cells.
 */

import * as colorContract from '../contracts/color.js';
import type { Color } from '../contracts/color.js';
import * as surfaceContract from '../contracts/surface.js';
import * as colorSpace from './color-space.js';

// Imported values are copied to module constants once, here. Imported bindings are live, and
// module runners that rewrite ESM for tests (vitest) compile every read of one into a getter call:
// in a loop over a 160×48 frame that is a 10× slowdown, which would make tests and benchmarks lie.
// Bundled and native-ESM builds are unaffected either way.
const { ColorKind, DEFAULT_COLOR } = colorContract;
const { CellWord, GLYPH_SPACE } = surfaceContract;
const { colorRgb, rgbLuma } = colorSpace;

const MAX_SUBPIXELS = 8;
const lumas = new Float64Array(MAX_SUBPIXELS);
const rgbs = new Int32Array(MAX_SUBPIXELS);

/**
 * Writes the canonical encoding of `n` (≤ 8) sub-pixel colours into the cell at `off`. Bit `i` of
 * the glyph mask is sub-pixel `colors[i]` (row-major, see glyph-blocks.ts). `colors` must not hold
 * TRANSPARENT (the caller resolves it). UNDERLINE and META are zeroed.
 */
export function encodeBlockCell(cells: Uint32Array, off: number, colors: Uint32Array, n: number, glyphs: Uint32Array): void {
  const a = colors[0]!;
  let b = -1;
  let many = false;
  for (let i = 1; i < n; i++) {
    const c = colors[i]!;
    if (c === a) continue;
    if (b === -1) b = c;
    else if (c !== b) {
      many = true;
      break;
    }
  }
  if (b === -1) {
    writeSpace(cells, off, a);
    return;
  }

  let mask = 0;
  let fg: number;
  let bg: number;
  if (!many) {
    for (let i = 0; i < n; i++) if (colors[i] === a) mask |= 1 << i;
    fg = a;
    bg = b;
  } else {
    mask = splitMask(colors, n);
    fg = groupColor(colors, n, mask, true);
    bg = groupColor(colors, n, mask, false);
    if (fg === bg) {
      writeSpace(cells, off, fg);
      return;
    }
  }

  const full = (1 << n) - 1;
  if (fg === DEFAULT_COLOR || (bg !== DEFAULT_COLOR && (mask & 1) === 0)) {
    const t = fg;
    fg = bg;
    bg = t;
    mask = ~mask & full;
  }
  cells[off + CellWord.Glyph] = glyphs[mask]!;
  cells[off + CellWord.Fg] = fg;
  cells[off + CellWord.Bg] = bg;
  cells[off + CellWord.Underline] = 0;
  cells[off + CellWord.Meta] = 0;
}

function writeSpace(cells: Uint32Array, off: number, color: number): void {
  cells[off + CellWord.Glyph] = GLYPH_SPACE;
  cells[off + CellWord.Fg] = DEFAULT_COLOR;
  cells[off + CellWord.Bg] = color;
  cells[off + CellWord.Underline] = 0;
  cells[off + CellWord.Meta] = 0;
}

/**
 * Splits ≥3 distinct colours into two groups; returns the mask of the "fg" group (before
 * canonical orientation). DEFAULT pixels are the other group when present; else pixels brighter
 * than the mean luma; else (all lumas equal) pixels nearer to the colour farthest from pixel 0.
 */
function splitMask(colors: Uint32Array, n: number): number {
  let mask = 0;
  let hasDefault = false;
  for (let i = 0; i < n; i++) {
    if (colors[i] === DEFAULT_COLOR) hasDefault = true;
    else mask |= 1 << i;
  }
  if (hasDefault) return mask;

  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = colorRgb(colors[i]!);
    const rgb = v < 0 ? 0 : v;
    rgbs[i] = rgb;
    const l = rgbLuma(rgb);
    lumas[i] = l;
    sum += l;
  }
  const mean = sum / n;
  mask = 0;
  for (let i = 0; i < n; i++) if (lumas[i]! > mean) mask |= 1 << i;
  if (mask !== 0) return mask;

  // Equal lumas (e.g. a red and a green of the same brightness): split around the farthest pair.
  const r0 = rgbs[0]!;
  let far = r0;
  let farD = -1;
  for (let i = 1; i < n; i++) {
    const d = rgbDist2(r0, rgbs[i]!);
    if (d > farD) {
      farD = d;
      far = rgbs[i]!;
    }
  }
  for (let i = 0; i < n; i++) if (rgbDist2(rgbs[i]!, far) < rgbDist2(rgbs[i]!, r0)) mask |= 1 << i;
  return mask === 0 ? 1 : mask;
}

function rgbDist2(a: number, b: number): number {
  const dr = ((a >>> 16) & 0xff) - ((b >>> 16) & 0xff);
  const dg = ((a >>> 8) & 0xff) - ((b >>> 8) & 0xff);
  const db = (a & 0xff) - (b & 0xff);
  return dr * dr + dg * dg + db * db;
}

/**
 * The colour of one group: the shared colour when every member agrees (palette colours survive),
 * else the mean of their RGB values.
 */
function groupColor(colors: Uint32Array, n: number, mask: number, inMask: boolean): Color {
  let first = -1;
  let same = true;
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    if ((((mask >>> i) & 1) === 1) !== inMask) continue;
    const c = colors[i]!;
    if (first === -1) first = c;
    else if (c !== first) same = false;
    const v = colorRgb(c);
    const rgb = v < 0 ? 0 : v;
    r += (rgb >>> 16) & 0xff;
    g += (rgb >>> 8) & 0xff;
    b += rgb & 0xff;
    count++;
  }
  if (count === 0) return DEFAULT_COLOR;
  if (same) return first;
  return ((ColorKind.Rgb << 24) | (Math.round(r / count) << 16) | (Math.round(g / count) << 8) | Math.round(b / count)) >>> 0;
}
