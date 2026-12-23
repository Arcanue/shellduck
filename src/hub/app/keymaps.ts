/**
 * The shell's keymaps. They sit on top of the engine contexts (`hub` → `nav` → `global`, plus
 * `picker`) and the hub-global keymap (F2, Ctrl+K): each screen's focused widget carries its own
 * context, so the hint bar and the `?` help show exactly what works there (synthesis §4.2).
 *
 * No Alt bindings anywhere (macOS sends Option as text). Ctrl+C stays `app.quit` (engine `global`):
 * under kitty flag 8 it arrives as `CSI 99;5u` and the decoder still makes it key 'c' + Ctrl.
 */

import type { Keymap } from '../../engine/contracts/index.js';
import { DEFAULT_KEYMAPS, defineKeymap } from '../../engine/input/index.js';
import { HUB_ACTIONS, HUB_GLOBAL_KEYMAP } from '../contracts/index.js';

/** Shell actions (besides the engine's `hub.*`, `nav.*`, `picker.*` and `app.*`). */
export const SHELL_ACTIONS = Object.freeze({
  sessionJump: 'sessions.jump',
  sessionHide: 'sessions.hide',
  sessionHidden: 'sessions.hidden',
  playResume: 'play.resume',
  playPause: 'play.pause',
  mute: 'hub.mute',
} as const);

const UP_DOWN = { ascii: 'Up/Dn', unicode: '↑↓' } as const;
const LEFT_RIGHT = { ascii: 'Lt/Rt', unicode: '←→' } as const;

/** Move chips for lists: one '↑↓ Move' chip instead of two hidden ones (same action ids as `nav`). */
const MOVE_ACTIONS = [
  { id: 'nav.down', label: 'Move', description: 'Choose', group: 'nav' as const, priority: 5, repeat: true, chip: UP_DOWN, keys: ['down', 'j'] },
  { id: 'nav.up', label: 'Move', description: 'Move up', group: 'nav' as const, priority: 6, repeat: true, hint: false, keys: ['up', 'k'] },
];

/** `/`: the search, from every hub screen. A keymap's own keys replace the outer ones of the same action, so Ctrl+K is named here too. */
const SEARCH = { id: HUB_ACTIONS.palette, label: 'Search', description: 'Find a game, a screen or a session', group: 'context' as const, priority: 30, hint: false, chip: '/', keys: ['/', 'ctrl+k'] };

/** The shell root (every hub screen): the session keys with short legends. */
export const SHELL_KEYMAP: Keymap = defineKeymap({
  context: 'shell',
  parent: 'hub',
  actions: [
    { id: 'hub.urgent', label: 'Jump', description: 'Jump to who needs you most', group: 'context', priority: 25, hint: false, chip: 'J', keys: ['J'] },
    { id: 'hub.resume', label: 'Resume game', description: 'Back to the paused game', group: 'context', priority: 21, hint: false, chip: 'G', keys: ['G'] },
    SEARCH,
    { id: 'hub.quit', label: 'Quit', description: 'Quit Ducky Games', group: 'back', priority: 90, hint: false, chip: 'q', keys: ['q'] },
  ],
});

/** The shell root while a game is paused behind the hub: `G` is offered in the hint bar. */
export const SHELL_KEYMAP_PAUSED: Keymap = defineKeymap({
  context: 'shell',
  parent: 'hub',
  actions: [
    { id: 'hub.resume', label: 'Resume', description: 'Back to the paused game', group: 'primary', priority: 2, chip: 'G', keys: ['G'] },
    { id: 'hub.urgent', label: 'Jump', description: 'Jump to who needs you most', group: 'context', priority: 25, hint: false, chip: 'J', keys: ['J'] },
    SEARCH,
    { id: 'hub.quit', label: 'Quit', description: 'Quit Ducky Games', group: 'back', priority: 90, hint: false, chip: 'q', keys: ['q'] },
  ],
});

