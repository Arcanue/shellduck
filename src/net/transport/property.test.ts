/**
 * The two delivery promises, held against NetSim's worst weather over many seeds:
 *
 * - reliable-ordered: with a fifth of all packets lost, a tenth repeated, a tenth overtaken and a
 *   90 ms stall every second or two, every message arrives exactly once, intact, in the order sent,
 *   in both directions, whatever its size;
 * - unreliable-sequenced: no message is ever delivered after a newer one.
 *
 * Everything runs on a manual clock, so each seed is one exact, repeatable session.
 */

import { describe, expect, it } from 'vitest';
import { createRng } from '../../engine/contracts/rng.js';
import type { Rng } from '../../engine/contracts/rng.js';
import { NETSIM_PROFILES } from '../sim/conditions.js';
import type { LinkConditions } from '../sim/conditions.js';
import { ByteReader, ByteWriter, bytesEqual } from './bytes.js';
import { CHANNEL_CONTROL, CHANNEL_STATE, DEFAULT_RELIABLE_MESSAGE_BYTES, FRAGMENT_PAYLOAD_BYTES, connectionMemoryBound } from './config.js';
import type { ChannelSpec } from './config.js';
import type { Connection } from './connection.js';
import { patternBytes, simPair } from './testkit.js';
import type { HandshakeScript, SimPair } from './testkit.js';

const HOSTILE = NETSIM_PROFILES.hostile!;
const F = FRAGMENT_PAYLOAD_BYTES;

/** A reliable message a test can check: its number, then bytes that follow from the number. */
function numbered(tag: number, index: number, size: number): Uint8Array {
  const out = new Uint8Array(Math.max(4, size));
  new ByteWriter(out).u32(index);
  out.set(patternBytes(tag * 100_000 + index, out.length - 4), 4);
  return out;
}

/** Sizes that visit every interesting place: tiny, around one fragment, several fragments, the cap. */
function sizes(rng: Rng, count: number, cap: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const roll = rng.int(100);
    const size = roll < 55 ? rng.range(4, 200) : roll < 70 ? rng.pick([F - 1, F, F + 1, 2 * F, 2 * F + 1]) : roll < 95 ? rng.range(F, 6 * F) : rng.range(8 * F, 20 * F);
    out.push(Math.min(cap, size));
  }
  return out;
}

interface Traffic {
  /** Reliable messages one end still has to send, per channel. */
  readonly plan: Map<number, Uint8Array[]>;
  /** How many of each channel's plan were queued. */
  readonly queued: Map<number, number>;
  /** Reliable messages the other end received, per channel. */
  readonly got: Map<number, Uint8Array[]>;
  /** Counters of sequenced messages received, in arrival order. */
  readonly sequenced: number[];
  sequencedSent: number;
}

function traffic(reliableChannels: readonly number[]): Traffic {
  return {
    plan: new Map(reliableChannels.map((c) => [c, []])),
    queued: new Map(reliableChannels.map((c) => [c, 0])),
    got: new Map(reliableChannels.map((c) => [c, []])),
    sequenced: [],
    sequencedSent: 0,
  };
}

interface SessionOptions {
  readonly seed: number;
  readonly conditions: LinkConditions;
  readonly messages: number;
  readonly channels?: readonly ChannelSpec[];
  readonly handshake?: HandshakeScript;
  /** One message of the largest size the first reliable channel allows, in each direction. */
  readonly withLargest?: boolean;
  readonly maxMs?: number;
}

interface SessionResult {
  readonly pair: SimPair;
  readonly guest: Connection;
  readonly host: Connection;
  readonly fromGuest: Traffic;
  readonly fromHost: Traffic;
  readonly finished: boolean;
  readonly elapsedMs: number;
}

