/**
 * An endpoint: one datagram socket, the connections that share it, and the one timer that drives
 * them. It is the only part of the transport that receives raw datagrams, so the first line of
 * defence lives here: size, magic, version and rate are checked before any connection is touched,
 * and everything dropped is counted in `counters()`.
 *
 * Datagrams are routed by the connection id in the cleartext prefix, not by the sender's address:
 * that is what lets a connection survive a peer whose address changes, and what a relay will route
 * on later. The address still matters before a packet is proven authentic: a connection without a
 * protector only takes packets from the address it was opened with, and each connection's rate
 * allowance belongs to its peer's address (everything else shares one small allowance for
 * strangers, so a flood from made-up addresses cannot crowd out a real peer).
 */

import type { Clock } from '../../engine/contracts/loop.js';
import { ByteReader } from './bytes.js';
import { channelLayoutHash, PREFIX_BYTES, resolveChannels, resolveTuning, MAX_DATAGRAM_BYTES, WIRE_VERSION } from './config.js';
import type { ChannelSpec, ResolvedChannel, TransportTuning } from './config.js';
import { ConnectionImpl } from './connection.js';
import type { Connection, ConnectionHost, Unsubscribe } from './connection.js';
import { plainHandshake } from './handshake.js';
import type { HandshakeDriver } from './handshake.js';
import { TokenBucket } from './rtt.js';
import { addressKey, sameAddress } from './socket.js';
import type { DatagramSocket, NetAddress, SocketError } from './socket.js';
import { PacketType, RejectReason, decodeHandshake, decodePrefix, decodeReject, encodeKnock, encodeReject } from './wire.js';

/** How to make an endpoint. */
export interface EndpointOptions {
  /** The open socket to run on. */
  readonly socket: DatagramSocket;
  /** Time and timers: `systemClock()` in the hub, a manual clock in tests. */
  readonly clock: Clock;
  /** The channel layout; both ends must use the same. Default DEFAULT_CHANNELS. */
  readonly channels?: readonly ChannelSpec[];
  /** The application's protocol id; both ends must use the same. Default 0. */
  readonly protocolId?: number;
  /** Changes to DEFAULT_TUNING. */
  readonly tuning?: Partial<TransportTuning>;
  /**
   * Where connection ids come from: a function returning 32 random bits. Default: the system's
   * cryptographic generator. Tests pass a seeded one to get the same ids every run.
   */
  readonly randomU32?: () => number;
  /** Close the socket when the endpoint closes. Default true. */
  readonly ownsSocket?: boolean;
  /**
   * Called when a listener registered on this endpoint or one of its connections throws. Without
   * it, the first such error is thrown again once the transport has finished the datagram or timer
   * it was handling, so a bug in a listener is seen and never leaves the transport half-updated.
   */
  readonly onListenerError?: (error: unknown) => void;
}

/** How to accept connections. */
export interface ListenOptions {
  /**
   * Makes the handshake driver for a connection attempt from `from`; returning undefined refuses it.
   * Default: `plainHandshake('responder')` (no protection; for tests and trusted links).
   */
  readonly handshake?: (from: NetAddress) => HandshakeDriver | undefined;
}

/** How to open a connection. */
export interface ConnectOptions {
  /** The handshake driver for this connection. Default: `plainHandshake('initiator')`. */
  readonly handshake?: HandshakeDriver;
}

/** How to knock. */
export interface KnockOptions {
  /** Interval between knocks, ms. Default `tuning.knockEveryMs`. */
  readonly everyMs?: number;
  /** How long to keep knocking, ms. Default `tuning.knockForMs`. */
  readonly forMs?: number;
}

