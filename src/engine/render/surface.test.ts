import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOR, TRANSPARENT, rgb } from '../contracts/color.js';
import type { PixelMode } from '../contracts/glyph.js';
import {
  Attr,
  CELL_WORDS,
  CellWord,
  GRAPHEME_FLAG,
  META_CONTINUATION,
  META_WIDE,
  UnderlineStyle,
  cellOffset,
  graphemeIdOf,
  isGraphemeRef,
  underline,
  type RootSurface,
  type Surface,
  type SurfaceCaps,
} from '../contracts/surface.js';
import { MAX_SURFACE_SIZE, createSurface } from './surface.js';
import { checkSurfaceInvariants } from './surface-check.js';
import { createGraphemePool, createLinkTable } from './surface-tables.js';
import { createGlyphMeasure, defaultMeasure } from './text-measure.js';

const RED = rgb(255, 0, 0);
const GREEN = rgb(0, 255, 0);
const BLUE = rgb(0, 0, 255);
const ALL_MODES: readonly PixelMode[] = ['cell', 'half', 'quadrant', 'sextant', 'octant'];
const CAPS: SurfaceCaps = { glyphTier: 2, pixelModes: ALL_MODES, colorDepth: 'truecolor' };

function make(width = 10, height = 3, caps: SurfaceCaps = CAPS): RootSurface {
  return createSurface({ size: { width, height }, caps, measure: defaultMeasure });
}

/** The five raw words of root cell (x, y). */
function words(root: RootSurface, x: number, y: number): number[] {
  const off = cellOffset(x, y, root.storage.width);
  return [...root.storage.cells.subarray(off, off + CELL_WORDS)];
}

function expectWellFormed(root: RootSurface): void {
  expect(checkSurfaceInvariants(root.storage)).toEqual([]);
}

describe('createSurface()', () => {
  it('starts as default-coloured spaces with everything dirty', () => {
    const s = make(4, 2);
    expect(s.toText()).toBe('    \n    ');
    expect(words(s, 3, 1)).toEqual([0x20, 0, 0, 0, 0]);
    expect(s.storage.cells).toHaveLength(4 * 2 * CELL_WORDS);
    expect(s.storage.damage.full).toBe(true);
    expect(s.storage.damage.any).toBe(true);
    expect(s.origin).toEqual({ x: 0, y: 0 });
    expect(s.measure).toBe(defaultMeasure);
    expectWellFormed(s);
  });

  it('defaults to the finest available pixel mode', () => {
    expect(make().pixelMode).toBe('octant');
    expect(make(2, 2, { glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: '256' }).pixelMode).toBe('quadrant');
    expect(make(2, 2, { glyphTier: 0, pixelModes: ['cell'], colorDepth: '16' }).pixelMode).toBe('cell');
  });

  it('normalizes pixel modes: always cell, coarsest first, no duplicates', () => {
    const s = make(2, 2, { glyphTier: 2, pixelModes: ['octant', 'half', 'half'], colorDepth: 'truecolor' });
    expect(s.caps.pixelModes).toEqual(['cell', 'half', 'octant']);
  });

  it('clamps bad sizes', () => {
    expect(make(-3, 2.9).width).toBe(0);
    expect(make(-3, 2.9).height).toBe(2);
    expect(make(MAX_SURFACE_SIZE + 10, 1).width).toBe(MAX_SURFACE_SIZE);
    const empty = make(0, 0);
    empty.text(0, 0, 'x');
    empty.fill({ x: 0, y: 0, width: 5, height: 5 }, { bg: RED });
    expect(empty.toText()).toBe('');
  });

  it('shares the grapheme pool and link table it is given', () => {
    const graphemes = createGraphemePool();
    const links = createLinkTable();
    const s = createSurface({ size: { width: 4, height: 1 }, caps: CAPS, measure: defaultMeasure, graphemes, links });
    expect(s.storage.graphemes).toBe(graphemes);
    expect(s.storage.links).toBe(links);
  });
});

