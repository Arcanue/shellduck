/**
 * NetSim: the conditions and their text form, the shaper's statistics and determinism, the
 * in-memory network on a manual clock, and the wrapper around another socket.
 */

import { describe, expect, it } from 'vitest';
import { manualClock } from '../../engine/loop/clock.js';
import type { DatagramSocket, NetAddress } from '../transport/socket.js';
import { AWDL_SPIKES, CLEAN, NETSIM_PROFILES, parseNetSimSpec, resolveConditions } from './conditions.js';
import type { LinkConditions } from './conditions.js';
import { impairSocket } from './impair.js';
import { createSimNetwork } from './network.js';
import { DRAWS_PER_DATAGRAM, LinkShaper, applyDamage } from './shaper.js';
import type { Arrival } from './shaper.js';

const A: NetAddress = { host: '10.0.0.1', port: 1000 };
const B: NetAddress = { host: '10.0.0.2', port: 2000 };

/** The fate of `count` datagrams sent one per `everyMs` through a fresh shaper. */
function fates(conditions: LinkConditions, seed: number, count: number, everyMs = 10): { sentAt: number; arrivals: readonly Arrival[] }[] {
  const shaper = new LinkShaper(conditions, seed, 0);
  return Array.from({ length: count }, (_, i) => ({ sentAt: i * everyMs, arrivals: shaper.plan(i * everyMs) }));
}

describe('conditions', () => {
  it('default to a perfect link', () => {
    expect(resolveConditions()).toEqual({ latencyMs: 0, jitterMs: 0, loss: 0, duplicate: 0, reorder: 0, reorderDelayMs: 20, corrupt: 0, spikes: undefined, stalls: [], outages: [] });
    expect(resolveConditions({ jitterMs: 15 }).reorderDelayMs).toBe(50);
    expect(resolveConditions({ spikes: { everyMs: 500, durationMs: 90 } }).spikes).toEqual({ everyMs: 500, durationMs: 90, everyJitterMs: 0, firstAtMs: 500 });
  });

  it('refuse values that make no sense', () => {
    for (const bad of [{ loss: 1.5 }, { loss: -0.1 }, { duplicate: NaN }, { latencyMs: -1 }, { jitterMs: Infinity }, { spikes: { everyMs: 0, durationMs: 10 } }, { stalls: [{ atMs: -5, durationMs: 1 }] }] as LinkConditions[]) {
      expect(() => resolveConditions(bad), JSON.stringify(bad)).toThrow(RangeError);
    }
  });

  it('ship the 90 ms spike profile of the roadmap and a hostile profile with a fifth of packets lost', () => {
    expect(AWDL_SPIKES).toEqual({ everyMs: 1000, everyJitterMs: 1000, durationMs: 90 });
    expect(NETSIM_PROFILES.awdl!.spikes).toBe(AWDL_SPIKES);
    expect(NETSIM_PROFILES.hostile).toMatchObject({ loss: 0.2, duplicate: 0.1, reorder: 0.1, spikes: AWDL_SPIKES });
    for (const profile of Object.values(NETSIM_PROFILES)) expect(() => resolveConditions(profile)).not.toThrow();
  });

  it('read conditions from one line of text', () => {
    expect(parseNetSimSpec('awdl')).toEqual({ ok: true, conditions: NETSIM_PROFILES.awdl, seed: undefined });
    expect(parseNetSimSpec(' latency=40, jitter=10 ,loss=0.05 ')).toEqual({ ok: true, conditions: { latencyMs: 40, jitterMs: 10, loss: 0.05 }, seed: undefined });
    expect(parseNetSimSpec('lossy,dup=10%,spike=90/1500+250,reorder-delay=70,corrupt=0.5%,seed=7')).toEqual({
      ok: true,
      conditions: { ...NETSIM_PROFILES.lossy, duplicate: 0.1, spikes: { durationMs: 90, everyMs: 1500, everyJitterMs: 250 }, reorderDelayMs: 70, corrupt: 0.005 },
      seed: 7,
    });
    expect(parseNetSimSpec('')).toEqual({ ok: true, conditions: {}, seed: undefined });
    expect(parseNetSimSpec('clean,reorder=1')).toEqual({ ok: true, conditions: { reorder: 1 }, seed: undefined });
  });

  it('explain what is wrong with a line it cannot read, and never throw', () => {
    const errors = ['nosuch', 'latency=fast', 'loss=2', 'loss=120%', 'spike=90', 'spike=90/0', 'seed=-1', 'seed=1.5', 'colour=blue', 'latency=', '=5', 'constructor', '__proto__'].map(parseNetSimSpec);
    for (const e of errors) {
      expect(e.ok).toBe(false);
      if (!e.ok) expect(e.error.length).toBeGreaterThan(10);
    }
    expect(parseNetSimSpec('nosuch')).toEqual({ ok: false, error: expect.stringContaining('unknown profile "nosuch"') });
  });
});

