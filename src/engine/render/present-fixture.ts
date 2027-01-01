/**
 * A complete, deterministic TerminalCaps record for presenter tests and benchmarks (a Tier A,
 * Ghostty-like terminal), with overrides. It lives apart from present-testkit.ts because the bench
 * runs outside vitest (`sudocade doctor --bench`) and must not load @xterm/headless, a dev dependency.
 */

import type { TerminalCaps } from '../contracts/caps.js';
import { FRAME_BUDGETS } from '../contracts/caps.js';

/** Shallow overrides for `testCaps`, with nested groups merged. */
export interface TestCapsOverrides extends Partial<Omit<TerminalCaps, 'underline' | 'env' | 'unicode'>> {
  readonly underline?: Partial<TerminalCaps['underline']>;
  readonly env?: Partial<TerminalCaps['env']>;
  readonly unicode?: Partial<TerminalCaps['unicode']>;
}

/** A complete Tier A capability record (Ghostty-like), with overrides. */
export function testCaps(overrides: TestCapsOverrides = {}): TerminalCaps {
  const { underline: ul, env, unicode, ...rest } = overrides;
  return {
    terminal: { name: 'ghostty', via: 'env' },
    colorDepth: 'truecolor',
    palette: { dark: true },
    keyboard: { kitty: true, flags: 15, releaseEvents: true, baseLayoutKeys: true, win32Input: false },
    mouse: { sgr: true, motion: true, pixels: false },
    focusEvents: true,
    bracketedPaste: true,
    syncOutput: 'yes',
    inBandResize: true,
    themeReports: true,
    visibilityReports: true,
    graphics: { kitty: true, kittyPlaceholders: true, sixel: false, iterm: false, localTransfer: true },
    hyperlinks: true,
    underline: { styles: true, colors: true, ...ul },
    notifications: ['osc99', 'bel'],
    progress: true,
    clipboard: true,
    unicode: {
      ambiguousWide: false,
      emojiWide: true,
      vs16Wide: true,
      zwjJoined: true,
      graphemeClustering: true,
      braille: true,
      sextants: true,
      octants: true,
      ...unicode,
    },
    glyphTier: 3,
    pixelModes: ['cell', 'half', 'quadrant', 'sextant', 'octant'],
    env: {
      isTty: true,
      isTmux: false,
      isZellij: false,
      isScreen: false,
      isSsh: false,
      isMosh: false,
      isConpty: false,
      vtInput: true,
      platform: 'darwin',
      isCi: false,
      mux: [],
      ...env,
    },
    budget: FRAME_BUDGETS.gpu,
    probe: { source: 'default', answered: true, durationMs: 0, timeoutMs: 250, dcsSafe: true, apcSafe: true },
    tier: 'A',
    ...rest,
  };
}