/** What an endpoint counted. `dropped*` are datagrams that reached no connection. */
export interface EndpointCounters {
  datagramsIn: number;
  datagramsOut: number;
  bytesIn: number;
  bytesOut: number;
  /** Shorter than a prefix. */
  droppedTooShort: number;
  /** Longer than MAX_DATAGRAM_BYTES. */
  droppedTooLong: number;
  /** Not starting with "DUCK": not ours. */
  droppedBadMagic: number;
  /** Reserved flag bits set. */
  droppedBadFlags: number;
  /** Another wire version. */
  droppedBadVersion: number;
  /** A packet type this version does not know, or the reserved relay type. */
  droppedBadType: number;
  /** A handshake, reject or knock that did not parse. */
  droppedMalformed: number;
  /** Over the sender's rate allowance. */
  droppedRateLimited: number;
  /** For a connection id this endpoint does not have. */
  droppedUnknownConnection: number;
  /** A connection attempt while not listening. */
  droppedNotListening: number;
  /** A handshake packet its connection did not want (wrong address, wrong turn, repeated too fast). */
  droppedHandshake: number;
  /** Outgoing datagrams refused because they were too large (a bug on this end). */
  droppedOversizeOut: number;
  knocksIn: number;
  knocksOut: number;
  /** Refusals sent. */
  rejectsSent: number;
  /** Disconnects sent on behalf of connections that are already closed. */
  farewellsSent: number;
  /** Connections that completed their handshake, either role. */
  connectionsOpened: number;
  /** Incoming handshakes dropped unfinished to make room for a newer one. */
  pendingEvicted: number;
  /** Errors thrown by listeners. */
  listenerErrors: number;
  /** Failures the socket reported. */
  socketErrors: number;
}

/** Sizes of an endpoint's tables. None can grow past its ceiling, whatever arrives. */
export interface EndpointFootprint {
  /** Connections that are not closed; at most `tuning.maxConnections`. */
  readonly connections: number;
  /** Of those, incoming ones still in their handshake; at most `tuning.maxPending`. */
  readonly pending: number;
  /** Closed connections still answering stray packets; at most 32. */
  readonly tombstones: number;
  /** Addresses being knocked on; at most 16. */
  readonly knocks: number;
  /** True while a timer is armed. An endpoint with no connection and no knock holds none. */
  readonly timerArmed: boolean;
}

/** An endpoint: connect out, accept in, on one socket. */
export interface Endpoint {
  /** The address the socket is bound to. */
  readonly local: NetAddress;
  readonly closed: boolean;
  readonly listening: boolean;
  /** The resolved channel layout. */
  readonly channels: readonly ResolvedChannel[];
  /** The application protocol id both ends must share. */
  readonly protocolId: number;
  /** The fingerprint of the channel layout both ends must share (`channelLayoutHash`). */
  readonly layoutHash: number;
  /** Starts accepting connections. Calling it again replaces the options. */
  listen(options?: ListenOptions): void;
  /** Stops accepting new connections; existing ones stay. */
  stopListening(): void;
  /**
   * Starts a connection to `to` and returns it at once in state 'connecting'. Register `onOpen` and
   * `onClose` on it to learn how it went. Throws only for mistakes on this end (endpoint closed, too
   * many connections, a driver that does not start with a message).
   */
  connect(to: NetAddress, options?: ConnectOptions): Connection;
  /**
   * Sends small packets to `to` for a while, so that a firewall on this machine lets the answer in
   * (the "double knock", report 05 §4.3: a host knocks on a joiner it learnt about, while the joiner
   * connects). Returns a function that stops it.
   */
  knock(to: NetAddress, options?: KnockOptions): () => void;
  /** The connections that are not closed. */
  connections(): readonly Connection[];
  /** Called for each incoming connection once its handshake completed. */
  onConnection(listener: (connection: Connection) => void): Unsubscribe;
  /** Called for each failure the socket reports (a send the system refused, for example). */
  onSocketError(listener: (error: SocketError) => void): Unsubscribe;
  /** A copy of the counters. */
  counters(): Readonly<EndpointCounters>;
  /** How much the endpoint holds right now. Every number has a fixed ceiling. */
  footprint(): EndpointFootprint;
  /** Sends what every connection has queued, now. */
  flush(): void;
  /** Closes every connection (peers are told `code`), stops the timer and, if it owns it, closes the socket. */
  close(code?: number): Promise<void>;
}

