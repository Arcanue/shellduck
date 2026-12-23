import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR, TRANSPARENT, indexed, rgb } from '../contracts/color.js';
import { BlockGlyph, PIXELS_PER_CELL, type PixelMode } from '../contracts/glyph.js';
import { CELL_WORDS, CellWord, cellOffset, createPixelBuffer, encodeHalfCell, type PixelBuffer, type RootSurface, type SurfaceCaps } from '../contracts/surface.js';
import { OCTANT_GLYPHS, QUADRANT_GLYPHS, SEXTANT_GLYPHS } from './glyph-blocks.js';
import { createSurface } from './surface.js';
import { checkSurfaceInvariants } from './surface-check.js';
import { defaultMeasure } from './text-measure.js';

const RED = rgb(255, 0, 0);
const GREEN = rgb(0, 255, 0);
const BLUE = rgb(0, 0, 255);
const WHITE = rgb(255, 255, 255);
const BLACK = rgb(0, 0, 0);
const ALL: readonly PixelMode[] = ['cell', 'half', 'quadrant', 'sextant', 'octant'];

function make(width: number, height: number, modes: readonly PixelMode[] = ALL): RootSurface {
  const caps: SurfaceCaps = { glyphTier: 2, pixelModes: modes, colorDepth: 'truecolor' };
  return createSurface({ size: { width, height }, caps, measure: defaultMeasure });
}

function words(s: RootSurface, x: number, y: number): number[] {
  const off = cellOffset(x, y, s.storage.width);
  return [...s.storage.cells.subarray(off, off + CELL_WORDS)];
}

function halfWords(top: number, bottom: number): number[] {
  const c = new Uint32Array(CELL_WORDS);
  encodeHalfCell(c, 0, top, bottom);
  return [...c];
}

/** A buffer from rows of colours. */
function buffer(rows: readonly (readonly number[])[]): PixelBuffer {
  const b = createPixelBuffer(rows[0]!.length, rows.length);
  rows.forEach((row, y) => row.forEach((c, x) => (b.data[y * b.stride + x] = c)));
  return b;
}

function wellFormed(s: RootSurface): void {
  expect(checkSurfaceInvariants(s.storage)).toEqual([]);
}

