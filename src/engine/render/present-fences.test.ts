import { describe, expect, it } from 'vitest';
import { FenceTracker } from './present-fences.js';

describe('FenceTracker', () => {
  it('matches replies to written frames in FIFO order and measures latency', () => {
    const f = new FenceTracker();
    f.add(1, 100);
    f.add(2, 110);
    expect(f.outstanding).toBe(2);
    expect(f.ack(130, 2)).toEqual({ frameId: 1, latencyMs: 30 });
    expect(f.ack(150, 2)).toEqual({ frameId: 2, latencyMs: 40 });
    expect(f.outstanding).toBe(0);
    const s = f.stats();
    expect(s.acks).toBe(2);
    expect(s.lastMs).toBe(40);
    expect(s.maxMs).toBe(40);
    expect(s.meanMs).toBeCloseTo(32);
  });

  it('ignores a reply that arrives before the oldest fenced frame was written', () => {
    const f = new FenceTracker();
    f.add(5, 0);
    expect(f.ack(1, 4)).toBeUndefined();
    expect(f.outstanding).toBe(1);
    expect(f.stats().strays).toBe(1);
    expect(f.ack(2, 5)?.frameId).toBe(5);
    expect(f.ack(3, 5)).toBeUndefined();
    expect(f.stats().strays).toBe(2);
  });

  it('forgets fences of superseded frames', () => {
    const f = new FenceTracker();
    f.add(1, 0);
    f.add(2, 0);
    expect(f.remove(2)).toBe(true);
    expect(f.remove(2)).toBe(false);
    expect(f.outstanding).toBe(1);
    f.clear();
    expect(f.outstanding).toBe(0);
  });

  it('times out lost replies, switches fences off after a streak, and back on at the next reply', () => {
    const f = new FenceTracker({ timeoutMs: 100, disableAfter: 3 });
    for (let i = 1; i <= 3; i++) {
      f.add(i, i * 1000);
      expect(f.expire(i * 1000 + 50)).toBe(0);
      expect(f.expire(i * 1000 + 100)).toBe(1);
      expect(f.enabled).toBe(i < 3);
    }
    expect(f.stats().timeouts).toBe(3);
    expect(f.ack(9000, 3)).toBeUndefined();
    expect(f.enabled).toBe(true);
    f.add(4, 9000);
    expect(f.ack(9010, 4)?.latencyMs).toBe(10);
  });

  it('resetStats clears the window maximum only', () => {
    const f = new FenceTracker();
    f.add(1, 0);
    f.ack(50, 1);
    f.resetStats();
    expect(f.stats().maxMs).toBeUndefined();
    expect(f.stats().lastMs).toBe(50);
  });

  describe('late replies (regression: one slow reply shifted every later match by a frame)', () => {
    it('credits a reply that comes after its fence timed out to that fence, not the next frame', () => {
      const f = new FenceTracker({ timeoutMs: 1000 });
      f.add(1, 0);
      expect(f.expire(1000)).toBe(1);
      f.add(2, 1000);
      // Frame 1's reply, 1.2 s late, arrives before frame 2's.
      expect(f.ack(1200, 2)).toEqual({ frameId: 1, latencyMs: 1200 });
      expect(f.outstanding).toBe(1);
      expect(f.ack(1210, 2)).toEqual({ frameId: 2, latencyMs: 210 });
      f.add(3, 1220);
      expect(f.ack(1230, 3)).toEqual({ frameId: 3, latencyMs: 10 });
      expect(f.stats()).toMatchObject({ acks: 3, late: 1, timeouts: 1, strays: 0 });
    });

    it('recovers after one extra timeout when the reply was really lost, instead of a chain of them', () => {
      const f = new FenceTracker({ timeoutMs: 1000 });
      f.add(1, 0);
      f.expire(1000); // frame 1's reply is lost for good
      f.add(2, 1000);
      // Frame 2's reply pays off frame 1 (the tracker cannot tell yet)...
      expect(f.ack(1010, 2)?.frameId).toBe(1);
      // ...so frame 2 times out, but is not kept: its reply was the one just absorbed.
      expect(f.expire(2000)).toBe(1);
      f.add(3, 2000);
      expect(f.ack(2010, 3)).toEqual({ frameId: 3, latencyMs: 10 });
      f.add(4, 2020);
      expect(f.ack(2030, 4)).toEqual({ frameId: 4, latencyMs: 10 });
      expect(f.stats().timeouts).toBe(2);
    });

    it('pays off several slow fences in order', () => {
      const f = new FenceTracker({ timeoutMs: 100, disableAfter: 9 });
      f.add(1, 0);
      f.expire(100);
      f.add(2, 100);
      f.expire(200);
      f.add(3, 200);
      expect([f.ack(250, 3), f.ack(260, 3), f.ack(270, 3)].map((a) => a?.frameId)).toEqual([1, 2, 3]);
      expect(f.outstanding).toBe(0);
    });

    it('stops waiting for a late reply after lateMs', () => {
      const f = new FenceTracker({ timeoutMs: 100, lateMs: 500 });
      f.add(1, 0);
      f.expire(100);
      f.add(2, 600);
      expect(f.ack(610, 2)).toEqual({ frameId: 2, latencyMs: 10 });
    });

    it('a late reply for a frame not written yet is not credited to it', () => {
      const f = new FenceTracker({ timeoutMs: 100 });
      f.add(5, 0);
      f.expire(100);
      expect(f.ack(150, 4)).toBeUndefined();
      expect(f.stats().strays).toBe(1);
    });

    it('clear() forgets late fences too', () => {
      const f = new FenceTracker({ timeoutMs: 100 });
      f.add(1, 0);
      f.expire(100);
      f.clear();
      f.add(2, 150);
      expect(f.ack(160, 2)?.frameId).toBe(2);
    });
  });
});
