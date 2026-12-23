/**
 * Tiered glyph tokens the render layer draws itself, each with an ASCII (G0) form (report 02 §5:
 * every glyph token carries a fallback), plus shading and bar helpers that pick their glyph set by
 * tier.
 */

import type { GlyphTier, TieredGlyph } from '../contracts/glyph.js';
import { pickGlyph } from '../contracts/glyph.js';

/** Marks truncated text (box titles, list rows). `…` is ambiguous-width, so G0 uses `~`. */
export const ELLIPSIS: TieredGlyph = Object.freeze({ g0: '~', g1: '…' });

/** Brightness ramp for terminals without block glyphs (report 02 §4.1, Tier C raycaster). */
export const SHADE_RAMP_ASCII = ' .:-=+*#%@';

/** Brightness ramp from block elements (G1), the classic no-colour raycaster shading. */
export const SHADE_RAMP_BLOCKS = ' ░▒▓█';

/**
 * A glyph whose ink density approximates `level` (0 = empty, 1 = full): block shades from G1,
 * the ASCII ramp below. Out-of-range levels clamp.
 */
export function shadeGlyph(level: number, tier: GlyphTier): string {
  const ramp = tier >= 1 ? SHADE_RAMP_BLOCKS : SHADE_RAMP_ASCII;
  const l = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  return ramp[Math.min(ramp.length - 1, Math.floor(l * ramp.length))]!;
}

/** Left-aligned eighth blocks: index n (1..8) is n/8 of a cell filled from the left. */
const EIGHTHS = ' ▏▎▍▌▋▊▉█';

/**
 * A horizontal meter `width` cells wide filled to `fraction` (0..1), for health bars, progress and
 * volume. G1 and up use eighth blocks (8 steps per cell); G0 uses `#` and `-`. Returns exactly
 * `width` single-column graphemes.
 */
export function horizontalBar(fraction: number, width: number, tier: GlyphTier): string {
  const w = Math.max(0, Math.floor(width));
  const f = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  if (tier < 1) {
    const filled = Math.round(f * w);
    return '#'.repeat(filled) + '-'.repeat(w - filled);
  }
  const eighths = Math.round(f * w * 8);
  const full = Math.floor(eighths / 8);
  const part = eighths % 8;
  let out = '█'.repeat(full);
  if (full < w) out += part > 0 ? EIGHTHS[part]! : ' ';
  return out + ' '.repeat(Math.max(0, w - full - 1));
}

/** The ellipsis form for a tier (convenience for `truncateText`). */
export function ellipsisFor(tier: GlyphTier): string {
  return pickGlyph(ELLIPSIS, tier);
}
