/**
 * The limits: packet and message sizes, rate limits per peer and for strangers, the caps on
 * connections, pending handshakes, knocks and tombstones, send-queue backpressure, and above all
 * the memory one connection may hold. An unfinished message is bounded while its connection lives
 * and gone when it closes.
 */

import { describe, expect, it } from 'vitest';
import { createRng } from '../../engine/contracts/rng.js';
import { bytesEqual } from './bytes.js';
import {
  CHANNEL_CONTROL,
  CHANNEL_STATE,
  DEFAULT_RELIABLE_MESSAGE_BYTES,
  DEFAULT_TUNING,
  FRAGMENT_PAYLOAD_BYTES,
  MAX_DATAGRAM_BYTES,
  MAX_PACKET_BYTES,
  MAX_PROTECTOR_OVERHEAD_BYTES,
  MAX_RELIABLE_MESSAGE_BYTES,
  MAX_SEQUENCED_PAYLOAD_BYTES,
  PREFIX_BYTES,
  connectionMemoryBound,
  resolveChannels,
  resolveTuning,
} from './config.js';
import type { ResolvedChannel } from './config.js';
import type { CloseInfo, Connection } from './connection.js';
import { createEndpoint } from './endpoint.js';
import type { Endpoint } from './endpoint.js';
import type { HandshakeDriver, PacketProtector } from './handshake.js';
import { patternBytes, simPair } from './testkit.js';
import type { SimPair } from './testkit.js';
import { DataBodyWriter, PacketType, RejectReason, decodePrefix, encodeKnock, encodePacket } from './wire.js';

const F = FRAGMENT_PAYLOAD_BYTES;

/** What the reliable receivers of a layout may hold: each window plus one message. */
function receiveBound(channels: readonly ResolvedChannel[]): number {
  return channels.reduce((sum, c) => sum + (c.kind === 'reliable' ? c.windowBytes + c.maxMessageBytes : 0), 0);
}

/** Another endpoint on the pair's network. */
function extraEndpoint(pair: SimPair, n: number): Endpoint {
  const ids = createRng(9000 + n);
  return createEndpoint({ socket: pair.network.bind({ host: `10.0.1.${n}`, port: 47000 }), clock: pair.clock, randomU32: () => ids.u32() });
}