describe('set()', () => {
  it('writes a narrow glyph with the exact word layout', () => {
    const s = make();
    expect(s.set(2, 1, 'A', { fg: RED, bg: BLUE, attrs: Attr.Bold, link: 7 })).toBe(1);
    expect(words(s, 2, 1)).toEqual([0x41, RED, BLUE, 0, Attr.Bold | (7 << 16)]);
    expect(s.cellAt(2, 1)).toEqual({ glyph: 'A', width: 1, fg: RED, bg: BLUE, underlineColor: 0, attrs: Attr.Bold, link: 7 });
  });

  it('accepts code points', () => {
    const s = make();
    expect(s.set(0, 0, 0x2588)).toBe(1);
    expect(s.cellAt(0, 0)?.glyph).toBe('█');
    expect(s.set(1, 0, 0x1f986)).toBe(2);
    expect(s.cellAt(1, 0)?.glyph).toBe('🦆');
  });

  it('keeps fg and bg when the style leaves them undefined, but resets attrs, underline colour and link', () => {
    const s = make();
    s.set(0, 0, 'a', { fg: RED, bg: BLUE, attrs: Attr.Italic | underline(UnderlineStyle.Curly), underlineColor: GREEN, link: 3 });
    expect(s.cellAt(0, 0)?.underlineColor).toBe(GREEN);
    s.set(0, 0, 'b');
    expect(s.cellAt(0, 0)).toEqual({ glyph: 'b', width: 1, fg: RED, bg: BLUE, underlineColor: 0, attrs: 0, link: 0 });
  });

  it('stores no underline colour without an underline style (visually equal cells are equal words)', () => {
    const s = make();
    s.set(0, 0, 'a', { attrs: Attr.Bold, underlineColor: GREEN });
    expect(words(s, 0, 0)[CellWord.Underline]).toBe(0);
  });

  it('treats TRANSPARENT style colours as "keep" so no cell ever stores TRANSPARENT', () => {
    const s = make();
    s.set(0, 0, 'a', { fg: RED, bg: BLUE });
    s.set(0, 0, 'b', { fg: TRANSPARENT, bg: TRANSPARENT, attrs: underline(UnderlineStyle.Single), underlineColor: TRANSPARENT });
    expect(words(s, 0, 0)).toEqual([0x62, RED, BLUE, 0, underline(UnderlineStyle.Single)]);
    expectWellFormed(s);
  });

  it('returns 0 and writes nothing outside the surface', () => {
    const s = make(4, 2);
    s.storage.damage.reset();
    for (const [x, y] of [[-1, 0], [4, 0], [0, -1], [0, 2], [Number.NaN, 0], [0, Number.POSITIVE_INFINITY]] as const) {
      expect(s.set(x, y, 'x')).toBe(0);
    }
    expect(s.toText()).toBe('    \n    ');
    expect(s.storage.damage.any).toBe(false);
  });

  it('stores control code points as a space and invalid ones as U+FFFD', () => {
    const s = make();
    expect(s.set(0, 0, '\x1b', { bg: RED })).toBe(1);
    expect(words(s, 0, 0)[CellWord.Glyph]).toBe(0x20);
    s.set(1, 0, 0x9b);
    s.set(2, 0, 0x7f);
    s.set(3, 0, 0x110000);
    s.set(4, 0, 0xd800);
    s.set(5, 0, '\ud800');
    expect(s.rowText(0).slice(0, 6)).toBe('   \ufffd\ufffd\ufffd');
    expectWellFormed(s);
  });

  it('ignores zero-width glyphs', () => {
    const s = make();
    expect(s.set(0, 0, '\u0301')).toBe(0);
    expect(s.set(0, 0, 0x200b)).toBe(0);
    expect(s.set(0, 0, '')).toBe(0);
    expect(s.rowText(0)).toBe(' '.repeat(10));
  });

  it('writes a wide glyph as a lead and a continuation with matching colours', () => {
    const s = make();
    expect(s.set(3, 0, '世', { fg: RED, bg: BLUE })).toBe(2);
    expect(words(s, 3, 0)).toEqual([0x4e16, RED, BLUE, 0, META_WIDE]);
    expect(words(s, 4, 0)).toEqual([0, RED, BLUE, 0, META_CONTINUATION]);
    expect(s.cellAt(4, 0)).toMatchObject({ glyph: '', width: 0 });
    expect(s.rowText(0)).toBe('   世     ');
    expectWellFormed(s);
  });

  it('interns multi-code-point graphemes and reuses their ids', () => {
    const s = make();
    s.set(0, 0, '👩‍💻');
    s.set(4, 0, '👩‍💻');
    const a = words(s, 0, 0)[CellWord.Glyph]!;
    expect(isGraphemeRef(a)).toBe(true);
    expect(a & GRAPHEME_FLAG).not.toBe(0);
    expect(words(s, 4, 0)[CellWord.Glyph]).toBe(a);
    expect(s.storage.graphemes.get(graphemeIdOf(a))).toBe('👩‍💻');
    expect(s.storage.graphemes.size).toBe(1);
    expect(s.cellAt(0, 0)?.glyph).toBe('👩‍💻');
  });

  it('uses only the first grapheme of a longer string and strips controls inside a cluster', () => {
    const s = make();
    expect(s.set(0, 0, 'ab')).toBe(1);
    expect(s.cellAt(0, 0)?.glyph).toBe('a');
    s.set(1, 0, 'e\u0301xyz');
    expect(s.cellAt(1, 0)?.glyph).toBe('e\u0301');
    s.set(2, 0, '\u202ex');
    expect(s.cellAt(2, 0)?.glyph).toBe(' ');
    expectWellFormed(s);
  });

  it('draws a wide glyph cut by the right edge as a space and returns 1', () => {
    const s = make(4, 1);
    s.set(3, 0, 'x', { bg: GREEN });
    expect(s.set(3, 0, '世', { bg: RED })).toBe(1);
    expect(words(s, 3, 0)).toEqual([0x20, 0, RED, 0, 0]);
    expectWellFormed(s);
  });

  it('draws a wide glyph whose left half is off the surface as a space in its right half', () => {
    const s = make(4, 1);
    expect(s.set(-1, 0, '世', { bg: RED })).toBe(2);
    expect(words(s, 0, 0)).toEqual([0x20, 0, RED, 0, 0]);
    expect(s.set(-2, 0, '世')).toBe(0);
    expectWellFormed(s);
  });

  it('repairs the other half when either half of a wide glyph is overwritten', () => {
    const s = make();
    s.set(2, 0, '世', { fg: RED, bg: BLUE, attrs: Attr.Bold });
    s.set(2, 0, 'a');
    expect(words(s, 3, 0)).toEqual([0x20, RED, BLUE, 0, Attr.Bold]);
    s.set(5, 0, '界', { fg: GREEN, bg: RED });
    s.set(6, 0, 'b');
    expect(words(s, 5, 0)).toEqual([0x20, GREEN, RED, 0, 0]);
    expect(s.rowText(0)).toBe('  a   b   ');
    expectWellFormed(s);
  });

  it('repairs both neighbours when a wide glyph lands across two others', () => {
    const s = make();
    s.set(0, 0, '世');
    s.set(2, 0, '界');
    s.set(1, 0, '漢');
    expect(s.rowText(0)).toBe(' 漢       ');
    expectWellFormed(s);
  });
});

