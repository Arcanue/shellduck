/**
 * Text-cell helpers shared by the HUD and the cards: tiered glyphs, chips, keycaps,
 * half-block lettering and a darkening drop shadow, all drawn through the Surface API.
 *
 * Every non-ASCII glyph has an ASCII form (contracts/glyph.ts `TieredGlyph`): at glyph tier G0
 * (Tier D, ambiguous-wide terminals) chips lose their rounded ends, bars become `#`/`-` and the
 * half-block lettering becomes plain bold text, so nothing ever lands two columns wide.
 */

import type { Color, GlyphTier, Style, Surface, ThemeTokens, TieredGlyph } from '../../engine/contracts/index.js';
import { Attr, ColorKind, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, legibleOn, pickGlyph } from '../../engine/contracts/index.js';
import { mix, rgbColor } from './surface-render-fb.js';
import { fontWidth, miniLines } from './surface-render-font.js';

/** Markers and bar glyphs with their ASCII forms. */
export const GLYPHS = Object.freeze({
  star: { g0: '*', g1: '✦' },
  dot: { g0: '.', g1: '•' },
  burst: { g0: '*', g1: '✻' },
  tiny: { g0: '.', g1: '·' },
  plus: { g0: '+' },
  diamond: { g0: '*', g1: '◆' },
  up: { g0: '^', g1: '▲' },
  chipLeft: { g0: ' ', g1: '▐' },
  chipRight: { g0: ' ', g1: '▌' },
} satisfies Record<string, TieredGlyph>);

/**
 * Glyphs the sky's decoration uses (night stars, crystal glints, sparkles, dizzy stars), in every
 * tier. Purely decorative: they twinkle and fade on purpose, so contrast checks leave them out.
 */
export const SKY_DECOR_GLYPHS: ReadonlySet<string> = new Set(['+', ...[GLYPHS.star, GLYPHS.dot, GLYPHS.burst, GLYPHS.tiny].flatMap((g) => [g.g0, g.g1])]);

/** Spark glyphs in module-fx.ts `SPARK` order. */
export const SPARK_GLYPHS: readonly TieredGlyph[] = Object.freeze([GLYPHS.star, GLYPHS.dot, GLYPHS.burst, GLYPHS.tiny]);

/** The 0xRRGGBB of an engine colour, or `fallback` for non-RGB kinds (default, palette). */
export function rgbOf(c: Color, fallback = 0x000000): number {
  return c >>> 24 === ColorKind.Rgb ? c & 0xffffff : fallback;
}

/** Columns a string takes on this surface (controls dropped, as `text()` draws it). */
export function widthOf(view: Surface, s: string): number {
  return view.measure.width(s);
}

/** Starting column that centres `w` columns in `total`. */
export function centerX(total: number, w: number): number {
  return Math.floor((total - w) / 2);
}

/** A style with only the fields given (exact optional types forbid explicit `undefined`). */
/** `c` for words on `bg` if it reads there (4.5:1), else the theme's stronger text levels. */
export function textOn(theme: ThemeTokens, c: Color, bg: Color): Color {
  return legibleOn(c, bg, MIN_TEXT_CONTRAST, [theme.text.secondary, theme.text.primary]);
}

/** `c` for a glyph (a bar, a rule, a ribbon) on `bg` if it shows there (3:1), else stronger tokens. */
export function glyphOn(theme: ThemeTokens, c: Color, bg: Color): Color {
  return legibleOn(c, bg, MIN_GLYPH_CONTRAST, [theme.border.strong, theme.text.muted, theme.text.secondary, theme.text.primary]);
}

export function style(fg?: Color, bg?: Color, bold = false): Style {
  const s: { fg?: Color; bg?: Color; attrs?: number } = {};
  if (fg !== undefined) s.fg = fg;
  if (bg !== undefined) s.bg = bg;
  if (bold) s.attrs = Attr.Bold;
  return s;
}

/**
 * A rounded chip, `▐ text ▌` on a solid background (spaces at G0). The ends take the chip colour as
 * their foreground over whatever was there. Returns the columns used.
 */
export function chip(view: Surface, x: number, y: number, text: string, fg: Color, bg: Color, tier: GlyphTier, bold = true): number {
  const ends = tier >= 1;
  view.set(x, y, pickGlyph(GLYPHS.chipLeft, tier), ends ? style(bg) : style(undefined, bg));
  const n = view.text(x + 1, y, text, style(fg, bg, bold));
  view.set(x + 1 + n, y, pickGlyph(GLYPHS.chipRight, tier), ends ? style(bg) : style(undefined, bg));
  return n + 2;
}

