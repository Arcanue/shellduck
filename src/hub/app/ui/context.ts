/**
 * What every screen gets from the shell besides the services: where it is, how to go somewhere else,
 * and whether the window is being looked at (pictures only move then).
 */

import { createContext, useContext, useState } from 'react';

import type { HubCueId, Size } from '../../../engine/contracts/index.js';
import type { Route, TabId } from '../../contracts/index.js';
import type { DuckPort } from '../duck.js';

export interface HubUi {
  readonly size: Size;
  /** The window has focus and nothing covers the screen: pictures move. */
  readonly live: boolean;
  /** The hour on the pond's clock (0–23). */
  readonly hour: number;
  readonly duck: DuckPort;
  /** The level-up banner is up: the duck cheers. */
  readonly cheering: boolean;
  /** Goes to a tab's first page. */
  tab(id: TabId): void;
  /** To the tab beside this one, with the light staying on the tabs. */
  stepTab(by: 1 | -1): void;
  /** From the tabs into the page: the light goes to its first thing to do. */
  enterPage(): boolean;
  /** Opens a screen; Esc comes back. */
  go(route: Route): void;
  back(): void;
  /** Plays a game: resumes it when it waits in the slot, else launches it. */
  play(gameId: string): void;
  /** Plays it from the start: the match that waits, if one does, ends. */
  playNew(gameId: string): void;
  /** The game's options (opponent, mode) before a match. */
  options(gameId: string): void;
  jump(sessionKey: string): void;
  help(): void;
  /** To the egg (a duck that has not hatched yet). */
  hatch(): void;
  quit(): void;
  cue(id: HubCueId): void;
  /** The game waiting behind the hub, if one does. */
  readonly paused?: { readonly gameId: string; readonly title: string; readonly over: boolean; /** With a friend: nothing here may end it by the way. */ readonly match: boolean };
  resume(): void;
  /** To the session that needs the player most. */
  jumpUrgent(): void;
  /** Sound is off for now (`m`); absent: this hub has no sound. */
  readonly muted?: boolean;
  toggleMute(): void;
  /** The `focusId` that was lit when the player went on from this screen: they come back to it. */
  readonly leftOn?: string;
  /** What takes the light when nothing else has it on this screen (`useAutoFocus` keeps it). */
  readonly pageFocus: { current: string | undefined };
  /** Text fields on screen: while there is one, Tab moves inside its page instead of to the next tab. */
  readonly fields: { current: number };
  /** What screens remember between visits (which tile was chosen). */
  readonly memory: Map<string, unknown>;
}

/** The one stop of the tabs at the top for the arrows. */
export const TABS_FOCUS = 'tabs';

export const HubUiContext = createContext<HubUi | null>(null);

export function useHubUi(): HubUi {
  const ui = useContext(HubUiContext);
  if (ui === null) throw new Error('useHubUi must be used inside the hub shell');
  return ui;
}

/** Whether a control takes the light when its screen opens: the one the player left on, else its own `autoFocus`. */
export function useAutoFocus(focusId: string, own: boolean | undefined): { readonly autoFocus?: true } {
  const { leftOn, pageFocus } = useHubUi();
  if (own === true) pageFocus.current = focusId;
  return (leftOn !== undefined ? leftOn === focusId : own === true) ? { autoFocus: true } : {};
}

/** State a screen finds again when the player comes back to it. */
export function useRemembered<T>(key: string, initial: T): readonly [T, (value: T) => void] {
  const { memory } = useHubUi();
  const [value, set] = useState<T>(() => (memory.has(key) ? (memory.get(key) as T) : initial));
  return [
    value,
    (next) => {
      memory.set(key, next);
      set(next);
    },
  ];
}
