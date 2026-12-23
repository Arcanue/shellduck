/**
 * Held keys: which keys are down right now, by base-layout `code`.
 *
 * Tier A (kitty flags 2|8, win32-input-mode) reports press, repeat and release, so holds are exact.
 * Two safety nets remain, because a release can be lost when focus leaves mid-hold (report 02 §7 #3):
 * focus loss releases everything (`releaseAll`), and the key that should be auto-repeating is
 * released after `staleReleaseMs` of silence. Only that key: the OS repeats just the most recently
 * pressed key, so an older key held under it is silent and still down. Modifier and lock keys never
 * repeat on macOS and are exempt, and so is everything until a repeat has been seen at all (OS
 * auto-repeat may be off).
 *
 * Tier B (legacy input) sees presses only; auto-repeat looks like more presses. Holds are inferred
 * (report 02 §4.2, report 05 §3.3):
 * - A press of a key not held starts a hold.
 * - A press of a held key is an auto-repeat only when it must be one: during the repeating phase, or
 *   so soon after the previous event that no human could have tapped twice.
 * - A press about one repeat delay after the first could be either the first auto-repeat or a tap
 *   in a steady rhythm (two or three taps a second is exactly that gap). It counts as a press, so
 *   the tap's action fires: a hold costs at most one extra action at its first repeat, whereas
 *   calling it a repeat ate every rhythmic tap. The hold carries on, though, and the repeat that
 *   follows within the tap floor confirms it was auto-repeat after all.
 * - A held key with no repeat for `delay + slack` (before the first repeat) or `interval × 2.5`
 *   (after) counts as released (`tick`).
 * - The delay and interval are learned from the player's own holds and exposed as `repeat`, so the
 *   profile can store them and the next session starts tuned.
 *
 * Tier B cannot see two keys at once: only the last pressed key repeats, so an older key goes quiet
 * and is released by the timeout even if the finger is still on it. Games pick tap-friendly control
 * schemes there (D4).
 */

import { HOLD_INFERENCE_DEFAULTS, type HeldKeysTracker, type KeyAction, type KeyEvent, type KeyName, type RepeatTiming } from '../contracts/index.js';

/**
 * Gaps shorter than this between two events of one key cannot be two human taps (the fastest
 * repeated tapping of one key is around 80–100 ms), so they are auto-repeat.
 */
export const HUMAN_TAP_FLOOR_MS = 60;

/**
 * A press this fraction of the repeat delay (or more) after the first press may be the first repeat:
 * it fires as a press but continues the hold instead of restarting it. Earlier presses are taps.
 */
export const FIRST_REPEAT_FRACTION = 0.6;

/** Shortest release window after repeats start, so event-loop jitter cannot flicker a hold. */
export const MIN_REPEAT_WINDOW_MS = 50;

/** Plausible OS repeat settings; samples outside are noise (a lag spike, a double tap) and ignored. */
const DELAY_RANGE: readonly [number, number] = [120, 2500];
const INTERVAL_RANGE: readonly [number, number] = [8, 250];

/** Weight of a new sample in the learned averages: quick to adapt, steady once learned. */
const LEARN_RATE_FIRST = 1;
const LEARN_RATE = 0.25;

/** Keys that never auto-repeat (modifiers and locks), exempt from the Tier A stale-release rule. */
const NON_REPEATING: ReadonlySet<KeyName> = new Set<KeyName>([
  'leftshift',
  'rightshift',
  'leftctrl',
  'rightctrl',
  'leftalt',
  'rightalt',
  'leftsuper',
  'rightsuper',
  'lefthyper',
  'righthyper',
  'leftmeta',
  'rightmeta',
  'isoshift3',
  'isoshift5',
  'capslock',
  'numlock',
  'scrolllock',
]);

/** Options beyond the contract's `createHeldKeys(inferred, timing)`. */
export interface HeldKeysOptions {
  /**
   * Extra slack added to every inference window, for input that arrives with jitter (SSH: add the
   * round-trip jitter, report 02 §4.2). Default 0.
   */
  readonly extraSlackMs?: number;
}