interface Tombstone {
  readonly remote: NetAddress;
  readonly farewell: () => Uint8Array | undefined;
  readonly until: number;
  lastSentAt: number;
}

interface Knocking {
  readonly to: NetAddress;
  readonly everyMs: number;
  readonly until: number;
  nextAt: number;
}

/** Closed connections that still answer stray packets, at most. */
const MAX_TOMBSTONES = 32;
/** A tombstone answers at most this often. */
const TOMBSTONE_REPLY_GAP_MS = 100;
/** Addresses being knocked on at once, at most. */
const MAX_KNOCKS = 16;
/** Should a connection ever ask to be woken at a time that has passed without doing anything, wait this long instead of spinning. */
const MIN_REWAKE_MS = 0.25;

function defaultRandomU32(): number {
  const one = new Uint32Array(1);
  globalThis.crypto.getRandomValues(one);
  return one[0]!;
}

function zeroCounters(): EndpointCounters {
  return {
    datagramsIn: 0,
    datagramsOut: 0,
    bytesIn: 0,
    bytesOut: 0,
    droppedTooShort: 0,
    droppedTooLong: 0,
    droppedBadMagic: 0,
    droppedBadFlags: 0,
    droppedBadVersion: 0,
    droppedBadType: 0,
    droppedMalformed: 0,
    droppedRateLimited: 0,
    droppedUnknownConnection: 0,
    droppedNotListening: 0,
    droppedHandshake: 0,
    droppedOversizeOut: 0,
    knocksIn: 0,
    knocksOut: 0,
    rejectsSent: 0,
    farewellsSent: 0,
    connectionsOpened: 0,
    pendingEvicted: 0,
    listenerErrors: 0,
    socketErrors: 0,
  };
}

class EndpointImpl implements Endpoint, ConnectionHost {
  readonly clock: Clock;
  readonly tuning: TransportTuning;
  readonly channels: readonly ResolvedChannel[];
  readonly protocolId: number;
  readonly layoutHash: number;
  closed = false;

  private readonly socket: DatagramSocket;
  private readonly ownsSocket: boolean;
  private readonly randomU32: () => number;
  private readonly onListenerError: ((error: unknown) => void) | undefined;
  private listenOptions: ListenOptions | undefined = undefined;
  /** Every connection that is not closed, by its local id. */
  private readonly byId = new Map<number, ConnectionImpl>();
  /** Incoming connections by `address#initiator id`, so a repeated first message finds its connection. */
  private readonly inbound = new Map<string, ConnectionImpl>();
  private pendingInbound = 0;
  private readonly tombstones = new Map<number, Tombstone>();
  private readonly knocks = new Set<Knocking>();
  private readonly strangers: TokenBucket;
  private readonly count = zeroCounters();
  private readonly connectionListeners = new Set<(connection: Connection) => void>();
  private readonly socketErrorListeners = new Set<(error: SocketError) => void>();
  private cancelTimer: (() => void) | undefined = undefined;
  private wakeAt = Infinity;
  private depth = 0;
  private failure: { readonly error: unknown } | undefined = undefined;

  constructor(options: EndpointOptions) {
    this.socket = options.socket;
    this.clock = options.clock;
    this.tuning = resolveTuning(options.tuning);
    this.channels = resolveChannels(options.channels);
    this.layoutHash = channelLayoutHash(this.channels);
    const protocolId = options.protocolId ?? 0;
    if (!Number.isInteger(protocolId) || protocolId < 0 || protocolId > 0xffffffff) throw new RangeError(`protocolId must be a 32-bit unsigned integer, got ${protocolId}`);
    this.protocolId = protocolId;
    this.randomU32 = options.randomU32 ?? defaultRandomU32;
    this.ownsSocket = options.ownsSocket ?? true;
    this.onListenerError = options.onListenerError;
    this.strangers = new TokenBucket(this.tuning.strangerRatePerSec, this.tuning.strangerBurst, this.clock.now());
    this.socket.receive((data, from) => this.run(() => this.handleDatagram(data, from)));
    this.socket.errors((error) =>
      this.run(() => {
        this.count.socketErrors++;
        for (const listener of [...this.socketErrorListeners]) {
          try {
            listener(error);
          } catch (e) {
            this.listenerFailed(e);
          }
        }
      }),
    );
  }

