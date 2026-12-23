import { describe, expect, it } from 'vitest';
import { hexDecode, parseStringReply, stringStart } from './replies.js';
import { codePointBoundary, decodeUtf8At, graphemes, stripControlChars } from './utf8.js';

const bytes = (...b: number[]): Uint8Array => Uint8Array.from(b);
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('decodeUtf8At', () => {
  it('decodes 1- to 4-byte sequences', () => {
    for (const ch of ['a', 'é', '日', '🦆']) {
      const b = enc(ch);
      expect(decodeUtf8At(b, 0, b.length)).toEqual({ kind: 'ok', cp: ch.codePointAt(0), length: b.length });
    }
  });

  it('reports a sequence cut off by the end of the buffer as incomplete', () => {
    const b = enc('🦆');
    for (let end = 1; end < 4; end++) expect(decodeUtf8At(b, 0, end).kind).toBe('incomplete');
  });

  it('rejects overlongs, surrogates, values above U+10FFFF and stray continuation bytes', () => {
    for (const b of [bytes(0xc0, 0x80), bytes(0xe0, 0x80, 0x80), bytes(0xed, 0xa0, 0x80), bytes(0xf4, 0x90, 0x80, 0x80), bytes(0x80), bytes(0xff), bytes(0xe6, 0x41)])
      expect(decodeUtf8At(b, 0, b.length).kind, [...b].map((x) => x.toString(16)).join(' ')).toBe('invalid');
  });
});

describe('text helpers', () => {
  it('finds the last whole code point boundary', () => {
    expect(codePointBoundary(enc('ab'))).toBe(2);
    expect(codePointBoundary(enc('a日').subarray(0, 3))).toBe(1);
    expect(codePointBoundary(enc('🦆'))).toBe(4);
    expect(codePointBoundary(enc('🦆').subarray(0, 3))).toBe(0);
  });

  it('strips C0, DEL and C1 controls', () => {
    expect(stripControlChars('a\x00b\x1bc\x7fd\u0085e')).toBe('abcde');
  });

  it('splits text into grapheme clusters', () => {
    expect(graphemes('ae\u0301👍🏽')).toEqual(['a', 'e\u0301', '👍🏽']);
  });
});

describe('string replies', () => {
  const span = (s: string): [Uint8Array, number, number] => {
    const b = enc(s);
    return [b, 0, b.length];
  };

  it('judges whether a prefix can be a reply', () => {
    expect(stringStart('osc', ...span('11;'), false)).toBe('yes');
    expect(stringStart('osc', ...span('11'), false)).toBe('maybe');
    expect(stringStart('osc', ...span('x'), false)).toBe('no');
    expect(stringStart('dcs', ...span('>|'), false)).toBe('yes');
    expect(stringStart('dcs', ...span('1'), false)).toBe('maybe');
    expect(stringStart('dcs', ...span('q'), false)).toBe('no');
    expect(stringStart('apc', ...span('Gi=1;'), false)).toBe('yes');
    expect(stringStart('apc', ...span('x'), false)).toBe('no');
  });

  it('parses replies and reports anything else as unknown', () => {
    expect(parseStringReply('osc', enc('52;c;aGk='), 'raw', 0)).toMatchObject({ kind: 'osc', code: 52, data: 'c;aGk=' });
    expect(parseStringReply('dcs', enc('!|00000000'), 'raw', 0)).toMatchObject({ kind: 'unknown', raw: 'raw' });
    expect(parseStringReply('dcs', enc('0$r'), 'raw', 0)).toMatchObject({ kind: 'decrqss', ok: false });
  });

  it('decodes hex, rejecting odd lengths and non-hex', () => {
    expect(hexDecode('524742')).toBe('RGB');
    expect(hexDecode('52474')).toBeUndefined();
    expect(hexDecode('zz')).toBeUndefined();
  });
});
