/**
 * The time a player has for one thing in a match (a move, a choice, an answer): a clock that stands
 * still while the match is held and goes on with what was left when the hold began.
 *
 * A hold never gives time back. Only a player who comes back to almost nothing gets a few seconds
 * (`RESUME_MIN_MS`), so that nobody loses by the resume itself, and one stage has only
 * `RESUME_SPARE_MS` of those: pausing over and over cannot keep a turn open.
 *
 * It counts only time this computer was awake for. After a sleep every timer that fell due fires at
 * once, before a single packet is read: a clock that took the whole sleep off would end the match
 * for a friend who could not play all that time, and win it by closing the lid.
 *
 * Both computers keep the same clock. The host's decides; a guest's is for its screen, and for
 * checking a time-out the host claims (`MatchWitness.leftMs`).
 */

import type { MatchLink } from './table.js';

/** What a stage has at least after a hold, ms, as long as its spare time lasts. */
export const RESUME_MIN_MS = 5_000;
/** All the time holds can add to one stage, ms. */
export const RESUME_SPARE_MS = 10_000;
/** How often the clock counts, and how late a count may come before the rest was a sleep, ms. */
const TICK_MS = 1_000;
const LATE_MS = 1_000;

export interface StageClock {
  /** A new stage: `limitMs` from now, or from the end of the hold when the match is held. */
  start(limitMs: number): void;
  /** Nothing is waited for any more. */
  stop(): void;
  /** What the stage has left, ms; undefined when there is none. */
  leftMs(): number | undefined;
  dispose(): void;
}

/** A stage clock for `link`. `expired` is called once when a stage runs out, never while the match is held. */
export function createStageClock(link: Pick<MatchLink, 'clock' | 'held' | 'ended' | 'onHeld' | 'onEnd'>, expired: () => void = () => undefined): StageClock {
  const { clock } = link;
  let limit = 0;
  let spare = 0;
  /** What was left at `from`; undefined without a stage. */
  let left: number | undefined;
  /** When it was last counted; undefined while it stands still. */
  let from: number | undefined;
  let cancel: (() => void) | undefined;

  /** Counts what has passed since the last time. */
  const count = (): number | undefined => {
    if (left === undefined || from === undefined) return left;
    const now = clock.now();
    left = Math.max(0, left - Math.min(now - from, TICK_MS + LATE_MS));
    from = now;
    return left;
  };
  const halt = (): void => {
    cancel?.();
    cancel = from = undefined;
  };
  const run = (): void => {
    from = clock.now();
    cancel = clock.at(from + Math.min(TICK_MS, left!), () => {
      // Less than a millisecond is a rounding error, not time.
      if (count()! >= 1) return run();
      halt();
      expired();
    });
  };
  const clear = (): void => {
    halt();
    left = undefined;
  };

  const onHeld = (held: boolean): void => {
    if (count() === undefined) return;
    halt();
    if (held) return;
    const extra = Math.min(spare, Math.max(0, Math.min(RESUME_MIN_MS, limit) - left!));
    spare -= extra;
    left! += extra;
    run();
  };

  const stops = [link.onHeld(onHeld), link.onEnd(clear)];
  return {
    start(limitMs) {
      clear();
      if (link.ended !== undefined) return;
      limit = left = limitMs;
      spare = RESUME_SPARE_MS;
      if (!link.held) run();
    },
    stop: clear,
    leftMs: () => (left === undefined || from === undefined ? left : Math.max(0, left - Math.min(clock.now() - from, TICK_MS + LATE_MS))),
    dispose() {
      clear();
      for (const stop of stops) stop();
    },
  };
}
