/**
 * The default "duck" theme (decision O10: duck yellow and pond teal on a deep night-pond base).
 *
 * Phase 0 needs one theme for `sudocade play` and the placeholder sidebar; Phase 1 moves the built-in
 * themes (duck, Claude ember, Codex, Game Boy, R36S dark, high contrast) into the theme registry
 * (contracts/registry.ts) and Settings › Display. Tokens are authored in truecolor; the presenter
 * quantizes them for 256- and 16-colour terminals.
 */

import type { Color, Theme, ThemeTokens } from '../contracts/index.js';
import { Ansi, DEFAULT_COLOR, DEFAULT_THEME_ID, ansi, hex } from '../contracts/index.js';

const c = (spec: string): Color => hex(spec);

/** Duck yellow: the brand colour, the accent and seat 1. */
const DUCK_YELLOW = c('#F6C744');
/** Pond teal: the second brand colour and seat 2. */
const POND_TEAL = c('#2BB3A6');

/** Tokens of the default theme. */
export const DUCK_THEME_TOKENS: ThemeTokens = Object.freeze<ThemeTokens>({
  surface: {
    base: c('#0E1A1F'),
    raised: c('#15262D'),
    sunken: c('#0A1317'),
    overlay: c('#1B3038'),
    sidebar: c('#112027'),
    scrim: c('#050A0C'),
  },
  text: {
    primary: c('#EEF3EF'),
    secondary: c('#B9C9C6'),
    muted: c('#7F9A97'),
    disabled: c('#4C625F'),
    onAccent: c('#14140A'),
    link: c('#6FD3C8'),
  },
  accent: { primary: DUCK_YELLOW, secondary: POND_TEAL },
  brand: { duckYellow: DUCK_YELLOW, pondTeal: POND_TEAL, beak: c('#F28C28') },
  status: { success: c('#5FD27A'), danger: c('#F0645A'), warning: c('#F2B33D'), info: c('#5AB8F0') },
  session: { needsYou: c('#F2994A'), working: c('#5AB8F0'), done: c('#5FD27A'), idle: c('#7F9A97'), error: c('#F0645A') },
  focus: { ring: DUCK_YELLOW, selectionBg: c('#24525A'), selectionFg: c('#FFFFFF'), hoverBg: c('#1D363E') },
  border: { subtle: c('#22393F'), normal: c('#33545B'), strong: c('#5C8A8F') },
  chip: { keyBg: c('#D9E4E1'), keyFg: c('#0E1A1F'), label: c('#9DB4B0') },
  players: [DUCK_YELLOW, POND_TEAL, c('#E0679A'), c('#8DD35F')],
});

// ─── The 16-colour variant (theme contract `tokens16`) ──────────────────────────────────────────
// ANSI slots only, so the user's own terminal palette decides the exact hues, the terminal's
// default background and foreground carry the base (its white would vanish on a light window), and selection reads like reverse video (light
// fill, dark text) rather than relying on hue. It lives here, with the theme, so `sudocade play` and
// the hub draw the same DUCK_THEME; src/tui/themes re-exports it and derives the other themes'
// 16-colour variants from this table (tui/themes/ansi16.ts).

const a = (slot: number): Color => ansi(slot);

const DUCK_THEME_TOKENS_16: ThemeTokens = Object.freeze<ThemeTokens>({
  surface: { base: DEFAULT_COLOR, raised: DEFAULT_COLOR, sunken: DEFAULT_COLOR, overlay: DEFAULT_COLOR, sidebar: DEFAULT_COLOR, scrim: a(Ansi.Black) },
  text: { primary: DEFAULT_COLOR, secondary: DEFAULT_COLOR, muted: a(Ansi.BrightBlack), disabled: a(Ansi.BrightBlack), onAccent: a(Ansi.Black), link: a(Ansi.BrightCyan) },
  accent: { primary: a(Ansi.BrightYellow), secondary: a(Ansi.Cyan) },
  brand: { duckYellow: a(Ansi.BrightYellow), pondTeal: a(Ansi.Cyan), beak: a(Ansi.Yellow) },
  status: { success: a(Ansi.Green), danger: a(Ansi.Red), warning: a(Ansi.Yellow), info: a(Ansi.BrightBlue) },
  session: { needsYou: a(Ansi.BrightYellow), working: a(Ansi.BrightBlue), done: a(Ansi.Green), idle: a(Ansi.BrightBlack), error: a(Ansi.BrightRed) },
  focus: { ring: a(Ansi.BrightYellow), selectionBg: a(Ansi.White), selectionFg: a(Ansi.Black), hoverBg: a(Ansi.BrightBlack) },
  border: { subtle: a(Ansi.BrightBlack), normal: a(Ansi.BrightBlack), strong: a(Ansi.White) },
  chip: { keyBg: a(Ansi.White), keyFg: a(Ansi.Black), label: DEFAULT_COLOR },
  players: [a(Ansi.BrightYellow), a(Ansi.Cyan), a(Ansi.Magenta), a(Ansi.Green)],
});

/** The default theme, with its 16-colour variant: the one DUCK_THEME (src/tui/themes re-exports it). */
export const DUCK_THEME: Theme = Object.freeze<Theme>({ id: DEFAULT_THEME_ID, name: 'Duck', dark: true, tokens: DUCK_THEME_TOKENS, tokens16: DUCK_THEME_TOKENS_16 });