/** Runs one whole session: both ends send their plan while sequenced messages flow, until all reliable messages arrived. */
function session(options: SessionOptions): SessionResult {
  const pair = simPair({
    seed: options.seed,
    conditions: options.conditions,
    ...(options.channels === undefined ? {} : { channels: options.channels }),
    ...(options.handshake === undefined ? {} : { handshake: options.handshake }),
  });
  const layout = pair.host.channels;
  const reliableChannels = layout.filter((c) => c.kind === 'reliable').map((c) => c.index);
  const sequencedChannel = layout.find((c) => c.kind === 'sequenced')?.index;
  const { guest, host } = pair.connect(20_000);
  const rng = createRng(options.seed * 7919 + 13);
  const fromGuest = traffic(reliableChannels);
  const fromHost = traffic(reliableChannels);
  const bound = connectionMemoryBound(layout);

  const build = (t: Traffic, tag: number): void => {
    for (const channel of reliableChannels) {
      const cap = layout[channel]!.maxMessageBytes;
      const list = sizes(rng, options.messages, cap).map((size, i) => numbered(tag + channel, i, size));
      if (options.withLargest === true && channel === reliableChannels[0]) list[Math.floor(list.length / 2)] = numbered(tag + channel, Math.floor(list.length / 2), cap);
      t.plan.set(channel, list);
    }
  };
  build(fromGuest, 1);
  build(fromHost, 50);

  const listen = (connection: Connection, t: Traffic): void => {
    connection.onMessage((channel, data) => {
      if (channel === sequencedChannel) t.sequenced.push(new ByteReader(data).u32());
      else t.got.get(channel)!.push(data);
    });
  };
  listen(host, fromGuest);
  listen(guest, fromHost);

  const feed = (connection: Connection, t: Traffic): void => {
    for (const channel of reliableChannels) {
      const plan = t.plan.get(channel)!;
      let next = t.queued.get(channel)!;
      // A few at a time, as a game would; 'backpressure' just means later.
      for (let burst = rng.int(4); burst > 0 && next < plan.length; burst--) {
        if (connection.send(channel, plan[next]!) !== 'ok') break;
        next++;
      }
      t.queued.set(channel, next);
    }
    if (sequencedChannel !== undefined) {
      const counter = new Uint8Array(4 + rng.int(40));
      new ByteWriter(counter).u32(++t.sequencedSent);
      expect(connection.send(sequencedChannel, counter)).toBe('ok');
    }
  };

  const done = (t: Traffic): boolean => reliableChannels.every((c) => t.got.get(c)!.length === t.plan.get(c)!.length);
  const start = pair.clock.now();
  const maxMs = options.maxMs ?? 300_000;
  while (!(done(fromGuest) && done(fromHost)) && pair.clock.now() - start < maxMs) {
    if (guest.state !== 'connected' || host.state !== 'connected') break;
    feed(guest, fromGuest);
    feed(host, fromHost);
    pair.clock.advance(16);
    expect(guest.stats().bufferedBytes).toBeLessThanOrEqual(bound);
    expect(host.stats().bufferedBytes).toBeLessThanOrEqual(bound);
  }
  return { pair, guest, host, fromGuest, fromHost, finished: done(fromGuest) && done(fromHost), elapsedMs: pair.clock.now() - start };
}

/** Every reliable message arrived once, intact, in order; sequenced counters only ever went up. */
function expectPromisesKept(result: SessionResult, label: string): void {
  expect(result.guest.state, `${label}: guest state`).toBe('connected');
  expect(result.host.state, `${label}: host state`).toBe('connected');
  expect(result.finished, `${label}: all reliable messages arrived within the time limit`).toBe(true);
  for (const t of [result.fromGuest, result.fromHost]) {
    for (const [channel, plan] of t.plan) {
      const got = t.got.get(channel)!;
      expect(got.length, `${label}: channel ${channel} count`).toBe(plan.length);
      for (let i = 0; i < plan.length; i++) {
        if (!bytesEqual(got[i]!, plan[i]!)) throw new Error(`${label}: channel ${channel} message ${i} differs (got ${got[i]!.length} bytes, sent ${plan[i]!.length})`);
      }
    }
    for (let i = 1; i < t.sequenced.length; i++) {
      if (t.sequenced[i]! <= t.sequenced[i - 1]!) throw new Error(`${label}: sequenced message ${t.sequenced[i]} delivered after ${t.sequenced[i - 1]}`);
    }
    // Sequenced traffic really flowed. (Under the hostile profile about half arrives: a fifth is
    // lost and a third is overtaken by a newer message, which is the channel doing its job.)
    expect(t.sequenced.length, `${label}: sequenced messages delivered`).toBeGreaterThan(t.sequencedSent * 0.25);
  }
}

