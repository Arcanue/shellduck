/**
 * Where the game and the sessions sidebar go in the window (decision O4).
 *
 * Games never own the whole window: they draw into a viewport rect, and the sessions sidebar takes
 * the right edge when it is open. Phase 0 has no sessions yet, so the sidebar is a placeholder, but
 * the layout is real: toggling it (F2) and resizing the window move the viewport, so the game host's
 * viewport path (`GameSession.setViewport`, the "make it bigger" card) is exercised end to end.
 *
 * Rules, in order (O4: the sidebar stays visible during play, and only shrinks or hides for space):
 * - Collapsed (the default): a thin icon strip (SIDEBAR_STRIP_COLS) on the right edge, so sessions
 *   that need you still show while you play.
 * - Expanded: a panel of about a quarter of the width (SIDEBAR_PANEL_MIN..MAX columns) when the game
 *   keeps at least its minimum width beside it; otherwise the strip.
 * - Either way, when even the strip would squeeze the game below its minimum width, the sidebar
 *   hides: the sidebar never forces the "make it bigger" card.
 * - The bottom row under the game is the hint bar (app/hints.ts) when the game keeps its minimum
 *   height without it; the sidebar keeps the full height beside both.
 */

import type { Rect, Size } from '../contracts/index.js';
import { rect } from '../contracts/index.js';

/** What the player asked for (F2 toggles it): the icon strip or the full panel. */
export type SidebarSetting = 'collapsed' | 'expanded';

/** What the layout could give: nothing, a thin icon strip, or the full panel. */
export type SidebarMode = 'hidden' | 'strip' | 'panel';

/** The window split for one size. */
export interface PlayLayout {
  readonly size: Size;
  /** Where the game draws, in root cells. */
  readonly viewport: Rect;
  /** Where the sidebar draws, when it shows. */
  readonly sidebar: Rect | undefined;
  readonly sidebarMode: SidebarMode;
  /** The hint bar's row under the game, when the window has a row to spare. */
  readonly hints: Rect | undefined;
}

/** Width of the icon strip (the collapsed sidebar, and the expanded one when space is short). */
export const SIDEBAR_STRIP_COLS = 3;
/** Narrowest full panel: room for "Sessions", a status dot and a short name. */
export const SIDEBAR_PANEL_MIN = 20;
/** Widest full panel: session names are short, and the game should keep the space. */
export const SIDEBAR_PANEL_MAX = 32;
/** Share of the window width the panel aims for. */
export const SIDEBAR_PANEL_SHARE = 0.24;

/** Panel width for a window `width` columns wide (before checking the game still fits). */
export function sidebarPanelCols(width: number): number {
  return Math.min(SIDEBAR_PANEL_MAX, Math.max(SIDEBAR_PANEL_MIN, Math.round(width * SIDEBAR_PANEL_SHARE)));
}

/**
 * Splits a window of `size` between the game and the sidebar. `minGame` is the game's minimum
 * viewport (`meta.minCols × meta.minRows`); the sidebar only takes columns the game can spare.
 */
export function playLayout(size: Size, setting: SidebarSetting, minGame: Size, options: { readonly hints?: boolean } = {}): PlayLayout {
  const width = Math.max(0, Math.floor(size.width));
  const height = Math.max(0, Math.floor(size.height));
  const hintRow = options.hints !== false && height - 1 >= minGame.height ? 1 : 0;
  const gameHeight = height - hintRow;
  const split = (cols: number, mode: SidebarMode): PlayLayout => ({
    size: { width, height },
    viewport: rect(0, 0, width - cols, gameHeight),
    sidebar: cols > 0 ? rect(width - cols, 0, cols, height) : undefined,
    sidebarMode: mode,
    hints: hintRow > 0 && width - cols > 0 ? rect(0, gameHeight, width - cols, 1) : undefined,
  });
  const whole = (): PlayLayout => split(0, 'hidden');
  const panel = sidebarPanelCols(width);
  if (setting === 'expanded' && width - panel >= minGame.width) return split(panel, 'panel');
  if (width - SIDEBAR_STRIP_COLS >= minGame.width) return split(SIDEBAR_STRIP_COLS, 'strip');
  return whole();
}
