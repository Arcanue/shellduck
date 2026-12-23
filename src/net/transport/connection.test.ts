/**
 * Connections end to end on the simulated network, with a manual clock: connect, both kinds of
 * channel in both directions, keep-alive, health, timeout, disconnect, refusals, and the handshake
 * and protector seams the security layer plugs into.
 */

import { describe, expect, it } from 'vitest';
import { bytesEqual } from './bytes.js';
import { CHANNEL_CONTROL, CHANNEL_STATE, MAX_SEQUENCED_PAYLOAD_BYTES, PREFIX_BYTES, channelLayoutHash } from './config.js';
import type { CloseInfo, Connection, LinkHealth } from './connection.js';
import { FAREWELL_COPIES } from './connection.js';
import { createEndpoint } from './endpoint.js';
import type { HandshakeDriver } from './handshake.js';
import { patternBytes, scriptedHandshake, simPair, testProtector } from './testkit.js';
import { PacketType, RejectReason, decodePrefix, encodeHandshake } from './wire.js';

/** Collects what a connection reports. */
function watch(connection: Connection): { messages: { channel: number; data: Uint8Array }[]; closes: CloseInfo[]; health: LinkHealth[]; opened: number } {
  const seen = { messages: [] as { channel: number; data: Uint8Array }[], closes: [] as CloseInfo[], health: [] as LinkHealth[], opened: 0 };
  connection.onMessage((channel, data) => seen.messages.push({ channel, data }));
  connection.onClose((info) => seen.closes.push(info));
  connection.onHealth((h) => seen.health.push(h));
  connection.onOpen(() => seen.opened++);
  return seen;
}

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const asText = (b: Uint8Array): string => new TextDecoder().decode(b);

