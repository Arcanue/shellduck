import { describe, expect, it } from 'vitest';
import { HOLD_INFERENCE_DEFAULTS, type KeyAction } from '../../contracts/index.js';
import { TAP_IMPULSE_MS, createHoldInference, type HoldInference, type HoldPhase } from './hold.js';

/** One recorded key event: the action it fired, the phase the terminal reported, the key and when. */
interface Rec {
  readonly t: number;
  readonly action: string;
  readonly kind: KeyAction;
  readonly code: string;
}

/**
 * What a legacy terminal sends while a key is held for `ms`: one press, then (after the OS delay) one
 * press per interval. Nothing marks the release.
 */
function legacyHold(action: string, code: string, start: number, ms: number, delay: number, interval: number): Rec[] {
  const out: Rec[] = [{ t: start, action, kind: 'press', code }];
  for (let t = start + delay; t <= start + ms; t += interval) out.push({ t, action, kind: 'press', code });
  return out;
}

/** The same hold under the kitty protocol: press, repeats, release. */
function kittyHold(action: string, code: string, start: number, ms: number, delay: number, interval: number): Rec[] {
  const out: Rec[] = [{ t: start, action, kind: 'press', code }];
  for (let t = start + delay; t <= start + ms; t += interval) out.push({ t, action, kind: 'repeat', code });
  out.push({ t: start + ms, action, kind: 'release', code });
  return out;
}

const tap = (action: string, code: string, t: number): Rec => ({ t, action, kind: 'press', code });

/**
 * Replays a recorded stream on a virtual clock, sampling every `stepMs` like a 60 Hz game would:
 * returns the phase timeline (one letter per sample: u t p h) and every tap taken.
 */
function replay(m: HoldInference, recs: readonly Rec[], action: string, untilMs: number, stepMs = 10): { phases: string; taps: { t: number; action: string }[] } {
  const sorted = [...recs].sort((a, b) => a.t - b.t);
  let i = 0;
  let phases = '';
  const taps: { t: number; action: string }[] = [];
  const letter: Record<HoldPhase, string> = { up: 'u', tap: 't', pending: 'p', held: 'h' };
  for (let now = 0; now <= untilMs; now += stepMs) {
    while (i < sorted.length && sorted[i]!.t <= now) {
      const r = sorted[i++]!;
      m.key(r.action, r.kind, r.code, r.t);
    }
    phases += letter[m.phase(action, now)];
    for (const a of m.takeTaps(now)) taps.push({ t: now, action: a });
  }
  return { phases, taps };
}

/** Run-length summary of a phase timeline: 'u0 t0 p120 h…' style, as [letter, startMs] pairs. */
function runs(phases: string, stepMs = 10): [string, number][] {
  const out: [string, number][] = [];
  for (let i = 0; i < phases.length; i++) if (i === 0 || phases[i] !== phases[i - 1]) out.push([phases[i]!, i * stepMs]);
  return out;
}