describe('text()', () => {
  it('writes ASCII and returns the columns advanced', () => {
    const s = make();
    expect(s.text(1, 0, 'Hello', { fg: RED })).toBe(5);
    expect(s.rowText(0)).toBe(' Hello    ');
    expect(s.cellAt(5, 0)?.fg).toBe(RED);
  });

  it('lays out CJK, emoji, ZWJ sequences and combining marks by measured width', () => {
    const s = make(20, 1);
    expect(s.text(0, 0, 'a世🦆👩‍💻e\u0301!')).toBe(9);
    expect(s.cellAt(1, 0)).toMatchObject({ glyph: '世', width: 2 });
    expect(s.cellAt(3, 0)).toMatchObject({ glyph: '🦆', width: 2 });
    expect(s.cellAt(5, 0)).toMatchObject({ glyph: '👩‍💻', width: 2 });
    expect(s.cellAt(7, 0)).toMatchObject({ glyph: 'e\u0301', width: 1 });
    expect(s.cellAt(8, 0)).toMatchObject({ glyph: '!', width: 1 });
    expect(s.rowText(0)).toBe('a世🦆👩‍💻e\u0301!           ');
    expectWellFormed(s);
  });

  it('keeps a combining mark after an ASCII run in the same cluster', () => {
    const s = make();
    expect(s.text(0, 0, 'cafe\u0301!')).toBe(5);
    expect(s.cellAt(3, 0)?.glyph).toBe('e\u0301');
    expect(s.cellAt(4, 0)?.glyph).toBe('!');
  });

  it('drops controls and DEL, and draws a tab as one space', () => {
    const s = make(20, 1);
    expect(s.text(0, 0, 'a\x1b[31mb\tc\x07\x7f\x9bd\r\ne')).toBe(10);
    expect(s.rowText(0)).toBe('a[31mb cde          ');
    expectWellFormed(s);
  });

  it('drops bidi overrides and other lone format characters', () => {
    const s = make(20, 1);
    expect(s.text(0, 0, 'ab\u202ecd\u200bef\ufeff\u2066g')).toBe(7);
    expect(s.rowText(0)).toBe('abcdefg             ');
    expect(s.storage.graphemes.size).toBe(0);
  });

  it('never stores a lone zero-width grapheme: it joins the cluster before it or is dropped', () => {
    const s = make();
    expect(s.text(0, 0, '\u0301ab')).toBe(2);
    expect(s.cellAt(0, 0)?.glyph).toBe('a');
    // The control between 'x' and the mark is dropped, so the mark joins 'x'.
    expect(s.text(0, 1, 'x\x01\u0301y')).toBe(2);
    expect(s.cellAt(0, 1)?.glyph).toBe('x\u0301');
    expectWellFormed(s);
  });

  it('skips graphemes left of the surface but still advances', () => {
    const s = make(6, 1);
    expect(s.text(-3, 0, 'abcdef')).toBe(6);
    expect(s.rowText(0)).toBe('def   ');
    expect(s.text(-10, 0, 'abc')).toBe(3);
    expect(s.rowText(0)).toBe('def   ');
  });

  it('draws a wide grapheme cut by the left edge as a space', () => {
    const s = make(6, 1);
    expect(s.text(-1, 0, '世界ab', { bg: RED })).toBe(6);
    expect(s.rowText(0)).toBe(' 界ab ');
    expect(words(s, 0, 0)).toEqual([0x20, 0, RED, 0, 0]);
    expectWellFormed(s);
  });

  it('stops at the right edge, turning a cut wide grapheme into a space', () => {
    const s = make(5, 1);
    expect(s.text(0, 0, 'abc世界')).toBe(5);
    expect(s.rowText(0)).toBe('abc世');
    expect(s.text(0, 0, 'abcd世', { bg: RED })).toBe(5);
    expect(s.rowText(0)).toBe('abcd ');
    expect(s.cellAt(4, 0)?.bg).toBe(RED);
    expect(s.text(5, 0, 'zzz')).toBe(0);
    expectWellFormed(s);
  });

  it('stops at maxWidth, counting a cut wide grapheme as one column', () => {
    const s = make(10, 1);
    expect(s.text(0, 0, 'abcdef', undefined, 3)).toBe(3);
    expect(s.rowText(0)).toBe('abc       ');
    expect(s.text(0, 0, 'a世b', undefined, 2)).toBe(2);
    expect(s.rowText(0)).toBe('a c       ');
    expect(s.text(0, 0, 'xyz', undefined, 0)).toBe(0);
    expect(s.text(0, 0, 'xyz', undefined, -4)).toBe(0);
    expect(s.text(0, 0, 'xyz', undefined, Infinity)).toBe(3);
  });

  it('keeps the background of a painted panel (paint rules)', () => {
    const s = make();
    s.fill({ x: 0, y: 0, width: 10, height: 1 }, { bg: BLUE });
    s.text(2, 0, 'hi', { fg: RED });
    expect(s.cellAt(2, 0)).toMatchObject({ fg: RED, bg: BLUE });
  });

  it('repairs wide glyphs it cuts at both ends of the span', () => {
    const s = make();
    s.text(0, 0, '世界世界世');
    s.text(1, 0, 'abcd');
    expect(s.rowText(0)).toBe(' abcd 界世');
    expectWellFormed(s);
  });

  it('returns 0 off the surface rows and on empty strings', () => {
    const s = make();
    expect(s.text(0, -1, 'abc')).toBe(0);
    expect(s.text(0, 3, 'abc')).toBe(0);
    expect(s.text(0, 0, '')).toBe(0);
  });

  it('splits ZWJ sequences into cells when the terminal does not join them', () => {
    const s = createSurface({ size: { width: 8, height: 1 }, caps: CAPS, measure: createGlyphMeasure({ zwjJoined: false }) });
    expect(s.text(0, 0, '👩‍💻!')).toBe(5);
    expect(s.rowText(0)).toBe('👩💻!   ');
    expectWellFormed(s);
  });
});