describe('connect', () => {
  it('opens on both ends with three handshake messages and no data lost', () => {
    const pair = simPair();
    const tapped: number[] = [];
    pair.network.tap((d) => {
      const prefix = decodePrefix(d.data);
      if (typeof prefix !== 'string') tapped.push(prefix.type);
    });
    const { guest, host } = pair.connect();
    expect(guest.state).toBe('connected');
    expect(host.state).toBe('connected');
    expect(guest.role).toBe('initiator');
    expect(host.role).toBe('responder');
    expect(tapped.slice(0, 3)).toEqual([PacketType.Handshake, PacketType.Handshake, PacketType.Handshake]);
    expect(host.remote).toEqual(pair.guestAddress);
    expect(pair.host.connections()).toHaveLength(1);
    expect(pair.guest.connections()).toHaveLength(1);
    expect(pair.host.counters().connectionsOpened).toBe(1);
  });

  it('fires onOpen for the initiator and onConnection for the responder, once each', () => {
    const pair = simPair();
    let accepted = 0;
    pair.host.onConnection(() => accepted++);
    const dialled = pair.guest.connect(pair.hostAddress);
    const seen = watch(dialled);
    expect(dialled.state).toBe('connecting');
    pair.run(50);
    expect(seen.opened).toBe(1);
    expect(accepted).toBe(1);
    pair.run(2000);
    expect(seen.opened).toBe(1);
    expect(accepted).toBe(1);
  });

  it('delivers messages queued before the connection opened', () => {
    const pair = simPair({ conditions: { latencyMs: 20 } });
    const got: string[] = [];
    pair.host.onConnection((c) => c.onMessage((_, data) => got.push(asText(data))));
    const dialled = pair.guest.connect(pair.hostAddress);
    expect(dialled.send(CHANNEL_CONTROL, text('early one'))).toBe('ok');
    expect(dialled.send(CHANNEL_CONTROL, text('early two'))).toBe('ok');
    pair.run(500);
    expect(got).toEqual(['early one', 'early two']);
  });

  it('survives the loss of each handshake message in turn', () => {
    for (let lost = 0; lost < 3; lost++) {
      const pair = simPair({ conditions: { latencyMs: 5 } });
      let handshakes = 0;
      // Lose exactly one datagram: handshake message number `lost`.
      pair.network.tap((d) => {
        pair.network.mend(pair.hostAddress, pair.guestAddress);
        const prefix = decodePrefix(d.data);
        if (typeof prefix === 'string' || prefix.type !== PacketType.Handshake) return;
        if (handshakes === lost) pair.network.cut(pair.hostAddress, pair.guestAddress);
        handshakes++;
      });
      const { guest, host } = pair.connect();
      pair.network.mend(pair.hostAddress, pair.guestAddress);
      expect(guest.send(CHANNEL_CONTROL, text('through'))).toBe('ok');
      const got: string[] = [];
      host.onMessage((_, data) => got.push(asText(data)));
      pair.run(1500);
      expect(got, `handshake message ${lost} lost`).toEqual(['through']);
      expect(handshakes).toBeGreaterThan(3);
    }
  });

  it('the responder never sends unasked: one forged first message draws one packet, not a series', () => {
    const pair = simPair();
    const victim = { host: '10.0.0.66', port: 4000 };
    let atVictim = 0;
    pair.network.bind(victim).receive(() => atVictim++);
    // A first handshake message that claims to come from the victim's address.
    pair.network.inject(victim, pair.hostAddress, encodeHandshake(0, { step: 0, sourceId: 77, protocolId: 0, layoutHash: channelLayoutHash(pair.host.channels), payload: new Uint8Array(0) }));
    expect(pair.host.footprint().pending).toBe(1);
    pair.run(6000);
    expect(atVictim).toBe(1);
    // The unanswered attempt was given up after the connect timeout and left nothing behind.
    expect(pair.host.footprint()).toEqual({ connections: 0, pending: 0, tombstones: 0, knocks: 0, timerArmed: false });
  });

  it('fails with connect-timeout when nobody answers, after knocking every 250 ms', () => {
    const pair = simPair();
    pair.host.stopListening();
    const dialled = pair.guest.connect(pair.hostAddress);
    const seen = watch(dialled);
    pair.run(4999);
    expect(dialled.state).toBe('connecting');
    pair.run(2);
    expect(dialled.state).toBe('closed');
    expect(seen.closes).toEqual([{ reason: 'connect-timeout', code: 0, detail: 0 }]);
    // One first message and a repeat every 250 ms for 5 s.
    expect(pair.host.counters().droppedNotListening).toBe(20);
    expect(pair.guest.connections()).toHaveLength(0);
  });

  it('refuses a different protocol id, a different channel layout and a full endpoint, with the reason', () => {
    const protocol = simPair();
    const other = createEndpoint({ socket: protocol.network.bind({ host: '10.0.0.3', port: 1 }), clock: protocol.clock, protocolId: 99 });
    const a = watch(other.connect(protocol.hostAddress));
    protocol.run(100);
    expect(a.closes).toEqual([{ reason: 'rejected', code: RejectReason.Protocol, detail: 0 }]);

    const layout = simPair();
    const odd = createEndpoint({ socket: layout.network.bind({ host: '10.0.0.3', port: 1 }), clock: layout.clock, channels: [{ kind: 'reliable' }] });
    const b = watch(odd.connect(layout.hostAddress));
    layout.run(100);
    expect(b.closes).toEqual([{ reason: 'rejected', code: RejectReason.Layout, detail: 0 }]);

    const full = simPair({ hostTuning: { maxConnections: 1 } });
    full.connect();
    const third = createEndpoint({ socket: full.network.bind({ host: '10.0.0.3', port: 1 }), clock: full.clock });
    const c = watch(third.connect(full.hostAddress));
    full.run(100);
    expect(c.closes).toEqual([{ reason: 'rejected', code: RejectReason.Full, detail: 0 }]);
    expect(full.host.connections()).toHaveLength(1);
    expect(full.host.counters().rejectsSent).toBe(1);
  });

  it('answers another wire version with a version refusal the caller understands', () => {
    const pair = simPair();
    // A guest that speaks version 2: rewrite the version byte of everything it sends.
    pair.network.tap((d) => {
      if (d.from.host === pair.guestAddress.host && d.data[4] === 1) {
        const altered = d.data.slice();
        altered[4] = 2;
        pair.network.inject(d.from, d.to, altered);
      }
    });
    pair.network.setLink(pair.guestAddress, pair.hostAddress, { loss: 1 });
    const seen = watch(pair.guest.connect(pair.hostAddress));
    pair.run(100);
    expect(seen.closes).toEqual([{ reason: 'rejected', code: RejectReason.Version, detail: 1 }]);
    expect(pair.host.counters().droppedBadVersion).toBeGreaterThan(0);
    expect(pair.host.connections()).toHaveLength(0);
  });

  it('does not create a second connection for a repeated first message', () => {
    const pair = simPair({ conditions: { duplicate: 1 } });
    let accepted = 0;
    pair.host.onConnection(() => accepted++);
    pair.connect();
    pair.run(1000);
    expect(accepted).toBe(1);
    expect(pair.host.connections()).toHaveLength(1);
  });
});

