/**
 * Hostile input. Whatever arrives on the socket (random bytes, well-formed prefixes with nonsense
 * behind them, real packets cut short, changed or replayed) must be dropped and counted: never
 * thrown, never allowed to grow a table, and, when a protector is installed, never allowed to
 * touch a connection's streams.
 *
 * "Never grows memory" is held structurally: after every storm each table of the endpoint is within
 * its fixed ceiling and each connection holds no more message bytes than its layout allows.
 */

import { describe, expect, it } from 'vitest';
import { createRng } from '../../engine/contracts/rng.js';
import type { Rng } from '../../engine/contracts/rng.js';
import { parseNetSimSpec } from '../sim/conditions.js';
import type { TappedDatagram } from '../sim/network.js';
import { ByteReader, ByteWriter, bytesEqual } from './bytes.js';
import {
  CHANNEL_CONTROL,
  CHANNEL_STATE,
  DEFAULT_TUNING,
  FRAGMENT_PAYLOAD_BYTES,
  MAX_DATAGRAM_BYTES,
  PREFIX_BYTES,
  WIRE_VERSION,
  channelLayoutHash,
  connectionMemoryBound,
  resolveChannels,
} from './config.js';
import type { ResolvedChannel, TransportTuning } from './config.js';
import type { Connection } from './connection.js';
import type { Endpoint } from './endpoint.js';
import { parseAddress } from './socket.js';
import type { NetAddress } from './socket.js';
import { patternBytes, simPair } from './testkit.js';
import type { SimPair } from './testkit.js';
import { FrameKind, decodeData, decodeDisconnect, decodeHandshake, decodePrefix, decodeReject, fragmentCount, fragmentLength } from './wire.js';

const F = FRAGMENT_PAYLOAD_BYTES;
/** Limits lifted, so that every datagram of a storm reaches the parsers instead of the rate limiter. */
const UNLIMITED: Partial<TransportTuning> = { strangerRatePerSec: 1e7, strangerBurst: 1e7, receiveRatePerSec: 1e7, receiveBurst: 1e7 };
const MAGIC = [0x44, 0x55, 0x43, 0x4b];

function randomBytes(rng: Rng, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = rng.int(256);
  return out;
}

/** A length that is usually small and sometimes at an edge. */
function someLength(rng: Rng): number {
  const roll = rng.int(100);
  if (roll < 60) return rng.int(64);
  if (roll < 85) return rng.int(MAX_DATAGRAM_BYTES + 1);
  return rng.pick([0, 1, 9, 10, 11, 24, 25, 26, F, F + 13, 1183, 1184, 1185, 1199, 1200, 1201, 1500, 4000]);
}

/** A data body that is nearly right: a sane header and frames whose fields are right most of the time. */
function nearlyData(rng: Rng, layout: readonly ResolvedChannel[]): Uint8Array {
  const w = new ByteWriter(new Uint8Array(4096));
  w.u32(rng.chance(0.9) ? rng.range(1, 3000) : rng.u32());
  if (rng.chance(0.7)) w.u32(0).u32(0);
  else w.u32(rng.chance(0.8) ? rng.int(40) : rng.u32()).u32(rng.chance(0.5) ? 0 : rng.u32());
  w.u16(rng.int(0x10000));
  for (let frames = rng.int(6); frames > 0; frames--) {
    const channel = rng.chance(0.93) ? rng.int(layout.length) : rng.int(16);
    const fits = layout[channel]?.kind === 'sequenced' ? FrameKind.Sequenced : rng.chance(0.6) ? FrameKind.Message : FrameKind.Fragment;
    const kind = rng.chance(0.93) ? fits : rng.int(16);
    const cap = layout[channel]?.maxMessageBytes ?? 100;
    w.u8(((kind & 15) << 4) | (channel & 15));
    w.u32(rng.chance(0.8) ? rng.int(64) : rng.u32());
    if (kind === FrameKind.Fragment) {
      const total = rng.chance(0.9) ? rng.range(F + 1, Math.max(F + 2, Math.min(cap, 6 * F))) : rng.u32();
      const index = rng.chance(0.9) ? rng.int(fragmentCount(Math.min(total, 300 * F))) : rng.int(0x10000);
      const right = total <= 300 * F && index < fragmentCount(total) ? fragmentLength(total, index) : F;
      const length = rng.chance(0.93) ? right : rng.int(1200);
      w.u32(total).u16(index).u16(rng.chance(0.97) ? length : rng.int(0x10000));
      if (w.remaining < length) break;
      w.put(randomBytes(rng, rng.chance(0.95) ? length : rng.int(length + 1)));
    } else {
      const length = rng.chance(0.93) ? rng.int(Math.min(cap, 80) + 1) : rng.int(1200);
      w.u16(rng.chance(0.97) ? length : rng.int(0x10000));
      if (w.remaining < length) break;
      w.put(randomBytes(rng, rng.chance(0.95) ? length : rng.int(length + 1)));
    }
    if (w.remaining < 40) break;
  }
  return w.toBytes();
}