/** `m`: sound on or off. Bound only while the hub has sound (`SHELL_KEYMAP_SOUND`): never a key that does nothing. */
const MUTE_KEYMAP: Keymap = defineKeymap({
  context: 'shell',
  parent: 'hub',
  actions: [{ id: SHELL_ACTIONS.mute, label: 'Mute', description: 'Sound on or off', group: 'context', priority: 46, hint: false, chip: 'm', keys: ['m'] }],
});

const withMute = (map: Keymap): Keymap => Object.freeze({ ...map, actions: Object.freeze([...map.actions, ...MUTE_KEYMAP.actions]), bindings: Object.freeze([...map.bindings, ...MUTE_KEYMAP.bindings]) });

/** The shell root of a hub with sound: the same keys plus `m`. */
export const SHELL_KEYMAP_SOUND: Keymap = withMute(SHELL_KEYMAP);

/** The same while a game is paused behind the hub. */
export const SHELL_KEYMAP_PAUSED_SOUND: Keymap = withMute(SHELL_KEYMAP_PAUSED);

/** The shell root keymap for a hub state. */
export function shellKeymap(paused: boolean, sound: boolean): Keymap {
  return sound ? (paused ? SHELL_KEYMAP_PAUSED_SOUND : SHELL_KEYMAP_SOUND) : paused ? SHELL_KEYMAP_PAUSED : SHELL_KEYMAP;
}

/** `f` on a game, in a list or on its page. */
const FAVOURITE = { id: 'picker.favourite', label: 'Favorite', description: 'Add it to Favorites, or take it off', group: 'context' as const, priority: 30, chip: 'f', keys: ['f'] };

/**
 * A section's list of games. A double click has no action of its own: its first click lights a game
 * and its second opens it, and one on the bar must not open anything.
 */
export const PICKER_KEYMAP: Keymap = defineKeymap({
  context: 'shell.picker',
  parent: 'shell',
  actions: [
    { id: 'picker.play', label: 'Open', description: "Open the game's page", group: 'primary', priority: 1, keys: ['enter'] },
    { id: 'picker.now', label: 'Play', description: 'Play it at once', group: 'primary', priority: 2, chip: 'Space', keys: ['space'] },
    ...MOVE_ACTIONS,
    FAVOURITE,
    { id: 'picker.random', label: 'Surprise', description: 'Land on a random game', group: 'context', priority: 33, chip: 'r', keys: ['r'] },
  ],
});

/** A game's page: a column of buttons, so only the arrows and Enter of `nav`, and `f`. */
export const GAME_KEYMAP: Keymap = defineKeymap({ context: 'shell.game', parent: 'shell', actions: [FAVOURITE] });

/** The Sessions screen. */
export const SESSIONS_KEYMAP: Keymap = defineKeymap({
  context: 'shell.sessions',
  parent: 'shell',
  actions: [
    { id: SHELL_ACTIONS.sessionJump, label: 'Jump', description: 'Jump to its window', group: 'primary', priority: 1, keys: ['enter', 'space'] },
    ...MOVE_ACTIONS,
    { id: SHELL_ACTIONS.sessionHide, label: 'Hide', description: 'Hide it until something changes', group: 'context', priority: 30, chip: 'x', keys: ['x'] },
    { id: SHELL_ACTIONS.sessionHidden, label: 'Hidden', description: 'Show or hide the hidden ones', group: 'context', priority: 32, chip: 'u', keys: ['u'] },
  ],
});

/** The play screen while the UI has the keys (game paused without its menu, or the sidebar focused). */
export const PLAY_KEYMAP: Keymap = defineKeymap({
  context: 'shell.play',
  parent: 'shell',
  actions: [
    { id: SHELL_ACTIONS.playResume, label: 'Resume', description: 'Resume the game', group: 'primary', priority: 1, keys: ['esc', 'G', 'p'] },
    { id: SHELL_ACTIONS.playPause, label: 'Pause menu', description: 'Open the pause menu', group: 'context', priority: 3, chip: 'p', hint: false },
    { id: SHELL_ACTIONS.sessionJump, label: 'Jump', description: "Focus the selected session's window", group: 'primary', priority: 2, keys: ['enter', 'space'] },
    ...MOVE_ACTIONS,
  ],
});

