import { describe, expect, it } from 'vitest';
import { MANUAL_CLOCK_MAX_FIRES, isPreciseClock, manualClock, systemClock } from './clock.js';

describe('manualClock()', () => {
  it('starts at the given time and only moves when told to', () => {
    const clock = manualClock(100);
    expect(clock.now()).toBe(100);
    clock.advance(5);
    expect(clock.now()).toBe(105);
    clock.advanceTo(50);
    expect(clock.now()).toBe(105);
    expect(manualClock().now()).toBe(0);
  });

  it('fires due timers in deadline order, ties in arming order, with now() at the deadline', () => {
    const clock = manualClock();
    const log: string[] = [];
    clock.at(30, () => log.push(`c@${clock.now()}`));
    clock.at(10, () => log.push(`a@${clock.now()}`));
    clock.at(10, () => log.push(`b@${clock.now()}`));
    clock.at(31, () => log.push('late'));
    clock.advance(30);
    expect(log).toEqual(['a@10', 'b@10', 'c@30']);
    expect(clock.now()).toBe(30);
    expect(clock.pending).toBe(1);
    expect(clock.nextDeadline).toBe(31);
  });

  it('cancels timers', () => {
    const clock = manualClock();
    let fired = false;
    const cancel = clock.at(5, () => {
      fired = true;
    });
    cancel();
    clock.advance(10);
    expect(fired).toBe(false);
    expect(clock.pending).toBe(0);
  });

  it('fires timers armed by callbacks within the same advance when they fall due', () => {
    const clock = manualClock();
    const times: number[] = [];
    const tick = (): void => {
      times.push(clock.now());
      if (times.length < 5) clock.at(clock.now() + 10, tick);
    };
    clock.at(10, tick);
    clock.advance(35);
    expect(times).toEqual([10, 20, 30]);
    clock.advance(100);
    expect(times).toEqual([10, 20, 30, 40, 50]);
  });

  it('fires past deadlines on the next flush, never inside at()', () => {
    const clock = manualClock(50);
    let fired = 0;
    clock.at(10, () => fired++);
    expect(fired).toBe(0);
    clock.flush();
    expect(fired).toBe(1);
    expect(clock.now()).toBe(50);
  });

  it('runNext() jumps to the earliest timer', () => {
    const clock = manualClock();
    const log: number[] = [];
    clock.at(40, () => log.push(40));
    clock.at(20, () => log.push(20));
    expect(clock.runNext()).toBe(true);
    expect(clock.now()).toBe(20);
    expect(clock.runNext()).toBe(true);
    expect(clock.runNext()).toBe(false);
    expect(log).toEqual([20, 40]);
  });

  it('stall() moves time without firing, so timers fire late on the next flush', () => {
    const clock = manualClock();
    const seen: number[] = [];
    clock.at(10, () => seen.push(clock.now()));
    clock.stall(100);
    expect(seen).toEqual([]);
    clock.flush();
    expect(seen).toEqual([100]);
  });

  it('fails loudly on a timer that keeps re-arming at the current time', () => {
    const clock = manualClock();
    const spin = (): void => {
      clock.at(clock.now(), spin);
    };
    clock.at(0, spin);
    expect(() => clock.flush()).toThrow(/runaway/);
    expect(MANUAL_CLOCK_MAX_FIRES).toBeGreaterThan(1000);
  });

  it('rejects negative moves', () => {
    const clock = manualClock();
    expect(() => clock.advance(-1)).toThrow(RangeError);
    expect(() => clock.stall(Number.NaN)).toThrow(RangeError);
  });

  it('is not a precise clock', () => {
    expect(isPreciseClock(manualClock())).toBe(false);
  });
});

describe('systemClock()', () => {
  it('reads performance.now() and supports precise deadlines', () => {
    const clock = systemClock();
    const before = performance.now();
    const t = clock.now();
    expect(t).toBeGreaterThanOrEqual(before);
    expect(t).toBeLessThanOrEqual(performance.now());
    expect(isPreciseClock(clock)).toBe(true);
  });

  it('fires absolute deadlines in order', async () => {
    const clock = systemClock();
    const start = clock.now();
    const order: number[] = [];
    await new Promise<void>((resolve) => {
      clock.at(start + 12, () => {
        order.push(2);
        resolve();
      });
      clock.at(start + 4, () => order.push(1));
    });
    expect(order).toEqual([1, 2]);
    // setTimeout can wake a hair early against performance.now() (libuv's cached loop time); the
    // loop tolerates that, but it is never early by a whole millisecond.
    expect(clock.now()).toBeGreaterThanOrEqual(start + 11);
  });

  it('fires a past deadline on the next turn, not synchronously', async () => {
    const clock = systemClock();
    let fired = false;
    clock.at(clock.now() - 100, () => {
      fired = true;
    });
    expect(fired).toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(fired).toBe(true);
  });

  it('cancels pending timers', async () => {
    const clock = systemClock();
    let fired = 0;
    clock.at(clock.now() + 2, () => fired++)();
    clock.at(clock.now() - 1, () => fired++)();
    clock.atPrecise(clock.now() + 3, () => fired++)();
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(fired).toBe(0);
  });

  it('atPrecise() never fires before its deadline', async () => {
    const clock = systemClock();
    for (const offset of [0.2, 3, 6]) {
      const deadline = clock.now() + offset;
      const firedAt = await new Promise<number>((resolve) => {
        clock.atPrecise(deadline, () => resolve(clock.now()), 2);
      });
      expect(firedAt).toBeGreaterThanOrEqual(deadline);
    }
  });

  it('atPrecise() with a past deadline still fires asynchronously', async () => {
    const clock = systemClock();
    let fired = false;
    clock.atPrecise(clock.now() - 5, () => {
      fired = true;
    });
    expect(fired).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 2));
    expect(fired).toBe(true);
  });
});