describe('fill() and clear()', () => {
  it('fills a clipped rect with a glyph and style', () => {
    const s = make(5, 3);
    s.fill({ x: 3, y: 1, width: 10, height: 10 }, { bg: RED }, '#');
    expect(s.toText()).toBe('     \n   ##\n   ##');
    expect(s.cellAt(4, 2)?.bg).toBe(RED);
    s.fill({ x: -5, y: 0, width: 6, height: 1 }, undefined, '*');
    expect(s.rowText(0)).toBe('*    ');
  });

  it('defaults to spaces and keeps colours the style does not set', () => {
    const s = make(3, 1);
    s.text(0, 0, 'abc', { fg: RED, bg: BLUE, attrs: Attr.Bold });
    s.fill({ x: 0, y: 0, width: 3, height: 1 });
    expect(s.rowText(0)).toBe('   ');
    expect(s.cellAt(1, 0)).toMatchObject({ fg: RED, bg: BLUE, attrs: 0 });
  });

  it('treats a zero-width glyph as a space', () => {
    const s = make(3, 1);
    s.text(0, 0, 'abc');
    s.fill({ x: 0, y: 0, width: 3, height: 1 }, undefined, '\u0301');
    expect(s.rowText(0)).toBe('   ');
  });

  it('tiles wide glyphs from the rect edge and blanks an odd last column', () => {
    const s = make(5, 1);
    s.fill({ x: 0, y: 0, width: 5, height: 1 }, { bg: RED }, '世');
    expect(s.rowText(0)).toBe('世世 ');
    expect(s.cellAt(4, 0)?.bg).toBe(RED);
    s.fill({ x: -1, y: 0, width: 6, height: 1 }, undefined, '界');
    expect(s.rowText(0)).toBe(' 界界');
    expectWellFormed(s);
  });

  it('repairs wide glyphs cut by the rect edges', () => {
    const s = make(6, 1);
    s.text(0, 0, '世界世');
    s.fill({ x: 1, y: 0, width: 4, height: 1 }, undefined, '.');
    expect(s.rowText(0)).toBe(' .... ');
    expectWellFormed(s);
  });

  it('clear() resets every field, then applies its style', () => {
    const s = make(3, 1);
    s.text(0, 0, 'abc', { fg: RED, bg: BLUE, attrs: Attr.Bold | underline(UnderlineStyle.Single), underlineColor: GREEN, link: 2 });
    s.clear();
    expect(words(s, 1, 0)).toEqual([0x20, 0, 0, 0, 0]);
    s.clear({ bg: GREEN, attrs: Attr.Dim });
    expect(words(s, 2, 0)).toEqual([0x20, DEFAULT_COLOR, GREEN, 0, Attr.Dim]);
  });

  it('ignores non-finite rects', () => {
    const s = make(3, 1);
    s.fill({ x: Number.NaN, y: 0, width: 3, height: 1 }, undefined, '#');
    s.fill({ x: 0, y: 0, width: Number.NaN, height: 1 }, undefined, '#');
    expect(s.rowText(0)).toBe('   ');
  });
});

describe('box()', () => {
  it('draws a rounded border by default at glyph tier 1+', () => {
    const s = make(6, 3);
    s.box({ x: 0, y: 0, width: 6, height: 3 });
    expect(s.toText()).toBe('╭────╮\n│    │\n╰────╯');
  });

  it('falls back to ASCII at glyph tier 0', () => {
    const s = make(4, 3, { glyphTier: 0, pixelModes: ['cell'], colorDepth: '16' });
    s.box({ x: 0, y: 0, width: 4, height: 3 }, { border: 'double' });
    expect(s.toText()).toBe('+--+\n|  |\n+--+');
  });

  it('draws named styles and explicit characters', () => {
    const s = make(4, 2);
    s.box({ x: 0, y: 0, width: 4, height: 2 }, { border: 'heavy' });
    expect(s.toText()).toBe('┏━━┓\n┗━━┛');
    s.box({ x: 0, y: 0, width: 4, height: 2 }, { border: { topLeft: '1', top: '2', topRight: '3', left: '4', right: '5', bottomLeft: '6', bottom: '7', bottomRight: '8' } });
    expect(s.toText()).toBe('1223\n6778');
  });

  it('fills the whole rect before drawing the border, so the border sits on the panel colour', () => {
    const s = make(5, 3);
    s.text(0, 1, 'xxxxx');
    s.box({ x: 0, y: 0, width: 5, height: 3 }, { fill: { bg: BLUE }, style: { fg: RED } });
    expect(s.rowText(1)).toBe('│   │');
    expect(s.cellAt(0, 0)).toMatchObject({ fg: RED, bg: BLUE });
    expect(s.cellAt(2, 1)?.bg).toBe(BLUE);
  });

  it('places the title left, centred or right with one space of padding', () => {
    const s = make(12, 2);
    s.box({ x: 0, y: 0, width: 12, height: 2 }, { title: 'Hi' });
    expect(s.rowText(0)).toBe('╭─ Hi ─────╮');
    s.box({ x: 0, y: 0, width: 12, height: 2 }, { title: 'Hi', titleAlign: 'center' });
    expect(s.rowText(0)).toBe('╭─── Hi ───╮');
    s.box({ x: 0, y: 0, width: 12, height: 2 }, { title: 'Hi', titleAlign: 'right' });
    expect(s.rowText(0)).toBe('╭───── Hi ─╮');
  });

  it('truncates long titles with the tier ellipsis and styles them', () => {
    const s = make(12, 2);
    s.box({ x: 0, y: 0, width: 12, height: 2 }, { title: 'A long title', titleStyle: { fg: GREEN } });
    expect(s.rowText(0)).toBe('╭─ A lon… ─╮');
    expect(s.cellAt(3, 0)?.fg).toBe(GREEN);
    const ascii = make(12, 2, { glyphTier: 0, pixelModes: ['cell'], colorDepth: '16' });
    ascii.box({ x: 0, y: 0, width: 12, height: 2 }, { title: 'A long title' });
    expect(ascii.rowText(0)).toBe('+- A lon~ -+');
  });

  it('skips the title when there is no room and strips controls from it', () => {
    const s = make(10, 2);
    s.box({ x: 0, y: 0, width: 4, height: 2 }, { title: 'Hello' });
    expect(s.rowText(0).slice(0, 4)).toBe('╭──╮');
    s.box({ x: 0, y: 0, width: 10, height: 2 }, { title: 'a\x1bb' });
    expect(s.rowText(0)).toBe('╭─ ab ───╮');
  });

  it('degrades to a line for one-row or one-column rects', () => {
    const s = make(4, 3);
    s.box({ x: 0, y: 0, width: 4, height: 1 });
    expect(s.rowText(0)).toBe('────');
    s.box({ x: 0, y: 0, width: 1, height: 3 });
    expect(s.toText()).toBe('│───\n│   \n│   ');
    s.box({ x: 0, y: 0, width: 0, height: 3 });
  });

  it('clips like every other write', () => {
    const s = make(4, 2);
    s.box({ x: -2, y: -1, width: 5, height: 3 });
    expect(s.toText()).toBe('  │ \n──╯ ');
  });
});