/** A keycap ` K ` in the theme's chip colours. Returns the columns used. */
export function keycap(view: Surface, x: number, y: number, legend: string, fg: Color, bg: Color): number {
  return view.text(x, y, ` ${legend} `, style(fg, bg, true));
}

/**
 * Text in the 3-row half-block font with a horizontal gradient from `from` to `to` (0xRRGGBB) and an
 * optional diagonal shine. Background cells are left alone (only glyph cells are written). At G0 it
 * writes the plain text, bold, on the middle row instead. Returns the columns used.
 */
export function miniText(view: Surface, x0: number, y0: number, str: string, from: number, to: number, tier: GlyphTier, shine?: number): number {
  if (tier < 1) return view.text(x0, y0 + 1, str.toUpperCase(), style(rgbColor(from), undefined, true));
  const rows = miniLines(str);
  const w = fontWidth(str);
  rows.forEach((line, r) => {
    let i = 0;
    for (const ch of line) {
      if (ch !== ' ') {
        let c = mix(from, to, w > 1 ? i / (w - 1) : 0);
        if (shine !== undefined) {
          const d = Math.abs(i - r * 2 - shine);
          if (d < 4) c = mix(c, 0xffffff, (4 - d) / 5);
        }
        view.set(x0 + i, y0 + r, ch, style(rgbColor(c), undefined, true));
      }
      i++;
    }
  });
  return w;
}

/** Columns `miniText` uses for `str` at `tier`. */
export function miniWidth(view: Surface, str: string, tier: GlyphTier): number {
  return tier < 1 ? widthOf(view, str.toUpperCase()) : fontWidth(str);
}

/**
 * Darkens the cells along the right and bottom edges of a card at `(x0, y0, w, h)` by `k`, the
 * one-cell drop shadow that lifts it off the dimmed sky. Only RGB cells darken; others keep theirs.
 */
export function dropShadow(view: Surface, x0: number, y0: number, w: number, h: number, k = 0.55): void {
  const darken = (x: number, y: number): void => {
    const cell = view.cellAt(x, y);
    if (cell === undefined) return;
    const s: { fg?: Color; bg?: Color } = {};
    if (cell.fg >>> 24 === ColorKind.Rgb) s.fg = rgbColor(mix(cell.fg & 0xffffff, 0, k));
    if (cell.bg >>> 24 === ColorKind.Rgb) s.bg = rgbColor(mix(cell.bg & 0xffffff, 0, k));
    view.restyle({ x, y, width: 1, height: 1 }, s);
  };
  for (let y = y0 + 1; y <= y0 + h; y++) {
    darken(x0 + w, y);
    darken(x0 + w + 1, y);
  }
  for (let x = x0 + 2; x < x0 + w; x++) darken(x, y0 + h);
}

/** One entry of a row of keycaps: legend and label. */
export interface KeyHint {
  readonly key: string;
  readonly label: string;
  /** Shorter label for narrow cards. */
  readonly short?: string;
}

const FULL_LABEL = (h: KeyHint): string => ` ${h.label}`;
const SHORT_LABEL = (h: KeyHint): string => ` ${h.short ?? h.label}`;
const NO_LABEL = (): string => '';
/** Layouts tried in order: label style and the gap between hints. */
const KEY_ROW_VARIANTS: readonly (readonly [(h: KeyHint) => string, number])[] = [
  [FULL_LABEL, 2],
  [FULL_LABEL, 1],
  [SHORT_LABEL, 2],
  [SHORT_LABEL, 1],
  [NO_LABEL, 2],
];

/**
 * Draws keycaps with labels centred on row `y` within `[x0, x0 + width)`: full labels if they fit,
 * then tighter gaps, then short labels, then keycaps alone (as many as fit). Returns the columns used.
 */
export function keyRow(view: Surface, x0: number, y: number, width: number, hints: readonly KeyHint[], keyFg: Color, keyBg: Color, labelFg: Color): number {
  for (const [label, gap] of KEY_ROW_VARIANTS) {
    const total = hints.reduce((n, h) => n + widthOf(view, h.key) + 2 + widthOf(view, label(h)), 0) + gap * (hints.length - 1);
    if (total > width && label !== NO_LABEL) continue;
    let x = x0 + Math.max(0, centerX(width, total));
    const end = x0 + width;
    for (const h of hints) {
      const need = widthOf(view, h.key) + 2 + widthOf(view, label(h));
      if (x + need > end) break;
      x += keycap(view, x, y, h.key, keyFg, keyBg);
      x += view.text(x, y, label(h), style(labelFg));
      x += gap;
    }
    return Math.min(total, width);
  }
  return 0;
}
