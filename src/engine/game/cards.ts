/**
 * Cards the host draws instead of (or before) the game: the "make the window bigger" card when the
 * viewport is below `meta.minCols × meta.minRows`, and the default title card for previews of games
 * that ship no `titleCard()`.
 *
 * Every card degrades to whatever fits: a 1×1 view still gets a marker, never an exception or text
 * spilling past the view (a view clips, but a centred line computed from a negative width would not
 * be centred). Only ASCII is used for the words, so cards read the same at glyph tier G0.
 */

import type { DrawCtx, GameMeta, Size, Style, Surface } from '../contracts/index.js';
import { Attr, pickGlyph } from '../contracts/index.js';

/** The first candidate that fits in `width` columns, or undefined. */
export function firstFitting(view: Surface, candidates: readonly string[], width: number = view.width): string | undefined {
  for (const c of candidates) if (view.measure.width(c) <= width) return c;
  return undefined;
}

/** Writes `text` centred on row `y`, cut to the view's width. Returns the column it started at. */
export function centerText(view: Surface, y: number, text: string, style?: Style): number {
  const width = Math.min(view.measure.width(text), view.width);
  const x = Math.max(0, Math.floor((view.width - width) / 2));
  view.text(x, y, text, style, view.width - x);
  return x;
}

/** Draws `lines` centred horizontally and vertically, keeping as many as fit from the top of the list. */
export function centerLines(view: Surface, lines: readonly { readonly text: string; readonly style?: Style }[]): void {
  const shown = lines.slice(0, Math.max(0, view.height));
  const y0 = Math.max(0, Math.floor((view.height - shown.length) / 2));
  shown.forEach((line, i) => centerText(view, y0 + i, line.text, line.style));
}

/**
 * The "make the window bigger" card (synthesis §4.3: under the minimum size the game never draws). Says
 * what is needed and what there is, and how to get out, in as many lines as the view has room for.
 */
export function drawTooSmallCard(view: Surface, need: Size, ctx: DrawCtx): void {
  const t = ctx.theme;
  view.clear({ bg: t.surface.base, fg: t.text.primary });
  if (view.width <= 0 || view.height <= 0) return;
  const needs = `${need.width}x${need.height}`;
  const have = `${view.width}x${view.height}`;
  const title = firstFitting(view, ['Make the window bigger', 'Window too small', 'Too small', 'Small', '+']);
  const detail = firstFitting(view, [`Needs ${needs}, now ${have}`, `Needs ${needs}`, needs]);
  const hint = firstFitting(view, ['Esc menu  Ctrl+C quit', 'Esc menu']);
  const lines: { text: string; style?: Style }[] = [];
  if (title !== undefined) lines.push({ text: title, style: { fg: t.status.warning, attrs: Attr.Bold } });
  if (detail !== undefined && view.height >= 2) lines.push({ text: detail, style: { fg: t.text.secondary } });
  if (hint !== undefined && view.height >= 4) lines.push({ text: '' }, { text: hint, style: { fg: t.text.muted } });
  centerLines(view, lines);
}

/**
 * The host's title card for a game without `titleCard()`: icon, title and tagline in the game's accent
 * (or the theme accent), centred. Used for 'static' demos, reduced motion, between demo loops, and
 * while a preview waits out its dwell (report 03 §4.4).
 */
export function drawTitleCard(view: Surface, meta: GameMeta, ctx: DrawCtx): void {
  const t = ctx.theme;
  const accent = meta.accent ?? t.accent.primary;
  view.clear({ bg: t.surface.base, fg: t.text.primary });
  if (view.width <= 0 || view.height <= 0) return;
  const lines: { text: string; style?: Style }[] = [];
  const icon = meta.icon === undefined ? undefined : pickGlyph(meta.icon, view.caps.glyphTier);
  if (icon !== undefined && view.height >= 3) lines.push({ text: icon, style: { fg: accent, attrs: Attr.Bold } }, { text: '' });
  lines.push({ text: meta.title, style: { fg: accent, attrs: Attr.Bold } });
  if (view.height >= 2) lines.push({ text: meta.tagline, style: { fg: t.text.secondary } });
  centerLines(view, lines);
}
