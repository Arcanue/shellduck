import { describe, expect, it } from 'vitest';
import { manualClock } from './clock.js';
import type { PreciseClock } from './clock.js';
import { tickedClock, type Ticker } from './win-clock.js';

/** A manual clock whose timers fire only on whole `tick`s, as Windows' do. */
function coarse(tick = 15.625): { clock: PreciseClock; advanceTo(t: number): void; now(): number } {
  const m = manualClock();
  const up = (t: number): number => Math.ceil(t / tick) * tick;
  return {
    clock: { now: m.now, at: (d, f) => m.at(d <= m.now() ? d : up(d), f), atPrecise: (d, f) => m.at(d, f) },
    advanceTo: m.advanceTo,
    now: m.now,
  };
}

/** Runs a 30 fps loop for `ms`; the fake helper answers on time once `helper` says so. */
function loop(ms: number, helper: 'good' | 'silent' | 'dies'): { late: number[]; starts: number; closed: () => number } {
  const c = coarse();
  let starts = 0;
  let closes = 0;
  let pulseAt = Number.POSITIVE_INFINITY;
  let pulse = (): void => {};
  let ended = (): void => {};
  const clock = tickedClock(c.clock, (onPulse, onEnd): Ticker => {
    starts++;
    pulse = onPulse;
    ended = onEnd;
    if (helper === 'good') pulseAt = c.now() + 1;
    return { wait: (us) => void (helper === 'good' && (pulseAt = c.now() + us / 1000)), close: () => void closes++ };
  });
  const late: number[] = [];
  let next = 1000 / 30;
  const tick = (): void => {
    late.push(c.now() - next);
    next += 1000 / 30;
    clock.at(next, tick);
  };
  clock.at(next, tick);
  for (let t = 0; t < ms; t += 0.25) {
    if (pulseAt <= t) {
      pulseAt = Number.POSITIVE_INFINITY;
      c.advanceTo(t);
      pulse();
    }
    c.advanceTo(t);
    if (helper === 'dies' && starts === 1 && t > ms / 2) {
      helper = 'silent';
      ended();
    }
  }
  return { late, starts, closed: () => closes };
}

describe('tickedClock', () => {
  it('hits frame deadlines through the helper once timers are frequent', () => {
    const r = loop(3000, 'good');
    expect(r.starts).toBe(1);
    expect(Math.max(...r.late.slice(0, 10))).toBeGreaterThan(5);
    expect(Math.max(...r.late.slice(20))).toBeLessThan(0.6);
    expect(Math.min(...r.late)).toBeGreaterThanOrEqual(0);
    expect(r.late.length).toBeGreaterThan(86);
  });

  it.each(['silent', 'dies'] as const)('runs every frame once with a helper that is %s', (helper) => {
    const r = loop(3000, helper);
    expect(r.starts).toBe(1);
    expect(r.late.length).toBeGreaterThan(80);
    expect(Math.max(...r.late)).toBeLessThan(16);
  });

  it('starts nothing for a few timers or long ones, and a cancelled timer never runs', () => {
    const c = coarse();
    let starts = 0;
    const clock = tickedClock(c.clock, () => (starts++, { wait() {}, close() {} }));
    let ran = 0;
    for (let i = 0; i < 100; i++) clock.at(c.now() + 500, () => ran++);
    clock.at(c.now() + 10, () => (ran += 1000))();
    c.advanceTo(600);
    expect({ starts, ran }).toEqual({ starts: 0, ran: 100 });
  });
});
