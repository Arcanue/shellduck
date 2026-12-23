/**
 * Tiered glyphs the widgets draw (engine glyph tiers: G0 ASCII, G1 box drawing, blocks and arrows,
 * G2 braille and eighth blocks). Every richer form has the same width as its G0 form, so switching
 * tier never moves a layout.
 */

import type { TieredGlyph } from '../../engine/contracts/index.js';

const g = (g0: string, g1?: string, g2?: string): TieredGlyph => Object.freeze({ g0, ...(g1 !== undefined ? { g1 } : {}), ...(g2 !== undefined ? { g2 } : {}) });

/** Widget glyphs by name. */
export const GLYPHS = Object.freeze({
  /** The selected row marker in lists (a shape, so selection never relies on colour alone). */
  selected: g('>', '▌'),
  /** Slider thumb and track. */
  thumb: g('O', '█'),
  trackFull: g('=', '━'),
  trackEmpty: g('-', '─'),
  /** Progress bar cells. */
  barFull: g('#', '█'),
  barEmpty: g('-', '░'),
  /** Scroll indicators for lists and shelves. */
  moreUp: g('^', '▲'),
  moreDown: g('v', '▼'),
  moreLeft: g('<', '◀'),
  moreRight: g('>', '▶'),
  scrollTrack: g('|', '│'),
  scrollThumb: g('#', '┃'),
  /** Toast and state icons. */
  info: g('i', 'i'),
  success: g('+', '✓'),
  warning: g('!', '!'),
  error: g('x', '✗'),
  needsYou: g('!', '◆'),
  working: g('~', '~'),
  done: g('+', '✓'),
  idle: g('-', '·'),
  dot: g('*', '•', '•'),
  ellipsis: g('~', '…'),
});

/** Eighth-block progress glyphs (G2), from one eighth to a full cell. */
export const EIGHTHS = Object.freeze(['▏', '▎', '▍', '▌', '▋', '▊', '▉', '█']);

/** Sparkline ramps: G2 lower blocks, else ASCII. */
export const SPARK_BLOCKS = Object.freeze(['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']);
export const SPARK_ASCII = Object.freeze(['_', '.', '-', '~', '=', '+', '*', '#']);

/** Spinner frames: braille at G2, ASCII below. */
export const SPINNER_BRAILLE = Object.freeze(['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']);
export const SPINNER_ASCII = Object.freeze(['|', '/', '-', '\\']);
