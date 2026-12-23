import { describe, expect, it } from 'vitest';
import { cleanUntrustedText, cutCodePoints, escapeRegex, isSafeArgValue } from './text.js';

describe('cleanUntrustedText', () => {
  it('turns controls and line separators into spaces', () => {
    expect(cleanUntrustedText('a\u001b[31mred\u0007\nb\u2028c', 100)).toBe('a [31mred  b c');
    expect(cleanUntrustedText('\u009b2J title', 100)).toBe('2J title');
  });

  it('removes bidi overrides, zero-width characters and tag characters', () => {
    // "Trojan Source": an RLO would show "txt.exe" as "exe.txt".
    expect(cleanUntrustedText('evil\u202Etxt.exe', 100)).toBe('eviltxt.exe');
    expect(cleanUntrustedText('a\u2066b\u2069c\u200Bd\uFEFF', 100)).toBe('abcd');
    // Tag characters can smuggle invisible ASCII ("ignore") into a title.
    const smuggled = 'ok' + [...'ignore'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('');
    expect(cleanUntrustedText(smuggled, 100)).toBe('ok');
  });

  it('keeps joiners that emoji and scripts need, and replaces lone surrogates', () => {
    expect(cleanUntrustedText('👩\u200D💻 dev', 100)).toBe('👩\u200D💻 dev');
    expect(cleanUntrustedText('x\uD800y', 100)).toBe('x\uFFFDy');
  });

  it('cuts on code points, never inside a surrogate pair', () => {
    expect(cleanUntrustedText('  padded  ', 100)).toBe('padded');
    expect(cutCodePoints('🦆🦆🦆🦆', 3)).toBe('🦆🦆…');
    expect(cutCodePoints('abc', 3)).toBe('abc');
    expect(cutCodePoints('abcd', 0)).toBe('');
  });
});

describe('isSafeArgValue', () => {
  it('refuses option-looking, empty, long and control-laden values', () => {
    expect(isSafeArgValue('%12')).toBe(true);
    expect(isSafeArgValue('/dev/ttys004')).toBe(true);
    for (const bad of ['', '-t', '--help', 'a\nb', 'x'.repeat(513)]) expect(isSafeArgValue(bad), JSON.stringify(bad)).toBe(false);
  });
});

describe('escapeRegex', () => {
  it('escapes every regex metacharacter', () => {
    const title = 'a.b*c (x) [y] ^z$ | \\ / ?';
    expect(new RegExp(`^${escapeRegex(title)}$`).test(title)).toBe(true);
    expect(new RegExp(`^${escapeRegex('a.c')}$`).test('abc')).toBe(false);
  });
});
