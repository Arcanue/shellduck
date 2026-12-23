/**
 * The real thing: two endpoints, two UDP sockets bound to 127.0.0.1, the production clock. Nothing
 * here leaves the machine (loopback only, no broadcast, no multicast), and every socket opened is
 * closed again when its test ends.
 *
 * Time is real in this file, so the waits are generous and only lower bounds are tight: a busy
 * machine may make things late, never early.
 */

import { createSocket } from 'node:dgram';
import { afterEach, describe, expect, it } from 'vitest';
import { createRng } from '../../engine/contracts/rng.js';
import { systemClock } from '../../engine/loop/clock.js';
import { impairSocket } from '../sim/impair.js';
import { bytesEqual } from './bytes.js';
import { CHANNEL_CONTROL, CHANNEL_STATE, DEFAULT_RELIABLE_MESSAGE_BYTES, MAX_DATAGRAM_BYTES } from './config.js';
import type { TransportTuning } from './config.js';
import type { CloseInfo, Connection, LinkHealth } from './connection.js';
import { createEndpoint } from './endpoint.js';
import type { Endpoint } from './endpoint.js';
import type { DatagramSocket, SocketError } from './socket.js';
import { patternBytes, scriptedHandshake } from './testkit.js';
import { UdpBindError, openUdpSocket } from './udp.js';
import { encodeKnock } from './wire.js';

const LOOPBACK = '127.0.0.1';
const clock = systemClock();
const cleanup: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function socketOnLoopback(): Promise<DatagramSocket> {
  const socket = await openUdpSocket({ host: LOOPBACK });
  cleanup.push(() => socket.close());
  return socket;
}

async function endpointOnLoopback(tuning: Partial<TransportTuning> = {}, socket?: DatagramSocket): Promise<Endpoint> {
  const endpoint = createEndpoint({ socket: socket ?? (await socketOnLoopback()), clock, tuning });
  cleanup.push(() => endpoint.close());
  return endpoint;
}

