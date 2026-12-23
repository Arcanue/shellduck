/**
 * The six built-in themes (decision O10) with their 16-colour variants, and helpers to pick the
 * token set for a terminal: `tokensFor(theme, depth)`, `withTerminalBackground(tokens)`.
 */

import type { ColorDepth, Theme, ThemeId, ThemeTokens } from '../../engine/contracts/index.js';
import { BUILTIN_THEME_IDS, DEFAULT_COLOR, DEFAULT_THEME_ID } from '../../engine/contracts/index.js';
import { CLAUDE_EMBER_THEME } from './claude-ember.js';
import { CODEX_THEME } from './codex.js';
import { DUCK_THEME } from './duck.js';
import { GAMEBOY_THEME } from './gameboy.js';
import { HIGH_CONTRAST_THEME } from './high-contrast.js';
import { R36S_DARK_THEME } from './r36s-dark.js';

export { ansi16Tokens, type Ansi16Accents } from './ansi16.js';
export { GLYPH_CONTRAST, TEXT_CONTRAST, contrastRatio, progressTrack, readableOn, themedAccent } from './contrast.js';
export { CLAUDE_EMBER_THEME, CODEX_THEME, DUCK_THEME, GAMEBOY_THEME, HIGH_CONTRAST_THEME, R36S_DARK_THEME };

/** Every built-in theme, in BUILTIN_THEME_IDS order. */
export const BUILTIN_THEMES: readonly Theme[] = Object.freeze([DUCK_THEME, CLAUDE_EMBER_THEME, CODEX_THEME, GAMEBOY_THEME, R36S_DARK_THEME, HIGH_CONTRAST_THEME]);

/** The default theme's truecolor tokens (tests, previews). */
export const DUCK: ThemeTokens = DUCK_THEME.tokens;

/** A built-in theme by id, or the default theme for an unknown id. */
export function builtinTheme(id: ThemeId): Theme {
  return BUILTIN_THEMES.find((t) => t.id === id) ?? BUILTIN_THEMES.find((t) => t.id === DEFAULT_THEME_ID)!;
}

/** The token set to draw with at a colour depth: `tokens16` for 16 colours and mono when present. */
export function tokensFor(theme: Theme, depth: ColorDepth): ThemeTokens {
  return (depth === '16' || depth === 'mono') && theme.tokens16 !== undefined ? theme.tokens16 : theme.tokens;
}

/** The tokens with the terminal's own background as the base ("use terminal background"). */
export function withTerminalBackground(tokens: ThemeTokens): ThemeTokens {
  return Object.freeze<ThemeTokens>({ ...tokens, surface: { ...tokens.surface, base: DEFAULT_COLOR } });
}

/** Ids of the built-ins (same order as BUILTIN_THEMES). */
export const THEME_IDS: readonly string[] = BUILTIN_THEME_IDS;