/** A handshake body that is nearly right for an endpoint with this protocol id and layout. */
function nearlyHandshake(rng: Rng, protocolId: number, layoutHash: number): Uint8Array {
  const w = new ByteWriter(new Uint8Array(1300));
  const length = rng.chance(0.8) ? rng.int(40) : rng.pick([0, 1023, 1024, 1025, 1100]);
  w.u8(rng.chance(0.6) ? 0 : rng.chance(0.8) ? rng.int(8) : rng.int(256));
  w.u32(rng.chance(0.95) ? rng.range(1, 5000) : 0);
  w.u32(rng.chance(0.9) ? protocolId : rng.u32());
  w.u32(rng.chance(0.9) ? layoutHash : rng.u32());
  w.u16(rng.chance(0.9) ? length : rng.int(0x10000));
  w.put(randomBytes(rng, rng.chance(0.9) ? length : rng.int(length + 1)));
  return w.toBytes();
}

/** A datagram with our magic and a prefix that is right most of the time, around a nearly right body. */
function plausible(rng: Rng, endpoint: Endpoint, ids: readonly number[], disconnects = true): Uint8Array {
  let type = rng.chance(0.9) ? rng.pick([1, 1, 2, 3, 3, 3, 4, 5, 7]) : rng.int(16);
  // A well-formed disconnect from the peer's address ends an unprotected connection, as it should;
  // a test that wants to keep hammering the connection asks for none.
  if (!disconnects && type === 4) type = 3;
  const flags = rng.chance(0.92) ? (rng.chance(0.25) ? 0x10 : 0) : rng.int(16) << 4;
  const version = rng.chance(0.94) ? WIRE_VERSION : rng.int(256);
  // The first id of the list is the one that matters to the test: it is named half of the time.
  const id = ids.length > 0 && rng.chance(0.5) ? ids[0]! : ids.length > 0 && rng.chance(0.4) ? rng.pick(ids) : rng.chance(0.6) ? 0 : rng.u32();
  const body = type === 1 ? nearlyHandshake(rng, endpoint.protocolId, channelLayoutHash(endpoint.channels)) : type === 3 ? nearlyData(rng, endpoint.channels) : randomBytes(rng, rng.chance(0.5) ? rng.int(3) : rng.int(30));
  const out = new Uint8Array(PREFIX_BYTES + body.length);
  new ByteWriter(out).put(Uint8Array.from(MAGIC)).u8(version).u8((type & 15) | flags).u32(id).put(body);
  return out;
}