/** Waits until `done()` is true; throws with `what` after `ms`. */
async function waitFor(done: () => boolean, what: string, ms = 15_000): Promise<void> {
  const start = performance.now();
  while (!done()) {
    if (performance.now() - start > ms) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
}

/** A listening host and a guest connected to it over real sockets. */
async function connectedPair(tuning: Partial<TransportTuning> = {}, protectorKey?: number): Promise<{ host: Endpoint; guest: Endpoint; atHost: Connection; atGuest: Connection }> {
  const host = await endpointOnLoopback(tuning);
  const guest = await endpointOnLoopback(tuning);
  host.listen(protectorKey === undefined ? {} : { handshake: () => scriptedHandshake('responder', { protectorKey }) });
  let atHost: Connection | undefined;
  host.onConnection((c) => (atHost = c));
  const atGuest = guest.connect(host.local, protectorKey === undefined ? {} : { handshake: scriptedHandshake('initiator', { protectorKey }) });
  await waitFor(() => atGuest.state === 'connected' && atHost !== undefined, 'the connection to open');
  return { host, guest, atHost: atHost!, atGuest };
}

// Real time on a shared machine: the waits below give up after 15 to 30 s and say what they were
// waiting for, so the test timeout sits above them instead of cutting in first.
describe('two endpoints over UDP on 127.0.0.1', { timeout: 45_000 }, () => {
  it('connect, talk both ways on both channels, and disconnect', async () => {
    const { host, guest, atHost, atGuest } = await connectedPair();
    expect(host.local.host).toBe(LOOPBACK);
    expect(host.local.port).toBeGreaterThan(0);
    expect(atHost.remote).toEqual(guest.local);
    expect(atGuest.remote).toEqual(host.local);
    expect(atHost.role).toBe('responder');
    expect(atGuest.role).toBe('initiator');

    const atHostGot: { channel: number; data: Uint8Array }[] = [];
    const atGuestGot: { channel: number; data: Uint8Array }[] = [];
    atHost.onMessage((channel, data) => atHostGot.push({ channel, data }));
    atGuest.onMessage((channel, data) => atGuestGot.push({ channel, data }));

    // Reliable, both ways: small messages, one that fills a fragment exactly, and the largest allowed.
    const up = [patternBytes(1, 12), patternBytes(2, 1024), patternBytes(3, DEFAULT_RELIABLE_MESSAGE_BYTES), patternBytes(4, 0), patternBytes(5, 3000)];
    const down = [patternBytes(6, DEFAULT_RELIABLE_MESSAGE_BYTES), patternBytes(7, 1), patternBytes(8, 5000)];
    for (const m of up) expect(atGuest.send(CHANNEL_CONTROL, m)).toBe('ok');
    for (const m of down) expect(atHost.send(CHANNEL_CONTROL, m)).toBe('ok');
    const reliable = (list: typeof atHostGot): Uint8Array[] => list.filter((m) => m.channel === CHANNEL_CONTROL).map((m) => m.data);
    await waitFor(() => reliable(atHostGot).length === up.length && reliable(atGuestGot).length === down.length, 'the reliable messages');
    up.forEach((m, i) => expect(bytesEqual(reliable(atHostGot)[i]!, m), `up ${i}`).toBe(true));
    down.forEach((m, i) => expect(bytesEqual(reliable(atGuestGot)[i]!, m), `down ${i}`).toBe(true));
    // What a listener gets is a plain Uint8Array of its own, not a view into a socket buffer.
    for (const m of [...atHostGot, ...atGuestGot]) {
      expect(m.data.constructor).toBe(Uint8Array);
      expect(m.data.byteOffset).toBe(0);
      expect(m.data.buffer.byteLength).toBe(m.data.length);
    }

    // Sequenced, both ways: counters that only ever go up.
    for (let i = 1; i <= 50; i++) {
      atGuest.send(CHANNEL_STATE, Uint8Array.of(i));
      atHost.send(CHANNEL_STATE, Uint8Array.of(i));
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    const state = (list: typeof atHostGot): number[] => list.filter((m) => m.channel === CHANNEL_STATE).map((m) => m.data[0]!);
    await waitFor(() => state(atHostGot).at(-1) === 50 && state(atGuestGot).at(-1) === 50, 'the last sequenced message');
    for (const list of [state(atHostGot), state(atGuestGot)]) {
      expect(list.length).toBeGreaterThan(10);
      for (let i = 1; i < list.length; i++) expect(list[i]!).toBeGreaterThan(list[i - 1]!);
    }

    // The estimates are alive: a loopback round trip is short, and nothing was written off as lost.
    await waitFor(() => atGuest.stats().rttMs !== undefined && atHost.stats().rttMs !== undefined, 'a round-trip sample');
    expect(atGuest.stats().rttMs!).toBeLessThan(250);
    expect(atGuest.stats().health).toBe('ok');
    expect(host.counters().droppedMalformed + guest.counters().droppedMalformed).toBe(0);
    expect(atHost.stats().malformedPackets + atGuest.stats().malformedPackets).toBe(0);

    // Disconnect: the guest leaves with a code and the host hears it.
    const hostCloses: CloseInfo[] = [];
    atHost.onClose((info) => hostCloses.push(info));
    atGuest.close(42);
    expect(atGuest.state).toBe('closed');
    expect(atGuest.closeInfo).toEqual({ reason: 'local', code: 42, detail: 0 });
    await waitFor(() => hostCloses.length === 1, 'the host to hear the disconnect');
    expect(hostCloses).toEqual([{ reason: 'remote', code: 42, detail: 0 }]);
    expect(host.connections()).toHaveLength(0);
    expect(guest.connections()).toHaveLength(0);
    expect(atHost.stats().bufferedBytes).toBe(0);
  });

  it('notice a peer that falls silent: unstable first, then closed with a timeout', async () => {
    const tuning = { keepAliveMs: 40, unstableAfterMs: 150, timeoutMs: 500 };
    const host = await endpointOnLoopback(tuning);
    // The guest does not own its socket, so the test can pull it away without a goodbye.
    const guestSocket = await socketOnLoopback();
    const guest = createEndpoint({ socket: guestSocket, clock, tuning, ownsSocket: false });
    cleanup.push(() => guest.close());
    host.listen();
    let atHost: Connection | undefined;
    host.onConnection((c) => (atHost = c));
    const atGuest = guest.connect(host.local);
    await waitFor(() => atGuest.state === 'connected' && atHost !== undefined, 'the connection to open');
    const health: LinkHealth[] = [];
    const closes: CloseInfo[] = [];
    atHost!.onHealth((h) => health.push(h));
    atHost!.onClose((info) => closes.push(info));
    // Alive for a while: keep-alives flow and nothing is reported.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(atHost!.state).toBe('connected');
    expect(closes).toEqual([]);

    const silentFrom = performance.now();
    await guestSocket.close();
    await waitFor(() => closes.length === 1, 'the host to give up on the silent peer');
    const elapsed = performance.now() - silentFrom;
    expect(closes).toEqual([{ reason: 'timeout', code: 0, detail: 0 }]);
    expect(health[0]).toBe('unstable');
    // Not before the timeout (less the keep-alive interval the last packet may be old), and not much after.
    expect(elapsed).toBeGreaterThanOrEqual(500 - 40 - 5);
    expect(elapsed).toBeLessThan(5000);
    expect(host.connections()).toHaveLength(0);
  });

  it('give up on an address where nobody answers', async () => {
    const guest = await endpointOnLoopback({ connectTimeoutMs: 400, handshakeResendMs: 100 });
    // A port that was free a moment ago: bind one and close it again.
    const gone = await openUdpSocket({ host: LOOPBACK });
    const nobody = gone.local;
    await gone.close();
    const started = performance.now();
    const attempt = guest.connect(nobody);
    const closes: CloseInfo[] = [];
    attempt.onClose((info) => closes.push(info));
    await waitFor(() => closes.length === 1, 'the attempt to fail');
    expect(closes).toEqual([{ reason: 'connect-timeout', code: 0, detail: 0 }]);
    expect(performance.now() - started).toBeGreaterThanOrEqual(395);
    // The first message and at least two repeats went out.
    expect(guest.counters().datagramsOut).toBeGreaterThanOrEqual(3);
    expect(guest.footprint()).toMatchObject({ connections: 0, timerArmed: false });
  });

  it('carry a protected connection, and shrug off garbage sent to the port meanwhile', async () => {
    const { host, guest, atHost, atGuest } = await connectedPair({}, 77);
    const got: Uint8Array[] = [];
    atHost.onMessage((_, data) => got.push(data));
    // A third party on loopback throws things at the host's port.
    const raw = createSocket('udp4');
    cleanup.push(() => new Promise<void>((resolve) => raw.close(() => resolve())));
    await new Promise<void>((resolve) => raw.bind(0, LOOPBACK, resolve));
    const rng = createRng(5);
    const sent: Uint8Array[] = [];
    const before = host.counters();
    let thrown = 0;
    for (let round = 0; round < 40; round++) {
      for (let i = 0; i < 10; i++) {
        const noise = new Uint8Array(rng.pick([0, 1, 9, 10, 11, 40, 600, MAX_DATAGRAM_BYTES, 1400]));
        for (let b = 0; b < noise.length; b++) noise[b] = rng.int(256);
        // Half of it wears our magic and names the live connection.
        if (noise.length >= 10 && rng.chance(0.5)) {
          noise.set(encodeKnock());
          noise[5] = rng.pick([1, 2, 3, 4, 5, 7, 0x13, 0x14]);
          new DataView(noise.buffer).setUint32(6, atHost.id, true);
        }
        raw.send(noise, host.local.port, LOOPBACK);
        thrown++;
      }
      const message = patternBytes(round, rng.pick([5, 900, 2500]));
      expect(atGuest.send(CHANNEL_CONTROL, message)).toBe('ok');
      sent.push(message);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await waitFor(() => got.length === sent.length, 'the messages through the noise');
    sent.forEach((m, i) => expect(bytesEqual(got[i]!, m), `message ${i}`).toBe(true));
    await waitFor(() => host.counters().datagramsIn - before.datagramsIn >= thrown, 'the noise to arrive');
    const after = host.counters();
    const dropped = (['droppedTooShort', 'droppedTooLong', 'droppedBadMagic', 'droppedBadFlags', 'droppedBadVersion', 'droppedBadType', 'droppedMalformed', 'droppedRateLimited', 'droppedUnknownConnection', 'droppedHandshake'] as const).reduce((sum, key) => sum + after[key] - before[key], 0);
    // Every piece of noise was counted as a drop at the door or refused by the connection's protector.
    expect(dropped + atHost.stats().unauthenticPackets + atHost.stats().wrongAddressPackets).toBeGreaterThanOrEqual(thrown - 5);
    expect(atHost.state).toBe('connected');
    expect(atGuest.state).toBe('connected');
    expect(atHost.stats().malformedPackets).toBe(0);
    expect(host.counters().listenerErrors + guest.counters().listenerErrors).toBe(0);
  });

  it('deliver reliably through NetSim wrapped around the real sockets', async () => {
    // What the LAN games' gate does: real loopback sockets, simulated weather on top.
    const weather = { latencyMs: 15, jitterMs: 5, loss: 0.2, duplicate: 0.1, reorder: 0.1 };
    const hostSocket = impairSocket(await socketOnLoopback(), { clock, seed: 1, outbound: weather });
    const guestSocket = impairSocket(await socketOnLoopback(), { clock, seed: 2, outbound: weather });
    const host = await endpointOnLoopback({}, hostSocket);
    const guest = await endpointOnLoopback({}, guestSocket);
    host.listen();
    let atHost: Connection | undefined;
    host.onConnection((c) => (atHost = c));
    const atGuest = guest.connect(host.local);
    await waitFor(() => atGuest.state === 'connected' && atHost !== undefined, 'the connection to open');
    const atHostGot: Uint8Array[] = [];
    const atGuestGot: Uint8Array[] = [];
    atHost!.onMessage((_, data) => atHostGot.push(data));
    atGuest.onMessage((_, data) => atGuestGot.push(data));
    const up = Array.from({ length: 30 }, (_, i) => patternBytes(i, i % 6 === 0 ? 6000 : 40));
    const down = Array.from({ length: 30 }, (_, i) => patternBytes(100 + i, i % 7 === 0 ? 4000 : 25));
    for (const m of up) expect(atGuest.send(CHANNEL_CONTROL, m)).toBe('ok');
    for (const m of down) expect(atHost!.send(CHANNEL_CONTROL, m)).toBe('ok');
    await waitFor(() => atHostGot.length === up.length && atGuestGot.length === down.length, 'the messages through the weather', 30_000);
    up.forEach((m, i) => expect(bytesEqual(atHostGot[i]!, m)).toBe(true));
    down.forEach((m, i) => expect(bytesEqual(atGuestGot[i]!, m)).toBe(true));
    // The weather was real: packets were lost and sent again.
    expect(guestSocket.outboundStats().lost + hostSocket.outboundStats().lost).toBeGreaterThan(5);
    expect(atGuest.stats().retransmits + atHost!.stats().retransmits).toBeGreaterThan(0);
    expect(atGuest.stats().rttMs!).toBeGreaterThan(20);
  });
});

describe('the UDP socket', { timeout: 45_000 }, () => {
  it('still sends a datagram handed over right before close() (a goodbye), and refuses later ones', async () => {
    const receiver = await socketOnLoopback();
    const got: string[] = [];
    receiver.receive((data) => void got.push(Buffer.from(data).toString()));
    const sender = await openUdpSocket({ host: LOOPBACK });
    const errors: SocketError[] = [];
    sender.errors((e) => void errors.push(e));
    sender.send(Buffer.from('bye'), receiver.local);
    const closing = sender.close();
    sender.send(Buffer.from('late'), receiver.local);
    await closing;
    await waitFor(() => got.length > 0, 'the goodbye');
    expect(got).toEqual(['bye']);
    expect(errors.map((e) => e.kind)).toEqual(['closed']);
  });

  it('reports the port it was given, and refuses a port that is taken', async () => {
    const first = await socketOnLoopback();
    expect(first.local.host).toBe(LOOPBACK);
    expect(first.local.port).toBeGreaterThan(1023);
    const failure = await openUdpSocket({ host: LOOPBACK, port: first.local.port }).then(
      (socket) => socket.close().then(() => undefined),
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(UdpBindError);
    expect((failure as UdpBindError).kind).toBe('in-use');
    expect((failure as UdpBindError).code).toBe('EADDRINUSE');
  });

  it('binds IP addresses only: a name is refused before the system is asked', async () => {
    for (const host of ['localhost', 'example.invalid', '', '127.0.0.1:80', '999.1.1.1']) {
      const failure = await openUdpSocket({ host }).then(
        (socket) => socket.close().then(() => undefined),
        (error: unknown) => error,
      );
      expect(failure, host).toBeInstanceOf(UdpBindError);
      expect((failure as UdpBindError).kind, host).toBe('bad-address');
    }
    for (const port of [-1, 65536, 1.5, NaN]) {
      await expect(openUdpSocket({ host: LOOPBACK, port })).rejects.toBeInstanceOf(UdpBindError);
    }
  });

  it('never throws from send: a bad destination, an oversize datagram and a closed socket are reported', async () => {
    const socket = await socketOnLoopback();
    const errors: SocketError[] = [];
    socket.errors((e) => errors.push(e));
    socket.send(Uint8Array.of(1), { host: 'localhost', port: 9 });
    socket.send(Uint8Array.of(1), { host: LOOPBACK, port: 0 });
    socket.send(Uint8Array.of(1), { host: LOOPBACK, port: 70000 });
    socket.send(new Uint8Array(MAX_DATAGRAM_BYTES + 1), { host: LOOPBACK, port: 9 });
    expect(errors.map((e) => e.kind)).toEqual(['unreachable', 'unreachable', 'unreachable', 'too-large']);
    await socket.close();
    await socket.close();
    expect(socket.closed).toBe(true);
    socket.send(Uint8Array.of(1), { host: LOOPBACK, port: 9 });
    expect(errors.at(-1)).toMatchObject({ kind: 'closed' });
  });

  it('passes datagrams of every allowed size through unchanged, as plain Uint8Arrays', async () => {
    const a = await socketOnLoopback();
    const b = await socketOnLoopback();
    const got: { data: Uint8Array; port: number }[] = [];
    b.receive((data, from) => got.push({ data, port: from.port }));
    const sizes = [0, 1, 10, 1199, MAX_DATAGRAM_BYTES];
    for (const size of sizes) a.send(patternBytes(size, size), b.local);
    await waitFor(() => got.length === sizes.length, 'the datagrams');
    // Loopback keeps the order of a handful of datagrams sent in one turn.
    const bySize = new Map(got.map((g) => [g.data.length, g]));
    for (const size of sizes) {
      const g = bySize.get(size)!;
      expect(g, `size ${size}`).toBeDefined();
      expect(bytesEqual(g.data, patternBytes(size, size))).toBe(true);
      expect(g.data.constructor).toBe(Uint8Array);
      expect(g.port).toBe(a.local.port);
    }
    // After receive(undefined) nothing is delivered any more.
    b.receive(undefined);
    a.send(Uint8Array.of(9), b.local);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(got).toHaveLength(sizes.length);
  });

  it('an endpoint closes the socket it owns, and the port is free again', async () => {
    const socket = await openUdpSocket({ host: LOOPBACK });
    const port = socket.local.port;
    const endpoint = createEndpoint({ socket, clock });
    endpoint.listen();
    await endpoint.close();
    expect(socket.closed).toBe(true);
    expect(endpoint.closed).toBe(true);
    expect(endpoint.footprint()).toMatchObject({ connections: 0, timerArmed: false });
    const again = await openUdpSocket({ host: LOOPBACK, port });
    expect(again.local.port).toBe(port);
    await again.close();
  });
});
