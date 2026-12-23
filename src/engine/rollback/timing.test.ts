import { describe, expect, it } from 'vitest';
import { MAX_RTT_MS, createRttEstimator, frameSkew, localAdvantage, recommendInputDelay, rttFromEcho } from './timing.js';
import { NO_ECHO } from './wire.js';

describe('createRttEstimator()', () => {
  it('starts at the first sample and then moves an eighth of the way each time', () => {
    const rtt = createRttEstimator();
    expect(rtt.rttMs).toBeUndefined();
    expect(rtt.samples).toBe(0);
    expect(rtt.sample(40)).toBe(true);
    expect(rtt.rttMs).toBe(40);
    expect(rtt.deviationMs).toBe(20);
    rtt.sample(48);
    expect(rtt.rttMs).toBe(41);
    expect(rtt.deviationMs).toBe(17);
    expect(rtt.samples).toBe(2);
  });

  it('ignores negative, non-finite and absurd samples', () => {
    const rtt = createRttEstimator();
    rtt.sample(10);
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, MAX_RTT_MS + 1]) expect(rtt.sample(bad)).toBe(false);
    expect(rtt.rttMs).toBe(10);
    expect(rtt.samples).toBe(1);
  });

  it('shrugs off one 90 ms spike within a handful of samples', () => {
    const rtt = createRttEstimator();
    for (let i = 0; i < 50; i++) rtt.sample(8);
    rtt.sample(98);
    expect(rtt.rttMs).toBeCloseTo(19.25, 5);
    for (let i = 0; i < 20; i++) rtt.sample(8);
    expect(rtt.rttMs!).toBeLessThan(9);
  });
});

describe('rttFromEcho()', () => {
  it('is the time since our send minus the time the peer held it', () => {
    expect(rttFromEcho(1050, 1000, 20, NO_ECHO)).toBe(30);
    expect(rttFromEcho(1000.9, 1000, 0, NO_ECHO)).toBe(0);
  });

  it('survives the 32-bit wrap of the millisecond counter', () => {
    expect(rttFromEcho(0x1_0000_0010, 0xffff_fff0, 4, NO_ECHO)).toBe(28);
  });

  it('gives nothing for a missing echo, a long hold, a hold longer than the trip, or an absurd trip', () => {
    expect(rttFromEcho(1050, NO_ECHO, 0, NO_ECHO)).toBeUndefined();
    expect(rttFromEcho(5000, 1000, 1500, NO_ECHO)).toBeUndefined();
    expect(rttFromEcho(1050, 1000, 80, NO_ECHO)).toBeUndefined();
    expect(rttFromEcho(9000, 1000, 0, NO_ECHO)).toBeUndefined();
    // An echo "from the future" (forged, or our clock was reset).
    expect(rttFromEcho(1000, 2000, 0, NO_ECHO)).toBeUndefined();
  });
});

describe('recommendInputDelay()', () => {
  it('covers half the round trip in whole frames, within the allowed range', () => {
    expect(recommendInputDelay(undefined, 60, 1, 4)).toBe(1);
    expect(recommendInputDelay(2, 60, 1, 4)).toBe(1);
    // One frame of round trip: half a frame each way.
    expect(recommendInputDelay(16.7, 60, 1, 4)).toBe(1);
    // Two frames: exactly one each way, and the slack keeps it at 1.
    expect(recommendInputDelay(33.4, 60, 1, 4)).toBe(1);
    expect(recommendInputDelay(50, 60, 1, 4)).toBe(2);
    expect(recommendInputDelay(100, 60, 1, 4)).toBe(3);
    expect(recommendInputDelay(400, 60, 1, 4)).toBe(4);
    expect(recommendInputDelay(2, 60, 0, 4)).toBe(0);
    expect(recommendInputDelay(100, 30, 1, 4)).toBe(2);
    expect(recommendInputDelay(100, 60, 2, 2)).toBe(2);
  });
});

describe('frame advantage', () => {
  it('estimates how far the peer has got since its last packet', () => {
    // The peer said frame 100 in a packet read just now, 20 ms round trip: it is about 0.6 frames on.
    expect(localAdvantage(103, 100, 0, 20, 60)).toBeCloseTo(2.4, 5);
    // The same packet read 50 ms ago: three more frames have passed over there.
    expect(localAdvantage(103, 100, 50, 20, 60)).toBeCloseTo(-0.6, 5);
    expect(localAdvantage(100, 100, 0, undefined, 60)).toBe(0);
    expect(localAdvantage(100, 100, -5, undefined, 60)).toBe(0);
  });

  it('cancels an error both sides share and leaves the real skew', () => {
    // We are really 2 frames ahead; both sides overestimate the other's progress by 1.5 frames.
    expect(frameSkew(2 - 1.5, -2 - 1.5)).toBe(2);
    expect(frameSkew(-1.5, -1.5)).toBe(0);
    expect(frameSkew(-3, 3)).toBe(-3);
  });
});