describe('view()', () => {
  it('maps its (0,0) to the rect corner and draws into shared storage', () => {
    const s = make(10, 4);
    const v = s.view({ x: 2, y: 1, width: 5, height: 2 });
    expect([v.width, v.height]).toEqual([5, 2]);
    expect(v.origin).toEqual({ x: 2, y: 1 });
    v.text(0, 0, 'abc');
    expect(s.rowText(1)).toBe('  abc     ');
    expect(v.cellAt(0, 0)?.glyph).toBe('a');
    expect(v.caps).toBe(s.caps);
    expect(v.measure).toBe(s.measure);
  });

  it('clips every write to the view', () => {
    const s = make(10, 4);
    const v = s.view({ x: 2, y: 1, width: 3, height: 2 });
    v.text(-1, 0, 'wxyz12');
    v.fill({ x: -5, y: -5, width: 20, height: 20 }, { bg: RED }, '#');
    expect(s.toText()).toBe('          \n  ###     \n  ###     \n          ');
    expect(v.set(3, 0, 'q')).toBe(0);
    expect(v.set(0, 2, 'q')).toBe(0);
    expect(v.cellAt(3, 0)).toBeUndefined();
  });

  it('is clipped to its parent and composes with nested views', () => {
    const s = make(10, 4);
    const v = s.view({ x: 6, y: 2, width: 10, height: 10 });
    expect([v.width, v.height]).toEqual([4, 2]);
    const w = v.view({ x: 1, y: 1, width: 2, height: 5 });
    expect(w.origin).toEqual({ x: 7, y: 3 });
    expect([w.width, w.height]).toEqual([2, 1]);
    w.text(0, 0, 'abcdef');
    expect(s.rowText(3)).toBe('       ab ');
  });

  it('keeps (0,0) at the rect corner when the rect starts off the parent', () => {
    const s = make(6, 2);
    const v = s.view({ x: -2, y: 0, width: 5, height: 1 });
    expect(v.origin).toEqual({ x: -2, y: 0 });
    v.text(0, 0, 'abcde');
    expect(s.rowText(0)).toBe('cde   ');
    expect(v.cellAt(1, 0)).toBeUndefined();
    expect(v.cellAt(2, 0)?.glyph).toBe('c');
  });

  it('gives an empty, inert view for a rect outside the parent', () => {
    const s = make(4, 2);
    const v = s.view({ x: 10, y: 0, width: 3, height: 3 });
    expect([v.width, v.height]).toEqual([0, 0]);
    v.clear({ bg: RED });
    v.text(0, 0, 'x');
    v.blit({ width: 1, height: 1, data: Uint32Array.of(RED), stride: 1 }, 0, 0);
    expect(v.toText()).toBe('');
    expect(s.toText()).toBe('    \n    ');
  });

  it('clears only its own cells', () => {
    const s = make(6, 2);
    s.fill({ x: 0, y: 0, width: 6, height: 2 }, undefined, '.');
    s.view({ x: 1, y: 0, width: 2, height: 1 }).clear({ bg: RED });
    expect(s.toText()).toBe('.  ...\n......');
  });

  it('turns a wide glyph cut by its edges into a space on the visible half', () => {
    const s = make(10, 1);
    const v = s.view({ x: 2, y: 0, width: 4, height: 1 });
    v.text(-1, 0, '世ab世', { bg: RED });
    expect(s.rowText(0)).toBe('   ab     ');
    expect(s.cellAt(2, 0)?.bg).toBe(RED);
    expect(s.cellAt(5, 0)?.bg).toBe(RED);
    expectWellFormed(s);
  });

  it('repairs a wide glyph straddling its edge even though the other half is outside', () => {
    const s = make(10, 1);
    s.text(1, 0, '世', { bg: BLUE });
    const v = s.view({ x: 2, y: 0, width: 4, height: 1 });
    v.set(0, 0, 'x');
    expect(s.rowText(0)).toBe('  x       ');
    expect(s.cellAt(1, 0)).toMatchObject({ glyph: ' ', bg: BLUE });
    expectWellFormed(s);
  });

  it('reads a wide glyph cut by its edge as a space so rows keep the view width', () => {
    const s = make(10, 1);
    s.text(1, 0, '世ab界');
    const v = s.view({ x: 2, y: 0, width: 4, height: 1 });
    expect(v.rowText(0)).toBe(' ab ');
    expect(v.toText()).toBe(' ab ');
  });

  it('goes stale after the root resizes', () => {
    const s = make(6, 2);
    const v = s.view({ x: 0, y: 0, width: 3, height: 1 });
    const child = v.view({ x: 0, y: 0, width: 1, height: 1 });
    s.resize({ width: 8, height: 2 });
    s.storage.damage.reset();
    expect(v.text(0, 0, 'abc')).toBe(0);
    expect(v.set(0, 0, 'x')).toBe(0);
    v.fill({ x: 0, y: 0, width: 3, height: 1 }, undefined, '#');
    child.plot(0, 0, RED);
    expect(v.cellAt(0, 0)).toBeUndefined();
    expect(v.pixelAt(0, 0)).toBe(TRANSPARENT);
    expect(v.rowText(0)).toBe('');
    expect(s.storage.damage.any).toBe(false);
    expect(s.toText()).toBe('        \n        ');
    // A view made from a stale view is stale too; a fresh one works.
    expect(v.view({ x: 0, y: 0, width: 1, height: 1 }).set(0, 0, 'x')).toBe(0);
    expect(s.view({ x: 0, y: 0, width: 3, height: 1 }).set(0, 0, 'x')).toBe(1);
  });

  it('exposes no handle to the root or its storage', () => {
    const v: Surface = make().view({ x: 0, y: 0, width: 2, height: 2 });
    expect('storage' in v).toBe(false);
    expect('resize' in v).toBe(false);
    expect(Object.keys(v)).toEqual([]);
    expect(JSON.stringify(v)).toBe('{}');
  });
});

