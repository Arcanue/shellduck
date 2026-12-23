/**
 * Test doubles for the transport and for the layers built on it. Not for production: nothing here
 * is secure, and this file alone may import a manual clock.
 *
 * - `testProtector(key)`: a `PacketProtector` with the behaviour of the real one (a counter, a
 *   check value over prefix and body, a replay window) and none of its strength. It lets a test tell
 *   "tampered packets never reach a channel" from "the channel coped with garbage".
 * - `scriptedHandshake(role, script)`: a `HandshakeDriver` that exchanges a fixed number of messages
 *   and can install a protector, report a peer, or refuse at a chosen step.
 * - `simPair(options)`: two endpoints on a simulated network with a manual clock, and helpers to
 *   connect them and to let simulated time pass.
 */

import { createRng, hash32 } from '../../engine/contracts/rng.js';
import { manualClock } from '../../engine/loop/clock.js';
import type { ManualClock } from '../../engine/loop/clock.js';
import type { LinkConditions } from '../sim/conditions.js';
import { createSimNetwork } from '../sim/network.js';
import type { SimNetwork, SimSocket } from '../sim/network.js';
import { ByteReader, ByteWriter } from './bytes.js';
import type { ChannelSpec, TransportTuning } from './config.js';
import type { Connection } from './connection.js';
import { createEndpoint } from './endpoint.js';
import type { Endpoint } from './endpoint.js';
import type { HandshakeDriver, HandshakeStep, PacketProtector } from './handshake.js';
import type { NetAddress } from './socket.js';

/** Bytes `testProtector` adds to a body: a 4-byte counter and a 4-byte check value. */
export const TEST_PROTECTOR_OVERHEAD = 8;

function checkValue(key: number, counter: number, prefix: Uint8Array, body: Uint8Array): number {
  const all = new Uint8Array(8 + prefix.length + body.length);
  const w = new ByteWriter(all);
  w.u32(key).u32(counter).put(prefix).put(body);
  return hash32(all);
}

/**
 * A stand-in for packet encryption. Sealed form: counter (u32), the body XORed with a key-derived
 * byte stream, check value (u32) over key, counter, prefix and body. `open` refuses a wrong check
 * value and a counter it has seen. Both ends use the same `key`; `direction` (0 or 1) keeps the two
 * directions' streams apart, as per-direction keys do in the real thing.
 */