describe('channels over a connection', () => {
  it('carries reliable messages both ways, in order', () => {
    const pair = simPair({ conditions: { latencyMs: 10, jitterMs: 5 } });
    const { guest, host } = pair.connect();
    const atHost = watch(host);
    const atGuest = watch(guest);
    for (let i = 0; i < 50; i++) {
      expect(guest.send(CHANNEL_CONTROL, text(`g${i}`))).toBe('ok');
      expect(host.send(CHANNEL_CONTROL, text(`h${i}`))).toBe('ok');
      pair.run(3);
    }
    pair.run(500);
    expect(atHost.messages.map((m) => asText(m.data))).toEqual(Array.from({ length: 50 }, (_, i) => `g${i}`));
    expect(atGuest.messages.map((m) => asText(m.data))).toEqual(Array.from({ length: 50 }, (_, i) => `h${i}`));
    expect(atHost.messages.every((m) => m.channel === CHANNEL_CONTROL)).toBe(true);
  });

  it('carries sequenced messages, and several queued in one turn share a packet', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    const atHost = watch(host);
    const before = guest.stats().packetsSent;
    for (let i = 0; i < 5; i++) expect(guest.send(CHANNEL_STATE, text(`s${i}`))).toBe('ok');
    pair.run(5);
    expect(atHost.messages.map((m) => asText(m.data))).toEqual(['s0', 's1', 's2', 's3', 's4']);
    expect(atHost.messages.every((m) => m.channel === CHANNEL_STATE)).toBe(true);
    expect(guest.stats().packetsSent - before).toBe(1);
  });

  it('hands each listener its own exact copy of a message', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    const atHost = watch(host);
    const original = patternBytes(5, 300);
    guest.send(CHANNEL_CONTROL, original);
    guest.send(CHANNEL_STATE, original);
    original.fill(0);
    pair.run(20);
    expect(atHost.messages).toHaveLength(2);
    for (const m of atHost.messages) {
      expect(bytesEqual(m.data, patternBytes(5, 300))).toBe(true);
      expect(m.data.byteOffset).toBe(0);
      expect(m.data.buffer.byteLength).toBe(300);
    }
  });

  it('answers send() honestly: bad channel, too large, closed', () => {
    const pair = simPair({ channels: [{ kind: 'reliable', maxMessageBytes: 2000 }, { kind: 'sequenced' }] });
    const { guest } = pair.connect();
    expect(guest.send(2, text('x'))).toBe('bad-channel');
    expect(guest.send(-1, text('x'))).toBe('bad-channel');
    expect(guest.send(0.5, text('x'))).toBe('bad-channel');
    expect(guest.send(0, new Uint8Array(2000))).toBe('ok');
    expect(guest.send(0, new Uint8Array(2001))).toBe('too-large');
    expect(guest.send(1, new Uint8Array(MAX_SEQUENCED_PAYLOAD_BYTES))).toBe('ok');
    expect(guest.send(1, new Uint8Array(MAX_SEQUENCED_PAYLOAD_BYTES + 1))).toBe('too-large');
    guest.close();
    expect(guest.send(0, text('x'))).toBe('closed');
  });

  it('flush() sends at once, without waiting for the clock', () => {
    const pair = simPair();
    const { guest } = pair.connect();
    const before = pair.network.stats(pair.guestAddress, pair.hostAddress).sent;
    guest.send(CHANNEL_STATE, text('now'));
    expect(pair.network.stats(pair.guestAddress, pair.hostAddress).sent).toBe(before);
    guest.flush();
    expect(pair.network.stats(pair.guestAddress, pair.hostAddress).sent).toBe(before + 1);
  });
});

