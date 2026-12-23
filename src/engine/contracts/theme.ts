/**
 * Themes: semantic colour tokens the hub chrome and widgets draw with (decision O10). Widgets never
 * use raw colours; they ask for `text.secondary` or `focus.ring`, so switching theme or colour depth
 * restyles everything at once. Games keep their own palettes (their art is part of the game) and get
 * the active tokens through `DrawCtx.theme` for HUDs, menus and player colours (`players`), so a
 * game's chrome matches the hub and the high-contrast theme reaches into games too.
 *
 * Themes are pluggable (decision O11): the built-ins below are registered at startup, and Pond Shop
 * unlocks or third-party plugins register more in the theme registry (registry.ts). A theme id in
 * settings that is no longer registered falls back to DEFAULT_THEME_ID.
 *
 * The token values live with the UI (Phase 1); this file fixes the shape and the built-in ids.
 */

import type { Color } from './color.js';

/** Built-in themes. 'duck' (duck-yellow on pond-teal) is the default. */
export const BUILTIN_THEME_IDS = Object.freeze(['duck', 'claude-ember', 'codex', 'gameboy', 'r36s-dark', 'high-contrast'] as const);

/** A built-in theme id. */
export type BuiltinThemeId = (typeof BUILTIN_THEME_IDS)[number];

/**
 * Any theme id: a built-in one or one a plugin registered. Plugin ids are kebab-case and namespaced
 * (`'acme.sunset'`) so they never collide with future built-ins.
 */
export type ThemeId = BuiltinThemeId | (string & {});

/** The theme used on first run and when a saved theme is no longer registered. */
export const DEFAULT_THEME_ID: BuiltinThemeId = 'duck';

/** True when a string (from settings or the CLI) names a built-in theme. */
export function isBuiltinThemeId(value: string): value is BuiltinThemeId {
  return (BUILTIN_THEME_IDS as readonly string[]).includes(value);
}

/** Every colour a widget may use. */
export interface ThemeTokens {
  /** Backgrounds, from the window base up to floating layers. */
  readonly surface: {
    /** Window background (DEFAULT_COLOR when "use terminal background" is on). */
    readonly base: Color;
    /** Cards and panels on the base. */
    readonly raised: Color;
    /** Wells and inputs set into a panel. */
    readonly sunken: Color;
    /** Overlays, dialogs, the pause menu. */
    readonly overlay: Color;
    /** The sessions sidebar (decision O4). */
    readonly sidebar: Color;
    /** Scrim drawn behind overlays. */
    readonly scrim: Color;
  };
  /** Text levels (report 03 §4.5: chips use the "soft" level for labels). */
  readonly text: {
    readonly primary: Color;
    readonly secondary: Color;
    readonly muted: Color;
    readonly disabled: Color;
    /** Text on an accent fill. */
    readonly onAccent: Color;
    /** Links (OSC 8 text). */
    readonly link: Color;
  };
  /** The theme's accent pair. */
  readonly accent: {
    readonly primary: Color;
    readonly secondary: Color;
  };
  /** The Shellduck brand colours, the same hue family in every theme. */
  readonly brand: {
    readonly duckYellow: Color;
    readonly pondTeal: Color;
    /** The duck's bill and feet. */
    readonly beak: Color;
  };
  /** Feedback states. */
  readonly status: {
    readonly success: Color;
    readonly danger: Color;
    readonly warning: Color;
    readonly info: Color;
  };
  /** Agent session states in the sidebar and Sessions screen (synthesis §4.1). */
  readonly session: {
    readonly needsYou: Color;
    readonly working: Color;
    readonly done: Color;
    readonly idle: Color;
    readonly error: Color;
  };
  /** Focus and selection. Selection must not rely on colour alone (Tier C uses reverse video). */
  readonly focus: {
    readonly ring: Color;
    readonly selectionBg: Color;
    readonly selectionFg: Color;
    readonly hoverBg: Color;
  };
  /** Borders and dividers. */
  readonly border: {
    readonly subtle: Color;
    readonly normal: Color;
    readonly strong: Color;
  };
  /** Hint-bar chips: `[Key]` in an inverse chip, label in the soft level. */
  readonly chip: {
    readonly keyBg: Color;
    readonly keyFg: Color;
    readonly label: Color;
  };
  /**
   * Seat colours P1…P4, used by the hub (lobby, scoreboards, the sidebar's match rows) and by games
   * for paddles, snakes and cursors, so "you are yellow" means the same everywhere. Distinguishable
   * without hue in high contrast (games pair them with shapes or letters).
   */
  readonly players: readonly [Color, Color, Color, Color];
}

/**
 * A theme. `tokens` are authored in truecolor; the presenter quantizes them for 256-colour terminals.
 * `tokens16`, when present, is a hand-picked variant for 16-colour terminals using ANSI colours (the
 * user's own palette), with selection carried by reverse video rather than hue.
 */
export interface Theme {
  /** Unique id; the theme registry rejects duplicates. */
  readonly id: ThemeId;
  /** Display name in Settings › Display. */
  readonly name: string;
  /** Designed for a dark background. */
  readonly dark: boolean;
  readonly tokens: ThemeTokens;
  readonly tokens16?: ThemeTokens;
}
