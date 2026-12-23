/**
 * Contrast checks for game renders (tests only): every word a frame shows reaches 4.5:1 against its
 * cell's background and every other glyph (borders, bars, icons, markers) 3:1, the WCAG levels the
 * hub holds its own chrome to. Pixel art is exempt: half and quadrant blocks, full blocks, shades and
 * spaces are pictures whose two colours are the picture, not text on a background.
 *
 * Use it with every built-in theme (tui/themes `BUILTIN_THEMES`, truecolor tokens): a game's HUD
 * and cards take their colours from theme tokens, so a theme whose muted text is too faint on its
 * own surface shows up here, game by game.
 */

import type { Surface } from '../../contracts/index.js';
import { MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, colorContrast } from '../../contracts/index.js';

/** Glyphs that are pixels rather than marks: blocks, half and quadrant blocks, shades, spaces. */
const PIXEL_GLYPHS = /^[\s\u2580-\u259f]*$/u;
/** A word character: letters and digits must read as text. */
const WORD = /[\p{L}\p{N}]/u;

/** One cell that does not reach its contrast. */
export interface ContrastViolation {
  readonly x: number;
  readonly y: number;
  readonly glyph: string;
  readonly ratio: number;
  readonly min: number;
}

/**
 * The cells of `view` (its whole area) whose glyph does not stand out enough from its background.
 * Cells in the terminal's own colours (no RGB to measure) are skipped, and so are cells `decor`
 * names: purely decorative marks of the game's picture (twinkling stars, sparkles), which WCAG
 * leaves out and which fade in and out on purpose.
 */
export function contrastViolations(view: Pick<Surface, 'width' | 'height' | 'cellAt'>, decor?: (x: number, y: number, glyph: string) => boolean): ContrastViolation[] {
  const out: ContrastViolation[] = [];
  for (let y = 0; y < view.height; y++) {
    for (let x = 0; x < view.width; x++) {
      const cell = view.cellAt(x, y);
      if (cell === undefined || cell.glyph === '' || PIXEL_GLYPHS.test(cell.glyph) || decor?.(x, y, cell.glyph) === true) continue;
      const ratio = colorContrast(cell.fg, cell.bg);
      if (ratio === undefined) continue;
      const min = WORD.test(cell.glyph) ? MIN_TEXT_CONTRAST : MIN_GLYPH_CONTRAST;
      if (ratio < min) out.push({ x, y, glyph: cell.glyph, ratio: Math.round(ratio * 100) / 100, min });
    }
  }
  return out;
}

/** A short report for a failing expectation: the first few violations, then a count. */
export function describeViolations(found: readonly ContrastViolation[], max = 6): string {
  const shown = found.slice(0, max).map((v) => `'${v.glyph}'@${v.x},${v.y} ${v.ratio}<${v.min}`);
  return found.length > max ? `${shown.join(', ')} … and ${found.length - max} more` : shown.join(', ');
}