/** Every table of both endpoints is within its ceiling, and every connection within its layout's bound. */
function expectBounded(pair: SimPair, label: string): void {
  for (const endpoint of [pair.host, pair.guest]) {
    const f = endpoint.footprint();
    expect(f.connections, `${label}: connections`).toBeLessThanOrEqual(DEFAULT_TUNING.maxConnections);
    expect(f.pending, `${label}: pending`).toBeLessThanOrEqual(DEFAULT_TUNING.maxPending);
    expect(f.tombstones, `${label}: tombstones`).toBeLessThanOrEqual(32);
    expect(f.knocks, `${label}: knocks`).toBeLessThanOrEqual(16);
    expect(endpoint.connections().length).toBe(f.connections);
    const bound = connectionMemoryBound(endpoint.channels);
    const receiveBound = endpoint.channels.reduce((sum, c) => sum + (c.kind === 'reliable' ? c.windowBytes + c.maxMessageBytes : 0), 0);
    for (const connection of endpoint.connections()) {
      const stats = connection.stats();
      expect(stats.bufferedBytes, `${label}: buffered bytes`).toBeLessThanOrEqual(bound);
      expect(stats.receiveBufferBytes, `${label}: receive buffer`).toBeLessThanOrEqual(receiveBound);
    }
  }
  // One timer per endpoint at most; everything else on the clock is a datagram on its way.
  expect(pair.clock.pending, `${label}: timers`).toBeLessThanOrEqual(2 + pair.network.inFlight);
}

/** A pool of addresses nobody is bound to. */
function strangers(rng: Rng, count: number): NetAddress[] {
  return Array.from({ length: count }, (_, i) => ({ host: `10.9.${rng.int(250)}.${i % 250}`, port: rng.range(1024, 65535) }));
}

describe('the decoders', () => {
  it('return a value or a refusal for any bytes at all, and what they accept obeys the layout', () => {
    const layouts = [
      resolveChannels(),
      resolveChannels([{ kind: 'sequenced', maxMessageBytes: 16 }]),
      resolveChannels([{ kind: 'reliable', maxMessageBytes: 3000, windowMessages: 2 }, { kind: 'reliable' }, { kind: 'sequenced' }, { kind: 'reliable', maxMessageBytes: 10 }]),
    ];
    const rng = createRng(20260101);
    let accepted = 0;
    let frames = 0;
    for (let i = 0; i < 120_000; i++) {
      const layout = layouts[i % layouts.length]!;
      const bytes = i % 3 === 0 ? randomBytes(rng, someLength(rng)) : nearlyData(rng, layout);
      // None of these may throw; that is the test.
      decodePrefix(bytes);
      decodeHandshake(bytes);
      decodeReject(bytes);
      decodeDisconnect(bytes);
      const packet = decodeData(bytes, layout);
      if (packet === undefined) continue;
      accepted++;
      expect(packet.seq).toBeGreaterThan(0);
      for (const f of packet.frames) {
        frames++;
        const channel = layout[f.channel]!;
        expect(channel).toBeDefined();
        expect(f.kind === FrameKind.Sequenced).toBe(channel.kind === 'sequenced');
        expect(f.total).toBeLessThanOrEqual(channel.maxMessageBytes);
        if (f.kind === FrameKind.Fragment) {
          expect(f.total).toBeGreaterThan(F);
          expect(f.index).toBeLessThan(fragmentCount(f.total));
          expect(f.data.length).toBe(fragmentLength(f.total, f.index));
        } else {
          expect(f.data.length).toBe(f.total);
          expect(f.index).toBe(0);
        }
      }
    }
    // The generator reached the deep paths: thousands of bodies were well-formed enough to accept.
    expect(accepted).toBeGreaterThan(5_000);
    expect(frames).toBeGreaterThan(5_000);
  });

  it('refuse every cut of a nearly right handshake packet', () => {
    const rng = createRng(7);
    let accepted = 0;
    for (let i = 0; i < 20_000; i++) {
      const body = nearlyHandshake(rng, 0, 1234);
      const bytes = new Uint8Array(PREFIX_BYTES + body.length);
      new ByteWriter(bytes).put(Uint8Array.from(MAGIC)).u8(1).u8(1).u32(0).put(body);
      const packet = decodeHandshake(bytes);
      if (packet === undefined) continue;
      accepted++;
      expect(packet.sourceId).not.toBe(0);
      expect(packet.step).toBeLessThan(8);
      expect(packet.payload.length).toBeLessThanOrEqual(1024);
      expect(bytes.length).toBe(PREFIX_BYTES + 15 + packet.payload.length);
      const cut = rng.int(bytes.length);
      expect(decodeHandshake(bytes.subarray(0, cut))).toBeUndefined();
    }
    expect(accepted).toBeGreaterThan(5_000);
  });

  it('the text parsers return a value or an error for any string', () => {
    const rng = createRng(99);
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789=,/+%.:[]-_ \t\u0000é\uffff';
    for (let i = 0; i < 20_000; i++) {
      let s = '';
      for (let n = rng.int(40); n > 0; n--) s += rng.chance(0.2) ? rng.pick(['loss=', 'spike=', 'seed=', 'lossy', '127.0.0.1', '::1', ':47000', '[', ']']) : alphabet[rng.int(alphabet.length)]!;
      const spec = parseNetSimSpec(s);
      expect(typeof spec.ok).toBe('boolean');
      const address = parseAddress(s);
      if (address !== undefined) {
        expect(address.port).toBeGreaterThan(0);
        expect(address.port).toBeLessThan(65536);
      }
    }
  });
});

