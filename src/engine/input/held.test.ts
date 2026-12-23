import { describe, expect, it } from 'vitest';
import { HOLD_INFERENCE_DEFAULTS, Mod, type KeyEvent } from '../contracts/index.js';
import { HUMAN_TAP_FLOOR_MS, MIN_REPEAT_WINDOW_MS, createHeldKeysTracker } from './held.js';

const ev = (code: string, action: KeyEvent['action'], time: number, over: Partial<KeyEvent> = {}): KeyEvent => ({
  type: 'key',
  action,
  key: code,
  code,
  mods: 0,
  source: over.source ?? 'kitty',
  time,
  ...over,
});

const D = HOLD_INFERENCE_DEFAULTS;

describe('Tier A (real release events)', () => {
  it('tracks presses and releases exactly, in press order', () => {
    const h = createHeldKeysTracker(false);
    h.update(ev('w', 'press', 0));
    h.update(ev('a', 'press', 10));
    expect(h.held()).toEqual(['w', 'a']);
    expect(h.isHeld('w')).toBe(true);
    expect(h.heldMs('w', 250)).toBe(250);
    h.update(ev('w', 'release', 300));
    expect(h.held()).toEqual(['a']);
    expect(h.heldMs('w', 400)).toBe(0);
    expect(h.inferred).toBe(false);
  });

  it('holds a key whose press it never saw once a repeat arrives', () => {
    const h = createHeldKeysTracker(false);
    h.update(ev('d', 'repeat', 100));
    expect(h.isHeld('d')).toBe(true);
  });

  it('restarts a hold when a press arrives for a key already held (its release was lost)', () => {
    const h = createHeldKeysTracker(false);
    h.update(ev('w', 'press', 0));
    h.update(ev('w', 'press', 500));
    expect(h.heldMs('w', 600)).toBe(100);
  });

  it('releases everything on releaseAll, with synthesized release events in press order', () => {
    const h = createHeldKeysTracker(false);
    h.update(ev('w', 'press', 0, { key: 'z', mods: Mod.Shift }));
    h.update(ev('space', 'press', 5));
    const out = h.releaseAll(50);
    expect(out).toEqual([
      { type: 'key', action: 'release', key: 'z', code: 'w', mods: Mod.Shift, source: 'kitty', time: 50 },
      { type: 'key', action: 'release', key: 'space', code: 'space', mods: 0, source: 'kitty', time: 50 },
    ]);
    expect(h.held()).toEqual([]);
  });

  it('never tracks text-only events', () => {
    const h = createHeldKeysTracker(false);
    h.update(ev('unidentified', 'press', 0, { text: '日' }));
    expect(h.held()).toEqual([]);
  });

  it('classifies events as the terminal reported them', () => {
    const h = createHeldKeysTracker(false);
    h.update(ev('w', 'press', 0));
    expect(h.classify(ev('w', 'press', 10))).toBe('press');
    expect(h.classify(ev('w', 'repeat', 10))).toBe('repeat');
  });

  describe('stale-release safety net', () => {
    it('releases the newest key after staleReleaseMs of silence once auto-repeat has been seen', () => {
      const h = createHeldKeysTracker(false);
      h.update(ev('w', 'press', 0));
      h.update(ev('w', 'repeat', 500));
      h.update(ev('w', 'repeat', 530));
      expect(h.tick(530 + D.staleReleaseMs)).toEqual([]);
      expect(h.tick(531 + D.staleReleaseMs)).toMatchObject([{ action: 'release', code: 'w' }]);
    });

    it('never releases an older key the OS stopped repeating', () => {
      const h = createHeldKeysTracker(false);
      h.update(ev('w', 'press', 0));
      h.update(ev('w', 'repeat', 500));
      h.update(ev('space', 'press', 600)); // W is still down but goes quiet
      h.update(ev('space', 'release', 650));
      expect(h.tick(10_000)).toEqual([]);
      expect(h.isHeld('w')).toBe(true);
    });

    it('never releases modifier keys, which do not auto-repeat', () => {
      const h = createHeldKeysTracker(false);
      h.update(ev('a', 'repeat', 0));
      h.update(ev('leftshift', 'press', 10, { mods: Mod.Shift }));
      expect(h.tick(60_000)).toEqual([]);
      expect(h.isHeld('leftshift')).toBe(true);
    });

    it('does nothing until a repeat has been seen (auto-repeat may be off)', () => {
      const h = createHeldKeysTracker(false);
      h.update(ev('w', 'press', 0));
      expect(h.tick(60_000)).toEqual([]);
    });

    it('waits at least the repeat delay before the first repeat', () => {
      const h = createHeldKeysTracker(false, { delayMs: 1500, intervalMs: 30, learned: true });
      h.update(ev('x', 'repeat', 0)); // auto-repeat is on
      h.update(ev('x', 'release', 10));
      h.update(ev('w', 'press', 100));
      expect(h.tick(100 + 1500)).toEqual([]);
      expect(h.tick(100 + 1500 + D.slackMs + 1)).toHaveLength(1);
    });
  });

  it('learns the repeat timing from real repeat events', () => {
    const h = createHeldKeysTracker(false);
    h.update(ev('j', 'press', 0));
    h.update(ev('j', 'repeat', 420));
    h.update(ev('j', 'repeat', 450));
    expect(h.repeat).toEqual({ delayMs: 420, intervalMs: 30, learned: true });
  });
});