  // ───────────────────────────── public API ─────────────────────────────

  get local(): NetAddress {
    return this.socket.local;
  }

  get listening(): boolean {
    return this.listenOptions !== undefined && !this.closed;
  }

  listen(options: ListenOptions = {}): void {
    if (this.closed) throw new Error('the endpoint is closed');
    this.listenOptions = options;
  }

  stopListening(): void {
    this.listenOptions = undefined;
  }

  connect(to: NetAddress, options: ConnectOptions = {}): Connection {
    if (this.closed) throw new Error('the endpoint is closed');
    if (this.byId.size >= this.tuning.maxConnections) throw new Error(`the endpoint already holds ${this.byId.size} connections`);
    return this.run(() => {
      const now = this.clock.now();
      const connection = new ConnectionImpl(this, this.newId(), 'initiator', { host: to.host, port: to.port }, options.handshake ?? plainHandshake('initiator'), now);
      this.byId.set(connection.id, connection);
      try {
        connection.begin(now);
      } catch (error) {
        this.byId.delete(connection.id);
        throw error;
      }
      this.wake(connection.nextWakeAt(now));
      return connection;
    });
  }

  knock(to: NetAddress, options: KnockOptions = {}): () => void {
    if (this.closed) return () => {};
    const now = this.clock.now();
    const everyMs = Math.max(20, options.everyMs ?? this.tuning.knockEveryMs);
    const forMs = Math.max(0, options.forMs ?? this.tuning.knockForMs);
    // One knocking per address; the newest wins.
    for (const k of this.knocks) if (sameAddress(k.to, to)) this.knocks.delete(k);
    if (this.knocks.size >= MAX_KNOCKS) {
      const oldest = this.knocks.values().next().value;
      if (oldest !== undefined) this.knocks.delete(oldest);
    }
    const knocking: Knocking = { to: { host: to.host, port: to.port }, everyMs, until: now + forMs, nextAt: now + everyMs };
    this.knocks.add(knocking);
    this.sendKnock(knocking.to);
    this.wake(Math.min(knocking.nextAt, knocking.until));
    return () => void this.knocks.delete(knocking);
  }

  connections(): readonly Connection[] {
    return [...this.byId.values()];
  }

  onConnection(listener: (connection: Connection) => void): Unsubscribe {
    this.connectionListeners.add(listener);
    return () => void this.connectionListeners.delete(listener);
  }

  onSocketError(listener: (error: SocketError) => void): Unsubscribe {
    this.socketErrorListeners.add(listener);
    return () => void this.socketErrorListeners.delete(listener);
  }

  counters(): Readonly<EndpointCounters> {
    return { ...this.count };
  }

  footprint(): EndpointFootprint {
    return {
      connections: this.byId.size,
      pending: this.pendingInbound,
      tombstones: this.tombstones.size,
      knocks: this.knocks.size,
      timerArmed: this.cancelTimer !== undefined,
    };
  }

  flush(): void {
    if (this.closed) return;
    this.run(() => this.tick());
  }

  async close(code = 0): Promise<void> {
    if (this.closed) return;
    try {
      this.run(() => {
        for (const connection of [...this.byId.values()]) connection.shut('endpoint-closed', code & 0xff, 0, true);
      });
    } finally {
      this.closed = true;
      this.listenOptions = undefined;
      this.cancelTimer?.();
      this.cancelTimer = undefined;
      this.wakeAt = Infinity;
      this.byId.clear();
      this.inbound.clear();
      this.tombstones.clear();
      this.knocks.clear();
      this.connectionListeners.clear();
      this.socketErrorListeners.clear();
      this.socket.receive(undefined);
      this.socket.errors(undefined);
      if (this.ownsSocket) await this.socket.close();
    }
  }

