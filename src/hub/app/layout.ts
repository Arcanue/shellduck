/**
 * The play screen's split between the game, the sessions sidebar and the hint row (decision O4).
 * Pure functions, so every size can be tested without rendering. The hub's own screens share the
 * sizes in ui/sizes.ts.
 */

import type { Size } from '../../engine/contracts/index.js';
import { rect } from '../../engine/contracts/index.js';
import { playLayout, type PlayLayout } from '../../engine/index.js';
import { engineSidebarSetting, type SidebarPreference } from '../contracts/index.js';

/** The smallest game viewport when a game's own minimum is unknown. */
export const DEFAULT_MIN_GAME: Size = Object.freeze({ width: 40, height: 16 });

/**
 * The play screen split (O4): the engine's `playLayout` for the strip and the panel (one authority
 * with the game host), and the whole width for 'hidden'. The hint row sits under the game when the
 * game keeps its minimum height without it.
 */
export function playViewLayout(size: Size, pref: SidebarPreference, minGame: Size = DEFAULT_MIN_GAME): PlayLayout {
  const setting = engineSidebarSetting(pref);
  if (setting !== undefined) return playLayout(size, setting, minGame, { hints: true });
  const width = Math.max(0, Math.floor(size.width));
  const height = Math.max(0, Math.floor(size.height));
  const hintRow = height - 1 >= minGame.height ? 1 : 0;
  return {
    size: { width, height },
    viewport: rect(0, 0, width, height - hintRow),
    sidebar: undefined,
    sidebarMode: 'hidden',
    hints: hintRow > 0 ? rect(0, height - 1, width, 1) : undefined,
  };
}
