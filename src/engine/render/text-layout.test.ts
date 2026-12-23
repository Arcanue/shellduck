import { describe, expect, it } from 'vitest';
import { alignOffset, graphemeColumns, truncateText, wrapText } from './text-layout.js';
import { defaultMeasure as m } from './text-measure.js';

describe('graphemeColumns()', () => {
  it('counts like Surface.text(): tab one, other controls zero', () => {
    expect(graphemeColumns(m, '\t')).toBe(1);
    expect(graphemeColumns(m, '\x1b')).toBe(0);
    expect(graphemeColumns(m, '世')).toBe(2);
  });
});

describe('truncateText()', () => {
  it('returns text that fits unchanged', () => {
    expect(truncateText(m, 'hello', 5)).toBe('hello');
    expect(truncateText(m, '世界', 4)).toBe('世界');
  });

  it('cuts with an ellipsis that counts towards the width', () => {
    expect(truncateText(m, 'hello world', 6)).toBe('hello…');
    expect(m.width(truncateText(m, 'hello world', 6))).toBe(6);
    expect(truncateText(m, 'hello world', 6, '~')).toBe('hello~');
    expect(truncateText(m, 'hello world', 6, '...')).toBe('hel...');
  });

  it('never splits a wide grapheme', () => {
    expect(truncateText(m, '世界世界', 4)).toBe('世…');
    expect(truncateText(m, '世界世界', 5)).toBe('世界…');
    expect(truncateText(m, '🦆🦆🦆', 4)).toBe('🦆…');
  });

  it('drops the ellipsis when even it does not fit', () => {
    expect(truncateText(m, 'abc', 1, '...')).toBe('a');
    expect(truncateText(m, 'abc', 0)).toBe('');
    expect(truncateText(m, 'abc', -3)).toBe('');
  });

  it('keeps clusters whole', () => {
    expect(truncateText(m, 'e\u0301e\u0301e\u0301', 2)).toBe('e\u0301…');
  });
});

describe('wrapText()', () => {
  it('wraps at spaces', () => {
    expect(wrapText(m, 'the quick brown fox', 10)).toEqual(['the quick', 'brown fox']);
    expect(wrapText(m, 'one two three', 7)).toEqual(['one two', 'three']);
  });

  it('keeps every line within the width', () => {
    const text = 'Ducky Games is a terminal game hub with a duck that levels up as you play';
    for (const width of [5, 8, 13, 20, 40]) {
      for (const line of wrapText(m, text, width)) expect(m.width(line)).toBeLessThanOrEqual(width);
    }
  });

  it('breaks words longer than a line between graphemes', () => {
    expect(wrapText(m, 'abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrapText(m, '世界世界世', 4)).toEqual(['世界', '世界', '世']);
    expect(wrapText(m, 'ab 世界世', 3)).toEqual(['ab', '世', '界', '世']);
  });

  it('honours newlines and keeps empty lines', () => {
    expect(wrapText(m, 'a\nb\r\n\nc', 10)).toEqual(['a', 'b', '', 'c']);
  });

  it('keeps leading indentation and drops spaces at wrap points', () => {
    expect(wrapText(m, '  indented text here', 10)).toEqual(['  indented', 'text here']);
    expect(wrapText(m, 'a    b', 3)).toEqual(['a', 'b']);
  });

  it('returns one empty line for empty text and treats tiny widths as one', () => {
    expect(wrapText(m, '', 10)).toEqual(['']);
    expect(wrapText(m, 'ab', 0)).toEqual(['a', 'b']);
  });
});

describe('alignOffset()', () => {
  it('places content left, centre or right', () => {
    expect(alignOffset(10, 4, 'left')).toBe(0);
    expect(alignOffset(10, 4, 'center')).toBe(3);
    expect(alignOffset(10, 3, 'center')).toBe(3);
    expect(alignOffset(10, 4, 'right')).toBe(6);
  });

  it('never goes negative when content overflows', () => {
    expect(alignOffset(3, 10, 'right')).toBe(0);
    expect(alignOffset(3, 10, 'center')).toBe(0);
  });
});
