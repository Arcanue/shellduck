import { describe, expect, it } from 'vitest';

import { createFrameScheduler } from './scheduler.js';

/** A fake clock and timer queue. */
function fakeTimers() {
  let now = 0;
  const timers: { at: number; cb: () => void; id: number }[] = [];
  let nextId = 1;
  return {
    now: () => now,
    setTimer: (cb: () => void, ms: number) => {
      const id = nextId++;
      timers.push({ at: now + ms, cb, id });
      return id;
    },
    clearTimer: (h: unknown) => {
      const i = timers.findIndex((t) => t.id === h);
      if (i >= 0) timers.splice(i, 1);
    },
    advance(ms: number): void {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (next === undefined || next.at > end) break;
        timers.shift();
        now = next.at;
        next.cb();
      }
      now = end;
    },
    get count() {
      return timers.length;
    },
  };
}

describe('frame scheduler', () => {
  it('coalesces requests into one frame and respects the frame budget', () => {
    const t = fakeTimers();
    let frames = 0;
    const s = createFrameScheduler({ frame: () => (frames++, false), minFrameMs: 16, now: t.now, setTimer: t.setTimer, clearTimer: t.clearTimer });
    s.request();
    s.request();
    s.request();
    expect(s.pending).toBe(true);
    t.advance(0);
    expect(frames).toBe(1);
    s.request();
    t.advance(10);
    expect(frames).toBe(1);
    t.advance(6);
    expect(frames).toBe(2);
    expect(s.pending).toBe(false);
  });

  it('keeps frames coming while the frame says it animates', () => {
    const t = fakeTimers();
    let left = 3;
    const s = createFrameScheduler({ frame: () => --left > 0, minFrameMs: 10, now: t.now, setTimer: t.setTimer, clearTimer: t.clearTimer });
    s.request();
    t.advance(100);
    expect(s.frames).toBe(3);
    expect(s.pending).toBe(false);
  });

  it('paints urgent requests in a microtask, skipping the wait', async () => {
    const t = fakeTimers();
    const s = createFrameScheduler({ frame: () => false, minFrameMs: 1000, now: t.now, setTimer: t.setTimer, clearTimer: t.clearTimer });
    s.request();
    t.advance(0);
    s.request();
    s.request(true);
    await Promise.resolve();
    expect(s.frames).toBe(2);
    expect(t.count).toBe(0);
  });

  it('stops after dispose', () => {
    const t = fakeTimers();
    const s = createFrameScheduler({ frame: () => true, now: t.now, setTimer: t.setTimer, clearTimer: t.clearTimer });
    s.request();
    s.dispose();
    t.advance(100);
    expect(s.frames).toBe(0);
    s.request();
    expect(s.pending).toBe(false);
  });
});
