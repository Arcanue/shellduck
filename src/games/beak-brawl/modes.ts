/**
 * The modes behind the one mode menu. Versus is the first; later units add theirs here (Tactics,
 * Arcade, training) and the menu, the keys and the mouse pick them up with no other change.
 *
 * A mode says who holds which fighter and may bring its own rules for the fight screen: `begin`
 * runs when a match of it starts, `step` in place of the plain versus step, `draw` after the fight
 * is drawn. Versus needs none of them.
 */

import type { Surface } from '../../engine/contracts/index.js';
import { ARCADE } from './arcade/mode.js';
import type { Spot } from './layout.js';
import { TACTICS } from './tactics/mode.js';
import { LESSON, TRAINING } from './training/mode.js';

/** What a mode may read and change. The full state is module-state.ts `BrawlState`. */
export interface ModeHost {
  /** Whether each seat's terminal reports key releases. */
  readonly release: readonly number[];
}

/**
 * The screen a mode draws and runs itself (module-state.ts `Screen.MODE`): the Arcade ladder, its
 * results. What is on it is the mode's own state (`ModeExt`).
 */
export const MODE_SCREEN = 4;

/** State a mode keeps in the BrawlState (`ext`) and in its snapshot (`saveExt`, `loadExt`). */
export interface ModeExt {
  /** Which mode it belongs to, so a mode never reads another's. */
  readonly kind: string;
}

/** What a match a mode starts is made of. */
export interface MatchSetup {
  readonly fighters: readonly [number, number];
  readonly levels: readonly [number, number];
  readonly stage: number;
}

/**
 * What the game around the fight lends a mode's hooks. module-state.ts makes it; a mode file never
 * imports module-state.ts at run time (modes.ts lists the modes, so that would be a cycle).
 */
export interface ModeKit<S> {
  /** Starts a match of the mode: the fight screen, unpaused, nothing reported yet. */
  startMatch(state: S, setup: MatchSetup): void;
  /** Back to the mode menu. */
  toMenu(state: S): void;
  /** On to a fight against the computer: its fighters are picked first. */
  toVersus(state: S): void;
  /** Shows the mode's own screen (`MODE_SCREEN`), with no card over it. */
  toModeScreen(state: S): void;
  /** Which screen is showing. */
  screenOf(state: S): 'menu' | 'select' | 'fight' | 'result' | 'mode';
  /** A menu sound: the highlight moved, something was chosen, a step back, a refusal. */
  note(state: S, what: 'move' | 'pick' | 'back' | 'denied'): void;
}

export interface BrawlMode<S extends ModeHost = ModeHost> {
  /** Stable id, for options and saves. */
  readonly id: string;
  readonly title: string;
  /** One line under the title in the menu. */
  readonly blurb: string;
  /** Seats the computer plays. */
  readonly cpu: readonly [boolean, boolean];
  /** Why the mode cannot be started by `seat` right now (shown in the menu), or undefined. */
  unavailable(state: S, seat: number): string | undefined;
  /** A match of this mode starts. */
  begin?(state: S): void;
  /** Replaces the versus step of the fight screen. Returns true when it handled the frame. */
  step?(state: S, buttons: readonly [number, number]): boolean;
  /** Draws over the fight screen. */
  draw?(state: S, view: Surface): void;
  /** Chosen in the mode menu: in place of the select screen (a mode with its own screens). */
  enter?(state: S, kit: ModeKit<S>): void;
  /**
   * Sees every command (module-keymap.ts `Cmd`) of a seat before the menus do, while the mode is in
   * force. Returns true when it handled it.
   */
  command?(state: S, kit: ModeKit<S>, seat: number, cmd: number, arg: number): boolean;
  /** The clickable spots of whatever the mode shows on top for `seat`, or undefined for the usual ones. */
  spots?(state: S, kit: ModeKit<S>, seat: number): readonly Spot[] | undefined;
  /** The match's result has been shown long enough: true when the mode moved on by itself (no result card). */
  over?(state: S, kit: ModeKit<S>): boolean;
  /** "Leave the match" in the pause card: true when the mode handled it (else: the mode menu). */
  leave?(state: S, kit: ModeKit<S>): boolean;
  /** Whether the Continue shelf should keep this state although no fight is on (a ladder between fights). */
  keep?(state: S, kit: ModeKit<S>): boolean;
  /** The mode's own state as bytes for the snapshot, or undefined when it has none. */
  saveExt?(state: S): Uint8Array | undefined;
  /** Puts back what `saveExt` wrote. Throws a RangeError for anything else. */
  loadExt?(state: S, bytes: Uint8Array): void;
  /** The computer's input for `player` in place of the Versus bot's buttons (Tactics: its pick). */
  bot?(state: S, player: number): number;
}

export const VERSUS_CPU: BrawlMode = Object.freeze({
  id: 'versus',
  title: 'Versus CPU',
  blurb: 'Best of three against the computer: Easy, Normal or Hard.',
  cpu: Object.freeze([false, true] as const),
  unavailable: () => undefined,
});

/**
 * Every mode, in menu order: the real-time Versus first, then Tactics, Arcade, Training and the
 * how-to-play lesson. The index is saved (module-state.ts) and held by replays: once a build ships,
 * only append. There is no two-players-on-one-keyboard mode: DECISIONS O5 says "no couch mode"; a
 * second human plays from another computer (the LAN seam).
 */
export const MODES: readonly BrawlMode[] = Object.freeze([VERSUS_CPU, TACTICS as BrawlMode, ARCADE as BrawlMode, TRAINING as BrawlMode, LESSON as BrawlMode]);

export function modeIndex(id: string): number {
  return MODES.findIndex((m) => m.id === id);
}
