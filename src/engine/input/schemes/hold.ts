/**
 * Hold inference for control schemes: which movement actions are down, in which phase, and which
 * were freshly tapped since the last step.
 *
 * `input/held.ts` answers "is this key down?" for the action tracker. Control schemes need more than
 * that on terminals without key releases (Tier B, risk R5), because there a hold first looks exactly
 * like a tap: the OS sends one press, then nothing for its repeat delay (225–660 ms), then a press
 * every interval. So each action goes through phases:
 *
 *   up ──press──▶ tap ──tapMs──▶ pending ──repeat──▶ held ──silence──▶ up
 *                  └──────────── silence (delay + slack) ──────────────▶ up
 *
 * - **tap**: the first `tapMs` after a press. Movement schemes move for it (the tap impulse), so a tap
 *   is a short nudge and never a 600 ms slide.
 * - **pending**: the press is over but the first repeat may still come. Movers stand still (or keep
 *   going with `pending: 'move'`); the action is still down for `takeTaps` purposes.
 * - **held**: auto-repeat confirmed the hold: moving until no repeat arrives for 2.5 intervals.
 *
 * Fresh taps are what latch, cruise and turn react to, and auto-repeat must never count as one. A
 * press about one repeat delay after the first is ambiguous (the first repeat, or a second tap in a
 * steady 2–3 Hz rhythm): it is confirmed as a tap only when no fast repeat follows within the repeat
 * window, so holding a latch key never toggles it off at its first repeat.
 *
 * Stop is the exception (`order`): a repeat of it does no harm, so every press counts, at once. Only
 * behind a tap that is still unconfirmed does it wait, exactly as long after it as it was pressed:
 * "walk, stop" must never arrive as "stop, walk".
 *
 * The repeat delay and interval are learned from the player's holds (`timing`), like held.ts, so the
 * profile can keep them. With real release events (Tier A) none of this runs: a press is a tap and a
 * hold at once, the release ends it, and repeats change nothing.
 *
 * Pure: no clock, no timers. Feed events with their engine-clock times, ask with `now`.
 */

import { HOLD_INFERENCE_DEFAULTS, type ActionId, type KeyAction, type KeyName, type RepeatTiming } from '../../contracts/index.js';
import { HUMAN_TAP_FLOOR_MS, MIN_REPEAT_WINDOW_MS } from '../held.js';

/** Phase of one action (see the file comment). */
export type HoldPhase = 'up' | 'tap' | 'pending' | 'held';

/** Default length of the tap impulse: about one grid step or 120 ms of motion (report 05 §3.3). */
export const TAP_IMPULSE_MS = 120;

/** Plausible OS repeat settings; samples outside are noise and ignored (same ranges as held.ts). */
const DELAY_RANGE: readonly [number, number] = [120, 2500];
const INTERVAL_RANGE: readonly [number, number] = [8, 250];
const LEARN_RATE = 0.25;

/** Options for `createHoldInference`. */
export interface HoldInferenceOptions {
  /** True on Tier B (no release events): holds are inferred. False: real releases end holds. */
  readonly inferred: boolean;
  /** Starting repeat timing (the profile's learned values, or HOLD_INFERENCE_DEFAULTS). */
  readonly timing?: RepeatTiming;
  /** Length of the tap impulse (default TAP_IMPULSE_MS). */
  readonly tapMs?: number;
  /** Extra slack on every window, for jittery links (SSH). Default 0. */
  readonly extraSlackMs?: number;
}

/** The hold-inference state machine. */
export interface HoldInference {
  readonly inferred: boolean;
  /** Repeat timing in use (learned once a hold confirmed it). */
  readonly timing: RepeatTiming;
  /**
   * Feeds one key event that fired `action` (press or repeat), or a release of `code` (Tier A).
   * Tier B 'press' events include auto-repeat: telling them apart is this machine's job.
   */
  key(action: ActionId, kind: KeyAction, code: KeyName, time: number): void;
  /** A press of an action whose repeats do no harm (Stop): a tap at once, but never before an earlier one. */
  order(action: ActionId, time: number): void;
  /** A release of the physical key `code` (Tier A): ends every action it started. */
  releaseCode(code: KeyName, time: number): void;
  /** Ends one action at once (the host's tracker says it is no longer held). */
  release(action: ActionId): void;
  /** Ends everything (focus lost, pause, scheme switch). */
  releaseAll(): void;
  /** The action's phase at `now`. Drops holds that timed out. */
  phase(action: ActionId, now: number): HoldPhase;
  /** True when a mover should move for `action` at `now`: tap or held (or pending with `pendingMoves`). */
  active(action: ActionId, now: number, pendingMoves?: boolean): boolean;
  /** How long the action has been down at `now` (0 when up). */
  downMs(action: ActionId, now: number): number;
  /**
   * Fresh taps confirmed by `now`, oldest first, each once: the actions a tap-driven scheme reacts
   * to. Auto-repeat never appears; an ambiguous first repeat appears only once it proved to be a tap.
   */
  takeTaps(now: number): readonly ActionId[];
}

