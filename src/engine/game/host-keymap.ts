/**
 * The keys the game host itself answers to, before the game sees anything: open the pause menu and
 * quit. They are resolved by the host, not by the game's ActionTracker, so they keep working while
 * the game is paused or too small, and a key pressed to open the menu never reaches the game's held
 * state (one tracker per receiver, keymap.ts).
 *
 * Games must not bind these chords; `hintsFor` can show them after the game's own chips. A game may
 * bind the host's action ids to keys of its own (`q` for 'game.quit'): `gameHostActionFor` resolves
 * those, and the host acts on them before the game sees the event.
 */

import type { ActionId, InputEvent, Keymap } from '../contracts/index.js';
import { chordMatchesKey, chordMatchesMouse, parseChord } from '../contracts/index.js';

/** Opens the pause menu (and closes it again while it is open). */
export const ACTION_PAUSE: ActionId = 'game.pause';
/** Ends the session at once (Ctrl+C always arrives as a key, never as SIGINT: input.ts). */
export const ACTION_QUIT: ActionId = 'game.quit';
/** Opens the quick chat, in a match where the player's duck is on screen (session.ts). */
export const ACTION_CHAT: ActionId = 'game.chat';

/** Context id of the host keymap. */
export const GAME_HOST_CONTEXT = 'game-host';

/** The host's default keymap. Remaps replace bindings by action id, as everywhere. */
export const GAME_HOST_KEYMAP: Keymap = Object.freeze({
  context: GAME_HOST_CONTEXT,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause the game and open the menu', group: 'context' as const, priority: 900 }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'Quit the game at once', group: 'context' as const, priority: 950, hint: false }),
    Object.freeze({ id: ACTION_CHAT, label: 'Chat', description: 'Say something to who you play against', group: 'context' as const, priority: 940, hint: false }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_PAUSE, chords: Object.freeze([parseChord('esc'), parseChord('f1')]) }),
    Object.freeze({ action: ACTION_QUIT, chords: Object.freeze([parseChord('ctrl+c')]) }),
    Object.freeze({ action: ACTION_CHAT, chords: Object.freeze([parseChord('/')]) }),
  ]),
});

/** Action ids the host answers to wherever they are bound (its own keymap or the game's). */
export const HOST_ACTIONS: ReadonlySet<ActionId> = new Set([ACTION_PAUSE, ACTION_QUIT]);

/**
 * The action an event triggers under `keymap`, if any (presses only; repeats never toggle). With
 * `only`, bindings of other actions are skipped.
 */
export function hostActionFor(keymap: Keymap, event: InputEvent, only?: ReadonlySet<ActionId>): ActionId | undefined {
  if (event.type !== 'key' && event.type !== 'mouse') return undefined;
  for (const binding of keymap.bindings) {
    if (only !== undefined && !only.has(binding.action)) continue;
    for (const chord of binding.chords) {
      const hit = event.type === 'key' ? chordMatchesKey(chord, event) : chordMatchesMouse(chord, event);
      if (hit) return binding.action;
    }
  }
  return undefined;
}

/**
 * A host action (pause menu, quit) that a **game's** keymap binds: Cloud Hopper puts 'game.quit' on
 * `q`, so the key shows in its hint chips and remaps like any game key, while the host acts on it.
 * Looks through the receiver's chain (user remaps applied), innermost first, so it keeps working while
 * the game is paused or too small, exactly like the host's own keys.
 */
export function gameHostActionFor(chain: readonly Keymap[], event: InputEvent): ActionId | undefined {
  for (const keymap of chain) {
    const action = hostActionFor(keymap, event, HOST_ACTIONS);
    if (action !== undefined) return action;
  }
  return undefined;
}
