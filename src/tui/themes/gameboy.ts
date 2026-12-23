/**
 * Game Boy: the DMG's four greens, light screen and dark ink. Accents, selection and borders use the
 * four shades; a few in-between greens fill in where the four cannot (secondary and muted text need
 * 4.5:1 on the screen, and panels need a shade of their own), so the palette is "DMG-like", not a
 * strict four-colour screen.
 */

import type { Color, Theme, ThemeTokens } from '../../engine/contracts/index.js';
import { Ansi, hex } from '../../engine/contracts/index.js';
import { ansi16Tokens } from './ansi16.js';

const c = (spec: string): Color => hex(spec);
/** The four DMG shades, darkest first. */
const INK = c('#0F380F');
const DARK = c('#306230');
const LIGHT = c('#8BAC0F');
const SCREEN = c('#9BBC0F');
/** Text shades between INK and DARK: 4.9:1 and 4.5:1 on SCREEN. */
const SECONDARY = c('#1C461C');
const MUTED = c('#224C22');

const TOKENS: ThemeTokens = Object.freeze<ThemeTokens>({
  surface: { base: SCREEN, raised: LIGHT, sunken: c('#A8C82A'), overlay: LIGHT, sidebar: c('#93B40F'), scrim: INK },
  // Secondary and muted text are darker than the DMG's own dark green so they read (≥ 4.5:1 on the screen).
  text: { primary: INK, secondary: SECONDARY, muted: MUTED, disabled: c('#5E7F1E'), onAccent: SCREEN, link: INK },
  accent: { primary: INK, secondary: DARK },
  brand: { duckYellow: INK, pondTeal: DARK, beak: DARK },
  status: { success: DARK, danger: INK, warning: DARK, info: DARK },
  session: { needsYou: INK, working: DARK, done: DARK, idle: MUTED, error: INK },
  focus: { ring: INK, selectionBg: INK, selectionFg: SCREEN, hoverBg: LIGHT },
  border: { subtle: c('#6E8F1E'), normal: DARK, strong: INK },
  chip: { keyBg: INK, keyFg: SCREEN, label: DARK },
  players: [INK, DARK, INK, DARK],
});

/** Game Boy (a light theme). */
export const GAMEBOY_THEME: Theme = Object.freeze<Theme>({
  id: 'gameboy',
  name: 'Game Boy',
  dark: false,
  tokens: TOKENS,
  tokens16: ansi16Tokens({ primary: Ansi.Green, secondary: Ansi.BrightGreen, players: [Ansi.Green, Ansi.BrightGreen, Ansi.Green, Ansi.BrightGreen] }),
});