describe('keep-alive, health and timeout', () => {
  it('sends a keep-alive four times a second when idle and stays connected', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    pair.run(100);
    const before = guest.stats().packetsSent;
    pair.run(10_000);
    const sent = guest.stats().packetsSent - before;
    expect(sent).toBeGreaterThanOrEqual(39);
    expect(sent).toBeLessThanOrEqual(46);
    expect(guest.state).toBe('connected');
    expect(host.state).toBe('connected');
    expect(guest.health).toBe('ok');
  });

  it("reports 'unstable' after 500 ms of silence, 'ok' when the link returns, and times out after 30 s", () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    const atGuest = watch(guest);
    const atHost = watch(host);
    pair.run(1000);
    pair.network.cut(pair.hostAddress, pair.guestAddress);
    pair.run(499 - 250);
    expect(atGuest.health).toEqual([]);
    pair.run(600);
    expect(atGuest.health).toEqual(['unstable']);
    expect(guest.health).toBe('unstable');
    expect(guest.stats().silenceMs).toBeGreaterThan(500);
    pair.network.mend(pair.hostAddress, pair.guestAddress);
    pair.run(300);
    expect(atGuest.health).toEqual(['unstable', 'ok']);
    expect(atHost.health).toEqual(['unstable', 'ok']);

    pair.network.cut(pair.hostAddress, pair.guestAddress);
    pair.run(29_000);
    expect(guest.state).toBe('connected');
    pair.run(1_500);
    expect(guest.state).toBe('closed');
    expect(host.state).toBe('closed');
    expect(atGuest.closes).toEqual([{ reason: 'timeout', code: 0, detail: 0 }]);
    expect(atHost.closes).toEqual([{ reason: 'timeout', code: 0, detail: 0 }]);
    expect(pair.guest.connections()).toHaveLength(0);
  });

  it('counts and ignores a repeated packet: replaying old traffic does not keep a dead link alive', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    const recorded: Uint8Array[] = [];
    const stop = pair.network.tap((d) => {
      if (d.to.host === pair.hostAddress.host) recorded.push(d.data);
    });
    guest.send(CHANNEL_CONTROL, text('once'));
    pair.run(1000);
    stop();
    const dataPackets = recorded.filter((d) => (decodePrefix(d) as { type: number }).type === PacketType.Data).length;
    expect(dataPackets).toBeGreaterThan(3);
    const atHost = watch(host);
    const before = host.stats();
    // The peer falls silent, and someone replays everything it ever sent, ten times a second.
    pair.network.cut(pair.hostAddress, pair.guestAddress);
    for (let round = 0; round < 20; round++) {
      for (const datagram of recorded) pair.network.inject(pair.guestAddress, pair.hostAddress, datagram);
      pair.run(100);
    }
    const after = host.stats();
    expect(after.duplicatePackets - before.duplicatePackets).toBe(20 * dataPackets);
    expect(after.packetsReceived).toBe(before.packetsReceived);
    expect(after.messagesReceived).toBe(before.messagesReceived);
    expect(atHost.messages).toEqual([]);
    // To the silence clock the replays are nothing: the link is reported unstable all the same.
    expect(atHost.health).toEqual(['unstable']);
    expect(after.silenceMs).toBeGreaterThanOrEqual(1750);
  });

  it('wakes rarely when idle: no busy timers', () => {
    const pair = simPair();
    pair.connect();
    let fires = 0;
    const end = pair.clock.now() + 10_000;
    while (pair.clock.now() < end) {
      const next = pair.clock.nextDeadline;
      if (next === undefined || next > end) break;
      pair.clock.runNext();
      fires++;
    }
    // Two endpoints at four keep-alives a second, their arrivals and the acks: well under 400 timers.
    expect(fires).toBeLessThan(400);
    expect(fires).toBeGreaterThan(60);
  });

  it('holds no timer at all once every connection is closed', () => {
    const pair = simPair({ tuning: { tombstoneMs: 0 } });
    const { guest } = pair.connect();
    guest.close();
    pair.run(100);
    expect(pair.clock.pending).toBe(0);
  });
});