describe('Tier B (inferred from auto-repeat)', () => {
  /** A legacy press (every Tier B event is a press). */
  const tap = (code: string, time: number): KeyEvent => ev(code, 'press', time, { source: 'legacy' });

  /** Feeds a hold: press at t0, first repeat after `delay`, then repeats every `interval` until `until`. */
  function hold(h: ReturnType<typeof createHeldKeysTracker>, code: string, t0: number, delay: number, interval: number, until: number): string[] {
    const kinds: string[] = [];
    for (let t = t0; t <= until; t = t === t0 ? t0 + delay : t + interval) {
      const e = tap(code, t);
      kinds.push(h.classify(e));
      h.update(e);
      expect(h.tick(t)).toEqual([]);
    }
    return kinds;
  }

  it('starts a hold on press and releases it when no repeat comes within delay + slack', () => {
    const h = createHeldKeysTracker(true);
    h.update(tap('w', 0));
    expect(h.isHeld('w')).toBe(true);
    expect(h.tick(D.delayMs + D.slackMs)).toEqual([]);
    expect(h.tick(D.delayMs + D.slackMs + 1)).toMatchObject([{ type: 'key', action: 'release', code: 'w', source: 'legacy' }]);
    expect(h.isHeld('w')).toBe(false);
  });

  it('keeps a key held through auto-repeat and releases it about one interval window after the last repeat', () => {
    const h = createHeldKeysTracker(true);
    const kinds = hold(h, 'w', 0, 500, 33, 1000);
    // The first repeat could be a tap and counts as a press; the hold carries on through it.
    expect(kinds.slice(0, 2)).toEqual(['press', 'press']);
    expect(kinds.slice(2).every((k) => k === 'repeat')).toBe(true);
    expect(h.heldMs('w', 1000)).toBe(1000);
    const last = 500 + 33 * Math.floor(500 / 33);
    const windowMs = Math.max(MIN_REPEAT_WINDOW_MS, 33 * D.intervalMultiplier);
    expect(h.tick(last + windowMs - 1)).toEqual([]);
    expect(h.tick(last + windowMs + 1)).toHaveLength(1);
  });

  it('learns the player’s delay and interval, and reports them', () => {
    const h = createHeldKeysTracker(true);
    expect(h.repeat.learned).toBe(false);
    hold(h, 'w', 0, 500, 33, 700);
    expect(h.repeat).toMatchObject({ delayMs: 500, intervalMs: 33, learned: true });
  });

  it('tells a quick double tap from auto-repeat', () => {
    const h = createHeldKeysTracker(true);
    h.update(tap('space', 0));
    const second = tap('space', 150);
    expect(h.classify(second)).toBe('press');
    h.update(second);
    expect(h.heldMs('space', 200)).toBe(50);
  });

  it('learns a short OS delay even though its first repeat looked like a tap', () => {
    const h = createHeldKeysTracker(true); // default delay 550: a 225 ms first repeat looks like a tap
    expect(h.classify(tap('k', 0))).toBe('press');
    h.update(tap('k', 0));
    expect(h.classify(tap('k', 225))).toBe('press');
    h.update(tap('k', 225));
    expect(h.classify(tap('k', 255))).toBe('repeat'); // 30 ms: no human taps that fast
    h.update(tap('k', 255));
    expect(h.repeat).toMatchObject({ delayMs: 225, intervalMs: 30, learned: true });
    // The next hold: its first repeat still fires (it could be a tap), the stream after it does not.
    h.releaseAll(1000);
    h.update(tap('k', 2000));
    expect(h.classify(tap('k', 2225))).toBe('press');
    h.update(tap('k', 2225));
    expect(h.classify(tap('k', 2255))).toBe('repeat');
    h.update(tap('k', 2255));
    expect(h.heldMs('k', 2255)).toBe(255);
  });

  it('a press about one delay in fires but keeps the hold, and only a fast follow-up makes it a repeat (regression)', () => {
    for (let gap = 300; gap <= 700; gap += 50) {
      const h = createHeldKeysTracker(true);
      h.update(tap('space', 0));
      expect(h.classify(tap('space', gap)), `gap ${gap}`).toBe('press');
      h.update(tap('space', gap));
      // A third tap a whole gap later is a press again: nothing about the rhythm looks like repeat.
      expect(h.classify(tap('space', 2 * gap)), `gap ${gap}`).toBe('press');
    }
  });

  it('treats events closer than the human tap floor as repeats', () => {
    const h = createHeldKeysTracker(true);
    h.update(tap('x', 0));
    expect(h.classify(tap('x', HUMAN_TAP_FLOOR_MS - 1))).toBe('repeat');
  });

  it('treats a press after the window as a fresh press even before tick() ran', () => {
    const h = createHeldKeysTracker(true);
    h.update(tap('x', 0));
    expect(h.classify(tap('x', 5000))).toBe('press');
  });

  it('cannot see two keys at once: the older key is released once it stops repeating', () => {
    const h = createHeldKeysTracker(true, { delayMs: 500, intervalMs: 30, learned: true });
    hold(h, 'w', 0, 500, 30, 590);
    h.update(tap('space', 600)); // W is still physically down, but only Space repeats now
    const windowMs = Math.max(MIN_REPEAT_WINDOW_MS, 30 * D.intervalMultiplier);
    expect(h.tick(590 + windowMs + 1)).toMatchObject([{ code: 'w' }]);
    expect(h.isHeld('space')).toBe(true);
  });

  it('ignores implausible timing samples', () => {
    const h = createHeldKeysTracker(true, { delayMs: 500, intervalMs: 30, learned: true });
    h.update(tap('q', 0));
    h.update(tap('q', 5)); // a bounce: too short to be a delay
    h.update(tap('q', 10));
    expect(h.repeat).toEqual({ delayMs: 500, intervalMs: 30, learned: true });
  });

  it('starts from learned timing passed in from the profile', () => {
    const h = createHeldKeysTracker(true, { delayMs: 300, intervalMs: 20, learned: true });
    h.update(tap('w', 0));
    expect(h.tick(300 + D.slackMs)).toEqual([]);
    expect(h.tick(300 + D.slackMs + 1)).toHaveLength(1);
    expect(h.repeat).toEqual({ delayMs: 300, intervalMs: 20, learned: true });
  });

  it('widens every window by extraSlackMs (SSH jitter)', () => {
    const h = createHeldKeysTracker(true, undefined, { extraSlackMs: 100 });
    h.update(tap('w', 0));
    expect(h.tick(D.delayMs + D.slackMs + 100)).toEqual([]);
    expect(h.tick(D.delayMs + D.slackMs + 101)).toHaveLength(1);
  });

  it('releases everything on focus loss (releaseAll)', () => {
    const h = createHeldKeysTracker(true);
    h.update(tap('a', 0));
    h.update(tap('b', 1));
    expect(h.releaseAll(2).map((e) => e.code)).toEqual(['a', 'b']);
    expect(h.tick(10_000)).toEqual([]);
  });

  it('passes repeats and releases through when a terminal does send them', () => {
    const h = createHeldKeysTracker(true);
    h.update(tap('a', 0));
    expect(h.classify(ev('a', 'release', 10))).toBe('release');
    h.update(ev('a', 'release', 10));
    expect(h.isHeld('a')).toBe(false);
  });
});