describe('sizes', () => {
  it('the default layout has the bound the documentation states', () => {
    const layout = resolveChannels();
    expect(layout.map((c) => [c.name, c.kind, c.maxMessageBytes])).toEqual([
      ['control', 'reliable', 65 * 1024],
      ['state', 'sequenced', 1100],
    ]);
    expect(DEFAULT_RELIABLE_MESSAGE_BYTES).toBe(66_560);
    // Receivers: a window of four messages and one more. Senders: 1 MiB reliable, 64 KiB sequenced.
    expect(receiveBound(layout)).toBe(5 * 66_560);
    expect(connectionMemoryBound(layout)).toBe(5 * 66_560 + 1024 * 1024 + 64 * 1024);
  });

  it('refuses messages over the channel’s cap and channels that do not exist', () => {
    const pair = simPair();
    const { guest } = pair.connect();
    expect(guest.send(CHANNEL_CONTROL, new Uint8Array(DEFAULT_RELIABLE_MESSAGE_BYTES))).toBe('ok');
    expect(guest.send(CHANNEL_CONTROL, new Uint8Array(DEFAULT_RELIABLE_MESSAGE_BYTES + 1))).toBe('too-large');
    expect(guest.send(CHANNEL_STATE, new Uint8Array(MAX_SEQUENCED_PAYLOAD_BYTES))).toBe('ok');
    expect(guest.send(CHANNEL_STATE, new Uint8Array(MAX_SEQUENCED_PAYLOAD_BYTES + 1))).toBe('too-large');
    for (const channel of [2, -1, 0.5, NaN, 8]) expect(guest.send(channel, new Uint8Array(1))).toBe('bad-channel');
    guest.close();
    expect(guest.send(CHANNEL_CONTROL, new Uint8Array(1))).toBe('closed');
  });

  it('refuses layouts and tunings that cannot work, at construction', () => {
    expect(() => resolveChannels([])).toThrow(RangeError);
    expect(() => resolveChannels(new Array(9).fill({ kind: 'sequenced' }))).toThrow(RangeError);
    expect(() => resolveChannels([{ kind: 'reliable', maxMessageBytes: MAX_RELIABLE_MESSAGE_BYTES + 1 }])).toThrow(RangeError);
    expect(() => resolveChannels([{ kind: 'reliable', maxMessageBytes: 4096, windowBytes: 4095 }])).toThrow(RangeError);
    expect(() => resolveChannels([{ kind: 'reliable', windowMessages: 0 }])).toThrow(RangeError);
    expect(() => resolveChannels([{ kind: 'sequenced', maxMessageBytes: MAX_SEQUENCED_PAYLOAD_BYTES + 1 }])).toThrow(RangeError);
    expect(() => resolveChannels([{ kind: 'sequenced', windowMessages: 4 }])).toThrow(RangeError);
    expect(() => resolveChannels([{ kind: 'bogus' as 'reliable' }])).toThrow(RangeError);
    expect(resolveChannels([{ kind: 'reliable', maxMessageBytes: MAX_RELIABLE_MESSAGE_BYTES }])[0]!.maxMessageBytes).toBe(256 * 1024);
    for (const bad of [{ keepAliveMs: 0 }, { timeoutMs: -1 }, { sendRatePerSec: NaN }, { ackEveryPackets: 33 }, { ackEveryPackets: 1.5 }, { maxConnections: 0 }, { minRtoMs: 500, maxRtoMs: 400 }, { ackDelayMs: -1 }]) {
      expect(() => resolveTuning(bad), JSON.stringify(bad)).toThrow(RangeError);
    }
    expect(resolveTuning({ timeoutMs: 1234 })).toEqual({ ...DEFAULT_TUNING, timeoutMs: 1234 });
  });

  it('never sends a datagram over 1184 bytes, whatever the protector adds, and fills packets well', () => {
    /** A protector that adds `overhead` bytes and nothing else. */
    const padding = (overhead: number): PacketProtector => ({
      overhead,
      seal: (_prefix, body) => {
        const out = new Uint8Array(body.length + overhead);
        out.set(body);
        return out;
      },
      open: (_prefix, sealed) => (sealed.length < overhead ? undefined : sealed.slice(0, sealed.length - overhead)),
    });
    /** Three empty messages, then the padding protector (or none). */
    const handshake = (role: 'initiator' | 'responder', overhead: number | undefined): HandshakeDriver => {
      let calls = 0;
      const done = overhead === undefined ? {} : { protector: padding(overhead) };
      return {
        step(message) {
          calls++;
          if (role === 'initiator') return message === undefined ? { type: 'send', payload: new Uint8Array(0) } : { type: 'done', payload: new Uint8Array(0), ...done };
          return calls === 1 ? { type: 'send', payload: new Uint8Array(0) } : { type: 'done', ...done };
        },
      };
    };
    for (const overhead of [undefined, 0, 8, 16, MAX_PROTECTOR_OVERHEAD_BYTES]) {
      const pair = simPair({ conditions: { latencyMs: 2, loss: 0.05 }, seed: 3 });
      pair.host.listen({ handshake: () => handshake('responder', overhead) });
      let largest = 0;
      let full = 0;
      let count = 0;
      pair.network.tap((d) => {
        count++;
        largest = Math.max(largest, d.data.length);
        // A packet that carries a whole fragment: prefix, data header, frame header, 1024 bytes.
        if (d.data.length >= PREFIX_BYTES + 14 + 13 + F) full++;
        if (d.data.length > MAX_PACKET_BYTES) throw new Error(`a datagram of ${d.data.length} bytes was sent`);
      });
      let accepted: Connection | undefined;
      pair.host.onConnection((c) => (accepted = c));
      const guest = pair.guest.connect(pair.hostAddress, { handshake: handshake('initiator', overhead) });
      pair.run(2000);
      expect(guest.state, `overhead ${overhead}`).toBe('connected');
      const got: Uint8Array[] = [];
      accepted!.onMessage((channel, data) => {
        if (channel === CHANNEL_CONTROL) got.push(data);
      });
      const rng = createRng(4);
      const sent: Uint8Array[] = [];
      for (let i = 0; i < 40; i++) {
        const reliable = patternBytes(i, rng.pick([10, F, F + 1, 7 * F + 3, DEFAULT_RELIABLE_MESSAGE_BYTES]));
        expect(guest.send(CHANNEL_CONTROL, reliable)).toBe('ok');
        sent.push(reliable);
        guest.send(CHANNEL_STATE, new Uint8Array(rng.pick([0, 500, MAX_SEQUENCED_PAYLOAD_BYTES])));
        pair.run(60);
      }
      expect(pair.runUntil(() => got.length === sent.length, 60_000, 5), `overhead ${overhead}`).toBe(true);
      sent.forEach((m, i) => expect(bytesEqual(got[i]!, m), `overhead ${overhead} message ${i}`).toBe(true));
      // Room is used: the largest datagram is close to the limit, and most carry a whole fragment.
      expect(largest, `overhead ${overhead}`).toBeGreaterThan(MAX_PACKET_BYTES - 100);
      expect(full, `overhead ${overhead}`).toBeGreaterThan(count / 2);
    }
    // The relay headroom is real: a full packet plus 16 bytes is still one datagram.
    expect(MAX_PACKET_BYTES + 16).toBe(MAX_DATAGRAM_BYTES);
  });

  it('drops a datagram of 1201 bytes at the door and reads one of 1200', () => {
    const pair = simPair();
    const stranger = { host: '10.5.5.5', port: 5 };
    const big = new Uint8Array(MAX_DATAGRAM_BYTES + 1);
    big.set(encodeKnock());
    pair.network.inject(stranger, pair.hostAddress, big);
    expect(pair.host.counters()).toMatchObject({ droppedTooLong: 1, droppedMalformed: 0 });
    pair.network.inject(stranger, pair.hostAddress, big.subarray(0, MAX_DATAGRAM_BYTES));
    // Read, and refused for what it is: a knock with something behind it.
    expect(pair.host.counters()).toMatchObject({ droppedTooLong: 1, droppedMalformed: 1, knocksIn: 0 });
    pair.network.inject(stranger, pair.hostAddress, encodeKnock());
    expect(pair.host.counters().knocksIn).toBe(1);
  });
});

