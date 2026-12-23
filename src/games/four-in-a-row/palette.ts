/**
 * Four in a Row's colours. The board and the discs are the game's own art (themes do not restyle
 * them): a moss-green lattice with pond-dark holes, cream discs for the first seat and plum discs
 * for the second, a mint glow on a winning line. Deliberately not the classic blue frame with yellow
 * and red counters (risk R9). Everything that is read as text (status, tally, panel, column numbers)
 * comes from theme tokens or is checked against the cell it sits on: 4.5:1 for words, on every
 * built-in theme.
 */

import type { Color, ColorDepth, ThemeTokens } from '../../engine/contracts/index.js';
import { Ansi, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, ansi, hex, legibleOn, mix } from '../../engine/contracts/index.js';

/** The board's art colours for one colour depth. */
export interface Art {
  readonly face: Color;
  readonly faceHi: Color;
  readonly faceLo: Color;
  readonly rim: Color;
  readonly stand: Color;
  readonly hole: Color;
  readonly holeLip: Color;
  readonly cream: Color;
  readonly plum: Color;
  readonly mint: Color;
  readonly white: Color;
  readonly black: Color;
  /** Disc base colours by seat. */
  readonly disc: readonly [Color, Color];
  /**
   * Flat shading: no gradients or blended bevels, only the colours above. Below truecolor every
   * blended shade would be snapped to some neighbouring palette entry (greys, teals), so the board
   * is drawn from colours that sit exactly on the xterm 256-colour cube instead.
   */
  readonly flat: boolean;
}

function art(a: Omit<Art, 'disc'>): Art {
  return Object.freeze({ ...a, disc: Object.freeze([a.cream, a.plum] as const) });
}

/** Truecolor art. */
export const ART: Art = art({
  face: hex('#3F6E50'),
  faceHi: hex('#62957A'),
  faceLo: hex('#2A4C38'),
  rim: hex('#22402F'),
  stand: hex('#1B3326'),
  hole: hex('#0F1F1A'),
  holeLip: hex('#08130F'),
  cream: hex('#F1E6C6'),
  plum: hex('#9E4E9A'),
  mint: hex('#9DF0C6'),
  white: hex('#FFFFFF'),
  black: hex('#000000'),
  flat: false,
});

/** 256-colour art: every colour on the xterm cube or grey ramp. */
export const ART_256: Art = art({
  face: hex('#5F875F'),
  faceHi: hex('#87AF87'),
  faceLo: hex('#5F875F'),
  rim: hex('#3A3A3A'),
  stand: hex('#303030'),
  hole: hex('#1C1C1C'),
  holeLip: hex('#1C1C1C'),
  cream: hex('#FFFFD7'),
  plum: hex('#AF5FAF'),
  mint: hex('#87FFD7'),
  white: hex('#FFFFFF'),
  black: hex('#000000'),
  flat: true,
});

/** 16-colour art: the terminal's own ANSI colours (passed through as they are, never fitted). */
export const ART_16: Art = art({
  face: ansi(Ansi.Green),
  faceHi: ansi(Ansi.BrightGreen),
  faceLo: ansi(Ansi.Green),
  rim: ansi(Ansi.Black),
  stand: ansi(Ansi.Black),
  hole: ansi(Ansi.Black),
  holeLip: ansi(Ansi.Black),
  cream: ansi(Ansi.BrightWhite),
  plum: ansi(Ansi.Magenta),
  mint: ansi(Ansi.BrightCyan),
  white: ansi(Ansi.BrightWhite),
  black: ansi(Ansi.Black),
  flat: true,
});

/** Disc base colours by seat (truecolor). */
export const DISC: readonly [Color, Color] = ART.disc;
/** Seat colour names, for words ("Your move (cream)"). */
export const DISC_NAME: readonly [string, string] = Object.freeze(['cream', 'plum']);

/** The art for a colour depth. */
export function artFor(depth: ColorDepth): Art {
  return depth === 'truecolor' || depth === 'mono' ? ART : depth === '256' ? ART_256 : ART_16;
}

/** Everything one frame draws with. */
export interface FiarPalette {
  readonly art: Art;
  readonly base: Color;
  readonly text: Color;
  readonly muted: Color;
  readonly accent: Color;
  /** Seat colours as words on `base`. */
  readonly seatText: readonly [Color, Color];
  /** Disc letters (text mode) on a hole. */
  readonly discOnHole: readonly [Color, Color];
  /** Column numbers on the stand, and the aimed one. */
  readonly standText: Color;
  readonly standAim: Color;
  /** Empty-hole dots (text mode). */
  readonly holeDot: Color;
  /** Rim glyphs (text mode) on the face. */
  readonly rimGlyph: Color;
}

/** The palette for `theme`. */
export function paletteFor(theme: ThemeTokens, depth: ColorDepth = 'truecolor'): FiarPalette {
  const A = artFor(depth);
  const base = theme.surface.base;
  const words = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_TEXT_CONTRAST, [theme.text.secondary, theme.text.primary, A.white, A.black]);
  return {
    art: A,
    base,
    text: theme.text.primary,
    muted: words(theme.text.muted, base),
    accent: words(theme.accent.primary, base),
    seatText: [words(A.cream, base), words(A.plum, base)],
    discOnHole: [legibleOn(A.cream, A.hole, MIN_TEXT_CONTRAST, [A.white]), legibleOn(A.plum, A.hole, MIN_TEXT_CONTRAST, [mix(A.plum, A.white, 0.45), A.white])],
    standText: legibleOn(mix(A.faceHi, A.white, 0.35), A.stand, MIN_TEXT_CONTRAST, [A.white]),
    standAim: legibleOn(A.mint, A.stand, MIN_TEXT_CONTRAST, [A.white]),
    holeDot: legibleOn(A.faceHi, A.hole, MIN_GLYPH_CONTRAST, [A.white]),
    rimGlyph: legibleOn(A.faceHi, A.rim, MIN_GLYPH_CONTRAST, [A.white]),
  };
}
