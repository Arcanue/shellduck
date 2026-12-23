/**
 * The hub shell: every hub screen on the `src/tui` widgets (synthesis §4). The host renders
 * `HubShell` into its UI root, registers `SHELL_KEYMAPS`, and hands `createHubPauseOverlay(bus)` to
 * the game session. See `shell.ts` for the integration notes.
 */

export { HubShell, LAUNCH_DEDUPE_MS, SHELL_KEYMAPS, type HubShellProps } from './shell.js';
export { createHubPauseOverlay, pauseRows, type HubPauseOverlay, type HubPauseOverlayOptions, type PauseMenuStatus } from './pause-menu.js';
export { CARD_CLOSES_MS, cardCloses, cardMoves, drawMatchCard, drawTimeLeft, talkUnderCard } from './match-card.js';
export { PICKER_KEYMAP, PLAY_KEYMAP, SESSIONS_KEYMAP, SETTINGS_KEYMAP, SHELL_ACTIONS, SHELL_KEYMAP, SHELL_KEYMAP_PAUSED, chainFor } from './keymaps.js';
export { DEFAULT_MIN_GAME, playViewLayout } from './layout.js';
export { PLACEHOLDER_DUCK, type DuckInfo } from './duck.js';
export { alertToasts, LOUD_TTL_MS } from './alerts.js';
export { paidOpponent } from './rivals.js';
export { initialShellState, shellReducer, slotOnScreen, type ShellAction, type ShellOverlay, type ShellState, type ShellView } from './state.js';