describe('LinkShaper', () => {
  it('delivers everything at once on a perfect link', () => {
    for (const f of fates(CLEAN, 1, 100)) expect(f.arrivals).toEqual([{ at: f.sentAt, damage: undefined }]);
  });

  it('is exact: the same seed gives the same fates, another seed gives others', () => {
    const hostile = NETSIM_PROFILES.hostile!;
    expect(fates(hostile, 42, 500)).toEqual(fates(hostile, 42, 500));
    expect(fates(hostile, 42, 500)).not.toEqual(fates(hostile, 43, 500));
  });

  it('pins the fates of a seed, so a change to the generator or the draw order is noticed', () => {
    const summary = fates({ latencyMs: 40, jitterMs: 10, loss: 0.25, duplicate: 0.3, reorder: 0.2 }, 7, 16)
      .map((f) => f.arrivals.map((a) => (a.at - f.sentAt).toFixed(3)).join('+') || 'lost')
      .join(' ');
    expect(summary).toMatchInlineSnapshot(`"lost lost 38.352 32.276 lost 39.377 36.110 42.705 32.972 lost 87.351 lost 40.481 lost 49.878+82.268 74.893+45.157"`);
  });

  it('uses the same number of random draws for every datagram: one knob changes only its own decisions', () => {
    expect(DRAWS_PER_DATAGRAM).toBe(10);
    const base: LinkConditions = { latencyMs: 30, jitterMs: 10, duplicate: 0.1, reorder: 0.1 };
    const without = fates(base, 5, 2000);
    const withLoss = fates({ ...base, loss: 0.3 }, 5, 2000);
    let lost = 0;
    withLoss.forEach((f, i) => {
      if (f.arrivals.length === 0) lost++;
      else expect(f.arrivals).toEqual(without[i]!.arrivals);
    });
    expect(lost).toBeGreaterThan(500);
    expect(lost).toBeLessThan(700);
  });

  it('loses, duplicates, holds back and damages at the configured rates', () => {
    const n = 20_000;
    const shaper = new LinkShaper({ latencyMs: 20, loss: 0.2, duplicate: 0.1, reorder: 0.05, corrupt: 0.02 }, 3, 0);
    for (let i = 0; i < n; i++) shaper.plan(i);
    const s = shaper.stats;
    const survivors = n - s.lost;
    expect(s.sent).toBe(n);
    expect(s.lost / n).toBeGreaterThan(0.19);
    expect(s.lost / n).toBeLessThan(0.21);
    expect(s.duplicated / survivors).toBeGreaterThan(0.09);
    expect(s.duplicated / survivors).toBeLessThan(0.11);
    expect(s.delivered).toBe(survivors + s.duplicated);
    expect(s.reordered / s.delivered).toBeGreaterThan(0.04);
    expect(s.reordered / s.delivered).toBeLessThan(0.06);
    expect(s.corrupted / s.delivered).toBeGreaterThan(0.015);
    expect(s.corrupted / s.delivered).toBeLessThan(0.025);
  });

  it('spreads the delay evenly over latency ± jitter and never below zero', () => {
    const delays = fates({ latencyMs: 40, jitterMs: 10 }, 9, 10_000).map((f) => f.arrivals[0]!.at - f.sentAt);
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(30);
    expect(Math.max(...delays)).toBeLessThanOrEqual(50);
    expect(Math.min(...delays)).toBeLessThan(30.1);
    expect(Math.max(...delays)).toBeGreaterThan(49.9);
    const mean = delays.reduce((a, b) => a + b, 0) / delays.length;
    expect(mean).toBeGreaterThan(39.8);
    expect(mean).toBeLessThan(40.2);
    const clamped = fates({ latencyMs: 2, jitterMs: 10 }, 9, 2000).map((f) => f.arrivals[0]!.at - f.sentAt);
    expect(Math.min(...clamped)).toBe(0);
    expect(Math.max(...clamped)).toBeLessThanOrEqual(12);
  });

  it('holds a reordered datagram back so that later ones overtake it', () => {
    const list = fates({ latencyMs: 10, reorder: 0.2, reorderDelayMs: 35 }, 4, 500, 10);
    const delays = new Set(list.map((f) => f.arrivals[0]!.at - f.sentAt));
    expect([...delays].sort((a, b) => a - b)).toEqual([10, 45]);
    // A held-back datagram arrives after the three sent behind it.
    const held = list.findIndex((f, i) => i < 490 && f.arrivals[0]!.at - f.sentAt === 45 && list[i + 1]!.arrivals[0]!.at - list[i + 1]!.sentAt === 10);
    expect(held).toBeGreaterThanOrEqual(0);
    expect(list[held]!.arrivals[0]!.at).toBeGreaterThan(list[held + 1]!.arrivals[0]!.at);
  });

  it('stalls traffic for 90 ms at a time on the AWDL profile and releases it together', () => {
    const shaper = new LinkShaper({ latencyMs: 2, spikes: AWDL_SPIKES }, 11, 0);
    const stalledAt: number[] = [];
    for (let t = 0; t < 60_000; t++) {
      const [arrival] = shaper.plan(t);
      const delay = arrival!.at - t;
      if (delay > 2) {
        stalledAt.push(t);
        // Held until the end of the stall, then the usual latency: never more than 90 ms extra.
        expect(delay).toBeLessThanOrEqual(92);
      } else expect(delay).toBe(2);
    }
    // Group the stalled milliseconds into stalls.
    const stalls: { from: number; to: number }[] = [];
    for (const t of stalledAt) {
      const last = stalls[stalls.length - 1];
      if (last !== undefined && t === last.to + 1) last.to = t;
      else stalls.push({ from: t, to: t });
    }
    // One every 1 to 2 seconds for a minute: between 30 and 60 of them, each 90 ms long.
    expect(stalls.length).toBeGreaterThanOrEqual(30);
    expect(stalls.length).toBeLessThanOrEqual(60);
    for (const s of stalls) {
      expect(s.to - s.from + 1).toBeGreaterThanOrEqual(89);
      expect(s.to - s.from + 1).toBeLessThanOrEqual(90);
    }
    for (let i = 1; i < stalls.length; i++) {
      const gap = stalls[i]!.from - stalls[i - 1]!.from;
      expect(gap).toBeGreaterThanOrEqual(999);
      expect(gap).toBeLessThanOrEqual(2001);
    }
    expect(shaper.stats.stalled).toBe(stalledAt.length);
    // Everything sent during one stall arrives at the same instant.
    const first = stalls[0]!;
    const again = new LinkShaper({ latencyMs: 2, spikes: AWDL_SPIKES }, 11, 0);
    const arrivals = new Set<number>();
    for (let t = 0; t <= first.to; t++) {
      const at = again.plan(t)[0]!.at;
      if (t >= first.from) arrivals.add(at);
    }
    expect([...arrivals]).toEqual([first.to + 1 + 2]);
  });

  it('keeps the stall timetable independent of how much traffic there is', () => {
    const stallStarts = (everyMs: number): number[] => {
      const shaper = new LinkShaper({ spikes: AWDL_SPIKES }, 21, 0);
      const starts: number[] = [];
      let wasStalled = false;
      for (let t = 0; t < 20_000; t += everyMs) {
        const stalled = shaper.plan(t)[0]!.at > t;
        if (stalled && !wasStalled) starts.push(Math.floor(t / 10));
        wasStalled = stalled;
      }
      return starts;
    };
    // Sampled every 1 ms and every 5 ms, the stalls begin at the same times (to within the sampling step).
    const fine = stallStarts(1);
    const coarse = stallStarts(5);
    expect(coarse).toHaveLength(fine.length);
    coarse.forEach((s, i) => expect(Math.abs(s - fine[i]!)).toBeLessThanOrEqual(1));
  });

  it('follows scripted stalls and outages to the millisecond', () => {
    const shaper = new LinkShaper({ latencyMs: 5, stalls: [{ atMs: 100, durationMs: 90 }], outages: [{ atMs: 300, durationMs: 50 }] }, 1, 1000);
    expect(shaper.plan(1099)[0]!.at).toBe(1104);
    expect(shaper.plan(1100)[0]!.at).toBe(1195);
    expect(shaper.plan(1189)[0]!.at).toBe(1195);
    expect(shaper.plan(1190)[0]!.at).toBe(1195);
    expect(shaper.plan(1299)).toHaveLength(1);
    expect(shaper.plan(1300)).toHaveLength(0);
    expect(shaper.plan(1349)).toHaveLength(0);
    expect(shaper.plan(1350)).toHaveLength(1);
    expect(shaper.stats).toMatchObject({ sent: 8, blocked: 2, stalled: 2, lost: 0 });
  });

  it('changes conditions on the fly and can be cut', () => {
    const shaper = new LinkShaper(CLEAN, 1, 0);
    expect(shaper.plan(0)[0]!.at).toBe(0);
    shaper.setConditions({ latencyMs: 25 }, 10);
    expect(shaper.plan(10)[0]!.at).toBe(35);
    shaper.cut = true;
    expect(shaper.plan(20)).toEqual([]);
    shaper.cut = false;
    shaper.setConditions({ spikes: { everyMs: 100, durationMs: 30, firstAtMs: 5 } }, 50);
    expect(shaper.plan(54)[0]!.at).toBe(54);
    expect(shaper.plan(55)[0]!.at).toBe(85);
    expect(shaper.stats.blocked).toBe(1);
  });

  it('damages exactly one bit of a copy and leaves the original alone', () => {
    const data = Uint8Array.from({ length: 50 }, (_, i) => i);
    const list = fates({ corrupt: 1 }, 6, 200);
    const positions = new Set<number>();
    for (const f of list) {
      const out = applyDamage(data, f.arrivals[0]!);
      let bits = 0;
      for (let i = 0; i < data.length; i++) {
        let x = out[i]! ^ data[i]!;
        while (x !== 0) {
          bits += x & 1;
          x >>= 1;
        }
        if (out[i] !== data[i]) positions.add(i);
      }
      expect(bits).toBe(1);
    }
    expect(positions.size).toBeGreaterThan(30);
    expect([...data]).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(applyDamage(new Uint8Array(0), list[0]!.arrivals[0]!)).toHaveLength(0);
    const clean = applyDamage(data, { at: 0, damage: undefined });
    expect(clean).not.toBe(data);
    expect([...clean]).toEqual([...data]);
  });
});