  // ───────────────────────────── ConnectionHost ─────────────────────────────

  transmit(datagram: Uint8Array, to: NetAddress): void {
    if (this.socket.closed) return;
    if (datagram.length > MAX_DATAGRAM_BYTES) {
      this.count.droppedOversizeOut++;
      return;
    }
    this.count.datagramsOut++;
    this.count.bytesOut += datagram.length;
    this.socket.send(datagram, to);
  }

  wake(at: number): void {
    if (this.closed || at === Infinity || Number.isNaN(at)) return;
    if (this.cancelTimer !== undefined && at >= this.wakeAt) return;
    this.cancelTimer?.();
    this.wakeAt = at;
    this.cancelTimer = this.clock.at(at, () => {
      this.cancelTimer = undefined;
      this.wakeAt = Infinity;
      if (!this.closed) this.run(() => this.tick());
    });
  }

  run<T>(fn: () => T): T {
    this.depth++;
    try {
      return fn();
    } finally {
      this.depth--;
      if (this.depth === 0 && this.failure !== undefined) {
        const failure = this.failure;
        this.failure = undefined;
        // eslint-disable-next-line no-unsafe-finally
        throw failure.error;
      }
    }
  }

  connectionOpened(connection: ConnectionImpl): void {
    this.count.connectionsOpened++;
    if (connection.role !== 'responder') return;
    this.pendingInbound = Math.max(0, this.pendingInbound - 1);
    for (const listener of [...this.connectionListeners]) {
      try {
        listener(connection);
      } catch (error) {
        this.listenerFailed(error);
      }
    }
  }

  connectionClosed(connection: ConnectionImpl, farewell: (() => Uint8Array | undefined) | undefined, wasPending: boolean): void {
    if (wasPending && connection.role === 'responder') this.pendingInbound = Math.max(0, this.pendingInbound - 1);
    this.byId.delete(connection.id);
    for (const [key, c] of this.inbound) {
      if (c === connection) {
        this.inbound.delete(key);
        break;
      }
    }
    // Nothing left to drive: an idle endpoint holds no timer.
    if (this.byId.size === 0 && this.knocks.size === 0) {
      this.cancelTimer?.();
      this.cancelTimer = undefined;
      this.wakeAt = Infinity;
    }
    // A tombstone answers stray packets of the closed connection for a while, so a peer that missed
    // the disconnect packet still learns of it.
    if (farewell === undefined || this.tuning.tombstoneMs <= 0 || this.closed) return;
    const now = this.clock.now();
    for (const [id, t] of this.tombstones) if (now >= t.until) this.tombstones.delete(id);
    if (this.tombstones.size >= MAX_TOMBSTONES) {
      const oldest = this.tombstones.keys().next().value;
      if (oldest !== undefined) this.tombstones.delete(oldest);
    }
    this.tombstones.set(connection.id, { remote: connection.remote, farewell, until: now + this.tuning.tombstoneMs, lastSentAt: now });
  }

  listenerFailed(error: unknown): void {
    this.count.listenerErrors++;
    if (this.onListenerError !== undefined) {
      this.onListenerError(error);
      return;
    }
    this.failure ??= { error };
    if (this.depth === 0) {
      const failure = this.failure;
      this.failure = undefined;
      throw failure.error;
    }
  }

  // ───────────────────────────── internals ─────────────────────────────

  private newId(): number {
    for (let tries = 0; tries < 64; tries++) {
      const id = this.randomU32() >>> 0;
      if (id !== 0 && !this.byId.has(id) && !this.tombstones.has(id)) return id;
    }
    // A generator that keeps returning used ids is broken; fall back to counting up from a free one.
    let id = 1;
    while (this.byId.has(id) || this.tombstones.has(id)) id++;
    return id;
  }

  private sendKnock(to: NetAddress): void {
    this.count.knocksOut++;
    this.transmit(encodeKnock(), to);
  }

  private reject(to: NetAddress, connectionId: number, reason: number, detail: number): void {
    this.count.rejectsSent++;
    this.transmit(encodeReject(connectionId, reason, detail), to);
  }