export function testProtector(key: number, direction: 0 | 1): PacketProtector & { readonly sealed: number; readonly opened: number; readonly refused: number } {
  let counter = 0;
  const seen = new Set<number>();
  const counts = { sealed: 0, opened: 0, refused: 0 };
  // One byte of a stream that depends on key, counter and position (integer mixing; not cryptography).
  const mask = (k: number, n: number, i: number): number => {
    let h = (k ^ Math.imul(n, 0x9e3779b1) ^ Math.imul(i >>> 2, 0x85ebca6b)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
    h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
    return ((h ^ (h >>> 15)) >>> ((i & 3) * 8)) & 0xff;
  };
  return {
    overhead: TEST_PROTECTOR_OVERHEAD,
    get sealed() {
      return counts.sealed;
    },
    get opened() {
      return counts.opened;
    },
    get refused() {
      return counts.refused;
    },
    seal(prefix, body) {
      const n = ++counter;
      const sendKey = (key ^ (direction === 0 ? 0x5eed0000 : 0x0000beef)) >>> 0;
      const out = new Uint8Array(body.length + TEST_PROTECTOR_OVERHEAD);
      const w = new ByteWriter(out);
      w.u32(n);
      for (let i = 0; i < body.length; i++) w.u8(body[i]! ^ mask(sendKey, n, i));
      w.u32(checkValue(sendKey, n, prefix, body));
      counts.sealed++;
      return out;
    },
    open(prefix, sealed) {
      const receiveKey = (key ^ (direction === 0 ? 0x0000beef : 0x5eed0000)) >>> 0;
      const r = new ByteReader(sealed);
      const n = r.u32();
      const cipher = r.take(Math.max(0, sealed.length - TEST_PROTECTOR_OVERHEAD));
      const check = r.u32();
      if (r.failed || r.remaining !== 0 || seen.has(n)) {
        counts.refused++;
        return undefined;
      }
      const body = new Uint8Array(cipher.length);
      for (let i = 0; i < cipher.length; i++) body[i] = cipher[i]! ^ mask(receiveKey, n, i);
      if (checkValue(receiveKey, n, prefix, body) !== check) {
        counts.refused++;
        return undefined;
      }
      seen.add(n);
      counts.opened++;
      return body;
    },
  };
}

/** What a scripted handshake does. */
export interface HandshakeScript {
  /** Messages in the whole handshake, both directions together (2…8). Default 3. */
  readonly messages?: number;
  /** Install `testProtector(key, …)` when the handshake completes. */
  readonly protectorKey?: number;
  /** Reported as `Connection.peer`. */
  readonly peer?: unknown;
  /** Refuse (with `failCode`) instead of answering the peer's message with this step number. */
  readonly failAtStep?: number;
  readonly failCode?: number;
  /** Bytes of each message this end sends. Default 16. */
  readonly payloadBytes?: number;
}

/**
 * A handshake of `messages` messages: message k is `payloadBytes` bytes of the value k. Each end
 * checks that what arrives is what the script says, so a test also notices a message delivered
 * twice, out of turn or damaged.
 */
export function scriptedHandshake(role: 'initiator' | 'responder', script: HandshakeScript = {}): HandshakeDriver & { readonly calls: number } {
  const messages = script.messages ?? 3;
  const size = script.payloadBytes ?? 16;
  const direction: 0 | 1 = role === 'initiator' ? 0 : 1;
  let calls = 0;
  // The step number of the next message this end receives.
  let expect = role === 'initiator' ? 1 : 0;
  const message = (step: number): Uint8Array => new Uint8Array(size).fill(step + 1);
  const finish = (payload: Uint8Array | undefined): HandshakeStep => ({
    type: 'done',
    ...(payload === undefined ? {} : { payload }),
    ...(script.protectorKey === undefined ? {} : { protector: testProtector(script.protectorKey, direction) }),
    ...(script.peer === undefined ? {} : { peer: script.peer }),
  });
  return {
    get calls() {
      return calls;
    },
    step(incoming) {
      calls++;
      if (incoming === undefined) {
        if (role !== 'initiator' || calls !== 1) return { type: 'fail', code: 250 };
        return { type: 'send', payload: message(0) };
      }
      const step = expect;
      expect += 2;
      if (step === script.failAtStep) return { type: 'fail', code: script.failCode ?? 7 };
      if (incoming.length !== size || incoming.some((b) => b !== step + 1)) return { type: 'fail', code: 251 };
      const mine = step + 1;
      if (mine >= messages) return finish(undefined);
      return mine === messages - 1 ? finish(message(mine)) : { type: 'send', payload: message(mine) };
    },
  };
}

/** How to build a pair of endpoints on a simulated network. */
export interface SimPairOptions {
  /** Seed of the network and of the connection ids. Default 1. */
  readonly seed?: number;
  /** Conditions of both directions. Default: a perfect link. */
  readonly conditions?: LinkConditions;
  readonly channels?: readonly ChannelSpec[];
  readonly tuning?: Partial<TransportTuning>;
  /** Tuning of the host alone (over `tuning`). */
  readonly hostTuning?: Partial<TransportTuning>;
  /** Give both ends a scripted handshake with this script instead of the plain one. */
  readonly handshake?: HandshakeScript;
  readonly protocolId?: number;
}

/** Two endpoints, a network and a clock. `host` listens; `guest` connects to it. */
export interface SimPair {
  readonly clock: ManualClock;
  readonly network: SimNetwork;
  readonly host: Endpoint;
  readonly guest: Endpoint;
  readonly hostAddress: NetAddress;
  readonly guestAddress: NetAddress;
  readonly hostSocket: SimSocket;
  readonly guestSocket: SimSocket;
  /** Lets `ms` of simulated time pass in steps of `stepMs` (default 1). */
  run(ms: number, stepMs?: number): void;
  /** Runs until `done()` is true, at most `maxMs`; returns whether it became true. */
  runUntil(done: () => boolean, maxMs: number, stepMs?: number): boolean;
  /**
   * Connects guest to host and runs until both ends are open (at most `maxMs`, default 10 s).
   * Returns the guest's connection and the host's; throws when the connection does not open.
   */
  connect(maxMs?: number): { readonly guest: Connection; readonly host: Connection };
}

/** Builds the pair. The host already listens. */
export function simPair(options: SimPairOptions = {}): SimPair {
  const seed = options.seed ?? 1;
  const clock = manualClock(1000);
  const network = createSimNetwork({ clock, seed, ...(options.conditions === undefined ? {} : { conditions: options.conditions }) });
  const hostAddress: NetAddress = { host: '10.0.0.1', port: 47000 };
  const guestAddress: NetAddress = { host: '10.0.0.2', port: 47000 };
  const hostSocket = network.bind(hostAddress);
  const guestSocket = network.bind(guestAddress);
  const ids = createRng(hash32(`ids|${seed}`));
  const common = {
    clock,
    randomU32: () => ids.u32(),
    ...(options.channels === undefined ? {} : { channels: options.channels }),
    ...(options.protocolId === undefined ? {} : { protocolId: options.protocolId }),
  };
  const host = createEndpoint({ ...common, socket: hostSocket, tuning: { ...options.tuning, ...options.hostTuning } });
  const guest = createEndpoint({ ...common, socket: guestSocket, ...(options.tuning === undefined ? {} : { tuning: options.tuning }) });
  const script = options.handshake;
  host.listen(script === undefined ? {} : { handshake: () => scriptedHandshake('responder', script) });

  const run = (ms: number, stepMs = 1): void => {
    const end = clock.now() + ms;
    while (clock.now() < end) clock.advance(Math.min(stepMs, end - clock.now()));
  };
  const runUntil = (done: () => boolean, maxMs: number, stepMs = 1): boolean => {
    const end = clock.now() + maxMs;
    clock.flush();
    while (!done() && clock.now() < end) clock.advance(Math.min(stepMs, end - clock.now()));
    return done();
  };

  return {
    clock,
    network,
    host,
    guest,
    hostAddress,
    guestAddress,
    hostSocket,
    guestSocket,
    run,
    runUntil,
    connect(maxMs = 10_000) {
      let accepted: Connection | undefined;
      const stop = host.onConnection((c) => {
        accepted ??= c;
      });
      const dialled = guest.connect(hostAddress, script === undefined ? {} : { handshake: scriptedHandshake('initiator', script) });
      const ok = runUntil(() => dialled.state !== 'connecting' && (accepted !== undefined || dialled.state === 'closed'), maxMs);
      stop();
      if (!ok || accepted === undefined || dialled.state !== 'connected') {
        throw new Error(`simPair.connect: not connected (guest ${dialled.state}${dialled.closeInfo === undefined ? '' : ` ${dialled.closeInfo.reason}`}, host ${accepted === undefined ? 'no connection' : accepted.state})`);
      }
      return { guest: dialled, host: accepted };
    },
  };
}

/** `length` bytes that depend on `seed`: for message bodies a test can recognise. */
export function patternBytes(seed: number, length: number): Uint8Array {
  const rng = createRng(seed >>> 0);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = rng.u32() & 0xff;
  return out;
}
