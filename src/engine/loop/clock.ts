/**
 * Clocks: the production clock (`performance.now()` plus `setTimeout` to absolute deadlines) and a
 * manual clock for deterministic tests.
 *
 * Why absolute deadlines (report 05 §3.1, measured on this machine): `setTimeout` aimed at an
 * absolute time that is recomputed on every wake has a p99 lateness of 1.1 ms on Node and 2.0 ms on
 * Bun and never drifts. `setInterval` drifts (43 ms after 5 s), a `setImmediate` spin costs 11% of a
 * core on Node and 101% on Bun, and `Atomics.wait` wakes 3–5 ms late on macOS. The terminal presents
 * on vsync anyway, so 1–2 ms of jitter is invisible; only fighters ask for the hybrid spin
 * (`atPrecise`), and only while focused.
 */

import type { Clock } from '../contracts/index.js';

/**
 * A clock that can also hit a deadline to within a fraction of a millisecond: it sleeps with
 * `setTimeout` until `spinMs` before the deadline, then yields turn by turn (`setImmediate`) until the
 * deadline passes. Report 05 §3.1 measured p99 lateness 0.05 ms for about 5% of a core, so the loop
 * uses it only when `FixedStepConfig.highPrecision` is set.
 */
export interface PreciseClock extends Clock {
  /** Like `at`, but spins the last `spinMs` (default DEFAULT_SPIN_MS) before the deadline. */
  atPrecise(at: number, callback: () => void, spinMs?: number): () => void;
}

/** How long before a precise deadline the spin starts: covers the measured p99 lateness of `setTimeout`. */
export const DEFAULT_SPIN_MS = 1.5;

/** True when `clock` supports precise deadlines. */
export function isPreciseClock(clock: Clock): clock is PreciseClock {
  return typeof (clock as Partial<PreciseClock>).atPrecise === 'function';
}

/**
 * Milliseconds to pass to `setTimeout` so it does not fire before `deadline`. Node truncates
 * fractional delays and measures them from its cached loop time, so a plain `deadline - now` can
 * wake up to a millisecond early; rounding up costs at most one millisecond of lateness instead.
 */
function timeoutDelay(deadline: number, now: number): number {
  return Math.max(1, Math.ceil(deadline - now));
}

/**
 * The production clock: `performance.now()` plus `setTimeout` to absolute deadlines. A deadline that
 * has already passed fires on the next turn of the event loop (`setImmediate`), never synchronously,
 * so callers can arm a timer from inside the callback it would fire without re-entering themselves.
 */
export function systemClock(): PreciseClock {
  const now = (): number => performance.now();

  const at = (deadline: number, callback: () => void): (() => void) => {
    const t = now();
    if (deadline <= t) {
      const handle = setImmediate(callback);
      return () => clearImmediate(handle);
    }
    const handle = setTimeout(callback, timeoutDelay(deadline, t));
    return () => clearTimeout(handle);
  };

  const atPrecise = (deadline: number, callback: () => void, spinMs: number = DEFAULT_SPIN_MS): (() => void) => {
    let cancelled = false;
    let cancelPending: () => void = () => {};
    const spin = (): void => {
      if (cancelled) return;
      if (now() >= deadline) {
        callback();
        return;
      }
      const handle = setImmediate(spin);
      cancelPending = () => clearImmediate(handle);
    };
    // Never call spin() directly: the callback must not run inside the call that armed it.
    const wakeAt = deadline - Math.max(0, spinMs);
    const t = now();
    if (wakeAt <= t) {
      const handle = setImmediate(spin);
      cancelPending = () => clearImmediate(handle);
    } else {
      const handle = setTimeout(spin, Math.max(1, Math.floor(wakeAt - t)));
      cancelPending = () => clearTimeout(handle);
    }
    return () => {
      cancelled = true;
      cancelPending();
    };
  };

  return { now, at, atPrecise };
}

/** A clock that only moves when told to, for deterministic tests. */
export interface ManualClock extends Clock {
  /**
   * Moves time forward by `ms`, firing due timers in deadline order (ties in the order they were
   * armed). While a callback runs, `now()` reads its deadline (or the time it was armed, if that was
   * later). Timers armed by callbacks fire in the same call when they fall due before its end.
   */
  advance(ms: number): void;
  /** Moves time forward to the absolute time `to` (no-op when `to` is not ahead). */
  advanceTo(to: number): void;
  /** Fires timers already due without moving time (`advance(0)`). */
  flush(): void;
  /**
   * Moves time forward by `ms` without firing anything, as if the event loop were blocked (a long
   * frame, a GC pause, a laptop sleep). Timers that fell due fire late, on the next `advance`/`flush`.
   */
  stall(ms: number): void;
  /** Jumps to the earliest pending timer and fires it; returns false when none is pending. */
  runNext(): boolean;
  /** Number of armed timers. */
  readonly pending: number;
  /** Deadline of the earliest armed timer, if any. */
  readonly nextDeadline: number | undefined;
}

/**
 * Most timers one `advance` may fire. A callback that keeps re-arming itself at the current time would
 * otherwise hang the test forever; failing loudly points at the bug instead.
 */
export const MANUAL_CLOCK_MAX_FIRES = 1_000_000;

interface ManualTimer {
  readonly at: number;
  readonly seq: number;
  readonly callback: () => void;
  cancelled: boolean;
}

/** A manual clock starting at `start` ms (default 0). */
export function manualClock(start = 0): ManualClock {
  let current = start;
  let seq = 0;
  let timers: ManualTimer[] = [];

  const earliest = (): ManualTimer | undefined => {
    let best: ManualTimer | undefined;
    for (const t of timers) {
      if (t.cancelled) continue;
      if (best === undefined || t.at < best.at || (t.at === best.at && t.seq < best.seq)) best = t;
    }
    return best;
  };

  const fire = (timer: ManualTimer): void => {
    timer.cancelled = true;
    timers = timers.filter((t) => !t.cancelled);
    if (timer.at > current) current = timer.at;
    timer.callback();
  };

  const advanceTo = (to: number): void => {
    let fires = 0;
    for (;;) {
      const next = earliest();
      if (next === undefined || next.at > to) break;
      if (++fires > MANUAL_CLOCK_MAX_FIRES) throw new Error('manualClock: timers keep re-arming at the current time (runaway loop?)');
      fire(next);
    }
    if (to > current) current = to;
  };

  return {
    now: () => current,
    at(at, callback) {
      const timer: ManualTimer = { at, seq: seq++, callback, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    advance(ms) {
      if (!(ms >= 0)) throw new RangeError(`manualClock.advance: ms must be ≥ 0, got ${ms}`);
      advanceTo(current + ms);
    },
    advanceTo,
    flush: () => advanceTo(current),
    stall(ms) {
      if (!(ms >= 0)) throw new RangeError(`manualClock.stall: ms must be ≥ 0, got ${ms}`);
      current += ms;
    },
    runNext() {
      const next = earliest();
      if (next === undefined) return false;
      fire(next);
      return true;
    },
    get pending() {
      return timers.filter((t) => !t.cancelled).length;
    },
    get nextDeadline() {
      return earliest()?.at;
    },
  };
}
