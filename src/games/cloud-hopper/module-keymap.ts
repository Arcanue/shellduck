/**
 * Cloud Hopper's controls: the keymap the host shows as hint chips and lets players remap, and the
 * mapping from resolved actions to the game's input type.
 *
 * The game never looks at raw keys. The host's ActionTracker resolves every event against this
 * keymap (after user remaps) and hands `input()` the actions it fired, so a remapped key changes
 * nothing here.
 */

import type { ActionId, Chord, GlyphTier, InputCtx, InputEvent, KeyChord, Keymap } from '../../engine/contracts/index.js';
import { formatChord, parseChord } from '../../engine/contracts/index.js';
import { CLOUD_HOPPER_ID } from './meta.js';

/**
 * What a step can be told. Flapping also starts a run on the Get Ready screen and flies again from
 * the game-over card, so the whole game stays playable with one button.
 */
export type HopInput = 'flap' | 'pause' | 'restart';

/** Every input, for codecs and validation of untrusted replays. */
export const HOP_INPUTS: readonly HopInput[] = Object.freeze(['flap', 'pause', 'restart']);

export const ACTION_FLAP: ActionId = `${CLOUD_HOPPER_ID}.flap`;
export const ACTION_PAUSE: ActionId = `${CLOUD_HOPPER_ID}.pause`;
export const ACTION_RESTART: ActionId = `${CLOUD_HOPPER_ID}.restart`;
/**
 * The quit key. It carries the host's own quit id (game/host-keymap.ts `ACTION_QUIT`) on purpose:
 * a game cannot end its session itself, but the host resolves host action ids found in the game's
 * keymap (`gameHostActionFor`) before `input()` ever sees the key. `sudocade play` quits on it; the hub
 * opens its pause menu instead (session `quitKey: 'menu'`), so one stray key never ends a run.
 */
export const ACTION_QUIT: ActionId = 'game.quit';

/** Flap, chosen so every common "jump" key works: Space, ↑, W, K, Enter, and a left click or tap. */
const FLAP_CHORDS: readonly Chord[] = Object.freeze([
  parseChord('space'),
  parseChord('up'),
  parseChord('w'),
  parseChord('k'),
  parseChord('enter'),
  parseChord('kpenter'),
  // 'down', not 'click': a click is synthesized after the button comes back up, a full press later.
  Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const }),
]);

export const CLOUD_HOPPER_KEYMAP: Keymap = Object.freeze({
  context: `game:${CLOUD_HOPPER_ID}`,
  actions: Object.freeze([
    // repeat stays off: a held key must not machine-gun flaps at the OS repeat rate.
    Object.freeze({ id: ACTION_FLAP, label: 'Flap', description: 'Flap once. Starts a run and flies again after a crash.', group: 'primary' as const, priority: 10 }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume the run', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION_RESTART, label: 'Restart', description: 'Start a new run', group: 'context' as const, priority: 30 }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_FLAP, chords: FLAP_CHORDS }),
    Object.freeze({ action: ACTION_PAUSE, chords: Object.freeze([parseChord('p')]) }),
    Object.freeze({ action: ACTION_RESTART, chords: Object.freeze([parseChord('r')]) }),
    Object.freeze({ action: ACTION_QUIT, chords: Object.freeze([parseChord('q')]) }),
  ]),
});

/** Actions in the order they win when one event fires several (only possible after odd remaps). */
const ACTION_INPUTS: readonly (readonly [ActionId, HopInput])[] = Object.freeze([
  [ACTION_FLAP, 'flap'],
  [ACTION_PAUSE, 'pause'],
  [ACTION_RESTART, 'restart'],
]);

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function hopInput(_ev: InputEvent, ctx: Pick<InputCtx, 'actions'>): HopInput | null {
  for (const [action, input] of ACTION_INPUTS) if (ctx.actions.includes(action)) return input;
  return null;
}

/** True when `value` is a HopInput (replays and saves are untrusted). */
export function isHopInput(value: unknown): value is HopInput {
  return value === 'flap' || value === 'pause' || value === 'restart';
}

/**
 * Keycap legends for an action's default key chords (`['Space', '↑', 'W', …]`), so the in-game
 * cards name the same keys the hint bar does.
 */
export function keyLegends(action: ActionId, tier: GlyphTier): string[] {
  const binding = CLOUD_HOPPER_KEYMAP.bindings.find((b) => b.action === action);
  if (binding === undefined) return [];
  const keys = binding.chords.filter((c): c is KeyChord => c.kind === 'key' || c.kind === 'code' || c.kind === 'text');
  return keys.map((c) => formatChord(c, tier));
}
