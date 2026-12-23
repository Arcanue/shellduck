import { describe, expect, it } from 'vitest';
import { BLOCK_GRIDS, OCTANT_GLYPHS, QUADRANT_GLYPHS, SEXTANT_GLYPHS, blockGlyphs, decodeBlockMask, isBlockGlyph, isBlockMode } from './glyph-blocks.js';

const cp = (s: string): number => s.codePointAt(0)!;

describe('encode tables', () => {
  it('have one entry per pattern, all distinct', () => {
    for (const [table, size] of [[QUADRANT_GLYPHS, 16], [SEXTANT_GLYPHS, 64], [OCTANT_GLYPHS, 256]] as const) {
      expect(table).toHaveLength(size);
      expect(new Set(table).size).toBe(size);
    }
  });

  it('map quadrant patterns to the block elements', () => {
    expect(String.fromCodePoint(...QUADRANT_GLYPHS)).toBe(' ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█');
  });

  it('number sextants like Unicode (BLOCK SEXTANT-n = bit n-1) and fill the gaps', () => {
    expect(SEXTANT_GLYPHS[0b000001]).toBe(0x1fb00); // SEXTANT-1
    expect(SEXTANT_GLYPHS[0b000010]).toBe(0x1fb01); // SEXTANT-2
    expect(SEXTANT_GLYPHS[0b010100]).toBe(0x1fb13); // SEXTANT-35, last before the ▌ gap at 21
    expect(SEXTANT_GLYPHS[0b010110]).toBe(0x1fb14); // SEXTANT-235, first after the ▌ gap
    expect(SEXTANT_GLYPHS[62]).toBe(0x1fb3b); // SEXTANT-23456
    expect(SEXTANT_GLYPHS[0]).toBe(0x20);
    expect(SEXTANT_GLYPHS[21]).toBe(cp('▌'));
    expect(SEXTANT_GLYPHS[42]).toBe(cp('▐'));
    expect(SEXTANT_GLYPHS[63]).toBe(cp('█'));
  });

  it('number octants like Unicode 16 and use the older characters for the 26 gaps', () => {
    expect(OCTANT_GLYPHS[0b100]).toBe(0x1cd00); // BLOCK OCTANT-3
    expect(OCTANT_GLYPHS[0b11111110]).toBe(0x1cde5); // BLOCK OCTANT-2345678
    expect(OCTANT_GLYPHS[0]).toBe(0x20);
    expect(OCTANT_GLYPHS[0xff]).toBe(cp('█'));
    expect(OCTANT_GLYPHS[0x0f]).toBe(cp('▀'));
    expect(OCTANT_GLYPHS[0xf0]).toBe(cp('▄'));
    expect(OCTANT_GLYPHS[0b01010101]).toBe(cp('▌'));
    expect(OCTANT_GLYPHS[0b10101010]).toBe(cp('▐'));
    expect(OCTANT_GLYPHS[0b00000101]).toBe(cp('▘'));
    expect(OCTANT_GLYPHS[0b00000011]).toBe(0x1fb82); // UPPER ONE QUARTER BLOCK
    expect(OCTANT_GLYPHS[0b11000000]).toBe(cp('▂')); // LOWER ONE QUARTER BLOCK
    expect(OCTANT_GLYPHS[0b00000001]).toBe(0x1cea8); // LEFT HALF UPPER ONE QUARTER BLOCK
    expect(OCTANT_GLYPHS[0b10000000]).toBe(0x1cea0); // RIGHT HALF LOWER ONE QUARTER BLOCK
    expect(OCTANT_GLYPHS[0b00010100]).toBe(0x1fbe6); // MIDDLE LEFT ONE QUARTER BLOCK
  });

  it('uses only code points from the octant block for non-gap patterns', () => {
    const outside = [...OCTANT_GLYPHS].filter((c) => c < 0x1cd00 || c > 0x1cde5);
    expect(outside).toHaveLength(26);
  });

  it('agrees on shared glyphs across tables', () => {
    expect(QUADRANT_GLYPHS[0b0011]).toBe(OCTANT_GLYPHS[0x0f]);
    expect(QUADRANT_GLYPHS[0b0101]).toBe(SEXTANT_GLYPHS[21]);
    expect(blockGlyphs('quadrant')).toBe(QUADRANT_GLYPHS);
    expect(blockGlyphs('sextant')).toBe(SEXTANT_GLYPHS);
    expect(blockGlyphs('octant')).toBe(OCTANT_GLYPHS);
  });
});

describe('decodeBlockMask()', () => {
  it('inverts every encode table', () => {
    for (const mode of ['quadrant', 'sextant', 'octant'] as const) {
      const table = blockGlyphs(mode);
      for (let mask = 0; mask < table.length; mask++) expect(decodeBlockMask(mode, table[mask]!), `${mode} ${mask}`).toBe(mask);
    }
  });

  it('reads coarser shapes exactly in finer modes', () => {
    expect(decodeBlockMask('octant', cp('▀'))).toBe(0x0f);
    expect(decodeBlockMask('octant', cp('▚'))).toBe(0b10100101);
    expect(decodeBlockMask('sextant', cp('▌'))).toBe(21);
    expect(decodeBlockMask('sextant', cp('▀'))).toBe(0b000011);
  });

  it('samples finer shapes at sub-pixel centres in coarser modes', () => {
    // Sextant centres sit at 1/6, 1/2 and 5/6 of the cell height.
    // ▂ (bottom quarter) covers only the bottom centre; ▆ (bottom three quarters) the lower two.
    expect(decodeBlockMask('sextant', cp('▂'))).toBe(0b110000);
    expect(decodeBlockMask('sextant', cp('▆'))).toBe(0b111100);
    // An octant 'middle left quarter' reads as the middle-left sextant.
    expect(decodeBlockMask('sextant', 0x1fbe6)).toBe(0b000100);
  });

  it('returns -1 for anything that is not a block element', () => {
    expect(decodeBlockMask('quadrant', cp('A'))).toBe(-1);
    expect(decodeBlockMask('octant', 0)).toBe(-1);
    expect(isBlockGlyph(cp('A'))).toBe(false);
    expect(isBlockGlyph(0x1fb00)).toBe(true);
  });
});

describe('grids', () => {
  it('describe each block mode', () => {
    expect(BLOCK_GRIDS.quadrant).toMatchObject({ cols: 2, rows: 2, count: 4, full: 0xf });
    expect(BLOCK_GRIDS.sextant).toMatchObject({ cols: 2, rows: 3, count: 6, full: 0x3f });
    expect(BLOCK_GRIDS.octant).toMatchObject({ cols: 2, rows: 4, count: 8, full: 0xff });
    expect(isBlockMode('half')).toBe(false);
    expect(isBlockMode('cell')).toBe(false);
    expect(isBlockMode('sextant')).toBe(true);
  });
});