describe('plot() and pixelAt()', () => {
  it('sets top and bottom half-block pixels with the canonical encoding', () => {
    const s = make(3, 2);
    s.plot(0, 0, RED);
    expect(words(s, 0, 0)).toEqual(halfWords(RED, DEFAULT_COLOR));
    s.plot(0, 1, BLUE);
    expect(words(s, 0, 0)).toEqual([BlockGlyph.UpperHalf, RED, BLUE, 0, 0]);
    s.plot(1, 1, GREEN);
    expect(words(s, 1, 0)).toEqual([BlockGlyph.LowerHalf, GREEN, DEFAULT_COLOR, 0, 0]);
    s.plot(2, 2, RED);
    s.plot(2, 3, RED);
    expect(words(s, 2, 1)).toEqual([BlockGlyph.Space, DEFAULT_COLOR, RED, 0, 0]);
  });

  it('reads back what it plotted', () => {
    const s = make(4, 3);
    const colours = [RED, BLUE, DEFAULT_COLOR, indexed(42)];
    for (let py = 0; py < 6; py++) for (let px = 0; px < 4; px++) s.plot(px, py, colours[(px + py) % 4]!);
    for (let py = 0; py < 6; py++) for (let px = 0; px < 4; px++) expect(s.pixelAt(px, py)).toBe(colours[(px + py) % 4]);
  });

  it('ignores TRANSPARENT and anything outside the view', () => {
    const s = make(2, 1);
    s.storage.damage.reset();
    s.plot(0, 0, TRANSPARENT);
    s.plot(-1, 0, RED);
    s.plot(2, 0, RED);
    s.plot(0, 2, RED);
    s.plot(0, -1, RED);
    s.plot(Number.NaN, 0, RED);
    expect(s.storage.damage.any).toBe(false);
    expect(s.pixelAt(-1, 0)).toBe(TRANSPARENT);
    expect(s.pixelAt(0, 2)).toBe(TRANSPARENT);
  });

  it('reads text cells and spaces as their background, full blocks as fg', () => {
    const s = make(3, 1);
    s.text(0, 0, 'A', { fg: RED, bg: BLUE });
    s.set(1, 0, BlockGlyph.FullBlock, { fg: GREEN, bg: BLUE });
    expect([s.pixelAt(0, 0), s.pixelAt(0, 1)]).toEqual([BLUE, BLUE]);
    expect([s.pixelAt(1, 0), s.pixelAt(1, 1)]).toEqual([GREEN, GREEN]);
  });

  it('addresses pixels relative to a view', () => {
    const s = make(6, 3);
    const v = s.view({ x: 2, y: 1, width: 2, height: 2 });
    v.plot(1, 3, RED);
    expect(s.pixelAt(3, 5)).toBe(RED);
    expect(v.pixelAt(1, 3)).toBe(RED);
    v.plot(2, 0, RED);
    expect(s.pixelAt(4, 2)).toBe(DEFAULT_COLOR);
  });

  it('repairs a wide glyph it lands on', () => {
    const s = make(4, 1);
    s.text(0, 0, '世', { bg: BLUE });
    s.plot(1, 0, RED);
    expect(s.cellAt(0, 0)).toMatchObject({ glyph: ' ', width: 1, bg: BLUE });
    wellFormed(s);
  });

  it('in cell mode paints whole cells, so the last plot to a cell wins', () => {
    const s = make(2, 1, ['cell']);
    expect(s.pixelMode).toBe('cell');
    s.plot(0, 0, RED);
    s.plot(0, 1, BLUE);
    expect(words(s, 0, 0)).toEqual([BlockGlyph.Space, DEFAULT_COLOR, BLUE, 0, 0]);
    expect([s.pixelAt(0, 0), s.pixelAt(0, 1)]).toEqual([BLUE, BLUE]);
  });
});

describe('fillPixels()', () => {
  it('fills whole cells and keeps the other half of partly covered ones', () => {
    const s = make(3, 3);
    s.fillPixels({ x: 0, y: 0, width: 3, height: 6 }, BLUE);
    s.fillPixels({ x: 1, y: 1, width: 2, height: 3 }, RED);
    expect(words(s, 0, 0)).toEqual(halfWords(BLUE, BLUE));
    expect(words(s, 1, 0)).toEqual(halfWords(BLUE, RED));
    expect(words(s, 1, 1)).toEqual(halfWords(RED, RED));
    expect(words(s, 2, 2)).toEqual(halfWords(BLUE, BLUE));
  });

  it('clips to the view and ignores TRANSPARENT', () => {
    const s = make(4, 2);
    const v = s.view({ x: 1, y: 0, width: 2, height: 1 });
    v.fillPixels({ x: -5, y: -5, width: 50, height: 50 }, RED);
    expect(s.toText()).toBe('    \n    ');
    expect([s.pixelAt(0, 0), s.pixelAt(1, 0), s.pixelAt(2, 1), s.pixelAt(3, 0), s.pixelAt(1, 2)]).toEqual([DEFAULT_COLOR, RED, RED, DEFAULT_COLOR, DEFAULT_COLOR]);
    v.fillPixels({ x: 0, y: 0, width: 2, height: 2 }, TRANSPARENT);
    expect(s.pixelAt(1, 0)).toBe(RED);
  });

  it('paints whole cells in cell mode', () => {
    const s = make(2, 2, ['cell']);
    s.fillPixels({ x: 0, y: 1, width: 1, height: 1 }, GREEN);
    expect(words(s, 0, 0)).toEqual(halfWords(GREEN, GREEN));
    expect(words(s, 0, 1)).toEqual([0x20, 0, 0, 0, 0]);
  });

  it('repairs wide glyphs at its edges', () => {
    const s = make(6, 1);
    s.text(0, 0, '世界世');
    s.fillPixels({ x: 1, y: 0, width: 4, height: 2 }, RED);
    expect(s.cellAt(0, 0)?.glyph).toBe(' ');
    expect(s.cellAt(5, 0)?.glyph).toBe(' ');
    wellFormed(s);
  });
});

