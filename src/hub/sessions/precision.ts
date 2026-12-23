/**
 * What a session's terminal promises before any jump (SessionView.precision): a cached target's own
 * precision, else an estimate from the whitelisted terminal variables (research 07 §2.2, §3.1). The
 * Sessions screen shows it as ◉ ◎ ○ △ next to a row that was never jumped to; the first real jump
 * replaces it with what the chain actually reached.
 */

import { isSafeTtyPath, terminalEnvArg, type SessionRecord } from '../contracts/sessions.js';
import type { Precision } from '../contracts/windows.js';
import { GHOSTTY_MAC_MIN_VERSION } from '../windows/adapters/ghostty-mac.js';
import { versionAtLeast } from '../windows/applescript.js';
import { identifyTerminal } from '../windows/identify.js';

/** Target kind of a Claude background session (no terminal: jumps give directions). */
export const CLAUDE_BACKGROUND_TARGET = 'claude-background';

/** A Ghostty that says it is too old to find a tab by its tty (its AppleScript adapter's minimum). */
export function olderGhostty(version: string | undefined): boolean {
  return version !== undefined && /^\d+\.\d+/.test(version) && !versionAtLeast(version, GHOSTTY_MAC_MIN_VERSION);
}

/** The precision a jump to `record` can be expected to reach on `platform`, or undefined. */
export function expectedPrecision(record: SessionRecord, platform: string): Precision | undefined {
  if (record.target !== undefined) return record.target.precision;
  const env = record.env;
  // A session that runs over SSH has no local window to raise.
  if (env.SSH_CONNECTION !== undefined) return 'none';
  if (terminalEnvArg(env, 'TMUX_PANE') !== undefined) return 'exact';
  if (terminalEnvArg(env, 'KITTY_WINDOW_ID') !== undefined && env.KITTY_LISTEN_ON !== undefined) return 'exact';
  // WezTerm's CLI selects the pane but cannot raise a window; on macOS only the app can be raised, so
  // with several windows open the right one may stay behind another.
  if (terminalEnvArg(env, 'WEZTERM_PANE') !== undefined) return platform === 'darwin' ? 'app' : 'exact';
  const tty = record.tty !== undefined && isSafeTtyPath(record.tty);
  if (platform === 'darwin') {
    switch (identifyTerminal(env)) {
      case 'iterm2':
        return tty || env.ITERM_SESSION_ID !== undefined ? 'exact' : 'app';
      case 'ghostty':
        return tty && !olderGhostty(env.TERM_PROGRAM_VERSION) ? 'exact' : 'app';
      case 'terminal-app':
        return tty ? 'tab' : 'app';
      case 'warp':
        return terminalEnvArg(env, 'WARP_FOCUS_URL') !== undefined ? 'exact' : 'app';
      case undefined:
        return env.TERM_PROGRAM !== undefined || env.__CFBundleIdentifier !== undefined ? 'app' : undefined;
      default:
        return 'app';
    }
  }
  if (platform === 'win32') {
    // By the agent's pid (win-window.ts), the way macOS goes by its tty; by title without one.
    if (identifyTerminal(env) === 'wt') return record.agentPid !== undefined ? 'tab' : 'window';
    return record.agentPid !== undefined ? 'app' : undefined;
  }
  if (terminalEnvArg(env, 'GHOSTTY_SURFACE_ID') !== undefined) return 'exact';
  if (terminalEnvArg(env, 'KONSOLE_DBUS_SESSION') !== undefined) return 'tab';
  if (env.HYPRLAND_INSTANCE_SIGNATURE !== undefined || env.WAYLAND_DISPLAY !== undefined || env.DISPLAY !== undefined) return 'window';
  return undefined;
}