describe('an endpoint under random datagrams', () => {
  it('drops and counts pure noise without looking past the first bytes', () => {
    const pair = simPair({ tuning: UNLIMITED });
    const { host } = pair.connect();
    const rng = createRng(1);
    const from = strangers(rng, 50);
    const before = pair.host.counters();
    let expected = { short: 0, long: 0, magic: 0 };
    const total = 30_000;
    for (let i = 0; i < total; i++) {
      const bytes = randomBytes(rng, someLength(rng));
      // Random bytes that happen to spell the magic would be a different test.
      if (bytes.length >= 4) bytes[0] = 0x00;
      if (bytes.length < PREFIX_BYTES) expected = { ...expected, short: expected.short + 1 };
      else if (bytes.length > MAX_DATAGRAM_BYTES) expected = { ...expected, long: expected.long + 1 };
      else expected = { ...expected, magic: expected.magic + 1 };
      pair.network.inject(rng.pick(from), pair.hostAddress, bytes);
    }
    const after = pair.host.counters();
    expect(after.droppedTooShort - before.droppedTooShort).toBe(expected.short);
    expect(after.droppedTooLong - before.droppedTooLong).toBe(expected.long);
    expect(after.droppedBadMagic - before.droppedBadMagic).toBe(expected.magic);
    expect(after.datagramsIn - before.datagramsIn).toBe(total);
    // Nothing was sent in answer, and the connection never noticed.
    expect(after.datagramsOut).toBe(before.datagramsOut);
    expect(host.state).toBe('connected');
    expectBounded(pair, 'noise');
  });

  it('survives nearly right packets from strangers and from the peer’s own address', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const pair = simPair({ seed, tuning: UNLIMITED });
      const { guest, host } = pair.connect();
      const rng = createRng(seed * 31);
      const from = strangers(rng, 40);
      let delivered = 0;
      host.onMessage((channel, data) => {
        delivered++;
        expect(data.length).toBeLessThanOrEqual(pair.host.channels[channel]!.maxMessageBytes);
      });
      const ids = [host.id, guest.id, 1, 2, 3];
      for (let i = 0; i < 12_000; i++) {
        // Disconnects only in the last sixth, so the connection is there to be hammered until then.
        const bytes = plausible(rng, pair.host, ids, i >= 10_000);
        // A third of them claim to come from the connected peer: those reach the connection itself.
        pair.network.inject(rng.chance(0.33) ? pair.guestAddress : rng.pick(from), pair.hostAddress, bytes);
        if (i % 20 === 0) pair.clock.advance(1);
        if (i % 500 === 0) expectBounded(pair, `seed ${seed} at ${i}`);
      }
      pair.run(200);
      expectBounded(pair, `seed ${seed}`);
      const c = pair.host.counters();
      // Every kind of refusal happened, so every branch of the dispatcher was reached.
      for (const key of ['droppedBadFlags', 'droppedBadVersion', 'droppedBadType', 'droppedMalformed', 'droppedUnknownConnection', 'droppedHandshake', 'rejectsSent', 'knocksIn'] as const) {
        expect(c[key], `seed ${seed}: ${key}`).toBeGreaterThan(0);
      }
      expect(c.listenerErrors).toBe(0);
      // Without a protector, well-formed frames from the peer's address are the peer's frames, and
      // a well-formed disconnect from there is the peer's disconnect.
      expect(delivered, `seed ${seed}: delivered`).toBeGreaterThan(0);
      expect(host.stats().malformedPackets, `seed ${seed}: malformed`).toBeGreaterThan(50);
      expect(host.closeInfo?.reason, `seed ${seed}`).toBe('remote');
    }
  });

  it('keeps unfinished handshakes within their cap under a flood of first messages, and still lets a real peer in', () => {
    const pair = simPair({ tuning: UNLIMITED });
    const rng = createRng(5);
    const layoutHash = channelLayoutHash(pair.host.channels);
    let peakPending = 0;
    let peakConnections = 0;
    const flood = (count: number): void => {
      for (let i = 0; i < count; i++) {
        const bytes = new Uint8Array(PREFIX_BYTES + 15);
        new ByteWriter(bytes).put(Uint8Array.from(MAGIC)).u8(WIRE_VERSION).u8(1).u32(0).u8(0).u32(rng.range(1, 0x7fffffff)).u32(0).u32(layoutHash).u16(0);
        pair.network.inject({ host: `10.7.${rng.int(250)}.${rng.int(250)}`, port: rng.range(1024, 65535) }, pair.hostAddress, bytes);
        const f = pair.host.footprint();
        peakPending = Math.max(peakPending, f.pending);
        peakConnections = Math.max(peakConnections, f.connections);
        pair.clock.advance(1);
      }
    };
    flood(3000);
    expect(peakPending).toBeLessThanOrEqual(DEFAULT_TUNING.maxPending);
    expect(peakConnections).toBe(DEFAULT_TUNING.maxConnections);
    expect(pair.host.counters().pendingEvicted).toBeGreaterThan(2900);
    // In the middle of it a real peer connects and talks.
    const { guest, host } = pair.connect();
    const got: Uint8Array[] = [];
    host.onMessage((_, data) => got.push(data));
    guest.send(CHANNEL_CONTROL, patternBytes(1, 3 * F));
    flood(500);
    expect(got).toHaveLength(1);
    expect(bytesEqual(got[0]!, patternBytes(1, 3 * F))).toBe(true);
    expect(host.state).toBe('connected');
    // Left alone, the unanswered attempts time out and nothing remains but the real connection.
    pair.run(6000, 50);
    expect(pair.host.footprint()).toMatchObject({ connections: 1, pending: 0 });
    expectBounded(pair, 'handshake flood');
  });

  it('with the default limits, a flood is mostly dropped before it is parsed', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    const rng = createRng(3);
    const got: Uint8Array[] = [];
    host.onMessage((_, data) => got.push(data));
    const before = pair.host.counters();
    const total = 20_000;
    // 10 000 datagrams a second for two seconds, from a handful of addresses.
    const from = strangers(rng, 5);
    for (let i = 0; i < total; i++) {
      pair.network.inject(rng.pick(from), pair.hostAddress, plausible(rng, pair.host, [host.id]));
      if (i % 10 === 0) pair.clock.advance(1);
      if (i % 2000 === 0) expect(guest.send(CHANNEL_CONTROL, patternBytes(i, 2 * F))).toBe('ok');
    }
    pair.run(100);
    const after = pair.host.counters();
    const delta = (key: keyof typeof after): number => after[key] - before[key];
    // What the first ten bytes rule out is dropped before the limiter is even asked.
    const atTheDoor = delta('droppedTooShort') + delta('droppedTooLong') + delta('droppedBadMagic') + delta('droppedBadFlags');
    const looked = total - atTheDoor - delta('droppedRateLimited');
    expect(atTheDoor).toBeGreaterThan(1000);
    expect(delta('droppedRateLimited')).toBeGreaterThan(15_000);
    // Past the door: the burst of 60 and 60 a second for two seconds, give or take a few.
    expect(looked).toBeGreaterThanOrEqual(175);
    expect(looked).toBeLessThanOrEqual(185);
    // The connected peer has its own allowance: its messages all arrived meanwhile.
    expect(got).toHaveLength(10);
    got.forEach((m, i) => expect(bytesEqual(m, patternBytes(i * 2000, 2 * F))).toBe(true));
    expect(host.stats().wrongAddressPackets).toBeGreaterThan(0);
    expectBounded(pair, 'default limits');
  });
});

