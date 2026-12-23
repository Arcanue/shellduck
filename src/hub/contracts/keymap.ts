/**
 * Hub-wide keys (synthesis §4.3 and §4.5).
 *
 * The engine's input layer ships the default contexts (`global`, `nav`, `hub`, `picker`, `pause`,
 * `text`, `game`; src/engine/input/keymaps.ts). The hub adds one context, `hub-global`, which the
 * shell consults **before** anything else on every key, even while a game runs:
 *
 *   hub-global → game slot (when a game runs and has focus) → the focused UI element's chain
 *
 * Only PLAY_SAFE_ACTIONS fire from `hub-global` while a game has focus; every other hub key reaches
 * the game untouched (a game may bind Ctrl+K). F2 (the sidebar toggle, synthesis §4.5), F1 (help,
 * which the hub labels everywhere; the help sheet opens over the game, which pauses behind it) and
 * F3 (jump to the session that needs you most: the game pauses, then the hub jumps; DEC-2) are the
 * keys a game can never take.
 */

import { parseChord, rectContains, type ActionId, type InputEvent, type Keymap, type Rect } from '../../engine/contracts/index.js';

/** Action ids the hub adds or relies on. Engine ids are repeated here so shell code has one list. */
export const HUB_ACTIONS = Object.freeze({
  /** F2: cycle the sidebar (strip → panel → hidden → strip); the engine's APP_KEYMAP action id. */
  sidebar: 'app.sidebar',
  /** Ctrl+K: the command palette. */
  palette: 'hub.palette',
  /** `?` / F1 (engine `global`). */
  help: 'app.help',
  /**
   * F1 in `hub-global`: the same help sheet, also while a game has focus (its own id, so the engine
   * `global` bindings of `app.help`, `?` included, stay as they are).
   */
  helpAnywhere: 'hub.helpAnywhere',
  /** Ctrl+C (engine `global`): quit, with a confirm while a game runs. */
  quit: 'app.quit',
  /** `J` (engine `hub`): jump to the most urgent session. */
  jumpUrgent: 'hub.urgent',
  /** F3 in `hub-global`: the same jump, also while a game has focus (it pauses first). */
  jumpAnywhere: 'hub.jumpAnywhere',
  /** `G` (engine `hub`): resume the paused game. */
  resume: 'hub.resume',
  /** `1`–`6` (engine `hub`). */
  section: (n: 1 | 2 | 3 | 4 | 5 | 6): ActionId => `hub.section${n}`,
  nextSection: 'hub.nextSection',
  prevSection: 'hub.prevSection',
} as const);

/** The context id of the hub-wide keymap. */
export const HUB_GLOBAL_CONTEXT = 'hub-global';

/** Keys consulted before any other context. */
export const HUB_GLOBAL_KEYMAP: Keymap = Object.freeze({
  context: HUB_GLOBAL_CONTEXT,
  actions: Object.freeze([
    Object.freeze({ id: HUB_ACTIONS.sidebar, label: 'Sessions', description: 'Show, widen or hide the sessions sidebar', group: 'context' as const, priority: 80 }),
    Object.freeze({ id: HUB_ACTIONS.palette, label: 'Commands', description: 'Open the command palette', group: 'help' as const, priority: 50 }),
    Object.freeze({ id: HUB_ACTIONS.helpAnywhere, label: 'Help', description: 'Show every key for this screen', group: 'help' as const, priority: 60, hint: false }),
    Object.freeze({ id: HUB_ACTIONS.jumpAnywhere, label: 'Jump', description: 'Jump to the session that needs you most (a game pauses first)', group: 'context' as const, priority: 26, hint: false }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: HUB_ACTIONS.sidebar, chords: Object.freeze([parseChord('f2')]) }),
    Object.freeze({ action: HUB_ACTIONS.helpAnywhere, chords: Object.freeze([parseChord('f1')]) }),
    Object.freeze({ action: HUB_ACTIONS.jumpAnywhere, chords: Object.freeze([parseChord('f3')]) }),
    Object.freeze({ action: HUB_ACTIONS.palette, chords: Object.freeze([parseChord('ctrl+k')]) }),
  ]),
});

/** Hub-global actions that still fire while a game has focus. */
export const PLAY_SAFE_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>([HUB_ACTIONS.sidebar, HUB_ACTIONS.helpAnywhere, HUB_ACTIONS.jumpAnywhere]);

/** Whether a hub-global action may fire now. */
export function hubActionAllowed(action: ActionId, gameHasFocus: boolean): boolean {
  return !gameHasFocus || PLAY_SAFE_ACTIONS.has(action);
}

// ─── Routing one input event ─────────────────────────────────────────────────────────────────────

/** Where one input event goes (hub.md §9.2). */
export type HubInputRoute =
  /** A hub-global action fires (F1, F2 or F3 while playing; those or Ctrl+K otherwise). */
  | { readonly to: 'hub'; readonly action: ActionId }
  /** The game session: its keymap, or its pause menu while that is open (coordinates made slot-local). */
  | { readonly to: 'game' }
  /** `UiRoot.dispatch`: chrome, sidebar, overlays, sections. */
  | { readonly to: 'ui' }
  /** Focus, resize and visibility: the host, the game session and the UI all need them. */
  | { readonly to: 'all' };

/** What routing needs to know about the hub right now. */
export interface HubInputState {
  /** A game (running or paused) is on screen in the game slot. */
  readonly gameOnScreen: boolean;
  /**
   * The game takes keys: it is running, or paused with its own pause menu open, and no UI overlay is
   * up. False while the user is in a section with the game paused behind it.
   */
  readonly gameHasFocus: boolean;
  /** The game slot in root cells, while the game is on screen. */
  readonly gameRect?: Rect;
  /** A UI overlay (help, palette, confirm) is open: it takes every key and click. */
  readonly overlayOpen: boolean;
  /** A mouse button went down on this receiver and is still held: drags stay with it until release. */
  readonly pointerCapture?: 'game' | 'ui';
}

/**
 * Routes one event (decision O4: the sidebar stays usable while a game runs):
 * - keys: the hub-global action, when `hubAction` (the HUB_GLOBAL_KEYMAP match) is allowed now; else
 *   the game while it has focus; else the UI. Paste follows keys (never a hub action).
 * - mouse: a captured drag stays with its receiver; else an open overlay gets it; else a pointer
 *   inside the game slot goes to the game and anywhere else (the sidebar, the hint bar, the chrome)
 *   to the UI. So a click on a session in the sidebar while playing reaches the UI, which sends
 *   `session.jump` (the host pauses the game, then jumps).
 * - focus, resize, visibility: everyone.
 */
export function routeHubInput(event: InputEvent, hubAction: ActionId | undefined, state: HubInputState): HubInputRoute {
  switch (event.type) {
    case 'key':
      if (hubAction !== undefined && hubActionAllowed(hubAction, state.gameHasFocus && !state.overlayOpen)) return { to: 'hub', action: hubAction };
      return state.gameHasFocus && !state.overlayOpen ? { to: 'game' } : { to: 'ui' };
    case 'paste':
      return state.gameHasFocus && !state.overlayOpen ? { to: 'game' } : { to: 'ui' };
    case 'mouse':
      if (state.pointerCapture !== undefined) return { to: state.pointerCapture };
      if (state.overlayOpen) return { to: 'ui' };
      return state.gameOnScreen && state.gameRect !== undefined && rectContains(state.gameRect, event.x, event.y) ? { to: 'game' } : { to: 'ui' };
    case 'focus':
    case 'resize':
    case 'visibility':
      return { to: 'all' };
  }
}