describe('disconnect', () => {
  it('tells the peer at once, with the code', () => {
    const pair = simPair({ conditions: { latencyMs: 15 } });
    const { guest, host } = pair.connect();
    const atGuest = watch(guest);
    const atHost = watch(host);
    guest.close(42);
    expect(guest.state).toBe('closed');
    expect(atGuest.closes).toEqual([{ reason: 'local', code: 42, detail: 0 }]);
    pair.run(20);
    expect(host.state).toBe('closed');
    expect(atHost.closes).toEqual([{ reason: 'remote', code: 42, detail: 0 }]);
    expect(pair.host.connections()).toHaveLength(0);
    expect(guest.closeInfo).toEqual({ reason: 'local', code: 42, detail: 0 });
  });

  it('still reaches the peer when the disconnect packet is lost: stray packets are answered', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    const atHost = watch(host);
    pair.network.cut(pair.hostAddress, pair.guestAddress);
    guest.close(9);
    pair.run(10);
    expect(host.state).toBe('connected');
    pair.network.mend(pair.hostAddress, pair.guestAddress);
    pair.run(300);
    expect(host.state).toBe('closed');
    expect(atHost.closes).toEqual([{ reason: 'remote', code: 9, detail: 0 }]);
    expect(pair.guest.counters().farewellsSent).toBe(1);
  });

  it('closing an endpoint closes its connections, tells the peers and closes the socket', async () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    const atGuest = watch(guest);
    const atHost = watch(host);
    await pair.guest.close(3);
    expect(atGuest.closes).toEqual([{ reason: 'endpoint-closed', code: 3, detail: 0 }]);
    expect(pair.guest.closed).toBe(true);
    expect(pair.guestSocket.closed).toBe(true);
    pair.run(10);
    expect(atHost.closes).toEqual([{ reason: 'remote', code: 3, detail: 0 }]);
    expect(() => pair.guest.connect(pair.hostAddress)).toThrow(/closed/);
    await pair.guest.close();
  });

  it('ignores a forged disconnect from another address when the connection has no protector', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    let farewell: Uint8Array | undefined;
    pair.network.tap((d) => {
      const prefix = decodePrefix(d.data);
      if (typeof prefix !== 'string' && prefix.type === PacketType.Disconnect) farewell = d.data;
    });
    // Learn what a disconnect for the host looks like from a second, identical session, then forge it.
    const forged = new Uint8Array(PREFIX_BYTES + 1);
    forged.set([0x44, 0x55, 0x43, 0x4b, 1, PacketType.Disconnect]);
    new DataView(forged.buffer).setUint32(6, host.id, true);
    pair.network.inject({ host: '10.9.9.9', port: 5 }, pair.hostAddress, forged);
    pair.run(10);
    expect(host.state).toBe('connected');
    expect(host.stats().wrongAddressPackets).toBe(1);
    // The same bytes from the right address do close it: without a protector the address is all there is.
    pair.network.inject(pair.guestAddress, pair.hostAddress, forged);
    expect(host.state).toBe('closed');
    expect(farewell).toBeUndefined();
    expect(guest.state).toBe('connected');
  });
});

describe('the handshake seam', () => {
  it('runs a scripted handshake of 2 to 8 messages and reports the peer', () => {
    for (let messages = 2; messages <= 8; messages++) {
      const pair = simPair({ handshake: { messages, peer: { name: 'duck' } }, conditions: { latencyMs: 4 } });
      const { guest, host } = pair.connect();
      expect(guest.peer, `${messages} messages`).toEqual({ name: 'duck' });
      expect(host.peer).toEqual({ name: 'duck' });
      const got: string[] = [];
      host.onMessage((_, d) => got.push(asText(d)));
      guest.send(CHANNEL_CONTROL, text('after'));
      pair.run(200);
      expect(got).toEqual(['after']);
    }
  });

  it('asks the driver exactly once per message even when messages repeat', () => {
    const pair = simPair({ conditions: { duplicate: 1, latencyMs: 300 } });
    const guestDriver = scriptedHandshake('initiator', { messages: 4 });
    let hostDriver: ReturnType<typeof scriptedHandshake> | undefined;
    pair.host.listen({ handshake: () => (hostDriver = scriptedHandshake('responder', { messages: 4 })) });
    const dialled = pair.guest.connect(pair.hostAddress, { handshake: guestDriver });
    pair.run(4000);
    expect(dialled.state).toBe('connected');
    // 4 messages: the initiator is asked at the start and for messages 1 and 3; the responder for 0 and 2.
    expect(guestDriver.calls).toBe(3);
    expect(hostDriver?.calls).toBe(2);
    expect(dialled.stats().handshakeResends).toBeGreaterThan(0);
  });

  it('a driver that refuses closes both ends with its code', () => {
    const pair = simPair();
    pair.host.listen({ handshake: () => scriptedHandshake('responder', { failAtStep: 0, failCode: 77 }) });
    const seen = watch(pair.guest.connect(pair.hostAddress, { handshake: scriptedHandshake('initiator') }));
    pair.run(100);
    expect(seen.closes).toEqual([{ reason: 'rejected', code: RejectReason.Refused, detail: 77 }]);
    expect(pair.host.connections()).toHaveLength(0);

    const late = simPair();
    late.host.listen({ handshake: () => scriptedHandshake('responder') });
    let accepted = 0;
    late.host.onConnection(() => accepted++);
    const guestSeen = watch(late.guest.connect(late.hostAddress, { handshake: scriptedHandshake('initiator', { failAtStep: 1, failCode: 5 }) }));
    late.run(100);
    expect(guestSeen.closes).toEqual([{ reason: 'handshake-failed', code: 5, detail: 0 }]);
    expect(accepted).toBe(0);
    expect(late.host.connections()).toHaveLength(0);
  });

  it('a driver that throws, or answers with an oversized message, has refused', () => {
    const thrower: HandshakeDriver = {
      step() {
        throw new Error('driver bug');
      },
    };
    const pair = simPair();
    pair.host.listen({ handshake: () => thrower });
    const seen = watch(pair.guest.connect(pair.hostAddress));
    pair.run(100);
    expect(seen.closes).toEqual([{ reason: 'rejected', code: RejectReason.Refused, detail: 0 }]);

    const huge = simPair();
    huge.host.listen({ handshake: () => ({ step: () => ({ type: 'send', payload: new Uint8Array(1025) }) }) });
    const hugeSeen = watch(huge.guest.connect(huge.hostAddress));
    huge.run(100);
    expect(hugeSeen.closes).toEqual([{ reason: 'rejected', code: RejectReason.Refused, detail: 0 }]);
  });

  it('a listen callback that returns no driver refuses the caller', () => {
    const pair = simPair();
    pair.host.listen({ handshake: () => undefined });
    const seen = watch(pair.guest.connect(pair.hostAddress));
    pair.run(100);
    expect(seen.closes).toEqual([{ reason: 'rejected', code: RejectReason.Refused, detail: 0 }]);
  });

  it('connect() throws for a driver that does not start with a message: a local bug, seen at once', () => {
    const pair = simPair();
    expect(() => pair.guest.connect(pair.hostAddress, { handshake: { step: () => ({ type: 'done' }) } })).toThrow(TypeError);
    expect(() => pair.guest.connect(pair.hostAddress, { handshake: { step: () => ({ type: 'send', payload: new Uint8Array(1025) }) } })).toThrow(RangeError);
    expect(pair.guest.connections()).toHaveLength(0);
  });

  it('a handshake that never ends is cut off after eight messages', () => {
    const endless = (): HandshakeDriver => ({ step: () => ({ type: 'send', payload: new Uint8Array(1) }) });
    const pair = simPair();
    pair.host.listen({ handshake: endless });
    const seen = watch(pair.guest.connect(pair.hostAddress, { handshake: endless() }));
    pair.run(200);
    expect(seen.closes).toHaveLength(1);
    expect(['rejected', 'handshake-failed']).toContain(seen.closes[0]!.reason);
    expect(pair.host.connections()).toHaveLength(0);
    expect(pair.guest.connections()).toHaveLength(0);
  });
});

