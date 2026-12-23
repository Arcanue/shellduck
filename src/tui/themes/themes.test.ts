import { describe, expect, it } from 'vitest';

import type { Color, ThemeTokens } from '../../engine/contracts/index.js';
import { Ansi, BUILTIN_THEME_IDS, ColorKind, DEFAULT_COLOR, DEFAULT_THEME_ID, ansi, resolveRgb } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';
import { BUILTIN_THEMES, DUCK_THEME, GLYPH_CONTRAST, TEXT_CONTRAST, ansi16Tokens, builtinTheme, contrastRatio, progressTrack, readableOn, themedAccent, tokensFor, withTerminalBackground } from './index.js';

/** WCAG relative luminance of a packed colour (palette colours via the xterm defaults). */
function luminance(c: Color): number {
  const v = resolveRgb(c)!;
  const ch = (x: number): number => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch((v >> 16) & 0xff) + 0.7152 * ch((v >> 8) & 0xff) + 0.0722 * ch(v & 0xff);
}

function contrast(a: Color, b: Color): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Every colour in a token set, with its path. */
function colours(tokens: ThemeTokens): [string, Color][] {
  const out: [string, Color][] = [];
  for (const [group, values] of Object.entries(tokens)) {
    if (Array.isArray(values)) values.forEach((c: Color, i: number) => out.push([`${group}.${i}`, c]));
    else for (const [name, c] of Object.entries(values as Record<string, Color>)) out.push([`${group}.${name}`, c]);
  }
  return out;
}

describe('built-in themes', () => {
  it('are the six ids, in order, with duck first and default', () => {
    expect(BUILTIN_THEMES.map((t) => t.id)).toEqual([...BUILTIN_THEME_IDS]);
    expect(DEFAULT_THEME_ID).toBe('duck');
    expect(builtinTheme('nope').id).toBe('duck');
    expect(builtinTheme('gameboy').dark).toBe(false);
  });

  for (const theme of BUILTIN_THEMES) {
    describe(theme.id, () => {
      const t = theme.tokens;

      it('uses truecolor tokens everywhere', () => {
        for (const [path, c] of colours(t)) expect(c >>> 24, path).toBe(ColorKind.Rgb);
      });

      it('has readable text (WCAG AA for body text, 3:1 for the rest)', () => {
        expect(contrast(t.text.primary, t.surface.base)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.text.primary, t.surface.raised)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.text.primary, t.surface.overlay)).toBeGreaterThanOrEqual(4.5);
        // Secondary and muted text carry real words (taglines, hints): AA as well (Game Boy was 3.3 and 2.9).
        expect(contrast(t.text.secondary, t.surface.base)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.text.muted, t.surface.base)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.session.idle, t.surface.base)).toBeGreaterThanOrEqual(3);
        expect(contrast(t.focus.selectionFg, t.focus.selectionBg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.chip.keyFg, t.chip.keyBg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.text.onAccent, t.accent.primary)).toBeGreaterThanOrEqual(3);
        expect(contrast(t.focus.ring, t.surface.base)).toBeGreaterThanOrEqual(3);
        expect(contrast(t.session.needsYou, t.surface.base)).toBeGreaterThanOrEqual(3);
        expect(contrast(t.session.error, t.surface.base)).toBeGreaterThanOrEqual(3);
      });

      // Regression (SH-18): the empty bar track (border.subtle) was 1.2–1.7:1 on every theme but High Contrast.
      it('has a progress track that reads (3:1) on the base surface', () => {
        expect(contrast(progressTrack(t), t.surface.base)).toBeGreaterThanOrEqual(3);
        expect(progressTrack(t)).not.toBe(t.accent.primary);
      });

      it('has a 16-colour variant using only palette and default colours', () => {
        expect(theme.tokens16).toBeDefined();
        for (const [path, c] of colours(theme.tokens16!)) expect([ColorKind.Ansi16, ColorKind.Default], path).toContain(c >>> 24);
        expect(theme.tokens16!.focus.selectionBg).not.toBe(theme.tokens16!.surface.base);
      });
    });
  }

  it('high-contrast reaches 7:1 for body text and selection', () => {
    const hc = builtinTheme('high-contrast').tokens;
    expect(contrast(hc.text.primary, hc.surface.base)).toBeGreaterThanOrEqual(7);
    expect(contrast(hc.focus.selectionFg, hc.focus.selectionBg)).toBeGreaterThanOrEqual(7);
  });
});

