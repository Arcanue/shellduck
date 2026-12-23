/**
 * The estimates a connection reports, held against what NetSim was told to do.
 *
 * STATED TOLERANCES (each is asserted below)
 *
 * Round-trip time (`rttMs`, the smoothed estimate; the truth is twice the one-way latency):
 * - no jitter: within 1 ms, for any latency from 0 to 250 ms, with equal or unequal directions,
 *   with traffic both ways, one way, or none but keep-alives;
 * - jitter up to a quarter of the latency: within 10 % at every reading, and `rttMinMs` within 2 ms
 *   of the shortest possible round trip;
 * - the hostile profile (jitter three quarters of the latency, 20 % loss, 90 ms stalls): the mean
 *   of fifty readings is 10 % to 25 % low, and a single reading lies between 45 % under and 20 %
 *   over. It reads low because only packets that arrive in order are timed, and under such jitter
 *   those are the quick ones. `rttVarMs` grows instead: the retransmit timeout is above the true
 *   mean round trip at every reading;
 * - after the latency changes, within 1 ms again two seconds later.
 *
 * Loss (`lossOut` for packets sent, `lossIn` for packets received, each over the last 256 packets):
 * - a link that loses nothing reads exactly 0, also when it repeats and reorders packets;
 * - otherwise every reading is within 0.02 + 4σ of the configured rate, where
 *   σ = √(p(1−p)/256) is the sampling error of a 256-packet window (0.12 in all at p = 0.2), and the
 *   mean of fifty readings a second apart is within 0.03;
 * - each direction is measured on its own;
 * - after the loss rate changes, the readings are within tolerance of the new rate seven seconds
 *   later at 50 packets a second (the window, plus the packets an ack may still name).
 */

import { describe, expect, it } from 'vitest';
import { NETSIM_PROFILES } from '../sim/conditions.js';
import type { LinkConditions } from '../sim/conditions.js';
import { CHANNEL_STATE } from './config.js';
import type { Connection, ConnectionStats } from './connection.js';
import { simPair } from './testkit.js';
import type { SimPair } from './testkit.js';

interface Readings {
  readonly rtt: number[];
  readonly rto: number[];
  readonly lossOut: number[];
  readonly lossIn: number[];
  final: ConnectionStats;
}

interface Watched {
  readonly pair: SimPair;
  readonly guest: Connection;
  readonly host: Connection;
  readonly atGuest: Readings;
  readonly atHost: Readings;
  /** Lets `ms` pass with the traffic running, reading the estimates once a second. */
  run(ms: number, read?: boolean): void;
}

type Traffic = 'both' | 'guest-only' | 'none';

/** A connected pair with steady traffic: a small sequenced message every 20 ms from the ends named. */
function watch(conditions: LinkConditions | undefined, seed: number, traffic: Traffic = 'both'): Watched {
  const pair = simPair({ seed, ...(conditions === undefined ? {} : { conditions }) });
  const { guest, host } = pair.connect(20_000);
  const empty = (c: Connection): Readings => ({ rtt: [], rto: [], lossOut: [], lossIn: [], final: c.stats() });
  const atGuest = empty(guest);
  const atHost = empty(host);
  const read = (c: Connection, r: Readings): void => {
    const s = c.stats();
    r.final = s;
    if (s.rttMs !== undefined) r.rtt.push(s.rttMs);
    r.rto.push(s.rtoMs);
    if (s.lossOut !== undefined) r.lossOut.push(s.lossOut);
    if (s.lossIn !== undefined) r.lossIn.push(s.lossIn);
  };
  let elapsed = 0;
  return {
    pair,
    guest,
    host,
    atGuest,
    atHost,
    run(ms, reading = true) {
      for (const end = elapsed + ms; elapsed < end; ) {
        if (traffic !== 'none') guest.send(CHANNEL_STATE, new Uint8Array(24));
        if (traffic === 'both') host.send(CHANNEL_STATE, new Uint8Array(24));
        pair.clock.advance(20);
        elapsed += 20;
        if (reading && elapsed % 1000 === 0) {
          read(guest, atGuest);
          read(host, atHost);
        }
      }
    },
  };
}

const mean = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0) / list.length;
/** The stated tolerance of one loss reading at rate `p`. */
const lossTolerance = (p: number): number => 0.02 + 4 * Math.sqrt((p * (1 - p)) / 256);