describe('recolor()', () => {
  const dim = (c: number): number => (c === RED ? GREEN : c);

  it('maps fg, bg and the underline colour inside the rect, and leaves glyphs, attributes and the rest alone', () => {
    const s = make(5, 2);
    s.text(0, 0, 'abcde', { fg: RED, bg: BLUE, attrs: underline(UnderlineStyle.Curly) | Attr.Bold, underlineColor: RED, link: 3 });
    s.text(0, 1, 'vwxyz', { fg: RED, bg: RED });
    s.recolor({ x: 1, y: 0, width: 3, height: 1 }, dim);
    expect(s.toText()).toBe('abcde\nvwxyz');
    expect(s.cellAt(0, 0)).toMatchObject({ fg: RED, bg: BLUE, underlineColor: RED });
    expect(s.cellAt(2, 0)).toMatchObject({ fg: GREEN, bg: BLUE, underlineColor: GREEN, link: 3 });
    expect((s.cellAt(2, 0)?.attrs ?? 0) & Attr.Bold).toBe(Attr.Bold);
    expect(s.cellAt(4, 0)?.fg).toBe(RED);
    expect(s.cellAt(2, 1)).toMatchObject({ fg: RED, bg: RED });
    expectWellFormed(s);
  });

  it('marks only what changed: nothing when every colour maps to itself, the changed span otherwise', () => {
    const s = make(6, 2);
    s.text(0, 0, 'abcdef', { fg: BLUE });
    s.text(2, 1, 'xy', { fg: RED });
    s.storage.damage.reset();
    s.recolor({ x: 0, y: 0, width: 6, height: 2 }, (c) => c);
    expect(s.storage.damage.any).toBe(false);
    s.recolor({ x: 0, y: 0, width: 6, height: 2 }, dim);
    expect(s.storage.damage.any).toBe(true);
    // Row 0 has no red: it stays clean (start -1).
    expect(s.storage.damage.start[0]).toBe(-1);
    expect([s.storage.damage.start[1], s.storage.damage.end[1]]).toEqual([2, 4]);
    // Idempotent maps cost nothing the second time.
    s.storage.damage.reset();
    s.recolor({ x: 0, y: 0, width: 6, height: 2 }, dim);
    expect(s.storage.damage.any).toBe(false);
  });

  it('keeps a wide pair equal, clips to the view, ignores a TRANSPARENT result and does nothing on a stale view', () => {
    const s = make(6, 1);
    s.text(0, 0, 'a漢b', { fg: RED });
    // The rect cuts the pair: both halves are mapped.
    s.recolor({ x: 2, y: 0, width: 1, height: 1 }, dim);
    expect(s.cellAt(1, 0)?.fg).toBe(GREEN);
    expect(s.cellAt(2, 0)?.fg).toBe(GREEN);
    expect(s.cellAt(0, 0)?.fg).toBe(RED);
    expectWellFormed(s);
    const v = s.view({ x: 3, y: 0, width: 3, height: 1 });
    v.recolor({ x: -3, y: 0, width: 6, height: 1 }, dim);
    expect(s.cellAt(0, 0)?.fg).toBe(RED);
    expect(s.cellAt(3, 0)?.fg).toBe(GREEN);
    s.recolor({ x: 0, y: 0, width: 6, height: 1 }, () => TRANSPARENT);
    expect(s.cellAt(0, 0)?.fg).toBe(RED);
    s.resize({ width: 6, height: 1 });
    s.text(0, 0, 'q', { fg: RED });
    v.recolor({ x: 0, y: 0, width: 3, height: 1 }, dim);
    expect(s.cellAt(0, 0)?.fg).toBe(RED);
  });
});

describe('restyle()', () => {
  it('changes only the given fields and keeps glyphs', () => {
    const s = make(4, 1);
    s.text(0, 0, 'abcd', { fg: RED, bg: BLUE, attrs: Attr.Bold, link: 4 });
    s.restyle({ x: 1, y: 0, width: 2, height: 1 }, { bg: GREEN });
    expect(s.rowText(0)).toBe('abcd');
    expect(s.cellAt(1, 0)).toMatchObject({ fg: RED, bg: GREEN, attrs: Attr.Bold, link: 4 });
    expect(s.cellAt(0, 0)?.bg).toBe(BLUE);
    s.restyle({ x: 0, y: 0, width: 4, height: 1 }, { attrs: Attr.Dim, link: 0 });
    expect(s.cellAt(3, 0)).toMatchObject({ fg: RED, attrs: Attr.Dim, link: 0 });
  });

  it('keeps the underline invariant', () => {
    const s = make(3, 1);
    s.text(0, 0, 'abc', { attrs: underline(UnderlineStyle.Curly), underlineColor: RED });
    s.restyle({ x: 0, y: 0, width: 1, height: 1 }, { underlineColor: GREEN });
    expect(s.cellAt(0, 0)?.underlineColor).toBe(GREEN);
    s.restyle({ x: 1, y: 0, width: 1, height: 1 }, { attrs: Attr.Bold });
    expect(s.cellAt(1, 0)?.underlineColor).toBe(0);
    s.restyle({ x: 1, y: 0, width: 1, height: 1 }, { underlineColor: GREEN });
    expect(s.cellAt(1, 0)?.underlineColor).toBe(0);
    expectWellFormed(s);
  });

  it('restyles both halves of a wide glyph touched on either side', () => {
    const s = make(6, 1);
    s.text(0, 0, 'a世b');
    s.restyle({ x: 2, y: 0, width: 1, height: 1 }, { bg: RED });
    expect(s.cellAt(1, 0)?.bg).toBe(RED);
    expect(s.cellAt(2, 0)?.bg).toBe(RED);
    s.restyle({ x: 0, y: 0, width: 2, height: 1 }, { fg: GREEN });
    expect(s.cellAt(2, 0)?.fg).toBe(GREEN);
  });

  it('never restyles outside the view, nor half a pair the view edge cuts (regression)', () => {
    const s = make(6, 1);
    s.text(1, 0, '世x界');
    s.view({ x: 2, y: 0, width: 3, height: 1 }).restyle({ x: 0, y: 0, width: 3, height: 1 }, { bg: RED });
    // 世 straddles the left edge and 界 the right edge: both stay as they were, whole.
    expect([0, 1, 2, 3, 4, 5].map((x) => s.cellAt(x, 0)?.bg)).toEqual([0, 0, 0, RED, 0, 0]);
    expect(s.rowText(0)).toBe(' 世x界');
    expectWellFormed(s);
  });

  it('a one-cell restyle on a half the view cuts changes nothing', () => {
    const s = make(4, 1);
    s.text(1, 0, '世');
    s.view({ x: 2, y: 0, width: 2, height: 1 }).restyle({ x: 0, y: 0, width: 1, height: 1 }, { fg: GREEN, attrs: Attr.Bold });
    s.view({ x: 0, y: 0, width: 2, height: 1 }).restyle({ x: 1, y: 0, width: 1, height: 1 }, { fg: GREEN, attrs: Attr.Bold });
    expect(s.cellAt(1, 0)).toMatchObject({ fg: 0, attrs: 0 });
    expect(s.cellAt(2, 0)).toMatchObject({ fg: 0, attrs: 0 });
    expectWellFormed(s);
  });

  it('ignores TRANSPARENT colours', () => {
    const s = make(2, 1);
    s.text(0, 0, 'ab', { fg: RED, bg: BLUE });
    s.restyle({ x: 0, y: 0, width: 2, height: 1 }, { fg: TRANSPARENT, bg: TRANSPARENT });
    expect(s.cellAt(0, 0)).toMatchObject({ fg: RED, bg: BLUE });
    expectWellFormed(s);
  });
});