describe('hold inference on Tier B (no releases), over recorded repeat streams', () => {
  const cases = [
    // name, OS delay, OS interval, timing the machine starts from
    { name: 'macOS fast (225 ms, 30 ms)', delay: 225, interval: 30 },
    { name: 'GNOME/Windows default (500 ms, 33 ms)', delay: 500, interval: 33 },
    { name: 'X11 slow (660 ms, 40 ms), longer than the assumed delay', delay: 660, interval: 40 },
    { name: 'Hyprland (600 ms, 25 Hz)', delay: 600, interval: 40 },
  ] as const;

  for (const c of cases) {
    it(`${c.name}: a hold is tap, pending, then held until the repeats stop; one tap; timing learned`, () => {
      const m = createHoldInference({ inferred: true });
      const { phases, taps } = replay(m, legacyHold('up', 'w', 100, 1500, c.delay, c.interval), 'up', 2600);
      const r = runs(phases);
      // Up, then the tap impulse at the press.
      expect(r[0]).toEqual(['u', 0]);
      expect(r[1]).toEqual(['t', 100]);
      // Never held before the first repeat could have been seen, and held soon after it.
      const heldAt = r.find(([p]) => p === 'h')![1];
      expect(heldAt).toBeGreaterThanOrEqual(100 + c.delay);
      expect(heldAt).toBeLessThanOrEqual(100 + c.delay + c.interval + 10);
      // Held without a gap until the repeats stop, then up within the repeat window.
      const lastRepeat = 100 + c.delay + Math.floor((1500 - c.delay) / c.interval) * c.interval;
      const upAt = r[r.length - 1]!;
      expect(upAt[0]).toBe('u');
      expect(upAt[1]).toBeGreaterThan(lastRepeat);
      expect(upAt[1]).toBeLessThanOrEqual(lastRepeat + c.interval * HOLD_INFERENCE_DEFAULTS.intervalMultiplier + 20);
      expect(phases.slice((heldAt + c.interval * 2) / 10, lastRepeat / 10)).toMatch(/^h+$/);
      // Auto-repeat never counts as a tap: exactly the one at the press.
      expect(taps).toEqual([{ t: 100, action: 'up' }]);
      expect(m.timing.learned).toBe(true);
      expect(Math.abs(m.timing.delayMs - c.delay)).toBeLessThanOrEqual(1);
      expect(Math.abs(m.timing.intervalMs - c.interval)).toBeLessThanOrEqual(1);
      // Mid-hold the hold dates from the press, not from the first repeat.
      const mid = createHoldInference({ inferred: true });
      replay(mid, legacyHold('up', 'w', 100, 1500, c.delay, c.interval), 'up', 100 + c.delay + 100);
      expect(mid.downMs('up', 100 + c.delay + 100)).toBe(c.delay + 100);
    });
  }

  it('a tap is a tap: a short impulse, then pending, then up after delay + slack; one tap at once', () => {
    const m = createHoldInference({ inferred: true });
    const { phases, taps } = replay(m, [tap('up', 'w', 100)], 'up', 1000);
    expect(runs(phases)).toEqual([
      ['u', 0],
      ['t', 100],
      ['p', 100 + TAP_IMPULSE_MS + 10],
      ['u', 100 + HOLD_INFERENCE_DEFAULTS.delayMs + HOLD_INFERENCE_DEFAULTS.slackMs + 10],
    ]);
    expect(taps).toEqual([{ t: 100, action: 'up' }]);
  });

  it('the first-repeat delay: with learned timing, a hold confirms at the learned delay', () => {
    const m = createHoldInference({ inferred: true, timing: { delayMs: 250, intervalMs: 30, learned: true } });
    const { phases } = replay(m, legacyHold('up', 'w', 0, 1000, 250, 30), 'up', 1200);
    const r = runs(phases);
    expect(r.slice(0, 3)).toEqual([
      ['t', 0],
      ['p', TAP_IMPULSE_MS + 10],
      ['t', 250],
    ]);
    expect(r[3]).toEqual(['h', 280]);
    // A learned short delay makes a lone tap end sooner: 250 + 80 slack.
    const t2 = createHoldInference({ inferred: true, timing: { delayMs: 250, intervalMs: 30, learned: true } });
    expect(runs(replay(t2, [tap('up', 'w', 0)], 'up', 600).phases).at(-1)).toEqual(['u', 340]);
  });

  it('rhythmic taps at 3 Hz and a fast double tap all count, each once', () => {
    const m = createHoldInference({ inferred: true });
    const recs = [tap('up', 'w', 0), tap('up', 'w', 333), tap('up', 'w', 666), tap('up', 'w', 1000), tap('up', 'w', 1100)];
    const { taps } = replay(m, recs, 'up', 2000);
    expect(taps.map((x) => x.action)).toEqual(['up', 'up', 'up', 'up', 'up']);
    // Re-presses of a key still down wait one repeat window to prove they are taps.
    expect(taps.map((x) => x.t)).toEqual([0, 430, 760, 1090, 1190]);
  });

  it('two keys alternating: the older key goes silent and ends; each press is one tap, in order', () => {
    const m = createHoldInference({ inferred: true, timing: { delayMs: 300, intervalMs: 30, learned: true } });
    // Hold W (up); at 600 ms press A (left) too: only A repeats from then on, W goes quiet.
    const recs = [...legacyHold('up', 'w', 0, 600, 300, 30), ...legacyHold('left', 'a', 610, 800, 300, 30)];
    const up = replay(m, recs, 'up', 1600);
    expect(up.taps.map((x) => x.action)).toEqual(['up', 'left']);
    const upRuns = runs(up.phases);
    expect(upRuns.at(-1)![0]).toBe('u');
    expect(upRuns.at(-1)![1]).toBeLessThanOrEqual(600 + 30 * 2.5 + 10);
    const m2 = createHoldInference({ inferred: true, timing: { delayMs: 300, intervalMs: 30, learned: true } });
    const left = runs(replay(m2, recs, 'left', 1600).phases);
    expect(left.map(([p]) => p)).toEqual(['u', 't', 'p', 't', 'h', 'u']);
  });

  it('focus loss: releaseAll ends every hold and drops taps not yet confirmed', () => {
    const m = createHoldInference({ inferred: true });
    m.key('up', 'press', 'w', 0);
    m.key('left', 'press', 'a', 10);
    expect(m.takeTaps(20)).toEqual(['up', 'left']);
    m.key('up', 'press', 'w', 400); // ambiguous re-press, not confirmed yet
    m.releaseAll();
    expect(m.phase('up', 410)).toBe('up');
    expect(m.phase('left', 410)).toBe('up');
    expect(m.takeTaps(1000)).toEqual([]);
    // After focus returns, a press is a fresh tap again, counted at once.
    m.key('up', 'press', 'w', 1200);
    expect(m.takeTaps(1200)).toEqual(['up']);
  });

  it('a key the host says is no longer held ends at once', () => {
    const m = createHoldInference({ inferred: true });
    m.key('up', 'press', 'w', 0);
    m.release('up');
    expect(m.phase('up', 10)).toBe('up');
  });

  it('pending moves only when asked to (the optimistic bridge)', () => {
    const m = createHoldInference({ inferred: true });
    m.key('up', 'press', 'w', 0);
    expect(m.active('up', 200)).toBe(false);
    expect(m.active('up', 200, true)).toBe(true);
    expect(m.active('up', 50)).toBe(true);
  });

  it('extra slack lengthens every window (SSH jitter)', () => {
    const m = createHoldInference({ inferred: true, extraSlackMs: 100 });
    m.key('up', 'press', 'w', 0);
    expect(m.phase('up', HOLD_INFERENCE_DEFAULTS.delayMs + HOLD_INFERENCE_DEFAULTS.slackMs + 50)).toBe('pending');
    expect(m.phase('up', HOLD_INFERENCE_DEFAULTS.delayMs + HOLD_INFERENCE_DEFAULTS.slackMs + 101)).toBe('up');
  });
});

