/**
 * The built-in window adapters, registered exactly the way a plugin registers its own (O11). Every
 * platform's adapters are registered; the chain filters by `platforms`, so Settings can still list
 * what exists elsewhere.
 */

import type { Registry } from '../../engine/contracts/index.js';
import type { WindowAdapter } from '../contracts/index.js';
import { createDirectionsAdapter } from './adapters/directions.js';
import { createGhosttyGtkAdapter } from './adapters/ghostty-gtk.js';
import { createGhosttyMacAdapter } from './adapters/ghostty-mac.js';
import { createHyprlandAdapter } from './adapters/hyprland.js';
import { createITerm2Adapter } from './adapters/iterm2.js';
import { createKittyAdapter } from './adapters/kitty.js';
import { createMacAppAdapter } from './adapters/mac-app.js';
import {
  createAlacrittyAdapter,
  createEnvTerminalAdapter,
  createFootAdapter,
  createGnomeTerminalAdapter,
  createKonsoleAdapter,
  createPtyxisAdapter,
  createRioAdapter,
  createXdgTerminalExecAdapter,
  createXTerminalEmulatorAdapter,
  createXtermAdapter,
} from './adapters/openers.js';
import { createLinuxOpenerAdapters } from './adapters/linux-openers.js';
import { createGnomeShellAdapter, createKdeAdapter, createX11Adapter } from './adapters/desktops.js';
import { createSessionRaiseAdapter, type SessionRaiseOptions } from './adapters/session.js';
import { createNiriAdapter, createSwayAdapter } from './adapters/sway-niri.js';
import { createTerminalAppAdapter } from './adapters/terminal-app.js';
import { createTmuxAdapter } from './adapters/tmux.js';
import { createWarpAdapter } from './adapters/warp.js';
import { createWeztermAdapter } from './adapters/wezterm.js';
import { createAppActivateAdapter, createConhostAdapter, createWindowsTerminalAdapter, createWinWindowAdapter } from './adapters/windows.js';
import type { DuckyWindowAdapter } from './types.js';

/** Options for the built-ins. */
export interface BuiltinAdapterOptions {
  /** Enables the session layer (Claude raise requests): where and how to write them. */
  readonly raise?: SessionRaiseOptions;
  /** Windows: where the hub wrote down the screen's size (`rememberScreen`). */
  readonly screenFile?: string;
}

/** Every built-in adapter (all platforms), in a stable order. */
export function builtinWindowAdapters(platform: string, options: BuiltinAdapterOptions = {}): DuckyWindowAdapter[] {
  return [
    createTmuxAdapter(),
    createGhosttyMacAdapter(),
    createITerm2Adapter(),
    createTerminalAppAdapter(),
    createGhosttyGtkAdapter(),
    createKittyAdapter(),
    createWeztermAdapter(),
    createKonsoleAdapter(),
    createWarpAdapter(),
    createAlacrittyAdapter(),
    createRioAdapter(),
    createFootAdapter(),
    createGnomeTerminalAdapter(),
    createPtyxisAdapter(),
    ...createLinuxOpenerAdapters(),
    createXtermAdapter(),
    createXdgTerminalExecAdapter(),
    createEnvTerminalAdapter(),
    createXTerminalEmulatorAdapter(),
    createWindowsTerminalAdapter(options.screenFile),
    createHyprlandAdapter(),
    createSwayAdapter(),
    createNiriAdapter(),
    createKdeAdapter(),
    createGnomeShellAdapter(),
    createX11Adapter(),
    createMacAppAdapter(),
    createWinWindowAdapter(),
    createAppActivateAdapter(),
    createConhostAdapter(),
    ...(options.raise !== undefined ? [createSessionRaiseAdapter(options.raise)] : []),
    createDirectionsAdapter(platform),
  ];
}

/**
 * Registers the built-ins into `registry`, leaving ids that are already registered alone (a plugin
 * that replaced one keeps it). Returns a function that removes exactly what this call added.
 */
export function registerBuiltinWindowAdapters(registry: Registry<WindowAdapter>, platform: string, options: BuiltinAdapterOptions = {}): () => void {
  const undo: (() => void)[] = [];
  for (const adapter of builtinWindowAdapters(platform, options)) {
    if (!registry.has(adapter.id)) undo.push(registry.register(adapter));
  }
  return () => {
    for (const u of undo.reverse()) u();
  };
}