describe('rate limits', () => {
  it('strangers share one allowance: a burst of 60, then 60 a second', () => {
    const pair = simPair();
    const rng = createRng(1);
    const knockFrom = (): void => pair.network.inject({ host: `10.3.${rng.int(250)}.${rng.int(250)}`, port: 1 + rng.int(60000) }, pair.hostAddress, encodeKnock());
    for (let i = 0; i < 1000; i++) knockFrom();
    expect(pair.host.counters()).toMatchObject({ knocksIn: 60, droppedRateLimited: 940 });
    pair.clock.advance(500);
    for (let i = 0; i < 1000; i++) knockFrom();
    expect(pair.host.counters()).toMatchObject({ knocksIn: 90, droppedRateLimited: 1910 });
    // The allowance never holds more than its burst, however long the quiet.
    pair.clock.advance(60_000);
    for (let i = 0; i < 1000; i++) knockFrom();
    expect(pair.host.counters().knocksIn).toBe(150);
  });

  it('a connected peer has its own allowance, which strangers cannot use up', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    const got: number[] = [];
    host.onMessage((_, data) => got.push(data[0]!));
    for (let round = 0; round < 50; round++) {
      for (let i = 0; i < 200; i++) pair.network.inject({ host: '10.3.3.3', port: 3 }, pair.hostAddress, encodeKnock());
      guest.send(CHANNEL_CONTROL, Uint8Array.of(round));
      pair.clock.advance(20);
    }
    expect(got).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(pair.host.counters().droppedRateLimited).toBeGreaterThan(9000);
    expect(host.stats().retransmits + guest.stats().retransmits).toBe(0);
  });

  it('a peer that sends faster than its allowance has the excess dropped, and reliable delivery still completes', () => {
    // The guest ignores pacing; the host keeps the default allowance of 160 packets and 480 a second.
    const pair = simPair({ tuning: { sendRatePerSec: 1e6, sendBurst: 1e6 }, hostTuning: { sendRatePerSec: 200, sendBurst: 60 } });
    const { guest, host } = pair.connect();
    const got: Uint8Array[] = [];
    host.onMessage((_, data) => got.push(data));
    const sent = [1, 2, 3, 4].map((n) => patternBytes(n, DEFAULT_RELIABLE_MESSAGE_BYTES));
    for (const m of sent) expect(guest.send(CHANNEL_CONTROL, m)).toBe('ok');
    pair.clock.advance(1);
    // 260 fragments left at once; 160 were let in.
    expect(pair.host.counters().droppedRateLimited).toBeGreaterThanOrEqual(95);
    expect(pair.runUntil(() => got.length === 4, 20_000)).toBe(true);
    sent.forEach((m, i) => expect(bytesEqual(got[i]!, m)).toBe(true));
    expect(guest.stats().retransmits).toBeGreaterThanOrEqual(95);
  });

  it('paces its own sending: a burst of 60 packets, then 200 a second', () => {
    const pair = simPair();
    const { guest } = pair.connect();
    // Long enough for a full allowance, and not at an instant when a keep-alive goes out.
    pair.run(1100);
    const before = guest.stats().packetsSent;
    // Far more than the allowance lets out at once: four full messages are 260 fragments.
    for (let i = 0; i < 4; i++) guest.send(CHANNEL_CONTROL, new Uint8Array(DEFAULT_RELIABLE_MESSAGE_BYTES));
    pair.clock.advance(0);
    expect(guest.stats().packetsSent - before).toBe(60);
    pair.run(500);
    const after = guest.stats().packetsSent - before;
    expect(after).toBeGreaterThanOrEqual(158);
    expect(after).toBeLessThanOrEqual(162);
  });

  it('acks a burst completely, even one that arrives in a single instant while this end is out of allowance', () => {
    // Regression: one ack names 33 packets. Sixty arriving before the next timer left 27 unacked,
    // which the sender then sent again for nothing.
    const pair = simPair();
    const { guest, host } = pair.connect();
    const got: Uint8Array[] = [];
    host.onMessage((_, data) => got.push(data));
    guest.onMessage((_, data) => got.push(data));
    for (let i = 0; i < 3; i++) {
      guest.send(CHANNEL_CONTROL, patternBytes(i, DEFAULT_RELIABLE_MESSAGE_BYTES));
      host.send(CHANNEL_CONTROL, patternBytes(i + 10, DEFAULT_RELIABLE_MESSAGE_BYTES));
    }
    pair.run(3000);
    expect(got).toHaveLength(6);
    for (const stats of [guest.stats(), host.stats()]) {
      expect(stats.retransmits).toBe(0);
      expect(stats.packetsLost).toBe(0);
      expect(stats.lossOut).toBe(0);
    }
  });
});

