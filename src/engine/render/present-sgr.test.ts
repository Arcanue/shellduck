import { describe, expect, it } from 'vitest';
import { ansi, indexed, rgb } from '../contracts/color.js';
import { createRng } from '../contracts/rng.js';
import { Attr, UnderlineStyle, underline } from '../contracts/surface.js';
import { OutBuffer } from './present-out.js';
import { Pen, buildAttrMap, colorParamLength, writeColorParam } from './present-sgr.js';

function sgr(pen: Pen, fg: number, bg: number, attrs: number, ul = -1): string {
  const o = new OutBuffer();
  o.ensure(128);
  pen.apply(o, fg, bg, attrs, ul);
  return new TextDecoder().decode(o.view());
}

function param(c: number, slot: 0 | 1 | 2): string {
  const o = new OutBuffer();
  o.ensure(32);
  writeColorParam(o, c, slot);
  return new TextDecoder().decode(o.view());
}

describe('colour parameters', () => {
  it('encode each colour kind for fg, bg and underline', () => {
    expect(param(0, 0)).toBe('39');
    expect(param(0, 1)).toBe('49');
    expect(param(0, 2)).toBe('59');
    expect(param(ansi(1), 0)).toBe('31');
    expect(param(ansi(9), 0)).toBe('91');
    expect(param(ansi(4), 1)).toBe('44');
    expect(param(ansi(12), 1)).toBe('104');
    expect(param(ansi(12), 2)).toBe('58;5;12');
    expect(param(indexed(208), 0)).toBe('38;5;208');
    expect(param(indexed(17), 1)).toBe('48;5;17');
    expect(param(rgb(255, 0, 7), 0)).toBe('38;2;255;0;7');
    expect(param(rgb(1, 22, 133), 2)).toBe('58;2;1;22;133');
    // Transparent or malformed kinds never reach the terminal raw.
    expect(param(0xfe000000, 0)).toBe('39');
    expect(param(0x7f123456, 1)).toBe('49');
  });

  it('colorParamLength matches what is written', () => {
    const rng = createRng(3);
    for (let i = 0; i < 2000; i++) {
      const c = [0, ansi(rng.int(16)), indexed(rng.int(256)), rgb(rng.int(256), rng.int(256), rng.int(256))][rng.int(4)]!;
      const slot = rng.int(3) as 0 | 1 | 2;
      expect(colorParamLength(c, slot)).toBe(param(c, slot).length);
    }
  });
});

describe('buildAttrMap', () => {
  it('keeps styles when supported and folds them to single otherwise', () => {
    const styled = buildAttrMap({ underlineStyles: true });
    const plain = buildAttrMap({ underlineStyles: false });
    const curly = Attr.Bold | underline(UnderlineStyle.Curly);
    expect(styled[curly]).toBe(curly);
    expect(plain[curly]).toBe(Attr.Bold | underline(UnderlineStyle.Single));
    // Reserved styles 6 and 7 become single everywhere.
    expect(styled[6 << 3]).toBe(1 << 3);
    expect(styled[0]).toBe(0);
  });
});