describe('the round-trip estimate', () => {
  it('is exact within 1 ms on a link without jitter, at any latency', () => {
    for (const latencyMs of [0, 0.3, 5, 20, 40, 100, 250]) {
      const w = watch({ latencyMs }, 1);
      w.run(5000, false);
      w.run(10_000);
      for (const r of [w.atGuest, w.atHost]) {
        expect(r.rtt).toHaveLength(10);
        for (const rtt of r.rtt) expect(Math.abs(rtt - 2 * latencyMs), `latency ${latencyMs}`).toBeLessThanOrEqual(1);
        expect(Math.abs(r.final.rttMinMs! - 2 * latencyMs)).toBeLessThanOrEqual(1);
        expect(r.final.rttVarMs!).toBeLessThanOrEqual(1);
        // The timeout follows: round trip, plus the longest an ack may be held, never under the floor.
        expect(Math.abs(r.final.rtoMs - Math.max(30, 2 * latencyMs + 8)), `latency ${latencyMs}`).toBeLessThanOrEqual(5);
        expect(r.final.rttSamplesRejected).toBe(0);
      }
    }
  });

  it('adds the two directions when they differ', () => {
    const w = watch(undefined, 2);
    w.pair.network.setLink(w.pair.guestAddress, w.pair.hostAddress, { latencyMs: 30 });
    w.pair.network.setLink(w.pair.hostAddress, w.pair.guestAddress, { latencyMs: 70 });
    w.run(5000);
    expect(Math.abs(w.atGuest.final.rttMs! - 100)).toBeLessThanOrEqual(1);
    expect(Math.abs(w.atHost.final.rttMs! - 100)).toBeLessThanOrEqual(1);
  });

  it('does not count the time the peer held an ack: one-way traffic and an idle link read the same', () => {
    for (const traffic of ['guest-only', 'none'] as const) {
      const w = watch({ latencyMs: 40 }, 3, traffic);
      // An idle link sends four keep-alives a second: give it time for a few dozen samples.
      w.run(15_000);
      for (const r of [w.atGuest, w.atHost]) {
        expect(Math.abs(r.final.rttMs! - 80), traffic).toBeLessThanOrEqual(1);
        expect(r.final.rttVarMs!, traffic).toBeLessThanOrEqual(1);
      }
    }
  });

  it('is within 10 % under moderate jitter, and the minimum finds the shortest round trip', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const w = watch({ latencyMs: 40, jitterMs: 10 }, seed);
      w.run(10_000, false);
      w.run(50_000);
      for (const r of [w.atGuest, w.atHost]) {
        expect(r.rtt).toHaveLength(50);
        for (const rtt of r.rtt) expect(Math.abs(rtt - 80), `seed ${seed}`).toBeLessThanOrEqual(8);
        expect(Math.abs(mean(r.rtt) - 80)).toBeLessThanOrEqual(4);
        expect(r.final.rttMinMs!).toBeGreaterThanOrEqual(60);
        expect(r.final.rttMinMs!).toBeLessThanOrEqual(62);
      }
    }
  });

  it('reads low but usable under the hostile profile, and the timeout stays above the mean round trip', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const w = watch(NETSIM_PROFILES.hostile, seed);
      w.run(10_000, false);
      w.run(50_000);
      for (const r of [w.atGuest, w.atHost]) {
        expect(r.rtt).toHaveLength(50);
        for (const rtt of r.rtt) {
          expect(rtt, `seed ${seed}`).toBeGreaterThanOrEqual(80 * 0.55);
          expect(rtt, `seed ${seed}`).toBeLessThanOrEqual(80 * 1.2);
        }
        expect(mean(r.rtt), `seed ${seed}`).toBeGreaterThanOrEqual(80 * 0.75);
        expect(mean(r.rtt), `seed ${seed}`).toBeLessThanOrEqual(80 * 0.9);
        for (const rto of r.rto) expect(rto, `seed ${seed}`).toBeGreaterThan(80);
        expect(mean(r.rto)).toBeGreaterThan(120);
      }
    }
  });

  it('follows a change of latency within two seconds', () => {
    const w = watch({ latencyMs: 20 }, 4);
    w.run(5000);
    expect(Math.abs(w.atGuest.final.rttMs! - 40)).toBeLessThanOrEqual(1);
    w.pair.network.setConditions({ latencyMs: 100 });
    w.run(2000);
    expect(Math.abs(w.atGuest.final.rttMs! - 200)).toBeLessThanOrEqual(1);
    expect(Math.abs(w.atHost.final.rttMs! - 200)).toBeLessThanOrEqual(1);
    w.pair.network.setConditions({ latencyMs: 5 });
    w.run(2000);
    expect(Math.abs(w.atGuest.final.rttMs! - 10)).toBeLessThanOrEqual(1);
    expect(Math.abs(w.atHost.final.rttMs! - 10)).toBeLessThanOrEqual(1);
  });
});

