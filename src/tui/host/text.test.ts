import { describe, expect, it } from 'vitest';

import { createGlyphMeasure } from '../../engine/render/index.js';
import { Box, Column, Text, h } from '../components/primitives.js';
import { renderUi } from '../testing/render.js';
import { UiNode } from './node.js';
import { linesFor, measureLines, textCacheOf } from './text.js';

const measure = createGlyphMeasure();

function textNode(text: string): UiNode {
  const owner = new UiNode('text', 'sudocade-text', {});
  owner.insert(new UiNode('raw', '#text', {}, text), null);
  return owner;
}

const rows = (text: string, width: number, wrap: 'wrap' | 'truncate' | 'truncate-middle' | 'truncate-start' | 'clip', tier: 0 | 1 = 1): string[] =>
  linesFor(textCacheOf(textNode(text), measure, tier), width, wrap).map((l) => l.segs.map((s) => s.text).join(''));

describe('text layout', () => {
  it('wraps at word boundaries and trims spaces at the break', () => {
    expect(rows('the quick brown fox jumps', 10, 'wrap')).toEqual(['the quick', 'brown fox', 'jumps']);
  });

  it('breaks words longer than the line', () => {
    expect(rows('abcdefghijkl', 5, 'wrap')).toEqual(['abcde', 'fghij', 'kl']);
  });

  it('keeps explicit line breaks (and CRLF)', () => {
    expect(rows('one\ntwo\r\nthree', 20, 'wrap')).toEqual(['one', 'two', 'three']);
  });

  it('truncates at the end, start and middle with the tier ellipsis', () => {
    expect(rows('Hello wonderful world', 10, 'truncate')).toEqual(['Hello won…']);
    expect(rows('Hello wonderful world', 10, 'truncate-start')).toEqual(['…ful world']);
    expect(rows('Hello wonderful world', 10, 'truncate-middle')).toEqual(['Hello…orld']);
    expect(rows('Hello wonderful world', 10, 'truncate', 0)).toEqual(['Hello won~']);
    // Clipping happens at paint time.
    const ui = renderUi(h(Text, { wrap: 'clip', width: 10 }, 'Hello wonderful world'), { width: 12, height: 1 });
    expect(ui.text()).toBe('Hello wond');
  });

  it('measures wide characters as two cells and never splits them', () => {
    const cache = textCacheOf(textNode('日本語テキスト'), measure, 1);
    expect(measureLines(cache, undefined, 'wrap')).toEqual({ width: 14, height: 1 });
    expect(rows('日本語テキスト', 5, 'wrap')).toEqual(['日本', '語テ', 'キス', 'ト']);
  });

  it('keeps grapheme clusters together', () => {
    const text = 'e\u0301te\u0301';
    const cache = textCacheOf(textNode(text), measure, 1);
    expect(measureLines(cache, undefined, 'wrap').width).toBe(3);
  });

  it('reports the natural size of an empty text as 0×0', () => {
    expect(measureLines(textCacheOf(textNode(''), measure, 1), 10, 'wrap')).toEqual({ width: 0, height: 0 });
  });
});

describe('text in the tree', () => {
  it('styles nested spans and keeps one layout node per text', () => {
    const ui = renderUi(h(Text, { fg: 'text.secondary' }, 'a ', h(Text, { bold: true, fg: 'accent.primary' }, 'b'), ' c'), { width: 10, height: 1 });
    expect(ui.text()).toBe('a b c');
    expect(ui.styles()).toMatchInlineSnapshot(`
      "aabaaccccc
      --
      a: text.secondary on surface.base
      b: accent.primary on surface.base bold
      c: text.primary on surface.base"
    `);
  });

  it('wraps loose strings placed directly in a box', () => {
    const ui = renderUi(h(Box, { width: 8 }, 'one two three'), { width: 10, height: 3 });
    expect(ui.lines()).toEqual(['one two', 'three', '']);
  });

  it('re-measures when the text changes', () => {
    const ui = renderUi(h(Column, null, h(Text, null, 'short'), h(Text, null, 'below')), { width: 10, height: 4 });
    ui.render(h(Column, null, h(Text, null, 'a much longer line'), h(Text, null, 'below')));
    expect(ui.text()).toBe('a much\nlonger\nline\nbelow');
  });

  it('aligns lines', () => {
    const ui = renderUi(h(Column, { width: 10 }, h(Text, { align: 'right' }, 'right'), h(Text, { align: 'center' }, 'mid')), { width: 10, height: 2 });
    expect(ui.lines()).toEqual(['     right', '   mid']);
  });

  it('rejects boxes inside text', () => {
    expect(() => renderUi(h(Text, null, h(Box, null)), { width: 10, height: 1 })).toThrow(/cannot be placed inside <sudocade-text>/);
  });
});