/** The mutations of one real datagram: cuts, changed bits, changed bytes, extra bytes, and itself. */
function mutations(rng: Rng, data: Uint8Array, cuts: number, flips: number): Uint8Array[] {
  const out: Uint8Array[] = [data.slice()];
  for (let i = 0; i < cuts; i++) out.push(data.slice(0, rng.int(data.length)));
  for (const edge of [0, 1, 9, 10, 11, 23, 24, 25]) if (edge < data.length) out.push(data.slice(0, edge));
  for (let i = 0; i < flips; i++) {
    const copy = data.slice();
    // Headers matter most: half of the changes land in the first 40 bytes.
    const at = rng.chance(0.5) ? rng.int(Math.min(40, copy.length)) : rng.int(copy.length);
    copy[at] = rng.chance(0.5) ? copy[at]! ^ (1 << rng.int(8)) : rng.int(256);
    out.push(copy);
  }
  const longer = new Uint8Array(data.length + 1 + rng.int(8));
  longer.set(data);
  out.push(longer);
  return out;
}

interface Stream {
  readonly sent: Uint8Array[];
  readonly got: Uint8Array[];
  readonly sequenced: number[];
  counter: number;
}

/**
 * A session in which every real datagram is followed by a swarm of its own mutations, injected from
 * the true source address. Returns what each side sent and received.
 */