describe('the loss estimates', () => {
  it('read exactly 0 on a link that loses nothing, even one that repeats and reorders', () => {
    for (const conditions of [{ latencyMs: 20 }, { latencyMs: 20, duplicate: 0.3, reorder: 0.3 }, { latencyMs: 20, jitterMs: 15, duplicate: 0.2 }]) {
      const w = watch(conditions, 6);
      w.run(20_000);
      for (const r of [w.atGuest, w.atHost]) {
        expect(r.lossOut.length).toBeGreaterThan(15);
        expect(Math.max(...r.lossOut), JSON.stringify(conditions)).toBe(0);
        expect(Math.max(...r.lossIn), JSON.stringify(conditions)).toBe(0);
        expect(r.final.packetsLost).toBe(0);
      }
    }
  });

  it('converge to the configured loss rate, at every reading and on average', () => {
    for (const loss of [0.02, 0.05, 0.1, 0.2, 0.3]) {
      for (let seed = 1; seed <= 3; seed++) {
        const w = watch({ latencyMs: 20, loss }, seed * 10);
        w.run(10_000, false);
        w.run(50_000);
        const label = `loss ${loss} seed ${seed}`;
        for (const r of [w.atGuest, w.atHost]) {
          for (const list of [r.lossOut, r.lossIn]) {
            expect(list).toHaveLength(50);
            for (const reading of list) expect(Math.abs(reading - loss), label).toBeLessThanOrEqual(lossTolerance(loss));
            expect(Math.abs(mean(list) - loss), label).toBeLessThanOrEqual(0.03);
          }
        }
        // What NetSim really did is what was asked of it, so the comparison above is a fair one.
        const totals = w.pair.network.totals();
        expect(Math.abs(totals.lost / totals.sent - loss), label).toBeLessThanOrEqual(0.02);
      }
    }
  });

  it('hold under the hostile profile as well', () => {
    for (let seed = 1; seed <= 4; seed++) {
      const w = watch(NETSIM_PROFILES.hostile, seed);
      w.run(10_000, false);
      w.run(50_000);
      for (const r of [w.atGuest, w.atHost]) {
        for (const list of [r.lossOut, r.lossIn]) {
          for (const reading of list) expect(Math.abs(reading - 0.2), `seed ${seed}`).toBeLessThanOrEqual(lossTolerance(0.2));
          expect(Math.abs(mean(list) - 0.2), `seed ${seed}`).toBeLessThanOrEqual(0.03);
        }
      }
    }
  });

  it('measure each direction on its own', () => {
    const w = watch(undefined, 7);
    w.pair.network.setLink(w.pair.guestAddress, w.pair.hostAddress, { latencyMs: 10, loss: 0.05 });
    w.pair.network.setLink(w.pair.hostAddress, w.pair.guestAddress, { latencyMs: 10, loss: 0.3 });
    w.run(10_000, false);
    w.run(50_000);
    expect(Math.abs(mean(w.atGuest.lossOut) - 0.05)).toBeLessThanOrEqual(0.03);
    expect(Math.abs(mean(w.atHost.lossIn) - 0.05)).toBeLessThanOrEqual(0.03);
    expect(Math.abs(mean(w.atGuest.lossIn) - 0.3)).toBeLessThanOrEqual(0.03);
    expect(Math.abs(mean(w.atHost.lossOut) - 0.3)).toBeLessThanOrEqual(0.03);
    for (const reading of w.atGuest.lossOut) expect(Math.abs(reading - 0.05)).toBeLessThanOrEqual(lossTolerance(0.05));
    for (const reading of w.atHost.lossOut) expect(Math.abs(reading - 0.3)).toBeLessThanOrEqual(lossTolerance(0.3));
  });

  it('follow a change of the loss rate within seven seconds', () => {
    const w = watch({ latencyMs: 10 }, 8);
    w.run(10_000);
    expect(w.atGuest.final.lossOut).toBe(0);
    w.pair.network.setConditions({ latencyMs: 10, loss: 0.3 });
    w.run(7000);
    for (const r of [w.atGuest, w.atHost]) {
      expect(Math.abs(r.final.lossOut! - 0.3)).toBeLessThanOrEqual(lossTolerance(0.3));
      expect(Math.abs(r.final.lossIn! - 0.3)).toBeLessThanOrEqual(lossTolerance(0.3));
    }
    w.pair.network.setConditions({ latencyMs: 10 });
    w.run(7000);
    for (const r of [w.atGuest, w.atHost]) {
      expect(r.final.lossOut).toBe(0);
      expect(r.final.lossIn).toBe(0);
    }
  });

  it('say nothing before there is enough to go on', () => {
    const pair = simPair();
    const { guest } = pair.connect();
    expect(guest.stats().lossOut).toBeUndefined();
    expect(guest.stats().lossIn).toBeUndefined();
    expect(guest.stats().rtoMs).toBe(100);
  });
});