describe('hold inference with real releases (Tier A): never inferred', () => {
  it('press is held at once, repeats change nothing, the release ends it; one tap', () => {
    const m = createHoldInference({ inferred: false });
    const { phases, taps } = replay(m, kittyHold('up', 'w', 100, 900, 250, 30), 'up', 1500);
    expect(runs(phases)).toEqual([
      ['u', 0],
      ['h', 100],
      ['u', 1000],
    ]);
    expect(taps).toEqual([{ t: 100, action: 'up' }]);
    expect(m.timing.learned).toBe(false);
  });

  it('a held key never times out without a release (no inference), and a tap between samples still counts', () => {
    const m = createHoldInference({ inferred: false });
    m.key('up', 'press', 'w', 0);
    expect(m.phase('up', 60_000)).toBe('held');
    m.key('left', 'press', 'a', 100);
    m.releaseCode('a', 105);
    expect(m.phase('left', 110)).toBe('up');
    expect(m.takeTaps(110)).toEqual(['up', 'left']);
  });

  it('two keys at once are both held (diagonals work)', () => {
    const m = createHoldInference({ inferred: false });
    m.key('up', 'press', 'w', 0);
    m.key('left', 'press', 'a', 5);
    expect([m.phase('up', 100), m.phase('left', 100)]).toEqual(['held', 'held']);
    m.key('up', 'release', 'w', 200);
    expect([m.phase('up', 210), m.phase('left', 210)]).toEqual(['up', 'held']);
  });

  it('a repeat whose press was missed (focus came back mid-hold) starts the hold without a tap', () => {
    const m = createHoldInference({ inferred: false });
    m.key('up', 'repeat', 'w', 50);
    expect(m.phase('up', 60)).toBe('held');
    expect(m.takeTaps(60)).toEqual([]);
  });
});