interface Track {
  readonly action: ActionId;
  code: KeyName;
  downAt: number;
  last: number;
  repeats: number;
  /** End of the current tap impulse. */
  tapUntil: number;
  /** Tier B: a press that may be the first repeat or a rhythmic tap; its gap, until resolved. */
  candidateGap: number | undefined;
  /** When the hold began before a candidate restarted it (restored if the candidate was a repeat). */
  heldSince: number;
}

/** One queued tap: confirmed at once, or (`confirmAt`) once no fast repeat followed. */
interface QueuedTap {
  readonly action: ActionId;
  readonly time: number;
  confirmAt: number;
  cancelled: boolean;
  /** The unconfirmed tap in front of it, which it keeps its distance to (`order`). */
  readonly behind?: QueuedTap;
}

/** When a queued tap counts: its own time, or as long after the one in front as it was pressed. */
function readyAt(q: QueuedTap): number {
  return q.behind === undefined || q.behind.cancelled ? q.confirmAt : q.time + (q.behind.confirmAt - q.behind.time);
}

/** Creates a hold-inference machine. */
export function createHoldInference(options: HoldInferenceOptions): HoldInference {
  const { inferred } = options;
  const tapMs = Math.max(0, options.tapMs ?? TAP_IMPULSE_MS);
  const extraSlack = Math.max(0, options.extraSlackMs ?? 0);
  let delayMs = clamp(options.timing?.delayMs ?? HOLD_INFERENCE_DEFAULTS.delayMs, DELAY_RANGE);
  let intervalMs = clamp(options.timing?.intervalMs ?? HOLD_INFERENCE_DEFAULTS.intervalMs, INTERVAL_RANGE);
  let learned = options.timing?.learned ?? false;
  const tracks = new Map<ActionId, Track>();
  /** Last event and hold start per action, kept after a hold timed out (a slow first repeat). */
  const seen = new Map<ActionId, { readonly last: number; readonly downAt: number }>();
  let queue: QueuedTap[] = [];

  const repeatWindow = (): number => Math.max(MIN_REPEAT_WINDOW_MS, intervalMs * HOLD_INFERENCE_DEFAULTS.intervalMultiplier) + extraSlack;

  /** How long a Tier B hold survives without an event. */
  const window = (t: Track): number => (t.repeats === 0 ? delayMs + HOLD_INFERENCE_DEFAULTS.slackMs + extraSlack : repeatWindow());

  const learn = (delay: number | undefined, interval: number): void => {
    if (interval < INTERVAL_RANGE[0] || interval > INTERVAL_RANGE[1]) return;
    const rate = learned ? LEARN_RATE : 1;
    if (delay !== undefined) {
      if (delay < DELAY_RANGE[0] || delay > DELAY_RANGE[1] || delay <= interval) return;
      delayMs += (delay - delayMs) * rate;
    }
    intervalMs += (interval - intervalMs) * rate;
    if (delay !== undefined) learned = true;
  };

  /** A new hold; its tap counts at once, or after the repeat window when `candidateGap` is given. */
  const start = (action: ActionId, code: KeyName, time: number, candidateGap?: number, heldSince = time): void => {
    tracks.set(action, { action, code, downAt: time, last: time, repeats: 0, tapUntil: time + tapMs, candidateGap, heldSince });
    queue.push({ action, time, confirmAt: candidateGap === undefined ? time : time + repeatWindow(), cancelled: false });
  };

  /** Cancels the unconfirmed tap of `action` (it was the first auto-repeat). */
  const cancelCandidate = (action: ActionId): void => {
    for (let i = queue.length - 1; i >= 0; i--) {
      const q = queue[i]!;
      if (q.action === action && q.confirmAt > q.time) {
        q.cancelled = true;
        return;
      }
    }
  };

  const expire = (now: number): void => {
    if (!inferred) return;
    for (const t of [...tracks.values()]) if (now - t.last > window(t)) tracks.delete(t.action);
  };

  const pressB = (action: ActionId, code: KeyName, time: number): void => {
    const t = tracks.get(action);
    if (t === undefined || time - t.last > window(t)) {
      // Up. A press soon after this key's hold timed out may still be its first repeat (an OS delay
      // longer than the one assumed, before it was learned): treat it as a candidate.
      const prev = seen.get(action);
      const gap = prev === undefined ? Infinity : time - prev.last;
      if (gap >= HUMAN_TAP_FLOOR_MS && gap <= Math.min(DELAY_RANGE[1], delayMs * 2)) start(action, code, time, gap, prev!.downAt);
      else start(action, code, time);
      return;
    }
    const gap = time - t.last;
    if (t.repeats > 0 || gap < HUMAN_TAP_FLOOR_MS) {
      // Auto-repeat. A pending candidate was the first repeat after all: learn the delay, drop its tap,
      // and the hold dates from its real start.
      if (t.repeats === 0 && t.candidateGap !== undefined) {
        learn(t.candidateGap, gap);
        cancelCandidate(action);
        t.downAt = t.heldSince;
      } else if (t.repeats >= 1) {
        learn(undefined, gap);
      }
      t.candidateGap = undefined;
      t.repeats++;
      t.last = time;
      return;
    }
    // A press of a key still down that is too slow for a later repeat: the first repeat, or another
    // tap (in a steady 2-3 Hz rhythm, or before the delay was learned). It moves like a tap, but counts
    // as one only if no fast repeat follows within the repeat window.
    t.heldSince = t.downAt;
    t.downAt = time;
    t.candidateGap = gap;
    t.code = code;
    t.last = time;
    t.tapUntil = time + tapMs;
    queue.push({ action, time, confirmAt: time + repeatWindow(), cancelled: false });
  };

  const machine: HoldInference = {
    inferred,

    get timing(): RepeatTiming {
      return { delayMs: Math.round(delayMs), intervalMs: Math.round(intervalMs), learned };
    },

    key(action, kind, code, time) {
      if (kind === 'release') {
        machine.releaseCode(code, time);
        return;
      }
      if (inferred) {
        // Legacy input only says 'press'; a 'repeat' from a tracker that classified it is the same thing.
        pressB(action, code, time);
        const t = tracks.get(action)!;
        seen.set(action, { last: time, downAt: t.downAt });
        return;
      }
      // Tier A: a repeat only keeps a hold alive (or starts one whose press we missed).
      const t = tracks.get(action);
      if (kind === 'repeat') {
        if (t === undefined) tracks.set(action, { action, code, downAt: time, last: time, repeats: 1, tapUntil: time, candidateGap: undefined, heldSince: time });
        else t.last = time;
        return;
      }
      start(action, code, time);
    },

    order(action, time) {
      const behind = queue.filter((q) => !q.cancelled && q.behind === undefined && q.confirmAt > time).at(-1);
      queue.push({ action, time, confirmAt: time, cancelled: false, ...(behind !== undefined ? { behind } : {}) });
    },

    releaseCode(code) {
      for (const t of [...tracks.values()]) if (t.code === code) tracks.delete(t.action);
    },

    release(action) {
      tracks.delete(action);
      seen.delete(action);
    },

    releaseAll() {
      tracks.clear();
      seen.clear();
      queue = [];
    },

    phase(action, now) {
      expire(now);
      const t = tracks.get(action);
      if (t === undefined) return 'up';
      if (!inferred || t.repeats > 0) return 'held';
      return now <= t.tapUntil ? 'tap' : 'pending';
    },

    active(action, now, pendingMoves = false) {
      const p = machine.phase(action, now);
      return p === 'tap' || p === 'held' || (pendingMoves && p === 'pending');
    },

    downMs(action, now) {
      expire(now);
      const t = tracks.get(action);
      return t === undefined ? 0 : Math.max(0, now - t.downAt);
    },

    takeTaps(now) {
      // In arrival order, stopping at the first tap still waiting for confirmation, so a later tap
      // never overtakes an earlier one.
      const out: ActionId[] = [];
      let i = 0;
      for (; i < queue.length; i++) {
        const q = queue[i]!;
        if (q.cancelled) continue;
        if (readyAt(q) > now) break;
        out.push(q.action);
      }
      queue = queue.slice(i);
      return out;
    },
  };
  return machine;
}

function clamp(v: number, [lo, hi]: readonly [number, number]): number {
  return Math.min(hi, Math.max(lo, v));
}
