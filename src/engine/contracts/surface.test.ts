import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR, TRANSPARENT, rgb } from './color.js';
import { BlockGlyph } from './glyph.js';
import {
  ATTR_MASK,
  Attr,
  CELL_WORDS,
  CellWord,
  GRAPHEME_FLAG,
  MAX_LINK_ID,
  META_CONTINUATION,
  META_WIDE,
  UnderlineStyle,
  cellOffset,
  createPixelBuffer,
  encodeHalfCell,
  graphemeIdOf,
  graphemeRef,
  halfBottom,
  halfTop,
  isContinuation,
  isGraphemeRef,
  isWideLead,
  metaAttrs,
  metaLink,
  packMeta,
  underline,
  underlineStyleOf,
} from './surface.js';

describe('cell layout', () => {
  it('stores five words per cell, row-major', () => {
    expect(CELL_WORDS).toBe(5);
    expect(cellOffset(0, 0, 80)).toBe(0);
    expect(cellOffset(1, 0, 80)).toBe(5);
    expect(cellOffset(0, 1, 80)).toBe(400);
    expect(cellOffset(3, 2, 10)).toBe((2 * 10 + 3) * 5);
  });
});

describe('grapheme references', () => {
  it('flags pool ids with the top bit, distinct from any code point', () => {
    const ref = graphemeRef(42);
    expect(isGraphemeRef(ref)).toBe(true);
    expect(graphemeIdOf(ref)).toBe(42);
    expect(ref >>> 0).toBe((GRAPHEME_FLAG | 42) >>> 0);
    expect(isGraphemeRef(0x10ffff)).toBe(false);
    expect(isGraphemeRef(0x41)).toBe(false);
  });

  it('survives storage in a Uint32Array', () => {
    const cells = new Uint32Array(1);
    cells[0] = graphemeRef(7);
    expect(isGraphemeRef(cells[0]!)).toBe(true);
    expect(graphemeIdOf(cells[0]!)).toBe(7);
  });
});

describe('attributes and META packing', () => {
  it('packs underline styles into bits 3..5 without touching other attributes', () => {
    const attrs = Attr.Bold | Attr.Italic | underline(UnderlineStyle.Curly);
    expect(underlineStyleOf(attrs)).toBe(UnderlineStyle.Curly);
    expect(attrs & Attr.Bold).toBe(Attr.Bold);
    for (const style of [UnderlineStyle.None, UnderlineStyle.Single, UnderlineStyle.Double, UnderlineStyle.Curly, UnderlineStyle.Dotted, UnderlineStyle.Dashed]) {
      expect(underlineStyleOf(underline(style))).toBe(style);
    }
  });

  it('keeps attribute bits disjoint', () => {
    const bits = [...Object.values(Attr), underline(UnderlineStyle.Dashed) | underline(UnderlineStyle.Double)];
    let seen = 0;
    for (const b of Object.values(Attr)) {
      expect(seen & b).toBe(0);
      seen |= b;
    }
    for (const b of bits) expect(b & ~ATTR_MASK).toBe(0);
  });

  it('round-trips attrs, width flags and link id', () => {
    const meta = packMeta(Attr.Bold | Attr.Strike, META_WIDE, 1234);
    expect(metaAttrs(meta)).toBe(Attr.Bold | Attr.Strike);
    expect(isWideLead(meta)).toBe(true);
    expect(isContinuation(meta)).toBe(false);
    expect(metaLink(meta)).toBe(1234);
    expect(isContinuation(packMeta(0, META_CONTINUATION, 0))).toBe(true);
  });

  it('masks out-of-range parts instead of corrupting neighbours', () => {
    const meta = packMeta(0xffffffff, 0, MAX_LINK_ID + 5);
    expect(metaAttrs(meta)).toBe(ATTR_MASK);
    expect(isWideLead(meta) || isContinuation(meta)).toBe(false);
    expect(metaLink(meta)).toBe(4);
    expect(metaLink(packMeta(0, 0, MAX_LINK_ID))).toBe(MAX_LINK_ID);
    expect(packMeta(0, 0, MAX_LINK_ID)).toBeGreaterThan(0);
  });
});

describe('half-block cells', () => {
  const red = rgb(255, 0, 0);
  const blue = rgb(0, 0, 255);

  const encode = (top: number, bottom: number): Uint32Array => {
    const cells = new Uint32Array(CELL_WORDS).fill(0xdead);
    encodeHalfCell(cells, 0, top, bottom);
    return cells;
  };

  it('uses a space with the colour as background when both pixels match', () => {
    const c = encode(red, red);
    expect([c[CellWord.Glyph], c[CellWord.Fg], c[CellWord.Bg]]).toEqual([BlockGlyph.Space, DEFAULT_COLOR, red]);
  });

  it('uses the upper half block for two colours', () => {
    const c = encode(red, blue);
    expect([c[CellWord.Glyph], c[CellWord.Fg], c[CellWord.Bg]]).toEqual([BlockGlyph.UpperHalf, red, blue]);
  });

  it('flips to the lower half block when the top is the default background', () => {
    const c = encode(DEFAULT_COLOR, blue);
    expect([c[CellWord.Glyph], c[CellWord.Fg], c[CellWord.Bg]]).toEqual([BlockGlyph.LowerHalf, blue, DEFAULT_COLOR]);
  });

  it('clears underline and META', () => {
    const c = encode(red, blue);
    expect(c[CellWord.Underline]).toBe(0);
    expect(c[CellWord.Meta]).toBe(0);
  });

  it('reads back the pixels it encoded', () => {
    const colours = [DEFAULT_COLOR, red, blue];
    for (const top of colours) {
      for (const bottom of colours) {
        const c = encode(top, bottom);
        expect(halfTop(c[0]!, c[1]!, c[2]!)).toBe(top);
        expect(halfBottom(c[0]!, c[1]!, c[2]!)).toBe(bottom);
      }
    }
  });

  it('reads a full block as fg on both halves', () => {
    expect(halfTop(BlockGlyph.FullBlock, red, blue)).toBe(red);
    expect(halfBottom(BlockGlyph.FullBlock, red, blue)).toBe(red);
  });
});

describe('createPixelBuffer()', () => {
  it('fills with transparent by default', () => {
    const p = createPixelBuffer(3, 2);
    expect(p).toMatchObject({ width: 3, height: 2, stride: 3 });
    expect(p.data).toHaveLength(6);
    expect([...p.data].every((v) => v === TRANSPARENT)).toBe(true);
  });

  it('accepts a fill colour and clamps bad sizes', () => {
    expect([...createPixelBuffer(2, 1, rgb(1, 2, 3)).data]).toEqual([rgb(1, 2, 3), rgb(1, 2, 3)]);
    expect(createPixelBuffer(-1, 2.7).data).toHaveLength(0);
  });
});
