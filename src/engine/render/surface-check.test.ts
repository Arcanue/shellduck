import { describe, expect, it } from 'vitest';
import { TRANSPARENT, rgb } from '../contracts/color.js';
import { Attr, CELL_WORDS, CellWord, GRAPHEME_FLAG, META_CONTINUATION, META_WIDE, cellOffset, type RootSurface } from '../contracts/surface.js';
import { createSurface } from './surface.js';
import { checkSurfaceInvariants } from './surface-check.js';
import { defaultMeasure } from './text-measure.js';

function make(): RootSurface {
  return createSurface({ size: { width: 4, height: 2 }, caps: { glyphTier: 1, pixelModes: ['cell', 'half'], colorDepth: 'truecolor' }, measure: defaultMeasure });
}

function poke(s: RootSurface, x: number, y: number, word: number, value: number): void {
  s.storage.cells[cellOffset(x, y, s.storage.width) + word] = value;
}

describe('checkSurfaceInvariants()', () => {
  it('accepts a freshly drawn surface', () => {
    const s = make();
    s.text(0, 0, 'a世👩‍💻');
    expect(checkSurfaceInvariants(s.storage)).toEqual([]);
  });

  it('finds broken wide pairs', () => {
    const s = make();
    poke(s, 3, 0, CellWord.Meta, META_WIDE);
    poke(s, 0, 1, CellWord.Meta, META_CONTINUATION);
    poke(s, 0, 1, CellWord.Glyph, 0);
    poke(s, 2, 1, CellWord.Meta, META_WIDE | META_CONTINUATION);
    const rules = checkSurfaceInvariants(s.storage).map((v) => `${v.rule}@${v.x},${v.y}`);
    expect(rules).toContain('wide-pair@3,0');
    expect(rules).toContain('wide-pair@0,1');
    expect(rules).toContain('wide-pair@2,1');
  });

  it('finds a continuation cell that holds a glyph', () => {
    const s = make();
    s.text(0, 0, '世');
    poke(s, 1, 0, CellWord.Glyph, 0x41);
    expect(checkSurfaceInvariants(s.storage)).toEqual([{ x: 1, y: 0, rule: 'glyph', detail: 'CONT cell holds glyph 0x41' }]);
  });

  it('finds controls, bad code points, unknown graphemes and TRANSPARENT', () => {
    const s = make();
    poke(s, 0, 0, CellWord.Glyph, 0x1b);
    poke(s, 1, 0, CellWord.Glyph, 0x110000);
    poke(s, 2, 0, CellWord.Glyph, (GRAPHEME_FLAG | 7) >>> 0);
    poke(s, 3, 0, CellWord.Bg, TRANSPARENT);
    expect(checkSurfaceInvariants(s.storage).map((v) => v.rule)).toEqual(['control', 'glyph', 'grapheme', 'transparent']);
  });

  it('finds an underline colour without a style and reserved META bits', () => {
    const s = make();
    poke(s, 0, 1, CellWord.Underline, rgb(1, 2, 3));
    poke(s, 1, 1, CellWord.Meta, 1 << 14);
    expect(checkSurfaceInvariants(s.storage).map((v) => v.rule)).toEqual(['underline', 'reserved-bits']);
  });

  it('stops at the limit', () => {
    const s = make();
    s.storage.cells.fill(0x1b);
    for (let i = 0; i < s.storage.cells.length; i += CELL_WORDS) s.storage.cells[i + CellWord.Meta] = 0;
    expect(checkSurfaceInvariants(s.storage, 3)).toHaveLength(3);
  });
});

describe('pair-style (invariant 6)', () => {
  it('accepts a pair whose halves agree', () => {
    const s = make();
    s.text(0, 0, '世', { fg: 0x0100_0001, bg: 0x0100_0002, attrs: Attr.Bold, link: 3 });
    expect(checkSurfaceInvariants(s.storage)).toEqual([]);
  });

  it('reports a continuation whose colours, attrs or link differ from its lead', () => {
    for (const [word, value] of [
      [CellWord.Fg, 0x0100_0009],
      [CellWord.Bg, 0x0100_0009],
      [CellWord.Meta, -1],
    ] as const) {
      const s = make();
      s.text(0, 0, '世');
      const cont = CELL_WORDS + word;
      s.storage.cells[cont] = word === CellWord.Meta ? (s.storage.cells[cont]! | Attr.Dim) >>> 0 : value;
      expect(checkSurfaceInvariants(s.storage).map((v) => v.rule)).toEqual(['pair-style']);
    }
  });
});