describe('Pen', () => {
  it('starts every frame with a reset and then sends only changes', () => {
    const pen = new Pen();
    expect(sgr(pen, rgb(1, 2, 3), 0, Attr.Bold)).toBe('\x1b[0;1;38;2;1;2;3m');
    expect(sgr(pen, rgb(1, 2, 3), 0, Attr.Bold)).toBe('');
    expect(sgr(pen, rgb(1, 2, 3), ansi(4), Attr.Bold)).toBe('\x1b[44m');
    expect(sgr(pen, ansi(1), ansi(4), Attr.Bold | Attr.Italic)).toBe('\x1b[3;31m');
    pen.forget();
    expect(sgr(pen, 0, 0, 0)).toBe('\x1b[0m');
  });

  it('switches attributes off incrementally or by reset, whichever is shorter', () => {
    const pen = new Pen();
    sgr(pen, rgb(10, 20, 30), rgb(40, 50, 60), Attr.Bold | Attr.Italic);
    // Dropping italic keeps two long colours: 23 is far shorter than a reset.
    expect(sgr(pen, rgb(10, 20, 30), rgb(40, 50, 60), Attr.Bold)).toBe('\x1b[23m');
    // Bold and dim share 22: dropping only bold must re-enable dim.
    sgr(pen, 0, 0, Attr.Bold | Attr.Dim);
    expect(sgr(pen, 0, 0, Attr.Dim)).toBe('\x1b[0;2m');
    sgr(pen, ansi(2), 0, Attr.Bold | Attr.Dim);
    expect(sgr(pen, ansi(2), 0, Attr.Dim)).toBe('\x1b[22;2m');
    // Everything off with default colours: a bare reset wins.
    sgr(pen, 0, 0, Attr.Bold | Attr.Italic | Attr.Strike | Attr.Inverse);
    expect(sgr(pen, 0, 0, 0)).toBe('\x1b[0m');
  });

  it('handles underline styles and colours', () => {
    const pen = new Pen();
    sgr(pen, 0, 0, 0);
    expect(sgr(pen, 0, 0, underline(UnderlineStyle.Curly), rgb(255, 0, 0))).toBe('\x1b[4:3;58;2;255;0;0m');
    expect(sgr(pen, 0, 0, underline(UnderlineStyle.Single), rgb(255, 0, 0))).toBe('\x1b[4:1m');
    expect(sgr(pen, 0, 0, underline(UnderlineStyle.Single), -1)).toBe('');
    // With default colours a reset (CSI 0 m) is shorter than CSI 24 m.
    expect(sgr(pen, 0, 0, 0)).toBe('\x1b[0m');
    expect(sgr(pen, 0, 0, underline(UnderlineStyle.Single), 0)).toBe('\x1b[4m');
    expect(sgr(pen, 0, 0, underline(UnderlineStyle.Single), rgb(0, 0, 1))).toBe('\x1b[58;2;0;0;1m');
    expect(sgr(pen, 0, 0, underline(UnderlineStyle.Single), 0)).toBe('\x1b[59m');
    // A long colour kept: switching underline off is incremental.
    sgr(pen, rgb(100, 100, 100), 0, underline(UnderlineStyle.Double), 0);
    expect(sgr(pen, rgb(100, 100, 100), 0, 0)).toBe('\x1b[24m');
  });

  it('isPlain reflects a known default pen', () => {
    const pen = new Pen();
    expect(pen.isPlain()).toBe(false);
    sgr(pen, 0, 0, 0);
    expect(pen.isPlain()).toBe(true);
    sgr(pen, 0, ansi(1), 0);
    expect(pen.isPlain()).toBe(false);
  });

  it('random transitions always land on the requested state (checked by replaying the codes)', () => {
    const rng = createRng(11);
    const pen = new Pen();
    // A tiny SGR interpreter for the codes the pen emits.
    let state = { fg: '39', bg: '49', attrs: new Set<string>(), ul: '59' };
    const run = (seq: string): void => {
      if (seq === '') return;
      const body = seq.slice(2, -1);
      const parts = body === '' ? ['0'] : body.split(';');
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i]!;
        const n = Number(p.split(':')[0]);
        if (n === 0) state = { fg: '39', bg: '49', attrs: new Set(), ul: '59' };
        else if (n === 38 || n === 48 || n === 58) {
          const kind = parts[i + 1]!;
          const len = kind === '2' ? 4 : 2;
          const v = parts.slice(i, i + len + 1).join(';');
          i += len;
          if (n === 38) state.fg = v;
          else if (n === 48) state.bg = v;
          else state.ul = v;
        } else if (n === 39) state.fg = '39';
        else if (n === 49) state.bg = '49';
        else if (n === 59) state.ul = '59';
        else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) state.fg = p;
        else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) state.bg = p;
        else if (n === 22) {
          state.attrs.delete('1');
          state.attrs.delete('2');
        } else if (n === 24) {
          for (const a of [...state.attrs]) if (a.startsWith('4')) state.attrs.delete(a);
        } else if ([23, 25, 27, 28, 29].includes(n)) state.attrs.delete(String(n - 20));
        else if (n === 55) state.attrs.delete('53');
        else if (n === 4) {
          for (const a of [...state.attrs]) if (a.startsWith('4')) state.attrs.delete(a);
          state.attrs.add(p.includes(':') ? p : '4:1');
        } else state.attrs.add(p);
      }
    };
    const expectState = (fg: number, bg: number, attrs: number, ul: number): void => {
      const want = new Set<string>();
      if (attrs & Attr.Bold) want.add('1');
      if (attrs & Attr.Dim) want.add('2');
      if (attrs & Attr.Italic) want.add('3');
      const style = (attrs >> 3) & 7;
      if (style !== 0) want.add(`4:${style}`);
      if (attrs & Attr.Blink) want.add('5');
      if (attrs & Attr.Inverse) want.add('7');
      if (attrs & Attr.Invisible) want.add('8');
      if (attrs & Attr.Strike) want.add('9');
      if (attrs & Attr.Overline) want.add('53');
      expect([...state.attrs].sort()).toEqual([...want].sort());
      expect(state.fg).toBe(param(fg, 0));
      expect(state.bg).toBe(param(bg, 1));
      if (ul >= 0) expect(state.ul).toBe(param(ul, 2));
    };
    const colours = [0, ansi(3), ansi(11), indexed(100), rgb(9, 99, 199)];
    const bits = [Attr.Bold, Attr.Dim, Attr.Italic, Attr.Blink, Attr.Inverse, Attr.Invisible, Attr.Strike, Attr.Overline];
    for (let i = 0; i < 3000; i++) {
      if (rng.chance(0.05)) {
        pen.forget();
      }
      let attrs = 0;
      for (const b of bits) if (rng.chance(0.25)) attrs |= b;
      if (rng.chance(0.3)) attrs |= underline((1 + rng.int(5)) as UnderlineStyle);
      const fg = rng.pick(colours);
      const bg = rng.pick(colours);
      const ul = (attrs >> 3) & 7 ? rng.pick(colours) : -1;
      const wasKnown = pen.known;
      const seq = sgr(pen, fg, bg, attrs, ul);
      if (!wasKnown) expect(seq.startsWith('\x1b[0')).toBe(true);
      run(seq);
      expectState(fg, bg, attrs, ul);
    }
  });
});