describe('the goodbye on a lossy link', () => {
  it('reaches the peer at once far more often than one datagram would (each copy may be lost on its own)', () => {
    let toldAtOnce = 0;
    const runs = 40;
    for (let seed = 1; seed <= runs; seed++) {
      const pair = simPair({ seed, handshake: { protectorKey: 0x51 } });
      const { guest, host } = pair.connect();
      const atHost = watch(host);
      pair.run(50);
      // Half of what the guest sends from now on is lost.
      pair.network.setLink(pair.guestAddress, pair.hostAddress, { loss: 0.5 });
      guest.close(1);
      pair.run(30);
      if (atHost.closes.some((c) => c.reason === 'remote')) toldAtOnce++;
    }
    // One copy: about half the runs. Three: about seven in eight (all three lost 1 time in 8).
    expect(toldAtOnce).toBeGreaterThanOrEqual(Math.floor(runs * 0.75));
  });
});

describe('the protector seam', () => {
  it('seals every data and disconnect packet and delivers what was sent', () => {
    const pair = simPair({ handshake: { protectorKey: 0xabcdef } });
    const kinds = new Map<number, { sealed: number; clear: number }>();
    pair.network.tap((d) => {
      const prefix = decodePrefix(d.data);
      if (typeof prefix === 'string') return;
      const k = kinds.get(prefix.type) ?? { sealed: 0, clear: 0 };
      if (prefix.sealed) k.sealed++;
      else k.clear++;
      kinds.set(prefix.type, k);
    });
    const { guest, host } = pair.connect();
    const atHost = watch(host);
    const secret = text('the pond is deep');
    let leaked = false;
    pair.network.tap((d) => {
      const prefix = decodePrefix(d.data);
      if (typeof prefix !== 'string' && prefix.type === PacketType.Data && asText(d.data).includes('the pond is deep')) leaked = true;
    });
    guest.send(CHANNEL_CONTROL, secret);
    guest.send(CHANNEL_CONTROL, patternBytes(1, 5000));
    pair.run(300);
    expect(asText(atHost.messages[0]!.data)).toBe('the pond is deep');
    expect(bytesEqual(atHost.messages[1]!.data, patternBytes(1, 5000))).toBe(true);
    guest.close(1);
    pair.run(20);
    expect(atHost.closes).toEqual([{ reason: 'remote', code: 1, detail: 0 }]);
    expect(kinds.get(PacketType.Handshake)).toEqual({ sealed: 0, clear: 3 });
    expect(kinds.get(PacketType.Data)!.clear).toBe(0);
    expect(kinds.get(PacketType.Data)!.sealed).toBeGreaterThan(5);
    // The goodbye goes out FAREWELL_COPIES times, each sealed afresh.
    expect(kinds.get(PacketType.Disconnect)).toEqual({ sealed: FAREWELL_COPIES, clear: 0 });
    expect(leaked).toBe(false);
  });

  it('drops tampered, replayed and unsealed packets before they reach a channel', () => {
    const pair = simPair({ handshake: { protectorKey: 7 } });
    const { guest, host } = pair.connect();
    const atHost = watch(host);
    const captured: Uint8Array[] = [];
    pair.network.tap((d) => {
      const prefix = decodePrefix(d.data);
      if (d.to.host === pair.hostAddress.host && typeof prefix !== 'string' && prefix.type === PacketType.Data) captured.push(d.data);
    });
    guest.send(CHANNEL_CONTROL, text('once'));
    pair.run(100);
    expect(atHost.messages.map((m) => asText(m.data))).toEqual(['once']);
    const real = captured.find((d) => d.length > 40)!;
    const base = host.stats().unauthenticPackets;

    // Replay.
    pair.network.inject(pair.guestAddress, pair.hostAddress, real);
    expect(host.stats().unauthenticPackets).toBe(base + 1);
    // Every single-byte change after the prefix.
    for (let i = PREFIX_BYTES; i < real.length; i++) {
      const bad = real.slice();
      bad[i]! ^= 0x01;
      pair.network.inject(pair.guestAddress, pair.hostAddress, bad);
    }
    expect(host.stats().unauthenticPackets).toBe(base + 1 + (real.length - PREFIX_BYTES));
    // The same body with the SEALED flag cleared.
    const unsealed = real.slice();
    unsealed[5]! &= ~0x10;
    pair.network.inject(pair.guestAddress, pair.hostAddress, unsealed);
    expect(host.stats().unauthenticPackets).toBe(base + 2 + (real.length - PREFIX_BYTES));
    // A forged disconnect.
    const forged = new Uint8Array(PREFIX_BYTES + 9);
    forged.set(real.subarray(0, PREFIX_BYTES));
    forged[5] = PacketType.Disconnect | 0x10;
    pair.network.inject(pair.guestAddress, pair.hostAddress, forged);
    expect(host.state).toBe('connected');
    pair.run(100);
    expect(atHost.messages).toHaveLength(1);
    expect(host.stats().malformedPackets).toBe(0);
  });

  it('follows a peer whose address changes, but only on an authentic packet', () => {
    const pair = simPair({ handshake: { protectorKey: 11 } });
    const { guest, host } = pair.connect();
    const atHost = watch(host);
    const atGuest = watch(guest);
    // The guest's packets now leave from a new address (a NAT rebinding, a relay): rewrite the source.
    const moved = { host: '10.0.0.77', port: 5123 };
    pair.network.setLink(pair.guestAddress, pair.hostAddress, { loss: 1 });
    pair.network.tap((d) => {
      if (d.from.host === pair.guestAddress.host) pair.network.inject(moved, d.to, d.data);
    });
    const proxy = pair.network.bind(moved);
    proxy.receive((data) => pair.network.inject(pair.hostAddress, pair.guestAddress, data));
    // A stranger at yet another address cannot take the connection over with garbage.
    const junk = new Uint8Array(40);
    junk.set([0x44, 0x55, 0x43, 0x4b, 1, PacketType.Data | 0x10]);
    new DataView(junk.buffer).setUint32(6, host.id, true);
    pair.network.inject({ host: '10.6.6.6', port: 1 }, pair.hostAddress, junk);
    expect(host.remote).toEqual(pair.guestAddress);

    guest.send(CHANNEL_CONTROL, text('from the new place'));
    pair.run(200);
    expect(atHost.messages.map((m) => asText(m.data))).toEqual(['from the new place']);
    expect(host.remote).toEqual(moved);
    expect(host.stats().migrations).toBe(1);
    host.send(CHANNEL_CONTROL, text('found you'));
    pair.run(200);
    expect(atGuest.messages.map((m) => asText(m.data))).toEqual(['found you']);
  });

  it('closes with protection-failed when the protector cannot seal any more', () => {
    const pair = simPair();
    let budget = 6;
    const limited = (direction: 0 | 1): HandshakeDriver => {
      const inner = scriptedHandshake(direction === 0 ? 'initiator' : 'responder');
      return {
        step(m) {
          const answer = inner.step(m);
          if (answer.type !== 'done') return answer;
          const protector = testProtector(1, direction);
          return { ...answer, protector: { overhead: protector.overhead, open: (p, s) => protector.open(p, s), seal: (p, b) => (direction === 0 && budget-- <= 0 ? undefined : protector.seal(p, b)) } };
        },
      };
    };
    pair.host.listen({ handshake: () => limited(1) });
    const dialled = pair.guest.connect(pair.hostAddress, { handshake: limited(0) });
    const seen = watch(dialled);
    pair.run(5000);
    expect(seen.closes).toEqual([{ reason: 'protection-failed', code: 0, detail: 0 }]);
  });

  it('refuses a protector that claims more overhead than the format allows', () => {
    const pair = simPair();
    const greedy: HandshakeDriver = (() => {
      const inner = scriptedHandshake('initiator');
      return {
        step(m) {
          const answer = inner.step(m);
          return answer.type === 'done' ? { ...answer, protector: { overhead: 49, seal: () => undefined, open: () => undefined } } : answer;
        },
      };
    })();
    pair.host.listen({ handshake: () => scriptedHandshake('responder') });
    const seen = watch(pair.guest.connect(pair.hostAddress, { handshake: greedy }));
    pair.run(100);
    expect(seen.closes).toEqual([{ reason: 'protection-failed', code: 0, detail: 0 }]);
  });
});