describe('reliable-ordered delivery under hostile conditions', () => {
  it('holds for 120 seeds with 20% loss, repeats, overtaking and 90 ms stalls', () => {
    let sent = 0;
    let lost = 0;
    let duplicated = 0;
    let reordered = 0;
    let stalled = 0;
    let retransmits = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const result = session({ seed, conditions: HOSTILE, messages: 60 });
      expectPromisesKept(result, `seed ${seed}`);
      const totals = result.pair.network.totals();
      sent += totals.sent;
      lost += totals.lost;
      duplicated += totals.duplicated;
      reordered += totals.reordered;
      stalled += totals.stalled;
      retransmits += result.guest.stats().retransmits + result.host.stats().retransmits;
      // No seed had an easy ride.
      expect(totals.lost / totals.sent, `seed ${seed}: loss`).toBeGreaterThan(0.12);
      expect(totals.lost / totals.sent, `seed ${seed}: loss`).toBeLessThan(0.28);
    }
    // The weather the transport worked against was the configured one, and every kind of trouble
    // happened thousands of times.
    expect(sent).toBeGreaterThan(50_000);
    expect(lost / sent).toBeGreaterThan(0.19);
    expect(lost / sent).toBeLessThan(0.21);
    expect(duplicated / (sent - lost)).toBeGreaterThan(0.09);
    expect(reordered / (sent - lost)).toBeGreaterThan(0.09);
    expect(stalled).toBeGreaterThan(1_000);
    expect(retransmits).toBeGreaterThan(5_000);
  });

  it('holds for the largest message the channel allows, both ways at once', () => {
    for (let seed = 101; seed <= 106; seed++) {
      const result = session({ seed, conditions: HOSTILE, messages: 12, withLargest: true });
      expectPromisesKept(result, `seed ${seed}`);
      const largest = result.fromGuest.got.get(CHANNEL_CONTROL)!.reduce((a, m) => Math.max(a, m.length), 0);
      expect(largest).toBe(DEFAULT_RELIABLE_MESSAGE_BYTES);
    }
  });

  it('holds with a small window, three reliable channels and a 256 KiB message cap', () => {
    const channels: ChannelSpec[] = [
      { kind: 'reliable', maxMessageBytes: 3 * F, windowMessages: 2, windowBytes: 3 * F },
      { kind: 'sequenced', maxMessageBytes: 64 },
      { kind: 'reliable', windowMessages: 4 },
      { kind: 'reliable', maxMessageBytes: 256 * F, windowBytes: 256 * F, windowMessages: 3 },
    ];
    for (let seed = 201; seed <= 206; seed++) {
      const result = session({ seed, conditions: HOSTILE, messages: 25, channels, withLargest: true });
      expectPromisesKept(result, `seed ${seed}`);
      expect(result.fromHost.got.get(3)!.length).toBe(25);
    }
  });

  it('holds through a protector when bytes are damaged on the way as well', () => {
    for (let seed = 301; seed <= 310; seed++) {
      const result = session({ seed, conditions: { ...HOSTILE, corrupt: 0.05 }, messages: 40, handshake: { protectorKey: seed } });
      expectPromisesKept(result, `seed ${seed}`);
      // Damaged packets were met and refused; none got through as data.
      const refused = result.guest.stats().unauthenticPackets + result.host.stats().unauthenticPackets;
      expect(refused).toBeGreaterThan(20);
      expect(result.guest.stats().malformedPackets + result.host.stats().malformedPackets).toBe(0);
    }
  });

  it('holds on a perfect link and on the named profiles', () => {
    for (const name of ['clean', 'lan', 'wifi', 'awdl', 'lossy']) {
      const result = session({ seed: 5, conditions: NETSIM_PROFILES[name]!, messages: 60 });
      expectPromisesKept(result, name);
    }
    const clean = session({ seed: 5, conditions: NETSIM_PROFILES.clean!, messages: 60 });
    expect(clean.guest.stats().retransmits).toBe(0);
    expect(clean.guest.stats().packetsLost).toBe(0);
    expect(clean.fromGuest.sequenced.length).toBe(clean.fromGuest.sequencedSent);
  });

  it('survives half of all packets lost in one direction and a four-second blackout', () => {
    const pair = simPair({ seed: 77 });
    const { guest, host } = pair.connect();
    pair.network.setLink(pair.guestAddress, pair.hostAddress, { latencyMs: 20, loss: 0.5 });
    pair.network.setLink(pair.hostAddress, pair.guestAddress, { latencyMs: 20, loss: 0.5, outages: [{ atMs: 2_000, durationMs: 4_000 }] });
    const got: Uint8Array[] = [];
    host.onMessage((_, data) => got.push(data));
    const plan = Array.from({ length: 80 }, (_, i) => numbered(9, i, i % 7 === 0 ? 5 * F : 60));
    for (const m of plan) expect(guest.send(CHANNEL_CONTROL, m)).toBe('ok');
    expect(pair.runUntil(() => got.length === plan.length, 120_000, 5)).toBe(true);
    plan.forEach((m, i) => expect(bytesEqual(got[i]!, m), `message ${i}`).toBe(true));
    expect(guest.state).toBe('connected');
  });

  it('is exact: the same seed gives the same session, packet for packet', () => {
    const numbers = (seed: number): unknown => {
      const r = session({ seed, conditions: HOSTILE, messages: 30 });
      return { elapsed: r.elapsedMs, guest: r.guest.stats(), host: r.host.stats(), network: r.pair.network.totals(), sequenced: r.fromGuest.sequenced };
    };
    expect(numbers(9)).toEqual(numbers(9));
    expect(numbers(9)).not.toEqual(numbers(10));
  });
});

