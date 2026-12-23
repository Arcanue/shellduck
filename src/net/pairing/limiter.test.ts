/** The pairing limits on a clock moved by hand. */

import { describe, expect, it } from 'vitest';
import { manualClock } from '../crypto/testing.js';
import { createAttemptLimiter, createFloodGate } from './limiter.js';

describe('createAttemptLimiter', () => {
  it('allows max attempts in any window, however they are spread', () => {
    const clock = manualClock(0);
    const limiter = createAttemptLimiter({ max: 3, windowMs: 1000 });
    expect(limiter.take(0)).not.toBeNull();
    expect(limiter.take(400)).not.toBeNull();
    expect(limiter.take(900)).not.toBeNull();
    expect(limiter.canTake(999)).toBe(false);
    expect(limiter.take(999)).toBeNull();
    expect(limiter.used(999)).toBe(3);
    expect(limiter.freeAt(999)).toBe(1000);
    // No fixed buckets: at t = 1000 only the try from t = 0 has aged out.
    expect(limiter.take(1000)).not.toBeNull();
    expect(limiter.take(1000)).toBeNull();
    expect(limiter.freeAt(1000)).toBe(1400);
    expect(limiter.take(1399)).toBeNull();
    expect(limiter.take(1400)).not.toBeNull();
    void clock;
  });

  it('never allows more than max in any window (checked against a brute-force count)', () => {
    const limiter = createAttemptLimiter({ max: 5, windowMs: 700 });
    const taken: number[] = [];
    let state = 12345;
    let now = 0;
    for (let i = 0; i < 5000; i++) {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      now += state % 90;
      if (limiter.take(now) !== null) taken.push(now);
      const inWindow = taken.filter((t) => now - t < 700).length;
      expect(inWindow).toBeLessThanOrEqual(5);
      expect(limiter.used(now)).toBe(inWindow);
    }
    expect(taken.length).toBeGreaterThan(1000);
  });

  it('gives a refunded attempt back, and only that one', () => {
    const limiter = createAttemptLimiter({ max: 2, windowMs: 1000 });
    const a = limiter.take(0);
    const b = limiter.take(1);
    expect(limiter.take(2)).toBeNull();
    limiter.refund(a!);
    limiter.refund(a!);
    limiter.refund(9999);
    expect(limiter.used(2)).toBe(1);
    expect(limiter.take(2)).not.toBeNull();
    expect(limiter.take(2)).toBeNull();
    expect(b).not.toBe(a);
  });

  it('a clock that jumps backwards frees nothing early', () => {
    const limiter = createAttemptLimiter({ max: 2, windowMs: 1000 });
    limiter.take(50_000);
    limiter.take(50_100);
    // The clock is set back an hour: both tries still count, for a full window from "now".
    expect(limiter.take(10_000)).toBeNull();
    expect(limiter.freeAt(10_000)).toBe(11_000);
    expect(limiter.take(10_999)).toBeNull();
    expect(limiter.take(11_000)).not.toBeNull();
  });

  it('refuses nonsense limits', () => {
    expect(() => createAttemptLimiter({ max: 0, windowMs: 1000 })).toThrow(RangeError);
    expect(() => createAttemptLimiter({ max: 1.5, windowMs: 1000 })).toThrow(RangeError);
    expect(() => createAttemptLimiter({ max: 1, windowMs: 0 })).toThrow(RangeError);
    expect(() => createAttemptLimiter({ max: 1, windowMs: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });
});

describe('createFloodGate', () => {
  it('lets a burst of perSecond through, then perSecond each second', () => {
    const gate = createFloodGate(10);
    let passed = 0;
    for (let i = 0; i < 100; i++) if (gate.pass(0)) passed++;
    expect(passed).toBe(10);
    expect(gate.pass(50)).toBe(false);
    expect(gate.pass(100)).toBe(true);
    expect(gate.pass(100)).toBe(false);
    // Over a long stretch the rate holds.
    passed = 0;
    for (let t = 1000; t < 11_000; t += 5) if (gate.pass(t)) passed++;
    expect(passed).toBeGreaterThanOrEqual(99);
    expect(passed).toBeLessThanOrEqual(110);
  });

  it('a clock that goes backwards adds nothing', () => {
    const gate = createFloodGate(2);
    expect([gate.pass(5000), gate.pass(5000), gate.pass(5000)]).toEqual([true, true, false]);
    expect(gate.pass(1000)).toBe(false);
    expect(gate.pass(4999)).toBe(false);
    expect(gate.pass(5500)).toBe(true);
  });

  it('refuses a limit below one a second', () => {
    expect(() => createFloodGate(0)).toThrow(RangeError);
    expect(() => createFloodGate(Number.NaN)).toThrow(RangeError);
  });
});