describe('blit() in half mode', () => {
  it('writes two pixels per cell, exactly like plotting each pixel', () => {
    const img = buffer([
      [RED, GREEN, DEFAULT_COLOR],
      [BLUE, GREEN, RED],
      [WHITE, BLACK, indexed(9)],
      [WHITE, RED, DEFAULT_COLOR],
    ]);
    const a = make(5, 3);
    const b = make(5, 3);
    a.blit(img, 1, 1, { mode: 'half' });
    for (let y = 0; y < 4; y++) for (let x = 0; x < 3; x++) b.plot(1 + x, 1 + y, img.data[y * 3 + x]!);
    expect([...a.storage.cells]).toEqual([...b.storage.cells]);
    wellFormed(a);
  });

  it('covers the full viewport on the fast path and diffs to nothing when repeated', () => {
    const s = make(40, 12);
    const frame = createPixelBuffer(40, 24);
    for (let i = 0; i < frame.data.length; i++) frame.data[i] = rgb(i % 256, (i * 7) % 256, (i * 13) % 256);
    s.blit(frame, 0, 0, { mode: 'half' });
    const first = s.storage.cells.slice();
    s.blit(frame, 0, 0, { mode: 'half' });
    expect(s.storage.cells).toEqual(first);
    for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) expect(s.pixelAt(x, y)).toBe(frame.data[y * 40 + x]);
  });

  it('keeps the other half of cells covered on one side (odd y offset)', () => {
    const s = make(2, 2);
    s.fillPixels({ x: 0, y: 0, width: 2, height: 4 }, BLUE);
    s.blit(buffer([[RED, RED], [RED, RED]]), 0, 1, { mode: 'half' });
    expect(words(s, 0, 0)).toEqual(halfWords(BLUE, RED));
    expect(words(s, 1, 1)).toEqual(halfWords(RED, BLUE));
  });

  it('skips TRANSPARENT pixels, and leaves cells that are fully transparent untouched', () => {
    const s = make(3, 1);
    s.text(0, 0, 'HUD', { fg: WHITE, bg: BLUE });
    s.blit(buffer([[TRANSPARENT, RED, TRANSPARENT], [TRANSPARENT, TRANSPARENT, GREEN]]), 0, 0, { mode: 'half' });
    expect(s.cellAt(0, 0)).toMatchObject({ glyph: 'H', fg: WHITE, bg: BLUE });
    expect(words(s, 1, 0)).toEqual(halfWords(RED, BLUE));
    expect(words(s, 2, 0)).toEqual(halfWords(BLUE, GREEN));
  });

  it('draws TRANSPARENT as DEFAULT when transparency is off', () => {
    const s = make(1, 1);
    s.fillPixels({ x: 0, y: 0, width: 1, height: 2 }, BLUE);
    s.blit(buffer([[TRANSPARENT], [RED]]), 0, 0, { mode: 'half', transparent: false });
    expect(words(s, 0, 0)).toEqual(halfWords(DEFAULT_COLOR, RED));
    wellFormed(s);
  });

  it('copies only the source sub-rectangle', () => {
    const s = make(2, 1);
    const img = buffer([
      [RED, GREEN, BLUE],
      [WHITE, BLACK, RED],
    ]);
    s.blit(img, 0, 0, { mode: 'half', source: { x: 1, y: 0, width: 2, height: 2 } });
    expect(words(s, 0, 0)).toEqual(halfWords(GREEN, BLACK));
    expect(words(s, 1, 0)).toEqual(halfWords(BLUE, RED));
    s.blit(img, 0, 0, { mode: 'half', source: { x: 5, y: 0, width: 2, height: 2 } });
    expect(words(s, 0, 0)).toEqual(halfWords(GREEN, BLACK));
  });

  it('clips to the view at negative offsets', () => {
    const s = make(4, 2);
    const v = s.view({ x: 1, y: 0, width: 2, height: 1 });
    const img = createPixelBuffer(4, 4, RED);
    v.blit(img, -1, -1, { mode: 'half' });
    expect(s.toText()).toBe('    \n    ');
    expect([s.pixelAt(0, 0), s.pixelAt(1, 0), s.pixelAt(2, 1), s.pixelAt(3, 0), s.pixelAt(1, 2)]).toEqual([DEFAULT_COLOR, RED, RED, DEFAULT_COLOR, DEFAULT_COLOR]);
  });

  it('repairs wide glyphs it cuts, including outside the view, and marks damage', () => {
    const s = make(8, 1);
    s.text(1, 0, '世界', { bg: GREEN });
    s.storage.damage.reset();
    s.view({ x: 2, y: 0, width: 2, height: 1 }).blit(createPixelBuffer(2, 2, RED), 0, 0, { mode: 'half' });
    expect(s.cellAt(1, 0)).toMatchObject({ glyph: ' ', bg: GREEN });
    expect(s.cellAt(4, 0)).toMatchObject({ glyph: ' ', bg: GREEN });
    expect(s.storage.damage.start[0]).toBe(1);
    expect(s.storage.damage.end[0]).toBe(5);
    wellFormed(s);
  });

  it('uses the surface pixel mode by default', () => {
    const s = make(2, 1, ['cell', 'half']);
    s.blit(buffer([[RED, GREEN], [BLUE, WHITE]]), 0, 0);
    expect(words(s, 0, 0)).toEqual(halfWords(RED, BLUE));
  });
});

