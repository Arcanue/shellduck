/**
 * Block-element tables for the pixel layer: which glyph shows which sub-pixel pattern, and how to
 * read a glyph that is already on screen back as a pattern.
 *
 * Every fine pixel mode (glyph.ts) splits a cell into a grid of sub-pixels and draws it with one
 * glyph in two colours: sub-pixels whose bit is set show the fg, the rest show the bg. Bits are
 * numbered row-major with the left column first, which is exactly Unicode's own numbering of the
 * sextant and octant characters (`BLOCK SEXTANT-n` / `BLOCK OCTANT-n` cover the cells n, bit n-1):
 *
 * ```text
 *  quadrant (2×2)   sextant (2×3)   octant (2×4)
 *     0 1              0 1             0 1
 *     2 3              2 3             2 3
 *                      4 5             4 5
 *                                      6 7
 * ```
 *
 * Unicode leaves out of the sextant and octant blocks every pattern that already had a character
 * elsewhere (space, full block, halves, quadrants, quarter blocks), so the tables below fill those
 * gaps by hand and assign the rest in code-point order. The octant gaps were derived from the
 * Unicode 16.0 UnicodeData.txt names; a load-time check fails loudly if the count ever drifts.
 */

import type { PixelMode } from '../contracts/glyph.js';

/** Fine pixel modes: the ones drawn with block glyphs and a two-colour fit. */
export type BlockPixelMode = 'quadrant' | 'sextant' | 'octant';

/** Sub-pixel grid of a block mode. */
export interface BlockGrid {
  readonly cols: 2;
  readonly rows: 2 | 3 | 4;
  /** Sub-pixels per cell (cols × rows). */
  readonly count: 4 | 6 | 8;
  /** Bit mask with every sub-pixel set. */
  readonly full: number;
}

/** The sub-pixel grids, by mode. */
export const BLOCK_GRIDS: Readonly<Record<BlockPixelMode, BlockGrid>> = Object.freeze({
  quadrant: Object.freeze({ cols: 2, rows: 2, count: 4, full: 0x0f }),
  sextant: Object.freeze({ cols: 2, rows: 3, count: 6, full: 0x3f }),
  octant: Object.freeze({ cols: 2, rows: 4, count: 8, full: 0xff }),
});

/** True for the modes drawn with block glyphs (not 'cell' or 'half'). */
export function isBlockMode(mode: PixelMode): mode is BlockPixelMode {
  return mode === 'quadrant' || mode === 'sextant' || mode === 'octant';
}

// ─── Encode tables: mask → code point ────────────────────────────────────────────────────────────

/** Quadrant mask (bit 0 upper left … bit 3 lower right) → code point. All 16 patterns exist. */
export const QUADRANT_GLYPHS: Uint32Array = Uint32Array.from([
  0x0020, // ·
  0x2598, // ▘ upper left
  0x259d, // ▝ upper right
  0x2580, // ▀ upper half
  0x2596, // ▖ lower left
  0x258c, // ▌ left half
  0x259e, // ▞ upper right + lower left
  0x259b, // ▛
  0x2597, // ▗ lower right
  0x259a, // ▚ upper left + lower right
  0x2590, // ▐ right half
  0x259c, // ▜
  0x2584, // ▄ lower half
  0x2599, // ▙
  0x259f, // ▟
  0x2588, // █
]);

/** Sextant patterns that live outside U+1FB00–1FB3B. */
const SEXTANT_GAPS: ReadonlyMap<number, number> = new Map([
  [0, 0x0020],
  [21, 0x258c], // ▌ left column
  [42, 0x2590], // ▐ right column
  [63, 0x2588], // █
]);

/** Octant patterns that live outside U+1CD00–1CDE5 (Unicode 16.0). */
const OCTANT_GAPS: ReadonlyMap<number, number> = new Map([
  [0, 0x0020],
  [1, 0x1cea8], // LEFT HALF UPPER ONE QUARTER BLOCK
  [2, 0x1ceab], // RIGHT HALF UPPER ONE QUARTER BLOCK
  [3, 0x1fb82], // UPPER ONE QUARTER BLOCK
  [5, 0x2598], // ▘
  [10, 0x259d], // ▝
  [15, 0x2580], // ▀
  [20, 0x1fbe6], // MIDDLE LEFT ONE QUARTER BLOCK
  [40, 0x1fbe7], // MIDDLE RIGHT ONE QUARTER BLOCK
  [63, 0x1fb85], // UPPER THREE QUARTERS BLOCK
  [64, 0x1cea3], // LEFT HALF LOWER ONE QUARTER BLOCK
  [80, 0x2596], // ▖
  [85, 0x258c], // ▌
  [90, 0x259e], // ▞
  [95, 0x259b], // ▛
  [128, 0x1cea0], // RIGHT HALF LOWER ONE QUARTER BLOCK
  [160, 0x2597], // ▗
  [165, 0x259a], // ▚
  [170, 0x2590], // ▐
  [175, 0x259c], // ▜
  [192, 0x2582], // ▂ LOWER ONE QUARTER BLOCK
  [240, 0x2584], // ▄
  [245, 0x2599], // ▙
  [250, 0x259f], // ▟
  [252, 0x2586], // ▆ LOWER THREE QUARTERS BLOCK
  [255, 0x2588], // █
]);

