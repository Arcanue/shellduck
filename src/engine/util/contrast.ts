/**
 * Contrast between theme colours (WCAG 2 relative luminance) and a way to pull a colour that does
 * not read on a background towards one that does, so a game's accent or a state glyph keeps a hint
 * of its hue on every theme instead of vanishing (a yellow accent on the Game Boy screen).
 */

import { ColorKind, colorKind, resolveRgb, rgb, type Color, type ThemeTokens } from '../contracts/index.js';

/** Minimum contrast for text (WCAG AA). */
export const TEXT_CONTRAST = 4.5;
/** Minimum contrast for glyphs that are pictures rather than words: icons, borders (WCAG 1.4.11). */
export const GLYPH_CONTRAST = 3;

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(value: number): number {
  return 0.2126 * channel((value >> 16) & 0xff) + 0.7152 * channel((value >> 8) & 0xff) + 0.0722 * channel(value & 0xff);
}

/** The contrast ratio (1–21) of two colours, or undefined when either has no RGB (default, transparent). */
export function contrastRatio(a: Color, b: Color): number | undefined {
  const x = resolveRgb(a);
  const y = resolveRgb(b);
  if (x === undefined || y === undefined) return undefined;
  const [hi, lo] = luminance(x) >= luminance(y) ? [luminance(x), luminance(y)] : [luminance(y), luminance(x)];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * `color` when it reaches `min` against `bg`, or when there is no telling (the terminal's own
 * background). Otherwise, for RGB colours, the first mix of `color` towards `toward` (in tenths)
 * that does; for palette colours (whose real RGB the terminal decides) undefined, so the caller
 * falls back to a theme token. `toward` should itself read on `bg`.
 */
export function readableOn(color: Color, bg: Color, toward: Color, min: number): Color | undefined {
  const ratio = contrastRatio(color, bg);
  if (ratio === undefined || ratio >= min) return color;
  if (colorKind(color) !== ColorKind.Rgb || colorKind(toward) !== ColorKind.Rgb || colorKind(bg) !== ColorKind.Rgb) return undefined;
  const from = color & 0xffffff;
  const to = toward & 0xffffff;
  for (let step = 1; step <= 10; step++) {
    const t = step / 10;
    const mix = (shift: number): number => Math.round(((from >> shift) & 0xff) * (1 - t) + ((to >> shift) & 0xff) * t);
    const c = rgb(mix(16), mix(8), mix(0));
    if ((contrastRatio(c, bg) ?? 0) >= min) return c;
  }
  return undefined;
}

/**
 * A colour from outside the theme (a game's accent) as this theme can show it on `on` (default the
 * base surface): itself where it reads, else pulled towards `text.primary`, else `accent.primary`.
 * Use TEXT_CONTRAST for titles and GLYPH_CONTRAST for icons and borders.
 */
export function themedAccent(accent: Color, theme: ThemeTokens, min: number = TEXT_CONTRAST, on: Color = theme.surface.base): Color {
  return readableOn(accent, on, theme.text.primary, min) ?? theme.accent.primary;
}

/**
 * The empty track of a progress bar: the theme's subtle border where it reaches GLYPH_CONTRAST
 * against the base surface, else pulled towards `text.muted` until it does, else `border.strong`
 * (DEC: a track at 1.2–1.7:1 vanished on every theme but High Contrast).
 */
export function progressTrack(theme: ThemeTokens): Color {
  return readableOn(theme.border.subtle, theme.surface.base, theme.text.muted, GLYPH_CONTRAST) ?? readableOn(theme.border.subtle, theme.surface.base, theme.text.primary, GLYPH_CONTRAST) ?? theme.border.strong;
}