describe('unreliable-sequenced delivery', () => {
  it('never delivers an old message after a newer one, over 60 seeds of overtaking and repeats', () => {
    let delivered = 0;
    let dropped = 0;
    for (let seed = 1; seed <= 60; seed++) {
      // Jitter far larger than the gap between sends, a quarter held back, a quarter repeated.
      const pair = simPair({ seed, conditions: { latencyMs: 30, jitterMs: 30, loss: 0.1, duplicate: 0.25, reorder: 0.25, reorderDelayMs: 80, spikes: { everyMs: 300, durationMs: 90 } } });
      const { guest, host } = pair.connect(20_000);
      const atHost: number[] = [];
      const atGuest: number[] = [];
      host.onMessage((_, data) => atHost.push(new ByteReader(data).u32()));
      guest.onMessage((_, data) => atGuest.push(new ByteReader(data).u32()));
      for (let i = 1; i <= 400; i++) {
        const body = new Uint8Array(4);
        new ByteWriter(body).u32(i);
        guest.send(CHANNEL_STATE, body);
        host.send(CHANNEL_STATE, body);
        pair.clock.advance(4);
      }
      pair.run(1000);
      for (const list of [atHost, atGuest]) {
        for (let i = 1; i < list.length; i++) {
          if (list[i]! <= list[i - 1]!) throw new Error(`seed ${seed}: ${list[i]} delivered after ${list[i - 1]}`);
        }
        delivered += list.length;
      }
      dropped += host.stats().staleMessages + guest.stats().staleMessages;
    }
    // Many messages arrived, and many stragglers and repeats were met and dropped.
    // 48 000 were sent. With delays spread over 60 ms and a send every 4 ms most are overtaken.
    expect(delivered).toBeGreaterThan(8_000);
    expect(dropped).toBeGreaterThan(20_000);
  });

  it('delivers everything, in order, when nothing goes wrong', () => {
    const pair = simPair({ conditions: { latencyMs: 12 } });
    const { guest, host } = pair.connect();
    const got: number[] = [];
    host.onMessage((_, data) => got.push(new ByteReader(data).u32()));
    for (let i = 1; i <= 300; i++) {
      const body = new Uint8Array(4);
      new ByteWriter(body).u32(i);
      guest.send(CHANNEL_STATE, body);
      pair.clock.advance(3);
    }
    pair.run(100);
    expect(got).toEqual(Array.from({ length: 300 }, (_, i) => i + 1));
    expect(host.stats().staleMessages).toBe(0);
  });
});