function stormSession(seed: number, protectorKey: number | undefined, rounds: number): { pair: SimPair; guest: Connection; host: Connection; up: Stream; down: Stream; injected: number } {
  const pair = simPair({ seed, tuning: UNLIMITED, conditions: { latencyMs: 3 }, ...(protectorKey === undefined ? {} : { handshake: { protectorKey } }) });
  const rng = createRng(seed * 977);
  const captured: TappedDatagram[] = [];
  pair.network.tap((d) => captured.push(d));
  let injected = 0;
  const storm = (): void => {
    for (const d of captured.splice(0)) {
      for (const m of mutations(rng, d.data, 6, 14)) {
        pair.network.inject(d.from, d.to, m);
        injected++;
      }
    }
  };
  const { guest, host } = pair.connect();
  storm();
  const up: Stream = { sent: [], got: [], sequenced: [], counter: 0 };
  const down: Stream = { sent: [], got: [], sequenced: [], counter: 0 };
  const listen = (connection: Connection, stream: Stream): void => {
    connection.onMessage((channel, data) => {
      if (channel === CHANNEL_STATE) stream.sequenced.push(new ByteReader(data).u32());
      else stream.got.push(data);
    });
  };
  listen(host, up);
  listen(guest, down);
  const talk = (connection: Connection, stream: Stream, tag: number): void => {
    if (connection.state !== 'connected') return;
    for (let n = rng.int(3); n > 0; n--) {
      const message = patternBytes(tag * 10_000 + stream.sent.length, rng.pick([1, 30, 200, F, F + 1, 3 * F + 5]));
      if (connection.send(CHANNEL_CONTROL, message) === 'ok') stream.sent.push(message);
    }
    const state = new Uint8Array(8);
    new ByteWriter(state).u32(++stream.counter);
    connection.send(CHANNEL_STATE, state);
  };
  for (let round = 0; round < rounds; round++) {
    talk(guest, up, 1);
    talk(host, down, 2);
    pair.clock.advance(4);
    storm();
    if (round % 20 === 0) expectBounded(pair, `seed ${seed} round ${round}`);
  }
  // Quiet at the end, so that everything still on its way arrives.
  pair.network.tap(() => {});
  pair.run(3000, 10);
  expectBounded(pair, `seed ${seed}`);
  return { pair, guest, host, up, down, injected };
}