describe('blit() in cell mode', () => {
  it('draws one source pixel per cell as a background-coloured space', () => {
    const s = make(3, 2);
    s.text(0, 0, 'abc');
    s.blit(buffer([[RED, TRANSPARENT], [GREEN, BLUE]]), 1, 0, { mode: 'cell' });
    expect(s.rowText(0)).toBe('a c');
    expect(words(s, 1, 0)).toEqual(halfWords(RED, RED));
    expect(words(s, 2, 1)).toEqual(halfWords(BLUE, BLUE));
    s.blit(buffer([[TRANSPARENT]]), 2, 0, { mode: 'cell', transparent: false });
    expect(words(s, 2, 0)).toEqual(halfWords(DEFAULT_COLOR, DEFAULT_COLOR));
    wellFormed(s);
  });
});

describe('blit() in block modes', () => {
  const two = (mode: 'quadrant' | 'sextant' | 'octant', mask: number): PixelBuffer => {
    const { x: cols, y: rows } = PIXELS_PER_CELL[mode];
    const b = createPixelBuffer(cols, rows);
    for (let i = 0; i < cols * rows; i++) b.data[i] = (mask >>> i) & 1 ? RED : BLUE;
    return b;
  };

  for (const [mode, table] of [['quadrant', QUADRANT_GLYPHS], ['sextant', SEXTANT_GLYPHS], ['octant', OCTANT_GLYPHS]] as const) {
    it(`draws every two-colour ${mode} pattern with the right glyph in canonical form`, () => {
      const s = make(1, 1);
      const full = table.length - 1;
      for (let mask = 1; mask < full; mask++) {
        s.blit(two(mode, mask), 0, 0, { mode });
        // The top-left sub-pixel's colour is the fg.
        const expected = mask & 1 ? [table[mask], RED, BLUE] : [table[~mask & full], BLUE, RED];
        expect(words(s, 0, 0), `mask ${mask}`).toEqual([...expected, 0, 0]);
      }
      s.blit(two(mode, 0), 0, 0, { mode });
      expect(words(s, 0, 0)).toEqual(halfWords(BLUE, BLUE));
    });
  }

  it('writes a half-block pattern exactly as the half mode does', () => {
    const q = make(1, 1);
    const h = make(1, 1);
    q.blit(buffer([[RED, RED], [BLUE, BLUE]]), 0, 0, { mode: 'quadrant' });
    h.blit(buffer([[RED], [BLUE]]), 0, 0, { mode: 'half' });
    expect(words(q, 0, 0)).toEqual(words(h, 0, 0));
    q.blit(buffer([[DEFAULT_COLOR, DEFAULT_COLOR], [GREEN, GREEN]]), 0, 0, { mode: 'quadrant' });
    expect(words(q, 0, 0)).toEqual(halfWords(DEFAULT_COLOR, GREEN));
  });

  it('always puts DEFAULT in the background slot', () => {
    const s = make(1, 1);
    s.blit(buffer([[DEFAULT_COLOR, RED], [RED, RED]]), 0, 0, { mode: 'quadrant' });
    expect(words(s, 0, 0)).toEqual([QUADRANT_GLYPHS[0b1110], RED, DEFAULT_COLOR, 0, 0]);
  });

  it('splits three or more colours by mean luma and averages each group', () => {
    const s = make(1, 1);
    const dark1 = rgb(10, 10, 10);
    const dark2 = rgb(30, 30, 30);
    s.blit(buffer([[WHITE, dark1], [dark2, rgb(250, 250, 250)]]), 0, 0, { mode: 'quadrant' });
    expect(words(s, 0, 0)).toEqual([QUADRANT_GLYPHS[0b1001], rgb(253, 253, 253), rgb(20, 20, 20), 0, 0]);
  });

  it('keeps DEFAULT pixels as their own group when fitting many colours', () => {
    const s = make(1, 1);
    s.blit(buffer([[DEFAULT_COLOR, RED], [GREEN, DEFAULT_COLOR]]), 0, 0, { mode: 'quadrant' });
    expect(words(s, 0, 0)).toEqual([QUADRANT_GLYPHS[0b0110], rgb(128, 128, 0), DEFAULT_COLOR, 0, 0]);
  });

  it('keeps existing sub-pixels where the source does not reach', () => {
    const s = make(2, 1);
    s.fillPixels({ x: 0, y: 0, width: 2, height: 1 }, RED);
    s.fillPixels({ x: 0, y: 1, width: 2, height: 1 }, BLUE);
    // One octant row covering only the left column of cell 0 at the bottom.
    s.blit(buffer([[GREEN]]), 0, 3, { mode: 'octant' });
    // Cell 0 now holds red over blue with one green sub-pixel: three colours, fitted.
    expect(s.cellAt(0, 0)?.glyph).not.toBe(' ');
    expect(words(s, 1, 0)).toEqual(halfWords(RED, BLUE));
    // Transparent sub-pixels keep what is there too: a red cell gains one white sextant.
    s.fillPixels({ x: 1, y: 0, width: 1, height: 2 }, RED);
    s.blit(buffer([[TRANSPARENT, TRANSPARENT], [TRANSPARENT, TRANSPARENT], [WHITE, TRANSPARENT]]), 2, 0, { mode: 'sextant' });
    expect(words(s, 1, 0)).toEqual([SEXTANT_GLYPHS[0b101111], RED, WHITE, 0, 0]);
    wellFormed(s);
  });

  it('leaves cells whose covered sub-pixels are all transparent untouched', () => {
    const s = make(2, 1);
    s.text(0, 0, 'ok');
    s.blit(createPixelBuffer(4, 4), 0, 0, { mode: 'octant' });
    expect(s.rowText(0)).toBe('ok');
  });

  it('produces equal words for equal pixels, so a re-blit changes nothing', () => {
    const s = make(10, 4);
    const img = createPixelBuffer(20, 16);
    for (let i = 0; i < img.data.length; i++) img.data[i] = [RED, GREEN, BLUE, DEFAULT_COLOR, WHITE][(i * 7 + (i >> 3)) % 5]!;
    for (const mode of ['quadrant', 'sextant', 'octant'] as const) {
      s.blit(img, 0, 0, { mode });
      const first = s.storage.cells.slice();
      s.blit(img, 0, 0, { mode });
      expect(s.storage.cells, mode).toEqual(first);
      wellFormed(s);
    }
  });
});

