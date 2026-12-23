/**
 * A running match with a friend as the game's own screen shows it: what the hub's game host needs to
 * draw it, feed it keys and tell how it stands. `turn-screen.ts` and `choice-screen.ts` make one.
 *
 * A screen has its own state, separate from the one the two computers compare. It takes the cursor
 * steps of this player, runs at the game's tick rate and plays the confirmed moves one after the
 * other, so a disc falls and a loaf flies exactly as in a game at one desk, and nothing it does can
 * reach what is hashed.
 */

import type { GameEvent, GameModule, GameResultEvent, SeatInfo } from '../../engine/contracts/index.js';
import type { MatchLink } from '../session/index.js';

/** Confirmed moves and picture may differ after a move played out: that means the picture was wrong. */
export interface NetScreenStats {
  /** Moves the picture has played. */
  readonly played: number;
  /** Times the picture did not end up at the confirmed state and was replaced by it. Tests expect 0. */
  readonly corrected: number;
}

export interface NetScreen<S, I> {
  readonly module: GameModule<S, I>;
  readonly link: MatchLink;
  /** This computer's seat 'local', the friends' 'remote', with their names. */
  readonly seats: readonly SeatInfo[];
  /** What the player sees. Read it, never change it. */
  readonly state: S;
  /** The local player's input. Dropped while the match is held or over. */
  input(input: I): void;
  /** One tick at the game's rate. Returns what happened, for the sounds. */
  step(): readonly GameEvent[];
  /** Nothing moves and nothing waits: no tick is needed before the next input or change. */
  readonly idle: boolean;
  /** The game reached its end and the picture shows it, the last animation included. */
  readonly over: boolean;
  /** Why a finished game ended, in a few words, when the board does not say it. */
  ending?(): string | undefined;
  /** The seats this match waits for now (nobody while a move plays out, or once it is over). */
  readonly waitingFor: readonly number[];
  /** Time left for whoever it waits for, ms; undefined without a limit. */
  timeLeftMs(): number | undefined;
  readonly stats: NetScreenStats;
  /**
   * The game's own result, once, from the confirmed state: when the picture has shown the end (the
   * fanfare must not come before the winning loaf lands), or a few seconds later if nobody looks.
   * Never for a match that ended any other way than by the game's end.
   */
  onResult(listener: (result: GameResultEvent) => void): () => void;
  /** Something came from outside `step` (a move, a hold, the end). */
  onChange(listener: () => void): () => void;
  dispose(): void;
}

/**
 * The picture as it is once `inputs` have been played, tried on a copy: what an input means depends
 * on the ones before it, and several can come between two steps (a press and its release).
 */
export function lookAhead<S, I>(module: GameModule<S, I>, state: S, inputs: readonly I[], player: number, frame: number, before?: (state: S, move: undefined) => void): S {
  if (inputs.length === 0) return state;
  const copy = structuredClone(state);
  before?.(copy, undefined);
  module.step(copy, inputs.map((input) => ({ player, input })), frame);
  return copy;
}

/** How long a result waits for a picture nobody draws, ms. */
const RESULT_WAIT_MS = 15_000;

/**
 * Holds a result back until the picture has shown it (`seen`), the wait is over, or the screen
 * closes, and until the match has ended with it: a match that is stopped, or lost by leaving, while
 * the last move still plays has no result of its own.
 */
export function resultWhenSeen(link: Pick<MatchLink, 'clock' | 'ended' | 'onEnd'>): { hold(result: GameResultEvent): void; seen(): void; listen(listener: (result: GameResultEvent) => void): () => void; dispose(): void } {
  const listeners = new Set<(result: GameResultEvent) => void>();
  let held: GameResultEvent | undefined;
  let shown = false;
  let cancel: (() => void) | undefined;
  const tell = (): void => {
    if (held === undefined || !shown || link.ended === undefined) return;
    const result = held;
    held = undefined;
    if (link.ended.reason === 'finished') for (const l of [...listeners]) l(result);
  };
  const seen = (): void => {
    if (held === undefined) return;
    shown = true;
    cancel?.();
    cancel = undefined;
    tell();
  };
  const stop = link.onEnd(tell);
  return {
    hold(result) {
      held = result;
      cancel = link.clock.at(link.clock.now() + RESULT_WAIT_MS, seen);
    },
    seen,
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      seen();
      cancel?.();
      stop();
      listeners.clear();
    },
  };
}

/** Steps after the end of a game its picture may still move before `over` is reported anyway. */
export const MAX_FINALE_STEPS = 150;

export function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
