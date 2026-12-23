/**
 * Chess's colours. The board and the men are the game's own art (themes do not restyle them): the
 * wooden board of the first version, ivory men against ebony men, gold for the last move, pond teal
 * for the piece in hand, coral for a capture on offer, red under a king in check.
 *
 * The squares are mid-tones on purpose: where the men are drawn as glyphs (small boards), a cream
 * glyph and an ink glyph must both reach 3:1 on every square and every tint, which only backgrounds
 * of a relative luminance between 0.10 and 0.30 allow. Everything that is read as text (status,
 * panel, coordinates, the setup card) comes from theme tokens or is checked against the cell it sits
 * on: 4.5:1 for words, 3:1 for marks, on every built-in theme.
 */

import type { Color, ColorDepth, ThemeTokens } from '../../engine/contracts/index.js';
import { Ansi, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, ansi, hex, legibleOn, mix } from '../../engine/contracts/index.js';

/** The board's art colours for one colour depth. */
export interface Art {
  /** Squares. */
  readonly light: Color;
  readonly dark: Color;
  /** The square of the piece in hand. */
  readonly select: Color;
  /** The last move's two squares, on a light and on a dark square. */
  readonly lastLight: Color;
  readonly lastDark: Color;
  /** A square whose piece can be captured, and the square of a king in check. */
  readonly capture: Color;
  readonly check: Color;
  /** White's men: body, lit edge, shaded edge, outline. */
  readonly white: Color;
  readonly whiteLit: Color;
  readonly whiteShade: Color;
  readonly whiteEdge: Color;
  /** Black's men. */
  readonly black: Color;
  readonly blackLit: Color;
  readonly blackShade: Color;
  readonly blackEdge: Color;
  /** The cursor frame, and the dot on a square a piece can move to (on light and dark squares). */
  readonly cursor: Color;
  readonly dotOnLight: Color;
  readonly dotOnDark: Color;
  /** Pure ends, for fallbacks. */
  readonly paper: Color;
  readonly ink: Color;
  /**
   * Flat colours only: below truecolor a blended shade would snap to some neighbouring palette
   * entry, so nothing is mixed at draw time.
   */
  readonly flat: boolean;
}

/** Truecolor art. */
export const ART: Art = Object.freeze({
  light: hex('#B5895C'),
  dark: hex('#80563A'),
  select: hex('#2F8F88'),
  lastLight: hex('#A98F2E'),
  lastDark: hex('#86701F'),
  capture: hex('#B4503C'),
  check: hex('#C8323A'),
  white: hex('#F7EEDD'),
  whiteLit: hex('#FFFFFF'),
  whiteShade: hex('#D3BE9C'),
  whiteEdge: hex('#3A2619'),
  black: hex('#2A201B'),
  blackLit: hex('#6B584B'),
  blackShade: hex('#150F0C'),
  blackEdge: hex('#D0AC7E'),
  cursor: hex('#FFE27A'),
  dotOnLight: hex('#3A2418'),
  dotOnDark: hex('#F0DDBB'),
  paper: hex('#FFFFFF'),
  ink: hex('#000000'),
  flat: false,
});

/** 256-colour art: every colour on the xterm cube or grey ramp. */
export const ART_256: Art = Object.freeze({
  light: hex('#AF875F'),
  dark: hex('#875F00'),
  select: hex('#008787'),
  lastLight: hex('#AF8700'),
  lastDark: hex('#AF8700'),
  capture: hex('#AF5F5F'),
  check: hex('#D70000'),
  white: hex('#FFFFD7'),
  whiteLit: hex('#FFFFFF'),
  whiteShade: hex('#D7AF87'),
  whiteEdge: hex('#262626'),
  black: hex('#1C1C1C'),
  blackLit: hex('#303030'),
  blackShade: hex('#080808'),
  blackEdge: hex('#D7AF87'),
  cursor: hex('#FFD75F'),
  dotOnLight: hex('#1C1C1C'),
  dotOnDark: hex('#FFD7AF'),
  paper: hex('#FFFFFF'),
  ink: hex('#000000'),
  flat: true,
});

/**
 * 16-colour art: the terminal's own ANSI colours (passed through as they are, never fitted). Only a
 * few of the sixteen are mid-tones that both a bright-white and a black man read on (3:1 on the
 * xterm defaults): grey, bright blue, magenta, bright magenta, red and bright red. The squares are
 * grey and bright blue; the tints take the rest.
 */
