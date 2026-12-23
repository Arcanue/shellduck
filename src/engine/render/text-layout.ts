/**
 * Column-aware text layout: truncation and word wrap measured with the same GlyphMeasure the
 * Surface draws with, so a string laid out here occupies exactly the columns `Surface.text()`
 * fills. Hub chrome, box titles and game HUDs use these instead of `string.length`.
 *
 * Widths follow `GlyphMeasure.width`: C0/C1 controls count 0 columns (text() drops them) except a
 * tab, which counts 1 (text() draws it as one space).
 */

import type { GlyphMeasure } from '../contracts/surface.js';
import { isControlCodePoint } from './text-measure.js';

/** Columns one grapheme takes when drawn by `Surface.text()`. */
export function graphemeColumns(measure: GlyphMeasure, g: string): number {
  if (g.length === 1) {
    const c = g.charCodeAt(0);
    if (c === 0x09) return 1;
    if (isControlCodePoint(c)) return 0;
  }
  return measure.graphemeWidth(g);
}

/**
 * `text` cut to at most `maxWidth` columns. When it has to cut, it ends with `ellipsis` (default
 * `…`; pass the tier's form, e.g. `pickGlyph(ELLIPSIS, tier)`), unless even the ellipsis does not
 * fit. Never splits a grapheme, so a wide glyph that would straddle the limit is dropped whole.
 */
export function truncateText(measure: GlyphMeasure, text: string, maxWidth: number, ellipsis = '…'): string {
  const max = Math.max(0, Math.floor(maxWidth));
  if (measure.width(text) <= max) return text;
  let tail = ellipsis;
  let room = max - measure.width(tail);
  if (room < 0) {
    tail = '';
    room = max;
  }
  let out = '';
  let used = 0;
  for (const g of measure.graphemes(text)) {
    const w = graphemeColumns(measure, g);
    if (used + w > room) break;
    out += g;
    used += w;
  }
  return out + tail;
}

/**
 * Word-wraps `text` to lines of at most `width` columns. Breaks at spaces; a word longer than a
 * line is broken between graphemes. `\n` (and `\r\n`) start a new line. Spaces at a wrap point are
 * dropped; leading spaces of a paragraph are kept (indentation). Returns at least one line.
 */
export function wrapText(measure: GlyphMeasure, text: string, width: number): string[] {
  const max = Math.max(1, Math.floor(width));
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) wrapParagraph(measure, paragraph, max, lines);
  return lines.length === 0 ? [''] : lines;
}

function wrapParagraph(measure: GlyphMeasure, paragraph: string, max: number, lines: string[]): void {
  let line = '';
  let lineWidth = 0;
  let hasWord = false;
  let placedAny = false;
  let gap = '';
  let gapWidth = 0;

  const flush = (): void => {
    lines.push(line);
    line = '';
    lineWidth = 0;
    hasWord = false;
    gap = '';
    gapWidth = 0;
  };

  for (const token of paragraph.split(/( +)/)) {
    if (token === '') continue;
    if (token.charCodeAt(0) === 0x20) {
      if (!placedAny) {
        // Leading indentation of the paragraph, cut to the line width.
        line = token.slice(0, max);
        lineWidth = line.length;
      } else {
        gap = token;
        gapWidth = token.length;
      }
      continue;
    }
    placedAny = true;
    const w = measure.width(token);
    if (hasWord) {
      if (lineWidth + gapWidth + w <= max) {
        line += gap + token;
        lineWidth += gapWidth + w;
        gap = '';
        gapWidth = 0;
        continue;
      }
      flush();
    }
    hasWord = true;
    if (lineWidth + w <= max) {
      line += token;
      lineWidth += w;
      continue;
    }
    // A word longer than the line: break it between graphemes.
    for (const g of measure.graphemes(token)) {
      const gw = graphemeColumns(measure, g);
      if (lineWidth + gw > max && lineWidth > 0) {
        lines.push(line);
        line = '';
        lineWidth = 0;
      }
      line += g;
      lineWidth += gw;
    }
  }
  lines.push(line);
}

/** Offset that places `used` columns inside `available` with the given alignment (never negative). */
export function alignOffset(available: number, used: number, align: 'left' | 'center' | 'right'): number {
  const free = Math.max(0, Math.floor(available) - Math.floor(used));
  return align === 'left' ? 0 : align === 'right' ? free : Math.floor(free / 2);
}