/**
 * The tracker plus `classify`, which the action tracker uses to tell a Tier B auto-repeat (a legacy
 * 'press' of a key already held) from a real press before feeding it, so actions without
 * `repeat: true` do not fire again while a key is held.
 */
export interface InferringHeldKeys extends HeldKeysTracker {
  /** What `ev` means given the current state: its own action on Tier A, inferred on Tier B. Pure. */
  classify(ev: KeyEvent): KeyAction;
}

interface Hold {
  readonly code: KeyName;
  key: KeyName;
  mods: number;
  source: KeyEvent['source'];
  /** When the current hold started (a fresh tap restarts it). */
  downAt: number;
  /** Last press, repeat (or Tier B press) seen. */
  last: number;
  /** Repeats seen in this hold. */
  repeats: number;
  /** Gap before `last` (undefined for the first press): the first-repeat delay once confirmed. */
  lastGap: number | undefined;
}

/** True when `ev` names a physical key worth tracking (text-only events have no key behind them). */
function trackable(ev: KeyEvent): boolean {
  return ev.code !== 'unidentified';
}

/** Creates a held-key tracker. See the file comment for Tier A versus Tier B (`inferred`). */
export function createHeldKeysTracker(inferred: boolean, timing?: RepeatTiming, options: HeldKeysOptions = {}): InferringHeldKeys {
  const holds = new Map<KeyName, Hold>();
  const extraSlack = Math.max(0, options.extraSlackMs ?? 0);
  let delayMs = clamp(timing?.delayMs ?? HOLD_INFERENCE_DEFAULTS.delayMs, DELAY_RANGE);
  let intervalMs = clamp(timing?.intervalMs ?? HOLD_INFERENCE_DEFAULTS.intervalMs, INTERVAL_RANGE);
  let learned = timing?.learned ?? false;
  /** Tier A: a repeat event was seen, so OS auto-repeat is on and silence means something. */
  let sawRepeat = false;
  /** The most recently pressed key (the one the OS repeats). */
  let newest: KeyName | undefined;

  const learn = (delay: number | undefined, interval: number): void => {
    if (interval < INTERVAL_RANGE[0] || interval > INTERVAL_RANGE[1]) return;
    const rate = learned ? LEARN_RATE : LEARN_RATE_FIRST;
    if (delay !== undefined) {
      if (delay < DELAY_RANGE[0] || delay > DELAY_RANGE[1] || delay <= interval) return;
      delayMs += (delay - delayMs) * rate;
    }
    intervalMs += (interval - intervalMs) * rate;
    if (delay !== undefined) learned = true;
  };

  /** How long a Tier B hold survives without an event. */
  const window = (h: Hold): number =>
    (h.repeats === 0 ? delayMs + HOLD_INFERENCE_DEFAULTS.slackMs : Math.max(MIN_REPEAT_WINDOW_MS, intervalMs * HOLD_INFERENCE_DEFAULTS.intervalMultiplier)) + extraSlack;

  /** Tier A: silence after which the newest (repeating) key counts as released. */
  const staleAfter = (h: Hold): number =>
    Math.max(HOLD_INFERENCE_DEFAULTS.staleReleaseMs, (h.repeats === 0 ? delayMs + HOLD_INFERENCE_DEFAULTS.slackMs : 0) + extraSlack);

  const classifyPress = (h: Hold | undefined, now: number): 'press' | 'repeat' => {
    if (!h) return 'press';
    const gap = now - h.last;
    if (gap > window(h)) return 'press';
    if (h.repeats > 0 || gap < HUMAN_TAP_FLOOR_MS) return 'repeat';
    // Before the first confirmed repeat: a tap, or perhaps the first repeat. Either way it fires.
    return 'press';
  };

  /** Tier B: a press that may be the first auto-repeat of the hold `h` (see the file comment). */
  const maybeFirstRepeat = (h: Hold, now: number): boolean => inferred && h.repeats === 0 && now - h.last >= delayMs * FIRST_REPEAT_FRACTION;

  const release = (h: Hold, now: number): KeyEvent => {
    holds.delete(h.code);
    if (newest === h.code) newest = undefined;
    return { type: 'key', action: 'release', key: h.key, code: h.code, mods: h.mods, source: h.source, time: now };
  };

  const startHold = (ev: KeyEvent, gap: number | undefined): void => {
    holds.delete(ev.code); // re-insert so `held()` stays in press order
    holds.set(ev.code, { code: ev.code, key: ev.key, mods: ev.mods, source: ev.source, downAt: ev.time, last: ev.time, repeats: 0, lastGap: gap });
    newest = ev.code;
  };

  const repeatHold = (h: Hold, now: number): void => {
    const gap = now - h.last;
    if (h.repeats === 1 && h.lastGap !== undefined) {
      learn(h.lastGap, gap); // first repeat confirmed by a second: delay and interval
    } else if (h.repeats === 0 && h.lastGap !== undefined && gap < HUMAN_TAP_FLOOR_MS) {
      // The previous "fresh tap" was really the first repeat (the delay was not learned yet).
      learn(h.lastGap, gap);
      h.repeats = 1;
    } else if (h.repeats >= 2) {
      learn(undefined, gap);
    }
    h.repeats++;
    h.lastGap = gap;
    h.last = now;
  };

  const tracker: InferringHeldKeys = {
    inferred,

    get repeat(): RepeatTiming {
      return { delayMs: Math.round(delayMs), intervalMs: Math.round(intervalMs), learned };
    },

    classify(ev: KeyEvent): KeyAction {
      if (!inferred || ev.action !== 'press' || !trackable(ev)) return ev.action;
      return classifyPress(holds.get(ev.code), ev.time);
    },

    update(ev: KeyEvent): void {
      if (!trackable(ev)) return;
      const h = holds.get(ev.code);
      const action = tracker.classify(ev);
      if (action === 'release') {
        if (h) release(h, ev.time);
        return;
      }
      if (action === 'repeat') {
        if (!inferred) sawRepeat = true;
        if (h) repeatHold(h, ev.time);
        else startHold(ev, undefined); // a repeat whose press we never saw (focus came back mid-hold)
        return;
      }
      // A press. On Tier A a press of a held key means its release was lost: the hold restarts. On
      // Tier B a press about one delay in may be the first repeat: keep the hold, and let the next
      // event decide (repeatHold learns the delay from it if it comes fast).
      if (h && maybeFirstRepeat(h, ev.time)) {
        h.lastGap = ev.time - h.last;
        h.last = ev.time;
        h.key = ev.key;
        h.mods = ev.mods;
        newest = ev.code;
        return;
      }
      startHold(ev, h ? ev.time - h.last : undefined);
    },

    tick(now: number): readonly KeyEvent[] {
      const out: KeyEvent[] = [];
      if (inferred) {
        for (const h of [...holds.values()]) if (now - h.last > window(h)) out.push(release(h, now));
      } else if (sawRepeat && newest !== undefined) {
        const h = holds.get(newest);
        if (h && !NON_REPEATING.has(h.code) && now - h.last > staleAfter(h)) out.push(release(h, now));
      }
      return out;
    },

    releaseAll(now: number): readonly KeyEvent[] {
      return [...holds.values()].map((h) => release(h, now));
    },

    isHeld(code: KeyName): boolean {
      return holds.has(code);
    },

    heldMs(code: KeyName, now: number): number {
      const h = holds.get(code);
      return h ? Math.max(0, now - h.downAt) : 0;
    },

    held(): readonly KeyName[] {
      return [...holds.keys()];
    },
  };
  return tracker;
}

function clamp(v: number, [lo, hi]: readonly [number, number]): number {
  return Math.min(hi, Math.max(lo, v));
}