describe('listeners', () => {
  it('an error thrown by a listener surfaces after the packet was fully handled', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    const got: string[] = [];
    host.onMessage(() => {
      throw new Error('listener bug');
    });
    host.onMessage((_, d) => got.push(asText(d)));
    guest.send(CHANNEL_CONTROL, text('a'));
    guest.send(CHANNEL_CONTROL, text('b'));
    expect(() => pair.run(50)).toThrow('listener bug');
    // Both messages reached the second listener, and the connection still works.
    expect(got).toEqual(['a', 'b']);
    expect(pair.host.counters().listenerErrors).toBe(2);
    guest.send(CHANNEL_CONTROL, text('c'));
    expect(() => pair.run(50)).toThrow('listener bug');
    expect(got).toEqual(['a', 'b', 'c']);
  });

  it('goes to onListenerError instead when one is given', () => {
    const pair = simPair();
    const errors: unknown[] = [];
    const careful = createEndpoint({ socket: pair.network.bind({ host: '10.0.0.3', port: 1 }), clock: pair.clock, onListenerError: (e) => errors.push(e) });
    careful.listen();
    careful.onConnection((c) =>
      c.onMessage(() => {
        throw new Error('caught');
      }),
    );
    const dialled = pair.guest.connect(careful.local);
    dialled.send(CHANNEL_CONTROL, text('x'));
    pair.run(100);
    expect(errors).toHaveLength(1);
    expect(dialled.state).toBe('connected');
  });

  it('a listener may close the connection, or send, from inside a callback', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    const atGuest = watch(guest);
    const got: string[] = [];
    host.onMessage((_, d) => {
      got.push(asText(d));
      host.send(CHANNEL_CONTROL, text(`echo ${asText(d)}`));
      if (asText(d) === 'bye') host.close(2);
    });
    guest.send(CHANNEL_CONTROL, text('hi'));
    guest.send(CHANNEL_CONTROL, text('bye'));
    guest.send(CHANNEL_CONTROL, text('never seen'));
    pair.run(100);
    expect(got).toEqual(['hi', 'bye']);
    expect(atGuest.closes).toEqual([{ reason: 'remote', code: 2, detail: 0 }]);
  });

  it('unsubscribing stops the calls', () => {
    const pair = simPair();
    const { guest, host } = pair.connect();
    let calls = 0;
    const stop = host.onMessage(() => calls++);
    guest.send(CHANNEL_STATE, text('1'));
    pair.run(10);
    stop();
    guest.send(CHANNEL_STATE, text('2'));
    pair.run(10);
    expect(calls).toBe(1);
  });
});