/**
 * Builds a mask → code point table: gap patterns from `gaps`, every other pattern numbered from
 * `base` in mask order. Throws when the numbering does not end exactly at `last`, so a typo in the
 * gap list can never silently shift every glyph by one.
 */
function buildTable(size: number, base: number, last: number, gaps: ReadonlyMap<number, number>): Uint32Array {
  const table = new Uint32Array(size);
  let next = base;
  for (let mask = 0; mask < size; mask++) {
    const gap = gaps.get(mask);
    if (gap !== undefined) table[mask] = gap;
    else table[mask] = next++;
  }
  if (next !== last + 1) throw new Error(`block glyph table ends at U+${(next - 1).toString(16)}, expected U+${last.toString(16)}`);
  return table;
}

/** Sextant mask (bits 0..5, see the file comment) → code point. */
export const SEXTANT_GLYPHS: Uint32Array = buildTable(64, 0x1fb00, 0x1fb3b, SEXTANT_GAPS);

/** Octant mask (bits 0..7, see the file comment) → code point. */
export const OCTANT_GLYPHS: Uint32Array = buildTable(256, 0x1cd00, 0x1cde5, OCTANT_GAPS);

/** The encode table of a block mode. */
export function blockGlyphs(mode: BlockPixelMode): Uint32Array {
  return mode === 'quadrant' ? QUADRANT_GLYPHS : mode === 'sextant' ? SEXTANT_GLYPHS : OCTANT_GLYPHS;
}

// ─── Decode: what an on-screen glyph covers ──────────────────────────────────────────────────────

/**
 * Coverage of a cell on a 2 × 12 grid (bit `row * 2 + col`). Twelve rows is the least common
 * multiple of 2, 3 and 4, so quadrant, sextant and octant shapes are all exact on it and a glyph
 * drawn in one mode can be read back in another by sampling sub-pixel centres.
 */
const COVERAGE_ROWS = 12;

function coverageOf(mask: number, rows: number): number {
  let cov = 0;
  for (let r = 0; r < COVERAGE_ROWS; r++) {
    const sr = Math.floor((r * rows) / COVERAGE_ROWS);
    for (let c = 0; c < 2; c++) {
      if (mask & (1 << (sr * 2 + c))) cov |= 1 << (r * 2 + c);
    }
  }
  return cov >>> 0;
}

function maskOf(cov: number, rows: number): number {
  let mask = 0;
  for (let sr = 0; sr < rows; sr++) {
    const r = Math.floor(((sr + 0.5) * COVERAGE_ROWS) / rows);
    for (let c = 0; c < 2; c++) {
      if (cov & (1 << (r * 2 + c))) mask |= 1 << (sr * 2 + c);
    }
  }
  return mask;
}

/** Every block glyph the tables know → its coverage. Built once at load. */
const COVERAGE: ReadonlyMap<number, number> = (() => {
  const map = new Map<number, number>();
  const add = (table: Uint32Array, rows: number): void => {
    for (let mask = 0; mask < table.length; mask++) {
      const cp = table[mask]!;
      const cov = coverageOf(mask, rows);
      const prev = map.get(cp);
      if (prev !== undefined && prev !== cov) throw new Error(`U+${cp.toString(16)} has two shapes in the block tables`);
      map.set(cp, cov);
    }
  };
  add(QUADRANT_GLYPHS, 2);
  add(SEXTANT_GLYPHS, 3);
  add(OCTANT_GLYPHS, 4);
  return map;
})();

const DECODE: Readonly<Record<BlockPixelMode, ReadonlyMap<number, number>>> = (() => {
  const build = (rows: number): Map<number, number> => {
    const m = new Map<number, number>();
    for (const [cp, cov] of COVERAGE) m.set(cp, maskOf(cov, rows));
    return m;
  };
  return { quadrant: build(2), sextant: build(3), octant: build(4) };
})();

/**
 * The sub-pixel mask a glyph shows in `mode` (set bits are fg), or -1 when the glyph is not a block
 * element (text, a continuation cell): such cells read as all background, like `pixelAt` does.
 * Glyphs from another block mode are sampled at the sub-pixel centres, so a quadrant read in octant
 * mode is exact and a sextant read in octant mode is the nearest approximation.
 */
export function decodeBlockMask(mode: BlockPixelMode, glyph: number): number {
  return DECODE[mode].get(glyph) ?? -1;
}

/** True when `glyph` is a block element the pixel layer can read back (in any block mode). */
export function isBlockGlyph(glyph: number): boolean {
  return COVERAGE.has(glyph);
}
