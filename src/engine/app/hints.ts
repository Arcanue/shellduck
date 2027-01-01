/**
 * The hint bar under the game during `sudocade play` (report 03 §4.5): one row of `[key] label` chips
 * built from the keymaps in force: the game's two first keys, then pause, quit and the sidebar. A
 * game shows the rest of its keys itself, at its start and on its own buttons.
 *
 * The chips come from the keymaps (game first, then the host's pause and quit, then the app's F2),
 * through `hintsFor`, so a remapped key shows its new legend and actions marked `hint: false` stay
 * out. When two keymaps offer the same label (the game's own Pause on P and the host's on Esc), the
 * game's wins: one chip per thing the player can do. `fitHints` drops the least important chips
 * first when the row is narrow. A game's setup card, menu or result has other keys than play: the
 * game names them (`GameModule.screenKeys`) and they take the play keys' place.
 *
 * Drawing rules match the sidebar: every cell of the row is painted every frame (the presenter's
 * diff makes an unchanged row cost nothing), and only G0/G1 glyphs are used.
 */

import type { GlyphTier, HintChip, Keymap, ScreenKey, Surface, ThemeTokens } from '../contracts/index.js';
import { Attr, hintsFor } from '../contracts/index.js';
import { chipWidth, fitHints } from '../input/index.js';

/** Cells between two chips. */
export const HINT_GAP = 2;

/** What every game has: these stay whatever else is on offer. */
const ALWAYS: ReadonlySet<string> = new Set(['Pause', 'Quit', 'Sessions']);
/** Keys of the game itself in the bar. */
const GAME_CHIPS = 2;

/**
 * The chips for a keymap chain (innermost first), one per label: the game's most important keys and
 * what every game has. `screen`: the game has a screen of its own open (`GameModule.screenKeys`);
 * its keys then stand first, in place of the play keys.
 */
export function playHints(keymaps: readonly Keymap[], tier: GlyphTier, screen?: readonly ScreenKey[]): HintChip[] {
  const labels = new Set<string>();
  const chips = hintsFor(keymaps, { tier }).filter((chip) => {
    if (labels.has(chip.label)) return false;
    labels.add(chip.label);
    return true;
  });
  if (screen !== undefined) {
    const keys = screen.flatMap(({ action, label }) => {
      const map = keymaps.find((m) => m.actions.some((a) => a.id === action));
      const spec = map?.actions.find((a) => a.id === action);
      return map === undefined || spec === undefined ? [] : hintsFor([{ ...map, actions: [{ ...spec, label, group: 'primary', hint: true }] }], { tier });
    });
    return [...keys, ...chips.filter((c) => ALWAYS.has(c.label))];
  }
  const first = new Set(chips.filter((c) => !ALWAYS.has(c.label)).sort((a, b) => a.priority - b.priority).slice(0, GAME_CHIPS));
  return chips.filter((c) => first.has(c) || ALWAYS.has(c.label));
}

/** Draws `chips` (as many as fit) into `view`, a one-row strip, left-aligned after one blank cell. */
export function drawHintBar(view: Surface, chips: readonly HintChip[], theme: ThemeTokens): void {
  if (view.width <= 0 || view.height <= 0) return;
  const bg = theme.surface.base;
  view.fill({ x: 0, y: 0, width: view.width, height: view.height }, { fg: theme.chip.label, bg });
  let x = 1;
  for (const chip of fitHints(chips, view.width - 1, HINT_GAP)) {
    const used = view.text(x, 0, ` ${chip.chip} `, { fg: theme.chip.keyFg, bg: theme.chip.keyBg, attrs: Attr.Bold });
    view.text(x + used + 1, 0, chip.label, { fg: theme.chip.label, bg });
    x += chipWidth(chip) + HINT_GAP;
  }
}
