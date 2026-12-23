/**
 * 16-colour variants of the themes: ANSI slots only, so the user's own terminal palette decides the
 * exact hues, the terminal's default background and foreground carry the base, and selection reads
 * like reverse video (light fill, dark text) rather than relying on hue (theme contract `tokens16`).
 *
 * The table itself is the default theme's (`DUCK_THEME.tokens16`, engine/app/theme.ts): a variant is
 * that table with its own accents and seat colours, and for a light theme the slots that flip.
 */

import type { Color, ThemeTokens } from '../../engine/contracts/index.js';
import { Ansi, ansi } from '../../engine/contracts/index.js';
import { DUCK_THEME } from './duck.js';

/** The accents a 16-colour variant keeps from its theme. */
export interface Ansi16Accents {
  readonly primary: number;
  readonly secondary: number;
  /** Seat colours P1…P4 (ANSI slots). */
  readonly players?: readonly [number, number, number, number];
  /** Light theme (dark text on the terminal's default light background). */
  readonly light?: boolean;
}

const a = (slot: number): Color => ansi(slot);

/** Builds a 16-colour token set around two accent slots. */
export function ansi16Tokens(accents: Ansi16Accents): ThemeTokens {
  const base = DUCK_THEME.tokens16;
  if (base === undefined) throw new Error('The default theme has no 16-colour variant');
  const light = accents.light === true;
  const players = accents.players;
  return Object.freeze<ThemeTokens>({
    ...base,
    text: light ? { ...base.text, secondary: a(Ansi.Black), onAccent: a(Ansi.BrightWhite), link: a(Ansi.Blue) } : base.text,
    accent: { primary: a(accents.primary), secondary: a(accents.secondary) },
    focus: light ? { ring: a(accents.primary), selectionBg: a(Ansi.Black), selectionFg: a(Ansi.BrightWhite), hoverBg: a(Ansi.White) } : { ...base.focus, ring: a(accents.primary) },
    border: light ? { ...base.border, strong: a(Ansi.Black) } : base.border,
    chip: light ? { keyBg: a(Ansi.Black), keyFg: a(Ansi.BrightWhite), label: a(Ansi.Black) } : base.chip,
    players: players !== undefined ? [a(players[0]), a(players[1]), a(players[2]), a(players[3])] : base.players,
  });
}