describe('theme helpers', () => {
  it('picks the 16-colour tokens for 16-colour and mono terminals', () => {
    const duck = builtinTheme('duck');
    expect(tokensFor(duck, 'truecolor')).toBe(duck.tokens);
    expect(tokensFor(duck, '256')).toBe(duck.tokens);
    expect(tokensFor(duck, '16')).toBe(duck.tokens16);
    expect(tokensFor(duck, 'mono')).toBe(duck.tokens16);
  });

  // SH-24: one 16-colour table (the default theme's, in the engine); the other variants derive from it.
  it('builds a 16-colour variant from the default theme\'s table: own accents and seats, light slots flipped', () => {
    const base = DUCK_THEME.tokens16!;
    expect(ansi16Tokens({ primary: Ansi.BrightYellow, secondary: Ansi.Cyan })).toEqual(base);
    const codex = ansi16Tokens({ primary: Ansi.Green, secondary: Ansi.White, players: [Ansi.Red, Ansi.Blue, Ansi.Green, Ansi.Yellow] });
    expect(codex).toEqual({ ...base, accent: { primary: ansi(Ansi.Green), secondary: ansi(Ansi.White) }, focus: { ...base.focus, ring: ansi(Ansi.Green) }, players: [ansi(Ansi.Red), ansi(Ansi.Blue), ansi(Ansi.Green), ansi(Ansi.Yellow)] });
    const light = ansi16Tokens({ primary: Ansi.Blue, secondary: Ansi.Magenta, light: true });
    // Dark text and a dark selection on the terminal's own light background.
    expect(light.text.secondary).toBe(ansi(Ansi.Black));
    expect(light.text.onAccent).toBe(ansi(Ansi.BrightWhite));
    expect(light.focus).toEqual({ ring: ansi(Ansi.Blue), selectionBg: ansi(Ansi.Black), selectionFg: ansi(Ansi.BrightWhite), hoverBg: ansi(Ansi.White) });
    expect(light.chip).toEqual({ keyBg: ansi(Ansi.Black), keyFg: ansi(Ansi.BrightWhite), label: ansi(Ansi.Black) });
    expect(light.border.strong).toBe(ansi(Ansi.Black));
    expect(light.surface).toEqual(base.surface);
    expect(light.status).toEqual(base.status);
  });

  it('can use the terminal background', () => {
    const t = withTerminalBackground(builtinTheme('codex').tokens);
    expect(t.surface.base).toBe(DEFAULT_COLOR);
    expect(t.text.primary).toBe(builtinTheme('codex').tokens.text.primary);
  });
});

describe('contrast helpers', () => {
  const screen = hex('#9BBC0F');
  const ink = hex('#0F380F');
  it('measures WCAG contrast, and has no answer for the terminal default colour', () => {
    expect(contrastRatio(hex('#000000'), hex('#FFFFFF'))).toBeCloseTo(21, 5);
    expect(contrastRatio(ink, screen)).toBeCloseTo(contrast(ink, screen), 5);
    expect(contrastRatio(DEFAULT_COLOR, screen)).toBeUndefined();
  });

  it('keeps a colour that reads, pulls one that does not towards the fallback, and gives up on palette colours', () => {
    expect(readableOn(ink, screen, ink, TEXT_CONTRAST)).toBe(ink);
    const pulled = readableOn(hex('#F2D45C'), screen, ink, TEXT_CONTRAST)!;
    expect(pulled).not.toBe(ink);
    expect(contrastRatio(pulled, screen)!).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    // Nothing to judge against the terminal's own background: as it is.
    expect(readableOn(hex('#F2D45C'), DEFAULT_COLOR, ink, TEXT_CONTRAST)).toBe(hex('#F2D45C'));
    expect(readableOn(builtinTheme('duck').tokens16!.text.muted, screen, ink, 21)).toBeUndefined();
  });

  // Regression: on Game Boy every game's accent (titles, icons, the preview border) was about 1:1.
  it('themedAccent: every game accent reads on every theme', () => {
    const accents = ['#F2D45C', '#5B8DEF', '#C48DE0', '#7FD1B9', '#FF8A65', '#FFFFFF', '#000000'].map(hex);
    for (const theme of BUILTIN_THEMES) {
      const t = theme.tokens;
      for (const a of accents) {
        expect(contrast(themedAccent(a, t), t.surface.base), `${theme.id} title`).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        expect(contrast(themedAccent(a, t, GLYPH_CONTRAST, t.surface.sunken), t.surface.sunken), `${theme.id} icon`).toBeGreaterThanOrEqual(GLYPH_CONTRAST);
      }
      // An accent that already reads is left alone.
      expect(themedAccent(t.text.primary, t)).toBe(t.text.primary);
    }
  });
});