describe('caps on what an endpoint holds', () => {
  it('holds at most maxConnections and tells the next caller it is full', () => {
    const pair = simPair({ hostTuning: { maxConnections: 3 } });
    const guests = [pair.guest, extraEndpoint(pair, 1), extraEndpoint(pair, 2), extraEndpoint(pair, 3)];
    const connections = guests.map((g) => g.connect(pair.hostAddress));
    const closes: (CloseInfo | undefined)[] = connections.map(() => undefined);
    connections.forEach((c, i) => c.onClose((info) => (closes[i] = info)));
    pair.run(300);
    // Four asked in the same instant for three places. Three got one; the fourth was told at once.
    // (Which one loses is the endpoint's business: an unfinished handshake gives way to a newer one.)
    const loser = connections.findIndex((c) => c.state === 'closed');
    expect(connections.filter((c) => c.state === 'connected')).toHaveLength(3);
    expect(closes[loser]).toEqual({ reason: 'rejected', code: RejectReason.Full, detail: 0 });
    expect(pair.host.footprint()).toMatchObject({ connections: 3, pending: 0 });
    expect(pair.host.connections().every((c) => c.state === 'connected')).toBe(true);
    // With every place taken by a finished connection, nobody is displaced: the newcomer is refused.
    const refused = guests[loser]!.connect(pair.hostAddress);
    let why: CloseInfo | undefined;
    refused.onClose((info) => (why = info));
    pair.run(300);
    expect(why).toEqual({ reason: 'rejected', code: RejectReason.Full, detail: 0 });
    expect(pair.host.footprint()).toMatchObject({ connections: 3, pending: 0 });
    // A place frees up; now it gets in.
    connections[(loser + 1) % 4]!.close();
    pair.run(50);
    const again = guests[loser]!.connect(pair.hostAddress);
    pair.run(300);
    expect(again.state).toBe('connected');
    expect(pair.host.counters()).toMatchObject({ rejectsSent: 2, pendingEvicted: 1 });
  });

  it('a peer whose place was given away, or who is never answered after its last message, finds out', () => {
    // The host answers the handshake, then vanishes before the guest's last message arrives.
    const pair = simPair({ conditions: { latencyMs: 10 } });
    const dialled = pair.guest.connect(pair.hostAddress);
    const closes: CloseInfo[] = [];
    dialled.onClose((info) => closes.push(info));
    pair.run(25);
    expect(dialled.state).toBe('connected');
    pair.network.cut(pair.hostAddress, pair.guestAddress);
    // The guest finished its side, but no data packet of the host ever confirms it: that is a
    // connection attempt that failed, after the connect timeout and not after the 30 s of silence.
    pair.run(4900, 10);
    expect(dialled.state).toBe('connected');
    pair.run(200, 10);
    expect(closes).toEqual([{ reason: 'connect-timeout', code: 0, detail: 0 }]);
  });

  it('refuses to start more connections than it may hold', () => {
    const pair = simPair({ tuning: { maxConnections: 2 } });
    pair.guest.connect({ host: '10.0.9.1', port: 1 });
    pair.guest.connect({ host: '10.0.9.2', port: 1 });
    expect(() => pair.guest.connect({ host: '10.0.9.3', port: 1 })).toThrow(/already holds 2 connections/);
    // The attempts time out; then there is room again.
    pair.run(5100, 50);
    expect(pair.guest.footprint().connections).toBe(0);
    expect(() => pair.guest.connect({ host: '10.0.9.3', port: 1 })).not.toThrow();
  });

  it('knocks on at most 16 addresses at once and stops when the time is up', () => {
    const pair = simPair();
    for (let i = 0; i < 20; i++) pair.guest.knock({ host: '10.0.8.1', port: 1000 + i }, { forMs: 1000 });
    expect(pair.guest.footprint().knocks).toBe(16);
    expect(pair.guest.counters().knocksOut).toBe(20);
    // Knocking the same address again replaces the old knocking.
    pair.guest.knock({ host: '10.0.8.1', port: 1019 }, { forMs: 1000 });
    expect(pair.guest.footprint().knocks).toBe(16);
    pair.run(900, 10);
    // Three more rounds of 16 (at 250, 500 and 750 ms) after the 21 first knocks.
    expect(pair.guest.counters().knocksOut).toBe(21 + 3 * 16);
    pair.run(200, 10);
    expect(pair.guest.footprint()).toMatchObject({ knocks: 0, timerArmed: false });
    const stop = pair.guest.knock({ host: '10.0.8.1', port: 1 });
    stop();
    expect(pair.guest.footprint().knocks).toBe(0);
  });

  it('remembers at most 32 closed connections', () => {
    const pair = simPair();
    for (let i = 0; i < 40; i++) {
      const { guest } = pair.connect();
      guest.close();
      pair.run(5);
      expect(pair.guest.footprint().tombstones).toBeLessThanOrEqual(32);
      expect(pair.host.footprint().tombstones).toBeLessThanOrEqual(32);
    }
    expect(pair.guest.footprint()).toMatchObject({ connections: 0, tombstones: 32, timerArmed: false });
  });
});