describe('SimNetwork', () => {
  it('delivers a copy, to the right socket, from the right address, at the right time', () => {
    const clock = manualClock(500);
    const net = createSimNetwork({ clock, conditions: { latencyMs: 30 } });
    const a = net.bind(A);
    const b = net.bind(B);
    const got: { text: string; from: NetAddress; at: number }[] = [];
    b.receive((data, from) => got.push({ text: new TextDecoder().decode(data), from, at: clock.now() }));
    const message = new TextEncoder().encode('quack');
    a.send(message, B);
    message.fill(0);
    expect(net.inFlight).toBe(1);
    clock.advance(29);
    expect(got).toEqual([]);
    clock.advance(1);
    expect(got).toEqual([{ text: 'quack', from: A, at: 530 }]);
    expect(net.inFlight).toBe(0);
    expect(net.stats(A, B)).toMatchObject({ sent: 1, delivered: 1 });
    expect(net.stats(B, A).sent).toBe(0);
  });

  it('keeps the order of datagrams that arrive at the same instant', () => {
    const clock = manualClock();
    const net = createSimNetwork({ clock, conditions: { latencyMs: 7 } });
    const a = net.bind(A);
    const got: number[] = [];
    net.bind(B).receive((data) => got.push(data[0]!));
    for (let i = 0; i < 50; i++) a.send(Uint8Array.of(i), B);
    clock.advance(7);
    expect(got).toEqual(Array.from({ length: 50 }, (_, i) => i));
  });

  it('replays a whole run exactly from its seed', () => {
    const run = (seed: number): string => {
      const clock = manualClock();
      const net = createSimNetwork({ clock, seed, conditions: NETSIM_PROFILES.hostile! });
      const a = net.bind(A);
      const b = net.bind(B);
      const log: string[] = [];
      a.receive((data) => log.push(`a${data[0]}@${clock.now().toFixed(2)}`));
      b.receive((data) => log.push(`b${data[0]}@${clock.now().toFixed(2)}`));
      for (let i = 0; i < 200; i++) {
        a.send(Uint8Array.of(i), B);
        b.send(Uint8Array.of(i), A);
        clock.advance(8);
      }
      clock.advance(1000);
      return log.join(' ');
    };
    expect(run(3)).toBe(run(3));
    expect(run(3)).not.toBe(run(4));
  });

  it('gives each direction its own conditions and its own random stream', () => {
    const clock = manualClock();
    const net = createSimNetwork({ clock, seed: 9 });
    const a = net.bind(A);
    const b = net.bind(B);
    net.setLink(A, B, { loss: 1 });
    let atA = 0;
    let atB = 0;
    a.receive(() => atA++);
    b.receive(() => atB++);
    for (let i = 0; i < 20; i++) {
      a.send(Uint8Array.of(i), B);
      b.send(Uint8Array.of(i), A);
    }
    clock.advance(1);
    expect(atB).toBe(0);
    expect(atA).toBe(20);
    expect(net.stats(A, B)).toMatchObject({ sent: 20, lost: 20 });
    net.setConditions({ latencyMs: 5 });
    a.send(Uint8Array.of(1), B);
    clock.advance(5);
    expect(atB).toBe(1);
    expect(net.totals().sent).toBe(41);
  });

  it('cuts and mends a link in both directions', () => {
    const clock = manualClock();
    const net = createSimNetwork({ clock });
    const a = net.bind(A);
    const b = net.bind(B);
    let count = 0;
    a.receive(() => count++);
    b.receive(() => count++);
    net.cut(A, B);
    a.send(Uint8Array.of(1), B);
    b.send(Uint8Array.of(1), A);
    clock.advance(10);
    expect(count).toBe(0);
    expect(net.stats(A, B).blocked).toBe(1);
    net.mend(B, A);
    a.send(Uint8Array.of(1), B);
    b.send(Uint8Array.of(1), A);
    clock.advance(10);
    expect(count).toBe(2);
  });

  it('lets a test watch, forge and replay datagrams', () => {
    const clock = manualClock(100);
    const net = createSimNetwork({ clock, conditions: { loss: 1 } });
    const a = net.bind(A);
    const seen: string[] = [];
    const stop = net.tap((d) => seen.push(`${d.from.port}>${d.to.port}:${d.data[0]}@${d.at}`));
    const got: { byte: number; from: NetAddress }[] = [];
    net.bind(B).receive((data, from) => got.push({ byte: data[0]!, from }));
    a.send(Uint8Array.of(7), B);
    // Tapped although the link loses everything.
    expect(seen).toEqual(['1000>2000:7@100']);
    const forged = Uint8Array.of(9);
    net.inject({ host: '6.6.6.6', port: 66 }, B, forged);
    forged[0] = 0;
    expect(got).toEqual([{ byte: 9, from: { host: '6.6.6.6', port: 66 } }]);
    stop();
    a.send(Uint8Array.of(8), B);
    expect(seen).toHaveLength(1);
    net.inject(A, { host: '10.0.0.99', port: 1 }, forged);
    expect(net.undeliverable).toBe(1);
  });

  it('binds like a real system: taken addresses fail, port 0 picks a free one, a closed socket goes quiet', async () => {
    const clock = manualClock();
    const net = createSimNetwork({ clock, conditions: { latencyMs: 10 } });
    const a = net.bind(A);
    expect(() => net.bind(A)).toThrow(/already in use/);
    const p1 = net.bind({ host: '10.0.0.5', port: 0 });
    const p2 = net.bind({ host: '10.0.0.5', port: 0 });
    expect(p1.local.port).not.toBe(0);
    expect(p2.local.port).not.toBe(p1.local.port);
    let got = 0;
    const errors: string[] = [];
    p1.receive(() => got++);
    a.errors((e) => errors.push(e.kind));
    a.send(Uint8Array.of(1), p1.local);
    await p1.close();
    await p1.close();
    expect(p1.closed).toBe(true);
    clock.advance(10);
    // In flight when the socket closed: dropped, not delivered to a dead handler.
    expect(got).toBe(0);
    expect(net.undeliverable).toBe(1);
    await a.close();
    a.send(Uint8Array.of(1), B);
    expect(errors).toEqual(['closed']);
    // The address is free again.
    expect(() => net.bind(A)).not.toThrow();
  });

  it('can refuse sends the way a system that denies local network access does', () => {
    const clock = manualClock();
    const net = createSimNetwork({ clock });
    const a = net.bind(A);
    let got = 0;
    net.bind(B).receive(() => got++);
    const errors: unknown[] = [];
    a.errors((e) => errors.push(e));
    a.refuseSends({ kind: 'local-network-denied', code: 'EHOSTUNREACH', message: 'No route to host' });
    a.send(Uint8Array.of(1), B);
    clock.advance(1);
    expect(got).toBe(0);
    expect(errors).toEqual([{ kind: 'local-network-denied', code: 'EHOSTUNREACH', message: 'No route to host', to: B }]);
    a.refuseSends(undefined);
    a.send(Uint8Array.of(1), B);
    clock.advance(1);
    expect(got).toBe(1);
  });
});

