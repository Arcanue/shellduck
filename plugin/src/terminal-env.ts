/**
 * The terminal variables a SessionRecord keeps (sessions.ts TERMINAL_ENV_KEYS), read once per
 * session. `$.env.get` takes string literals only, so register.ts spells each name out in the order
 * of MOD_TERMINAL_ENV_NAMES; tests check both lists against TERMINAL_ENV_KEYS.
 */

import type { ModIo } from './api.js';
import { pickTerminalEnv, type TerminalEnv } from './contracts.js';

/** Reads the whitelisted terminal variables of the session's process. */
export async function readTerminalEnv(io: ModIo): Promise<TerminalEnv> {
  const values = await io.terminalVars().catch((): readonly (string | undefined)[] => []);
  const raw: Record<string, string | undefined> = {};
  MOD_TERMINAL_ENV_NAMES.forEach((name, i) => {
    raw[name] = values[i];
  });
  return pickTerminalEnv(raw);
}

/** The names read above, in the same order. */
export const MOD_TERMINAL_ENV_NAMES = Object.freeze([
  'TERM',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'LC_TERMINAL',
  '__CFBundleIdentifier',
  'GHOSTTY_SURFACE_ID',
  'ITERM_SESSION_ID',
  'TERM_SESSION_ID',
  'KITTY_WINDOW_ID',
  'KITTY_LISTEN_ON',
  'KITTY_PID',
  'WEZTERM_PANE',
  'WEZTERM_UNIX_SOCKET',
  'ALACRITTY_WINDOW_ID',
  'ALACRITTY_SOCKET',
  'KONSOLE_DBUS_SERVICE',
  'KONSOLE_DBUS_WINDOW',
  'KONSOLE_DBUS_SESSION',
  'GNOME_TERMINAL_SCREEN',
  'WINDOWID',
  'WT_SESSION',
  'WARP_FOCUS_URL',
  'TERMINAL_EMULATOR',
  'TMUX',
  'TMUX_PANE',
  'SSH_CONNECTION',
  'HYPRLAND_INSTANCE_SIGNATURE',
  'WAYLAND_DISPLAY',
  'DISPLAY',
] as const);