describe('send queues', () => {
  it("answer 'backpressure' when full and take messages again once the peer has caught up", () => {
    const pair = simPair({ channels: [{ kind: 'reliable', maxMessageBytes: 2000, sendQueueBytes: 10_000, sendQueueMessages: 8 }] });
    const { guest, host } = pair.connect();
    const got: Uint8Array[] = [];
    host.onMessage((_, data) => got.push(data));
    pair.network.cut(pair.hostAddress, pair.guestAddress);
    const sent: Uint8Array[] = [];
    const push = (size: number): string => {
      const m = patternBytes(sent.length, size);
      const result = guest.send(0, m);
      if (result === 'ok') sent.push(m);
      return result;
    };
    // By bytes: five messages of 2000 fill the 10 000.
    for (let i = 0; i < 5; i++) expect(push(2000)).toBe('ok');
    expect(push(1)).toBe('backpressure');
    expect(guest.stats().sendQueueBytes).toBe(10_000);
    pair.run(2000, 10);
    expect(guest.stats().sendQueueBytes).toBe(10_000);
    expect(guest.state).toBe('connected');
    pair.network.mend(pair.hostAddress, pair.guestAddress);
    expect(pair.runUntil(() => got.length === 5, 10_000)).toBe(true);
    pair.run(100);
    expect(guest.stats().sendQueueBytes).toBe(0);
    // By count: eight small ones.
    pair.network.cut(pair.hostAddress, pair.guestAddress);
    for (let i = 0; i < 8; i++) expect(push(10)).toBe('ok');
    expect(push(10)).toBe('backpressure');
    pair.network.mend(pair.hostAddress, pair.guestAddress);
    expect(pair.runUntil(() => got.length === 13, 10_000)).toBe(true);
    sent.forEach((m, i) => expect(bytesEqual(got[i]!, m)).toBe(true));
  });

  it('of a sequenced channel let the oldest message go when full: the newest state always gets out', () => {
    const pair = simPair({ channels: [{ kind: 'sequenced', maxMessageBytes: 100, sendQueueMessages: 4 }] });
    const { guest, host } = pair.connect();
    pair.run(1000);
    const got: number[] = [];
    host.onMessage((_, data) => got.push(data[0]!));
    // Twenty queued in one instant: only the last four are still there when the packet is built.
    for (let i = 1; i <= 20; i++) expect(guest.send(0, Uint8Array.of(i))).toBe('ok');
    pair.run(100);
    expect(got).toEqual([17, 18, 19, 20]);
    expect(guest.stats().droppedMessages).toBe(16);
    expect(guest.stats().sendQueueBytes).toBe(0);
  });
});