describe('impairSocket', () => {
  /** Two plain sockets on a perfect simulated network, the first wrapped in conditions. */
  function wrapped(outbound: LinkConditions | undefined, inbound: LinkConditions | undefined, seed = 1): { clock: ReturnType<typeof manualClock>; a: ReturnType<typeof impairSocket>; b: DatagramSocket; innerA: DatagramSocket } {
    const clock = manualClock();
    const net = createSimNetwork({ clock });
    const innerA = net.bind(A);
    const b = net.bind(B);
    const a = impairSocket(innerA, { clock, seed, ...(outbound === undefined ? {} : { outbound }), ...(inbound === undefined ? {} : { inbound }) });
    return { clock, a, b, innerA };
  }

  it('shapes what is sent and what is received, each with its own conditions', () => {
    const { clock, a, b } = wrapped({ latencyMs: 40 }, { latencyMs: 15 });
    const atA: number[] = [];
    const atB: number[] = [];
    a.receive(() => atA.push(clock.now()));
    b.receive(() => atB.push(clock.now()));
    a.send(Uint8Array.of(1), B);
    b.send(Uint8Array.of(2), A);
    clock.advance(100);
    expect(atB).toEqual([40]);
    expect(atA).toEqual([15]);
    expect(a.local).toEqual(A);
    expect(a.outboundStats()).toMatchObject({ sent: 1, delivered: 1 });
    expect(a.inboundStats()).toMatchObject({ sent: 1, delivered: 1 });
  });

  it('loses and duplicates at the configured rates', () => {
    const { clock, a, b } = wrapped({ loss: 0.25, duplicate: 0.1 }, undefined, 5);
    let got = 0;
    b.receive(() => got++);
    for (let i = 0; i < 4000; i++) a.send(Uint8Array.of(i & 0xff), B);
    clock.advance(1);
    const s = a.outboundStats();
    expect(s.lost / 4000).toBeGreaterThan(0.22);
    expect(s.lost / 4000).toBeLessThan(0.28);
    expect(got).toBe(s.delivered);
    expect(got).toBe(4000 - s.lost + s.duplicated);
  });

  it('passes traffic through untouched when no conditions are given, without a timer', () => {
    const { clock, a, b } = wrapped(undefined, undefined);
    const got: number[] = [];
    b.receive((d) => got.push(d[0]!));
    a.send(Uint8Array.of(5), B);
    // The wrapper added no delay: only the network's own delivery timer is pending.
    expect(clock.pending).toBe(1);
    clock.flush();
    expect(got).toEqual([5]);
  });

  it('changes conditions on the fly', () => {
    const { clock, a, b } = wrapped(undefined, undefined);
    const at: number[] = [];
    b.receive(() => at.push(clock.now()));
    a.setConditions({ latencyMs: 30 }, undefined);
    a.send(Uint8Array.of(1), B);
    clock.advance(50);
    expect(at).toEqual([30]);
  });

  it('closing sends at once what this end already sent (a goodbye still leaves), drops what was still coming in, and leaves no timer of its own', async () => {
    const { clock, a, b, innerA } = wrapped({ latencyMs: 500 }, { latencyMs: 500 });
    let gotA = 0;
    let gotB = 0;
    b.receive(() => gotB++);
    a.receive(() => gotA++);
    a.send(Uint8Array.of(1), B);
    b.send(Uint8Array.of(1), A);
    clock.advance(10);
    const before = clock.pending;
    await a.close();
    expect(a.closed).toBe(true);
    expect(innerA.closed).toBe(true);
    // a's own delayed datagram is gone from the clock (handed to the inner socket); none of a's timers is left.
    expect(clock.pending).toBeLessThan(before);
    clock.advance(2000);
    expect(gotA).toBe(0);
    expect(gotB).toBe(1);
    a.send(Uint8Array.of(1), B);
    clock.advance(1000);
    expect(gotB).toBe(1);
  });
});