  private tick(): void {
    if (this.closed) return;
    const now = this.clock.now();
    let next = Infinity;
    for (const connection of [...this.byId.values()]) next = Math.min(next, connection.update(now));
    for (const k of this.knocks) {
      if (now >= k.until) {
        this.knocks.delete(k);
        continue;
      }
      if (now >= k.nextAt) {
        k.nextAt = now + k.everyMs;
        this.sendKnock(k.to);
      }
      next = Math.min(next, k.nextAt, k.until);
    }
    if (next <= now) next = now + MIN_REWAKE_MS;
    this.wake(next);
  }

  private handleDatagram(data: Uint8Array, from: NetAddress): void {
    if (this.closed) return;
    const c = this.count;
    c.datagramsIn++;
    c.bytesIn += data.length;
    const prefix = decodePrefix(data);
    if (typeof prefix === 'string') {
      if (prefix === 'too-short') c.droppedTooShort++;
      else if (prefix === 'too-long') c.droppedTooLong++;
      else if (prefix === 'bad-magic') c.droppedBadMagic++;
      else c.droppedBadFlags++;
      return;
    }
    const now = this.clock.now();
    const connection = prefix.connectionId !== 0 ? this.byId.get(prefix.connectionId) : undefined;
    // The rate allowance of a connection belongs to its peer's address; everyone else shares one.
    const allowed = connection !== undefined && sameAddress(connection.remote, from) ? connection.inbound.take(now) : this.strangers.take(now);
    if (!allowed) {
      c.droppedRateLimited++;
      return;
    }
    if (prefix.version !== WIRE_VERSION) {
      this.handleOtherVersion(data, prefix.type, connection, from);
      return;
    }
    switch (prefix.type) {
      case PacketType.Knock:
        if (data.length === PREFIX_BYTES && prefix.connectionId === 0 && !prefix.sealed) c.knocksIn++;
        else c.droppedMalformed++;
        return;
      case PacketType.Handshake:
        this.handleHandshake(data, prefix.connectionId, prefix.sealed, connection, from, now);
        return;
      case PacketType.Reject: {
        const reject = prefix.sealed ? undefined : decodeReject(data);
        if (reject === undefined) c.droppedMalformed++;
        else if (connection === undefined) c.droppedUnknownConnection++;
        else connection.onReject(reject, from);
        return;
      }
      case PacketType.Data:
        if (connection === undefined) {
          this.answerStray(prefix.connectionId, from, now);
          return;
        }
        connection.onData(data.subarray(0, PREFIX_BYTES), data.subarray(PREFIX_BYTES), prefix.sealed, from, now);
        this.wake(connection.nextWakeAt(now));
        return;
      case PacketType.Disconnect:
        if (connection === undefined) c.droppedUnknownConnection++;
        else connection.onDisconnect(data.subarray(0, PREFIX_BYTES), data.subarray(PREFIX_BYTES), prefix.sealed, from);
        return;
      default:
        // Unknown types, and PacketType.Relay until relays exist.
        c.droppedBadType++;
    }
  }

  /**
   * A packet in another wire version. Two things are understood across versions because their
   * layout is frozen: a version refusal addressed to one of our connection attempts, and the first
   * bytes of a handshake message, enough to tell its sender which version we speak.
   */
  private handleOtherVersion(data: Uint8Array, type: number, connection: ConnectionImpl | undefined, from: NetAddress): void {
    this.count.droppedBadVersion++;
    if (type === PacketType.Reject && connection !== undefined) {
      const reject = decodeReject(data);
      if (reject !== undefined && reject.reason === RejectReason.Version) connection.onReject(reject, from);
      return;
    }
    if (type === PacketType.Handshake && this.listening) {
      // Step (1 byte, skipped), then the sender's id: the part of a handshake packet no version moves.
      const r = new ByteReader(data, PREFIX_BYTES + 1);
      const sourceId = r.u32();
      if (!r.failed && sourceId !== 0) this.reject(from, sourceId, RejectReason.Version, WIRE_VERSION);
    }
  }

