import { describe, expect, it } from 'vitest';
import { OutBuffer, asciiBytes, decimalDigits } from './present-out.js';

const text = (o: OutBuffer): string => new TextDecoder().decode(o.view());

describe('OutBuffer', () => {
  it('writes numbers in decimal without leading zeros', () => {
    for (const n of [0, 7, 10, 42, 99, 100, 255, 999, 1000, 4096, 65535, 1234567]) {
      const o = new OutBuffer();
      o.ensure(16);
      o.num(n);
      expect(text(o)).toBe(String(n));
      expect(decimalDigits(n)).toBe(String(n).length);
    }
  });

  it('encodes code points as UTF-8 exactly like TextEncoder', () => {
    for (const s of ['a', 'é', '─', '中', '🦆', '\u{1fb00}', '\u{10ffff}', '\u07ff', '\u0800', '\uffff', '\u{10000}']) {
      const o = new OutBuffer();
      o.ensure(4);
      o.codePoint(s.codePointAt(0)!);
      expect(Array.from(o.view())).toEqual(Array.from(new TextEncoder().encode(s)));
    }
  });

  it('grows on demand and keeps what was written', () => {
    const o = new OutBuffer(256);
    for (let i = 0; i < 1000; i++) o.bytes(asciiBytes('abc'));
    o.ensure(2);
    o.csi();
    expect(o.pos).toBe(3002);
    expect(text(o).slice(0, 6)).toBe('abcabc');
    expect(text(o).endsWith('c\x1b[')).toBe(true);
    o.reset();
    expect(o.view().length).toBe(0);
  });

  it('asciiBytes maps one byte per character', () => {
    expect(Array.from(asciiBytes('\x1b[5n'))).toEqual([0x1b, 0x5b, 0x35, 0x6e]);
  });
});
