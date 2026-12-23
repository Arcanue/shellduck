import { describe, expect, it } from 'vitest';
import { ColorKind, DEFAULT_THEME_ID, colorKind } from '../contracts/index.js';
import { DUCK_THEME, DUCK_THEME_TOKENS } from './theme.js';

function leaves(value: unknown, path = ''): [string, unknown][] {
  if (typeof value === 'number') return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((v, i) => leaves(v, `${path}[${i}]`));
  if (value !== null && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => leaves(v, path === '' ? k : `${path}.${k}`));
  return [[path, value]];
}

describe('the duck theme', () => {
  // Regression (SH-24): engine and tui each defined a DUCK_THEME; only the tui one had tokens16.
  it('is one object with its 16-colour variant, whichever module it is imported from', async () => {
    const tui = await import('../../tui/index.js');
    expect(tui.DUCK_THEME).toBe(DUCK_THEME);
    expect(DUCK_THEME.tokens16).toBeDefined();
    expect(colorKind(DUCK_THEME.tokens16!.accent.primary)).toBe(ColorKind.Ansi16);
  });

  it('is the default theme', () => {
    expect(DUCK_THEME.id).toBe(DEFAULT_THEME_ID);
    expect(DUCK_THEME.dark).toBe(true);
  });

  it('authors every token in truecolor (the presenter quantizes)', () => {
    const all = leaves(DUCK_THEME_TOKENS);
    expect(all.length).toBeGreaterThan(30);
    for (const [path, c] of all) {
      expect(typeof c, path).toBe('number');
      expect(colorKind(c as number), path).toBe(ColorKind.Rgb);
    }
  });

  it('has a colour per seat', () => {
    expect(DUCK_THEME_TOKENS.players.length).toBeGreaterThanOrEqual(2);
  });
});
