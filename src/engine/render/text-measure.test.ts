import { describe, expect, it } from 'vitest';
import { createGlyphMeasure, defaultMeasure, isControlCodePoint, isPrintableAscii } from './text-measure.js';

const m = defaultMeasure;
const ambiguousWide = createGlyphMeasure({ ambiguousWide: true });
const narrowEmoji = createGlyphMeasure({ emojiWide: false });
const noVs16 = createGlyphMeasure({ vs16Wide: false });
const noZwj = createGlyphMeasure({ zwjJoined: false });

describe('graphemeWidth()', () => {
  it('measures printable ASCII as one column and the empty string as zero', () => {
    for (const c of ['a', 'Z', '0', ' ', '~', '#']) expect(m.graphemeWidth(c)).toBe(1);
    expect(m.graphemeWidth('')).toBe(0);
  });

  it('measures CJK, Hangul and fullwidth forms as two columns', () => {
    for (const c of ['世', '界', '한', '漢', 'Ａ', '。']) expect(m.graphemeWidth(c)).toBe(2);
  });

  it('measures halfwidth katakana and their sound marks as one column', () => {
    expect(m.graphemeWidth('ｱ')).toBe(1);
    expect(m.graphemeWidth('ﾞ')).toBe(1);
  });

  it('measures emoji, VS16 sequences, skin tones, flags, keycaps and ZWJ sequences as two', () => {
    for (const c of ['🦆', '❤️', '☺️', '👍🏽', '🇺🇸', '1️⃣', '👩‍💻', '👨‍👩‍👧', '🏳️‍🌈']) expect(m.graphemeWidth(c), c).toBe(2);
  });

  it('keeps text-presentation symbols at one column without VS16', () => {
    expect(m.graphemeWidth('❤')).toBe(1);
    expect(m.graphemeWidth('☺')).toBe(1);
    expect(m.graphemeWidth('✳')).toBe(1);
  });

  it('measures a base with combining marks as its base', () => {
    expect(m.graphemeWidth('e\u0301')).toBe(1);
    expect(m.graphemeWidth('a\u0308\u0323')).toBe(1);
    expect(m.graphemeWidth('世\u0301')).toBe(2);
  });

  it('measures zero-width code points as zero', () => {
    for (const c of ['\u0301', '\u200b', '\u200d', '\u00ad', '\ufe0f', '\u2060', '\ufeff']) expect(m.graphemeWidth(c), JSON.stringify(c)).toBe(0);
  });

  it('measures controls as zero', () => {
    for (const c of ['\t', '\n', '\r', '\x1b', '\x00', '\x7f', '\x9b', '\r\n']) expect(m.graphemeWidth(c), JSON.stringify(c)).toBe(0);
  });

  it('never reports more than two columns for one cluster', () => {
    // A stray second skin-tone modifier: string-width says 4, a cell holds at most 2.
    expect(m.graphemeWidth('👍🏽🏽')).toBe(2);
  });

  it('measures East-Asian-Ambiguous glyphs narrow by default and wide in ambiguous-wide mode', () => {
    for (const c of ['▀', '─', '●', '→', '…', '±']) {
      expect(m.graphemeWidth(c), c).toBe(1);
      expect(ambiguousWide.graphemeWidth(c), c).toBe(2);
    }
    expect(ambiguousWide.graphemeWidth('a')).toBe(1);
    expect(ambiguousWide.graphemeWidth('世')).toBe(2);
    // Quadrants are Neutral, so they stay narrow even in ambiguous-wide mode.
    expect(ambiguousWide.graphemeWidth('▚')).toBe(1);
  });

  it('measures emoji as one column when the terminal says they are narrow', () => {
    expect(narrowEmoji.graphemeWidth('🦆')).toBe(1);
    expect(narrowEmoji.graphemeWidth('⌚')).toBe(1);
    expect(narrowEmoji.graphemeWidth('世')).toBe(2);
  });

  it('keeps VS16 sequences at their base width when the terminal ignores VS16', () => {
    expect(noVs16.graphemeWidth('❤️')).toBe(1);
    expect(noVs16.graphemeWidth('1️⃣')).toBe(1);
    // An emoji that is wide on its own stays wide.
    expect(noVs16.graphemeWidth('🦆\ufe0f')).toBe(2);
  });

  it('gives a whole ZWJ sequence the width of its first part when the terminal does not join', () => {
    expect(noZwj.graphemeWidth('👩‍💻')).toBe(2);
  });

  it('returns stable answers from its caches', () => {
    const fresh = createGlyphMeasure();
    for (let round = 0; round < 3; round++) {
      expect(fresh.graphemeWidth('e\u0301')).toBe(1);
      expect(fresh.graphemeWidth('世')).toBe(2);
      expect(fresh.graphemeWidth('🦆')).toBe(2);
    }
    // More distinct clusters than the cache holds still measure correctly.
    for (let i = 0; i < 5000; i++) expect(fresh.graphemeWidth(String.fromCharCode(0x61 + (i % 26)) + '\u0301'.repeat(1 + (i % 3)))).toBe(1);
    expect(fresh.graphemeWidth('e\u0301')).toBe(1);
  });
});