describe('the memory of one connection', () => {
  /** A data packet as the guest would send it, carrying fragment `index` of a claimed message. */
  function forgedFragment(connectionId: number, seq: number, messageId: number, claimed: Uint8Array, index: number): Uint8Array {
    const w = new DataBodyWriter(MAX_PACKET_BYTES - PREFIX_BYTES);
    w.begin(seq, 0, 0, 0);
    w.reliable(CHANNEL_CONTROL, messageId, claimed, index);
    return encodePacket(PacketType.Data, false, connectionId, w.body());
  }

  it('is bounded while a peer opens message after message and finishes none', () => {
    const pair = simPair({ tuning: { receiveRatePerSec: 1e7, receiveBurst: 1e7 } });
    const { host } = pair.connect();
    const layout = pair.host.channels;
    const bound = receiveBound(layout);
    const claimed = new Uint8Array(DEFAULT_RELIABLE_MESSAGE_BYTES);
    let delivered = 0;
    host.onMessage(() => delivered++);
    let seq = 100;
    let peak = 0;
    // Every message of the window and far beyond it, every fragment but the last, three times over.
    for (let pass = 0; pass < 3; pass++) {
      for (let id = 80; id >= 0; id--) {
        for (let index = 0; index < 64; index++) {
          pair.network.inject(pair.guestAddress, pair.hostAddress, forgedFragment(host.id, seq++, id, claimed, index));
          const held = host.stats().receiveBufferBytes;
          peak = Math.max(peak, held);
          if (held > bound) throw new Error(`holding ${held} bytes, bound ${bound}`);
        }
      }
      pair.clock.advance(10);
    }
    expect(delivered).toBe(0);
    // The bound was reached exactly as far as whole fragments go: the window, and the oldest message besides.
    expect(peak).toBe(Math.floor(layout[0]!.windowBytes / F) * F + 64 * F);
    expect(peak).toBeLessThanOrEqual(bound);
    const stats = host.stats();
    // Packets whose fragment was not taken were not acked, and were counted.
    const held = peak / F;
    const injected = 3 * 81 * 64;
    expect(stats.refusedPackets).toBe(injected - 3 * held);
    // The second and third pass offered what was already held: taken as repeats, not stored twice.
    expect(stats.duplicateFrames).toBe(2 * held);
    expect(stats.bufferedBytes).toBeLessThanOrEqual(connectionMemoryBound(layout));
    host.close();
    expect(host.stats()).toMatchObject({ receiveBufferBytes: 0, sendQueueBytes: 0, bufferedBytes: 0 });
  });

  it('gives back an unfinished message when the connection times out', () => {
    const pair = simPair({ tuning: { timeoutMs: 2000 }, conditions: { latencyMs: 5 } });
    const { guest, host } = pair.connect();
    let delivered = 0;
    host.onMessage(() => delivered++);
    const closes: CloseInfo[] = [];
    host.onClose((info) => closes.push(info));
    // Let part of a large message through, then cut the link for good.
    let dataPackets = 0;
    pair.network.tap((d) => {
      const prefix = decodePrefix(d.data);
      if (typeof prefix !== 'string' && prefix.type === PacketType.Data && d.data.length > 1000 && ++dataPackets === 20) pair.network.cut(pair.hostAddress, pair.guestAddress);
    });
    expect(guest.send(CHANNEL_CONTROL, patternBytes(1, DEFAULT_RELIABLE_MESSAGE_BYTES))).toBe('ok');
    expect(guest.send(CHANNEL_CONTROL, patternBytes(2, 300))).toBe('ok');
    pair.run(500);
    expect(delivered).toBe(0);
    expect(host.stats().receiveBufferBytes).toBe(19 * F);
    expect(guest.stats().sendQueueBytes).toBe(DEFAULT_RELIABLE_MESSAGE_BYTES + 300);
    pair.run(2500, 10);
    expect(closes).toEqual([{ reason: 'timeout', code: 0, detail: 0 }]);
    expect(guest.state).toBe('closed');
    expect(delivered).toBe(0);
    for (const connection of [guest, host]) expect(connection.stats()).toMatchObject({ receiveBufferBytes: 0, sendQueueBytes: 0, bufferedBytes: 0 });
    expect(pair.host.footprint()).toMatchObject({ connections: 0, pending: 0, timerArmed: false });
    expect(pair.guest.footprint()).toMatchObject({ connections: 0, pending: 0, timerArmed: false });
  });

  it('gives everything back on every way a connection can end', () => {
    const endings: ((pair: SimPair, guest: Connection, host: Connection) => void)[] = [
      (_pair, guest) => guest.close(),
      (_pair, _guest, host) => host.close(3),
      (pair) => void pair.host.close(),
      (pair) => void pair.guest.close(),
    ];
    endings.forEach((end, n) => {
      const pair = simPair({ conditions: { latencyMs: 5, loss: 0.3 }, seed: n + 1 });
      const { guest, host } = pair.connect();
      for (let i = 0; i < 6; i++) {
        guest.send(CHANNEL_CONTROL, patternBytes(i, 20 * F));
        host.send(CHANNEL_CONTROL, patternBytes(i, 20 * F));
        guest.send(CHANNEL_STATE, new Uint8Array(900));
      }
      pair.run(40);
      // Mid-transfer, with fragments held on both sides.
      expect(guest.stats().bufferedBytes + host.stats().bufferedBytes).toBeGreaterThan(100 * F);
      end(pair, guest, host);
      pair.run(500);
      for (const connection of [guest, host]) {
        expect(connection.state, `ending ${n}`).toBe('closed');
        expect(connection.stats(), `ending ${n}`).toMatchObject({ receiveBufferBytes: 0, sendQueueBytes: 0, bufferedBytes: 0 });
      }
    });
  });
});