describe('real packets cut short, changed and replayed', () => {
  it('never throw and never grow anything, with no protector to tell them apart', () => {
    let injected = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const result = stormSession(seed, undefined, 60);
      injected += result.injected;
      expect(result.pair.host.counters().listenerErrors).toBe(0);
      expect(result.pair.guest.counters().listenerErrors).toBe(0);
      // Whatever got through, it never exceeded what the layout allows.
      for (const m of [...result.up.got, ...result.down.got]) expect(m.length).toBeLessThanOrEqual(65 * F);
    }
    expect(injected).toBeGreaterThan(40_000);
  });

  it('cannot touch a protected connection: every message arrives once, intact and in order', () => {
    let injected = 0;
    let refused = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const { guest, host, up, down, injected: n } = stormSession(seed, 4000 + seed, 60);
      injected += n;
      expect(guest.state, `seed ${seed}`).toBe('connected');
      expect(host.state, `seed ${seed}`).toBe('connected');
      for (const [name, stream] of [['up', up], ['down', down]] as const) {
        expect(stream.sent.length).toBeGreaterThan(30);
        expect(stream.got.length, `seed ${seed} ${name}: count`).toBe(stream.sent.length);
        stream.sent.forEach((m, i) => {
          if (!bytesEqual(stream.got[i]!, m)) throw new Error(`seed ${seed} ${name}: message ${i} differs`);
        });
        for (let i = 1; i < stream.sequenced.length; i++) expect(stream.sequenced[i]!).toBeGreaterThan(stream.sequenced[i - 1]!);
        // Nothing invented arrived either: the newest counter delivered is one that was sent.
        expect(stream.sequenced.at(-1)).toBeLessThanOrEqual(stream.counter);
        expect(stream.sequenced.length).toBeGreaterThan(stream.counter * 0.9);
      }
      for (const stats of [guest.stats(), host.stats()]) {
        // Not one forged packet was parsed as data, and none moved an ack or a round-trip estimate.
        expect(stats.malformedPackets, `seed ${seed}`).toBe(0);
        expect(stats.retransmits, `seed ${seed}`).toBe(0);
        expect(stats.rttMs!, `seed ${seed}`).toBeLessThan(20);
        refused += stats.unauthenticPackets;
      }
    }
    expect(injected).toBeGreaterThan(40_000);
    expect(refused).toBeGreaterThan(30_000);
  });

  it('a flood from the peer’s own address starves the peer only while it lasts', () => {
    const pair = simPair({ handshake: { protectorKey: 5 }, conditions: { latencyMs: 5 } });
    const { guest, host } = pair.connect();
    const rng = createRng(11);
    const got: Uint8Array[] = [];
    host.onMessage((_, data) => got.push(data));
    const sent: Uint8Array[] = [];
    // 5 000 forged packets a second for three seconds, addressed to the live connection.
    for (let ms = 0; ms < 3000; ms++) {
      for (let i = 0; i < 5; i++) pair.network.inject(pair.guestAddress, pair.hostAddress, plausible(rng, pair.host, [host.id]));
      if (ms % 100 === 0) {
        const message = patternBytes(ms, 2 * F);
        expect(guest.send(CHANNEL_CONTROL, message)).toBe('ok');
        sent.push(message);
      }
      pair.clock.advance(1);
    }
    expect(pair.host.counters().droppedRateLimited).toBeGreaterThan(10_000);
    expect(host.state).toBe('connected');
    pair.run(5000, 5);
    expect(got).toHaveLength(sent.length);
    sent.forEach((m, i) => expect(bytesEqual(got[i]!, m)).toBe(true));
    expect(host.stats().malformedPackets).toBe(0);
    expectBounded(pair, 'spoofed flood');
  });
});