describe('codePointWidth()', () => {
  it('matches graphemeWidth for single code points', () => {
    for (const c of ['a', '世', '🦆', '▀', '\u0301', 'ｱ']) expect(m.codePointWidth(c.codePointAt(0)!)).toBe(m.graphemeWidth(c));
  });

  it('measures controls as zero, lone surrogates as one, out-of-range as zero', () => {
    expect(m.codePointWidth(0x1b)).toBe(0);
    expect(m.codePointWidth(0x85)).toBe(0);
    expect(m.codePointWidth(0xd800)).toBe(1);
    expect(m.codePointWidth(0x110000)).toBe(0);
    expect(m.codePointWidth(-1)).toBe(0);
  });

  it('measures astral code points', () => {
    expect(m.codePointWidth(0x1f986)).toBe(2);
    expect(m.codePointWidth(0x1fb00)).toBe(1);
    expect(m.codePointWidth(0x20000)).toBe(2);
  });
});

describe('graphemes()', () => {
  it('yields each printable ASCII character', () => {
    expect([...m.graphemes('abc')]).toEqual(['a', 'b', 'c']);
    expect([...m.graphemes('')]).toEqual([]);
  });

  it('keeps clusters together', () => {
    expect([...m.graphemes('e\u0301x')]).toEqual(['e\u0301', 'x']);
    expect([...m.graphemes('🇺🇸🇫🇷')]).toEqual(['🇺🇸', '🇫🇷']);
    expect([...m.graphemes('👩‍💻!')]).toEqual(['👩‍💻', '!']);
    expect([...m.graphemes('a\r\nb')]).toEqual(['a', '\r\n', 'b']);
  });

  it('splits emoji ZWJ sequences into their parts when the terminal does not join them', () => {
    expect([...noZwj.graphemes('👩‍💻!')]).toEqual(['👩', '💻', '!']);
    expect([...noZwj.graphemes('👨‍👩‍👧')]).toEqual(['👨', '👩', '👧']);
    // A ZWJ inside an Indic cluster is not an emoji sequence and stays.
    expect([...noZwj.graphemes('क्\u200dष')].join('')).toBe('क्\u200dष');
  });
});

describe('width()', () => {
  it('sums grapheme widths', () => {
    expect(m.width('Hi 🦆 世界 e\u0301!')).toBe(13);
    expect(m.width('')).toBe(0);
    expect(m.width('plain ascii')).toBe(11);
  });

  it('follows Surface.text(): controls count zero and a tab one', () => {
    expect(m.width('a\tb')).toBe(3);
    expect(m.width('\x1b[31mred')).toBe(7);
    expect(m.width('a\u0007b')).toBe(2);
  });

  it('applies the terminal adjustments', () => {
    expect(ambiguousWide.width('──')).toBe(4);
    expect(noZwj.width('👩‍💻')).toBe(4);
    expect(narrowEmoji.width('🦆🦆')).toBe(2);
  });
});

describe('helpers', () => {
  it('classifies controls', () => {
    for (const cp of [0x00, 0x09, 0x1b, 0x1f, 0x7f, 0x80, 0x9b, 0x9f]) expect(isControlCodePoint(cp)).toBe(true);
    for (const cp of [0x20, 0x7e, 0xa0, 0x2580]) expect(isControlCodePoint(cp)).toBe(false);
  });

  it('detects printable ASCII', () => {
    expect(isPrintableAscii('Hello, world!')).toBe(true);
    expect(isPrintableAscii('')).toBe(true);
    expect(isPrintableAscii('tab\t')).toBe(false);
    expect(isPrintableAscii('é')).toBe(false);
  });

  it('exposes the Unicode findings it applies, filling unspecified ones with defaults', () => {
    expect(createGlyphMeasure({ ambiguousWide: true }).unicode).toEqual({ ambiguousWide: true, emojiWide: true, vs16Wide: true, zwjJoined: true });
  });
});