describe('copyFrom()', () => {
  it('copies a region to a position, clipped to the destination', () => {
    const src = make(4, 2);
    src.text(0, 0, 'abcd', { fg: RED });
    src.text(0, 1, 'efgh');
    const dst = make(5, 2);
    dst.copyFrom(src, 3, 0);
    expect(dst.toText()).toBe('   ab\n   ef');
    expect(dst.cellAt(3, 0)?.fg).toBe(RED);
    dst.copyFrom(src, 0, 1, { x: 1, y: 1, width: 2, height: 1 });
    expect(dst.rowText(1)).toBe('fg ef');
  });

  it('copies between views of one root as if the source were read first', () => {
    const s = make(8, 3);
    s.text(0, 0, 'abcdef');
    s.copyFrom(s, 2, 0, { x: 0, y: 0, width: 6, height: 1 });
    expect(s.rowText(0)).toBe('ababcdef');
    s.text(0, 1, 'xyz');
    s.copyFrom(s, 0, 1, { x: 0, y: 0, width: 8, height: 2 });
    expect(s.toText()).toBe('ababcdef\nababcdef\nxyz     ');
    s.copyFrom(s, -1, 0, { x: 0, y: 2, width: 8, height: 1 });
    expect(s.rowText(0)).toBe('yz     f');
  });

  it('turns wide glyphs cut by the copied region into spaces', () => {
    const src = make(6, 1);
    src.text(0, 0, '世界世', { bg: RED });
    const dst = make(6, 1);
    dst.copyFrom(src, 0, 0, { x: 1, y: 0, width: 4, height: 1 });
    expect(dst.rowText(0)).toBe(' 界   ');
    expect(dst.cellAt(0, 0)?.bg).toBe(RED);
    expectWellFormed(dst);
  });

  it('repairs destination wide glyphs cut by the region', () => {
    const dst = make(6, 1);
    dst.text(0, 0, '世界世');
    const src = make(2, 1);
    src.text(0, 0, 'ab');
    dst.copyFrom(src, 1, 0);
    expect(dst.rowText(0)).toBe(' ab 世');
    expectWellFormed(dst);
  });

  it('copies from and into views with their own origins', () => {
    const s = make(10, 2);
    s.text(0, 0, '0123456789');
    const from = s.view({ x: 5, y: 0, width: 5, height: 1 });
    const to = s.view({ x: 0, y: 1, width: 3, height: 1 });
    to.copyFrom(from, 1, 0);
    expect(s.rowText(1)).toBe(' 56       ');
  });

  it('re-interns graphemes and links when the tables differ', () => {
    const src = make(4, 1);
    const link = src.storage.links.intern('https://example.com');
    src.text(0, 0, '👩‍💻x', { link });
    const dst = make(4, 1);
    dst.storage.graphemes.intern('padding');
    dst.storage.links.intern('https://other.example');
    dst.copyFrom(src, 0, 0);
    expect(dst.cellAt(0, 0)?.glyph).toBe('👩‍💻');
    const id = dst.cellAt(2, 0)!.link;
    expect(dst.storage.links.get(id)?.uri).toBe('https://example.com');
    expectWellFormed(dst);
  });

  it('copies from a foreign Surface implementation through cellAt', () => {
    const dst = make(3, 1);
    const fake = {
      width: 2,
      height: 1,
      cellAt: (x: number, y: number) => (y === 0 && x >= 0 && x < 2 ? { glyph: x === 0 ? 'Q' : '', width: x === 0 ? 1 : 0, fg: RED, bg: 0, underlineColor: 0, attrs: 0, link: 0 } : undefined),
    } as unknown as Surface;
    dst.copyFrom(fake, 1, 0);
    expect(dst.rowText(0)).toBe(' Q ');
    expect(dst.cellAt(1, 0)?.fg).toBe(RED);
  });

  it('does nothing for stale sources or empty overlaps', () => {
    const src = make(2, 1);
    const v = src.view({ x: 0, y: 0, width: 2, height: 1 });
    src.text(0, 0, 'ab');
    src.resize({ width: 2, height: 1 });
    const dst = make(2, 1);
    dst.copyFrom(v, 0, 0);
    dst.copyFrom(src, 5, 5);
    expect(dst.rowText(0)).toBe('  ');
  });
});

describe('read-back', () => {
  it('returns undefined outside the surface', () => {
    const s = make(2, 2);
    expect(s.cellAt(-1, 0)).toBeUndefined();
    expect(s.cellAt(0, 2)).toBeUndefined();
    expect(s.rowText(5)).toBe('');
  });

  it('reads graphemes, continuation cells and trailing spaces', () => {
    const s = make(5, 2);
    s.text(0, 0, 'a世');
    expect(s.rowText(0)).toBe('a世  ');
    expect(s.toText()).toBe('a世  \n     ');
  });
});