describe('blit() mode fallback', () => {
  it('falls back to the next coarser available mode, box-filtering to cover the same cells', () => {
    const s = make(2, 1, ['cell', 'half']);
    // 2×2 octant cells = a 4×4 image; each half-block pixel averages a 2×2 block.
    const img = buffer([
      [RED, RED, BLUE, BLUE],
      [RED, RED, BLUE, BLUE],
      [WHITE, BLACK, GREEN, GREEN],
      [BLACK, WHITE, GREEN, GREEN],
    ]);
    s.blit(img, 0, 0, { mode: 'octant' });
    expect(words(s, 0, 0)).toEqual(halfWords(RED, rgb(128, 128, 128)));
    expect(words(s, 1, 0)).toEqual(halfWords(BLUE, GREEN));
  });

  it('keeps exact palette colours and converts positions to the coarse grid', () => {
    const s = make(3, 1, ['cell', 'half', 'quadrant']);
    const p = indexed(202);
    s.blit(createPixelBuffer(2, 3, p), 2, 0, { mode: 'sextant' });
    // Sextant x=2 is cell 1; three sextant rows cover the cell's full height.
    expect(words(s, 1, 0)).toEqual(halfWords(p, p));
    expect(words(s, 0, 0)).toEqual([0x20, 0, 0, 0, 0]);
  });

  it('keeps destination pixels that the source covers less than half of', () => {
    const s = make(1, 1, ['cell', 'half']);
    s.fillPixels({ x: 0, y: 0, width: 1, height: 2 }, BLUE);
    // One octant pixel covers a quarter of a half-block pixel: not enough to replace it.
    s.blit(buffer([[RED]]), 0, 0, { mode: 'octant' });
    expect(words(s, 0, 0)).toEqual(halfWords(BLUE, BLUE));
  });

  it('treats TRANSPARENT as DEFAULT before filtering when transparency is off', () => {
    const s = make(1, 1, ['cell', 'half']);
    s.fillPixels({ x: 0, y: 0, width: 1, height: 2 }, BLUE);
    s.blit(createPixelBuffer(2, 4), 0, 0, { mode: 'octant', transparent: false });
    expect(words(s, 0, 0)).toEqual(halfWords(DEFAULT_COLOR, DEFAULT_COLOR));
    wellFormed(s);
  });

  it('falls back all the way to cell mode', () => {
    const s = make(1, 1, ['cell']);
    s.blit(buffer([[RED], [RED]]), 0, 0, { mode: 'half' });
    expect(words(s, 0, 0)).toEqual(halfWords(RED, RED));
  });
});

describe('storage words after pixel writes', () => {
  it('carries no attributes, links or width flags', () => {
    const s = make(2, 1);
    s.text(0, 0, 'ab', { attrs: 1, link: 9 });
    s.blit(createPixelBuffer(2, 2, RED), 0, 0, { mode: 'half' });
    for (let x = 0; x < 2; x++) {
      const w = words(s, x, 0);
      expect(w[CellWord.Underline]).toBe(0);
      expect(w[CellWord.Meta]).toBe(0);
    }
  });
});