/** Settings lists and controls. */
export const SETTINGS_KEYMAP: Keymap = defineKeymap({
  context: 'shell.settings',
  parent: 'shell',
  actions: [
    ...MOVE_ACTIONS,
    { id: 'nav.right', label: 'Change', description: 'Change what is lit', group: 'nav', priority: 7, repeat: true, chip: LEFT_RIGHT, keys: ['right', 'l'] },
    { id: 'nav.left', label: 'Change', description: 'Change it back', group: 'nav', priority: 8, repeat: true, hint: false, keys: ['left', 'h'] },
  ],
});

/**
 * The play screen's help sheet (F1 over a running game): the hub keys that still work while a game
 * has the keyboard. The game's own keymap goes in front of it (`playHelpChain`); hub keys such as
 * `1`–`6` or Enter do not apply there and are not listed.
 */
export const PLAY_HELP_KEYMAP: Keymap = defineKeymap({
  context: 'shell.play-help',
  actions: [
    { id: 'game.pause', label: 'Pause', description: 'Pause menu', group: 'back', priority: 5, keys: ['esc'] },
    { id: HUB_ACTIONS.sidebar, label: 'Sessions', description: 'Sessions: strip, panel, hidden', group: 'context', priority: 70, keys: ['f2'] },
    { id: HUB_ACTIONS.jumpAnywhere, label: 'Jump', description: 'Jump to who needs you most', group: 'context', priority: 71, keys: ['f3'] },
    { id: 'app.quit', label: 'Quit', description: 'Quit Ducky Games', group: 'back', priority: 90, keys: ['ctrl+c'] },
  ],
});

/**
 * The full chain behind a screen keymap, innermost first, the way the UI host builds it (the
 * screen's context and its parents, the root's shell and hub-global keymaps, then `nav`, `global`).
 * Used for the `?` help overlay (`helpEntries`). `atRoot`: nothing to go back to, so Esc / Bksp ask
 * to quit there (hub.md §8) and the sheet says so instead of "Back". `sound`: the hub has sound, so
 * `m` is bound.
 */
export function chainFor(screen: Keymap | undefined, paused = false, atRoot = false, sound = false): Keymap[] {
  const byContext = new Map<string, Keymap>([...DEFAULT_KEYMAPS, HUB_GLOBAL_KEYMAP, PICKER_KEYMAP, GAME_KEYMAP, SESSIONS_KEYMAP, PLAY_KEYMAP, SETTINGS_KEYMAP].map((m) => [m.context, m]));
  byContext.set('shell', shellKeymap(paused, sound));
  const chain: Keymap[] = [];
  const seen = new Set<string>();
  const push = (map: Keymap | undefined): void => {
    if (map === undefined || seen.has(map.context)) return;
    seen.add(map.context);
    chain.push(map);
  };
  push(screen);
  push(byContext.get('shell'));
  push(HUB_GLOBAL_KEYMAP);
  for (let i = 0; i < chain.length; i++) {
    let parent = chain[i]!.parent;
    while (parent !== undefined && !seen.has(parent)) {
      const map = byContext.get(parent);
      if (map === undefined) break;
      push(map);
      parent = map.parent;
    }
  }
  push(byContext.get('nav'));
  push(byContext.get('global'));
  if (!atRoot) return chain;
  return chain.map((m) => (m.actions.some((a) => a.id === 'nav.back') ? { ...m, actions: m.actions.map((a) => (a.id === 'nav.back' ? { ...a, label: 'Quit (asks)', description: 'Quit Ducky Games (asks first)' } : a)) } : m));
}