describe('damage', () => {
  it('marks per-row spans for writes in root coordinates', () => {
    const s = make(10, 4);
    const d = s.storage.damage;
    d.reset();
    s.text(2, 1, 'abc');
    s.view({ x: 5, y: 2, width: 5, height: 2 }).set(1, 1, 'x');
    expect([...d.start]).toEqual([-1, 2, -1, 6]);
    expect([...d.end]).toEqual([0, 5, 0, 7]);
    expect(d.any).toBe(true);
    expect(d.full).toBe(false);
  });

  it('marks partners repaired outside the written span', () => {
    const s = make(10, 1);
    s.text(0, 0, '世');
    s.storage.damage.reset();
    s.view({ x: 1, y: 0, width: 5, height: 1 }).set(0, 0, 'x');
    expect(s.storage.damage.start[0]).toBe(0);
    expect(s.storage.damage.end[0]).toBe(2);
  });

  it('marks fills, restyles, copies and markDirty', () => {
    const s = make(10, 3);
    const d = s.storage.damage;
    d.reset();
    s.fill({ x: 1, y: 0, width: 2, height: 1 });
    s.restyle({ x: 7, y: 1, width: 2, height: 1 }, { bg: RED });
    s.copyFrom(s, 4, 2, { x: 0, y: 0, width: 2, height: 1 });
    expect([...d.start]).toEqual([1, 7, 4]);
    expect([...d.end]).toEqual([3, 9, 6]);
    d.reset();
    s.view({ x: 2, y: 1, width: 3, height: 2 }).markDirty();
    expect([...d.start]).toEqual([-1, 2, 2]);
    s.markDirty({ x: 9, y: 0, width: 5, height: 1 });
    expect([...d.end]).toEqual([10, 5, 5]);
  });
});

describe('resize(), setCaps() and setPixelMode()', () => {
  it('reallocates, clears, bumps the generation and marks everything dirty', () => {
    const s = make(4, 2);
    s.text(0, 0, 'abcd');
    s.storage.damage.reset();
    const gen = s.storage.generation;
    s.resize({ width: 6, height: 3 });
    expect([s.width, s.height]).toEqual([6, 3]);
    expect(s.storage.width).toBe(6);
    expect(s.storage.cells).toHaveLength(6 * 3 * CELL_WORDS);
    expect(s.storage.generation).toBe(gen + 1);
    expect(s.storage.damage.full).toBe(true);
    expect(s.storage.damage.start).toHaveLength(3);
    expect(s.toText()).toBe('      \n      \n      ');
    s.text(0, 2, 'ok');
    expect(s.rowText(2)).toBe('ok    ');
  });

  it('clamps the pixel mode to what the caps allow and remembers the request', () => {
    const s = make();
    s.setPixelMode('sextant');
    expect(s.pixelMode).toBe('sextant');
    s.setCaps({ glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: '256' });
    expect(s.pixelMode).toBe('quadrant');
    expect(s.caps.colorDepth).toBe('256');
    s.setCaps(CAPS);
    expect(s.pixelMode).toBe('sextant');
    s.setCaps({ glyphTier: 0, pixelModes: [], colorDepth: 'mono' });
    expect(s.pixelMode).toBe('cell');
    expect(s.caps.pixelModes).toEqual(['cell']);
  });

  it('picks the best available mode after a late probe when nothing was requested', () => {
    const s = make(2, 2, { glyphTier: 0, pixelModes: ['cell'], colorDepth: '16' });
    expect(s.pixelMode).toBe('cell');
    s.setCaps({ glyphTier: 1, pixelModes: ['cell', 'half', 'quadrant'], colorDepth: 'truecolor', cellPx: { width: 9, height: 18 } });
    expect(s.pixelMode).toBe('quadrant');
    expect(s.caps.cellPx).toEqual({ width: 9, height: 18 });
    expect(s.view({ x: 0, y: 0, width: 1, height: 1 }).pixelMode).toBe('quadrant');
  });
});

describe('invariants under random drawing', () => {
  it('keeps every invariant through thousands of mixed operations', async () => {
    const { createRng } = await import('../contracts/rng.js');
    const { createPixelBuffer } = await import('../contracts/surface.js');
    const rng = createRng(20261218);
    const root = make(23, 9);
    const texts = ['abc', '世界', '🦆x', '👩‍💻', 'e\u0301', 'a\x1bb', '\u202e!', '\u0301', '\t', '│─', 'ｱﾞ', '🇺🇸1️⃣'];
    const colors = [RED, GREEN, BLUE, DEFAULT_COLOR, TRANSPARENT, rgb(9, 9, 9)];
    const surfaces: Surface[] = [root];
    for (let i = 0; i < 4000; i++) {
      const s = rng.pick(surfaces);
      const x = rng.range(-4, 25);
      const y = rng.range(-2, 10);
      const style = { fg: rng.pick(colors), bg: rng.pick(colors), attrs: rng.chance(0.3) ? underline(UnderlineStyle.Single) : 0, underlineColor: rng.pick(colors) };
      switch (rng.int(9)) {
        case 0:
          s.text(x, y, rng.pick(texts) + rng.pick(texts), style, rng.chance(0.3) ? rng.int(5) : undefined);
          break;
        case 1:
          s.set(x, y, rng.pick([...texts, 0x4e16, 0x41, 0x1b]), style);
          break;
        case 2:
          s.fill({ x, y, width: rng.int(8), height: rng.int(4) }, style, rng.pick(['#', '世', ' ']));
          break;
        case 3:
          s.restyle({ x, y, width: rng.int(8), height: rng.int(3) }, style);
          break;
        case 4:
          s.box({ x, y, width: rng.int(9), height: rng.int(5) }, { title: rng.pick(texts) });
          break;
        case 5:
          s.copyFrom(rng.pick(surfaces), x, y, { x: rng.range(-2, 10), y: rng.range(-1, 4), width: rng.int(10), height: rng.int(4) });
          break;
        case 6:
          s.plot(rng.range(-2, 25), rng.range(-2, 19), rng.pick(colors));
          break;
        case 7: {
          const buf = createPixelBuffer(rng.range(1, 9), rng.range(1, 9));
          for (let k = 0; k < buf.data.length; k++) buf.data[k] = rng.pick(colors);
          s.blit(buf, rng.range(-3, 30), rng.range(-3, 30), { mode: rng.pick(ALL_MODES), transparent: rng.chance(0.7) });
          break;
        }
        default:
          if (surfaces.length < 8) surfaces.push(s.view({ x: rng.range(-3, 20), y: rng.range(-2, 8), width: rng.int(15), height: rng.int(6) }));
      }
    }
    expectWellFormed(root);
  });
});