export const ART_16: Art = Object.freeze({
  light: ansi(Ansi.BrightBlack),
  dark: ansi(Ansi.BrightBlue),
  select: ansi(Ansi.Magenta),
  lastLight: ansi(Ansi.BrightMagenta),
  lastDark: ansi(Ansi.BrightMagenta),
  capture: ansi(Ansi.Red),
  check: ansi(Ansi.BrightRed),
  white: ansi(Ansi.BrightWhite),
  whiteLit: ansi(Ansi.BrightWhite),
  whiteShade: ansi(Ansi.White),
  whiteEdge: ansi(Ansi.Black),
  black: ansi(Ansi.Black),
  blackLit: ansi(Ansi.BrightBlack),
  blackShade: ansi(Ansi.Black),
  blackEdge: ansi(Ansi.White),
  cursor: ansi(Ansi.BrightYellow),
  dotOnLight: ansi(Ansi.Black),
  dotOnDark: ansi(Ansi.BrightWhite),
  paper: ansi(Ansi.BrightWhite),
  ink: ansi(Ansi.Black),
  flat: true,
});

/** The art for a colour depth. */
export function artFor(depth: ColorDepth): Art {
  return depth === 'truecolor' || depth === 'mono' ? ART : depth === '256' ? ART_256 : ART_16;
}

/** Side names, for words ("White to move"). */
export const SIDE_NAME: readonly [string, string] = Object.freeze(['White', 'Black']);

/** Everything one frame draws with. */
export interface ChessPalette {
  readonly art: Art;
  readonly base: Color;
  readonly text: Color;
  readonly muted: Color;
  readonly accent: Color;
  readonly danger: Color;
  readonly good: Color;
  /** A raised strip (buttons, the setup card) and what is written on it. */
  readonly raised: Color;
  readonly onRaised: Color;
  readonly mutedOnRaised: Color;
  readonly accentOnRaised: Color;
  readonly border: Color;
  /** A chosen value or a focused button: accent background and its text. */
  readonly chosenBg: Color;
  readonly chosenFg: Color;
}

/** The palette for `theme`. */
export function paletteFor(theme: ThemeTokens, depth: ColorDepth = 'truecolor'): ChessPalette {
  const A = artFor(depth);
  const base = theme.surface.base;
  const raised = theme.surface.raised;
  const words = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_TEXT_CONTRAST, [theme.text.secondary, theme.text.primary, A.paper, A.ink]);
  const chosenBg = theme.accent.primary;
  return {
    art: A,
    base,
    text: words(theme.text.primary, base),
    muted: words(theme.text.muted, base),
    accent: words(theme.accent.primary, base),
    danger: words(theme.status.danger, base),
    good: words(theme.status.success, base),
    raised,
    onRaised: words(theme.text.primary, raised),
    mutedOnRaised: words(theme.text.muted, raised),
    accentOnRaised: words(theme.accent.primary, raised),
    border: legibleOn(theme.border.strong, raised, MIN_GLYPH_CONTRAST, [theme.text.muted, theme.text.primary]),
    chosenBg,
    chosenFg: legibleOn(theme.text.onAccent, chosenBg, MIN_TEXT_CONTRAST, [A.ink, A.paper]),
  };
}

/** The background of a board square: its own colour, or the tint that applies. */
export type Tint = 'none' | 'last' | 'select' | 'capture' | 'check';

export function squareColour(A: Art, darkSquare: boolean, tint: Tint): Color {
  switch (tint) {
    case 'select':
      return A.select;
    case 'capture':
      return A.capture;
    case 'check':
      return A.check;
    case 'last':
      return darkSquare ? A.lastDark : A.lastLight;
    default:
      return darkSquare ? A.dark : A.light;
  }
}

/** A man's glyph colour on a square: its own colour where that reads (3:1), else the nearer pure end. */
export function glyphOn(A: Art, white: boolean, bg: Color): Color {
  return white ? legibleOn(A.white, bg, MIN_GLYPH_CONTRAST, [A.paper]) : legibleOn(A.black, bg, MIN_GLYPH_CONTRAST, [A.ink]);
}

/** A mark (cursor bracket, target dot) on a square. */
export function markOn(A: Art, colour: Color, bg: Color): Color {
  return legibleOn(colour, bg, MIN_GLYPH_CONTRAST, [A.paper, A.ink]);
}

/** A blend, or the first colour where blends are not allowed. */
export function blend(A: Art, a: Color, b: Color, t: number): Color {
  return A.flat ? a : mix(a, b, t);
}