  private handleHandshake(data: Uint8Array, connectionId: number, sealed: boolean, connection: ConnectionImpl | undefined, from: NetAddress, now: number): void {
    const c = this.count;
    const packet = sealed ? undefined : decodeHandshake(data);
    if (packet === undefined) {
      c.droppedMalformed++;
      return;
    }
    if (packet.step !== 0) {
      if (connection === undefined) c.droppedUnknownConnection++;
      else {
        if (!connection.onHandshake(packet, from, now)) c.droppedHandshake++;
        this.wake(connection.nextWakeAt(now));
      }
      return;
    }
    // A first message: it cannot name our id yet.
    if (connectionId !== 0) {
      c.droppedMalformed++;
      return;
    }
    const key = `${addressKey(from)}#${packet.sourceId}`;
    const known = this.inbound.get(key);
    if (known !== undefined) {
      if (!known.onHandshake(packet, from, now)) c.droppedHandshake++;
      this.wake(known.nextWakeAt(now));
      return;
    }
    if (this.listenOptions === undefined) {
      c.droppedNotListening++;
      return;
    }
    if (packet.protocolId !== this.protocolId) return this.reject(from, packet.sourceId, RejectReason.Protocol, 0);
    if (packet.layoutHash !== this.layoutHash) return this.reject(from, packet.sourceId, RejectReason.Layout, 0);
    // No room: an unfinished incoming handshake gives way to a newer one. A first message costs its
    // sender nothing and may come from a forged address, so unfinished handshakes must not be able to
    // hold every place; a finished connection is never displaced.
    if (this.byId.size >= this.tuning.maxConnections || this.pendingInbound >= this.tuning.maxPending) {
      const oldest = this.oldestPending();
      if (oldest === undefined) return this.reject(from, packet.sourceId, RejectReason.Full, 0);
      this.count.pendingEvicted++;
      // If it was a real peer after all, it should not wait for an answer that will not come.
      this.reject(oldest.remote, oldest.remoteId, RejectReason.Full, 0);
      oldest.shut('connect-timeout', 0, 0, false);
    }
    let driver: HandshakeDriver | undefined;
    try {
      driver = this.listenOptions.handshake === undefined ? plainHandshake('responder') : this.listenOptions.handshake({ host: from.host, port: from.port });
    } catch (error) {
      this.listenerFailed(error);
      driver = undefined;
    }
    if (driver === undefined) return this.reject(from, packet.sourceId, RejectReason.Refused, 0);
    const created = new ConnectionImpl(this, this.newId(), 'responder', { host: from.host, port: from.port }, driver, now);
    this.byId.set(created.id, created);
    this.inbound.set(key, created);
    this.pendingInbound++;
    created.onHandshake(packet, from, now);
    this.wake(created.nextWakeAt(now));
  }

  /** The incoming connection that has been in its handshake longest (`inbound` keeps insertion order). */
  private oldestPending(): ConnectionImpl | undefined {
    for (const connection of this.inbound.values()) if (connection.state === 'connecting') return connection;
    return undefined;
  }

  /** A data packet for a connection we no longer have: if we closed it recently, say so again. */
  private answerStray(connectionId: number, from: NetAddress, now: number): void {
    this.count.droppedUnknownConnection++;
    const tombstone = this.tombstones.get(connectionId);
    if (tombstone === undefined) return;
    if (now >= tombstone.until) {
      this.tombstones.delete(connectionId);
      return;
    }
    if (!sameAddress(tombstone.remote, from) || now - tombstone.lastSentAt < TOMBSTONE_REPLY_GAP_MS) return;
    tombstone.lastSentAt = now;
    const datagram = tombstone.farewell();
    if (datagram === undefined) return;
    this.count.farewellsSent++;
    this.transmit(datagram, from);
  }
}

/** Makes an endpoint on an open socket. Throws RangeError for a layout or tuning that cannot work. */
export function createEndpoint(options: EndpointOptions): Endpoint {
  return new EndpointImpl(options);
}
