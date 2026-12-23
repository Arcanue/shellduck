/**
 * One connection: the handshake, the data packets with their acks, the channels, keep-alive,
 * health, timeout and disconnect. The endpoint (`endpoint.ts`) owns the socket and the timer and
 * routes datagrams here; this file never sees a socket.
 *
 * Life of a connection:
 *
 *   connecting ──handshake complete──► connected ──close / peer close / timeout──► closed
 *        └──refused, driver failed, no answer in connectTimeoutMs──────────────────────┘
 *
 * The two ends do not finish the handshake at the same moment: one of them sends its last message
 * and is 'connected' before the other has read it. That end holds the connection as unconfirmed
 * until the peer's first data packet arrives, which the peer sends the moment it opens. Until then
 * a reject from the peer still ends it, and `connectTimeoutMs` without one closes it as a failed
 * attempt ('connect-timeout') instead of leaving it to the long silence timeout.
 *
 * While connected, a packet goes out whenever a message waits, a reliable fragment is due again, an
 * ack is owed (at the latest `ackDelayMs` after reliable data arrived, and at once after
 * `ackEveryPackets` packets), or nothing was sent for `keepAliveMs`. Sending is paced by a token
 * bucket. Receiving anything authentic resets the silence clock: `unstableAfterMs` of silence
 * reports the link 'unstable', `timeoutMs` closes the connection.
 *
 * Nothing a peer sends can make this file throw. Whatever does not parse, does not open, repeats or
 * contradicts is dropped and counted in `stats()`.
 */

import type { Clock } from '../../engine/contracts/loop.js';
import { MAX_PACKET_SEQ, ReceiveWindow, SentPackets } from './ack.js';
import { ReliableReceiver, ReliableSender, SequencedReceiver, SequencedSender } from './channels.js';
import type { FragmentRef, SendResult } from './channels.js';
import { DATA_HEADER_BYTES, MAX_HANDSHAKE_PAYLOAD_BYTES, MAX_HANDSHAKE_STEPS, MAX_PACKET_BYTES, MAX_PROTECTOR_OVERHEAD_BYTES, PREFIX_BYTES } from './config.js';
import type { ResolvedChannel, TransportTuning } from './config.js';
import type { HandshakeDriver, HandshakeStep, PacketProtector } from './handshake.js';
import { RttEstimator, TokenBucket } from './rtt.js';
import { sameAddress } from './socket.js';
import type { NetAddress } from './socket.js';
import {
  ACK_DELAY_UNIT_MS,
  DataBodyWriter,
  FrameKind,
  PacketType,
  RejectReason,
  decodeData,
  decodeDisconnect,
  encodeDisconnectBody,
  encodeHandshake,
  encodePacket,
  encodePrefix,
  encodeReject,
  sequencedFrameBytes,
} from './wire.js';
import type { HandshakePacket, RejectPacket } from './wire.js';

/** Where a connection is in its life. */
export type ConnectionState = 'connecting' | 'connected' | 'closed';
/** Which end opened the connection. */
export type ConnectionRole = 'initiator' | 'responder';
/** 'unstable' after `unstableAfterMs` without a packet from the peer; 'ok' again with the next one. */
export type LinkHealth = 'ok' | 'unstable';

/** Why a connection closed. */
export type CloseReason =
  /** `close()` was called here; `code` is the caller's code. */
  | 'local'
  /** The peer closed; `code` is its code. */
  | 'remote'
  /** Nothing arrived for `timeoutMs`. */
  | 'timeout'
  /** The handshake got no answer within `connectTimeoutMs`, or the peer never confirmed it with a packet. */
  | 'connect-timeout'
  /** The peer refused the handshake; `code` is a RejectReason, `detail` its detail byte. */
  | 'rejected'
  /** Our own handshake driver refused the peer; `code` is the driver's code. */
  | 'handshake-failed'
  /** The protector could not seal (keys used up) or broke its contract. */
  | 'protection-failed'
  /** The connection used every sequence number it has. */
  | 'exhausted'
  /** The endpoint was closed. */
  | 'endpoint-closed';

/** How and why a connection ended. */
export interface CloseInfo {
  readonly reason: CloseReason;
  readonly code: number;
  readonly detail: number;
}

/** Numbers about one connection. Counters count since the connection was created. */
export interface ConnectionStats {
  readonly state: ConnectionState;
  readonly health: LinkHealth;
  /** Milliseconds since the last authentic packet arrived (0 while connecting). */
  readonly silenceMs: number;
  /** Smoothed round-trip time, ms; undefined before the first sample. */
  readonly rttMs: number | undefined;
  /** Smoothed deviation of the round-trip time, ms. */
  readonly rttVarMs: number;
  /** The smallest round trip seen, ms. */
  readonly rttMinMs: number | undefined;
  /** The retransmit timeout in effect, ms. */
  readonly rtoMs: number;
  /** Share of our recent packets that were lost on the way out (0…1), from acks; undefined at first. */
  readonly lossOut: number | undefined;
  /** Share of the peer's recent packets that were lost on the way in (0…1), from gaps; undefined at first. */
  readonly lossIn: number | undefined;
  readonly packetsSent: number;
  /** Fresh, authentic data packets taken. */
  readonly packetsReceived: number;
  readonly packetsAcked: number;
  readonly packetsLost: number;
  /** Data packets dropped because the same sequence number arrived before. */
  readonly duplicatePackets: number;
  /** Data packets dropped because they were too far behind to tell from a repeat. */
  readonly oldPackets: number;
  /** Data packets left unacked because a reliable frame did not fit the receive window. */
  readonly refusedPackets: number;
  /** Packets dropped because they did not parse or named something impossible. */
  readonly malformedPackets: number;
  /** Packets dropped because they did not open under the protector, or came unsealed when it is required. */
  readonly unauthenticPackets: number;
  /** Packets dropped because they came from another address on a connection without a protector. */
  readonly wrongAddressPackets: number;
  readonly bytesSent: number;
  readonly bytesReceived: number;
  /** Messages accepted by `send`, all channels. */
  readonly messagesSent: number;
  /** Messages handed to `onMessage` listeners, all channels. */
  readonly messagesReceived: number;
  /** Reliable fragments sent again. */
  readonly retransmits: number;
  /** Sequenced messages dropped on arrival because something newer was delivered before. */
  readonly staleMessages: number;
  /** Sequenced messages dropped unsent because the send queue overflowed. */
  readonly droppedMessages: number;
  /** Reliable frames that repeated something already held or delivered. */
  readonly duplicateFrames: number;
  /** Round-trip samples refused as nonsense. */
  readonly rttSamplesRejected: number;
  /** Handshake messages sent again. */
  readonly handshakeResends: number;
  /** Times the peer's address changed (only possible with a protector). */
  readonly migrations: number;
  /** Message bytes waiting in send queues. */
  readonly sendQueueBytes: number;
  /** Message bytes held by reliable receivers. */
  readonly receiveBufferBytes: number;
  /** `sendQueueBytes + receiveBufferBytes`: never above `connectionMemoryBound(layout)`. */
  readonly bufferedBytes: number;
}

/** Removes a listener. */
export type Unsubscribe = () => void;

/** A connection to one peer. */
export interface Connection {
  /** The id this end gave the connection (what the peer addresses its packets to). */
  readonly id: number;
  readonly role: ConnectionRole;
  readonly state: ConnectionState;
  readonly health: LinkHealth;
  /** The peer's address. With a protector it follows the peer when its address changes. */
  readonly remote: NetAddress;
  /** What the handshake driver reported about the peer (`HandshakeStep.peer`); undefined without one. */
  readonly peer: unknown;
  /** Set once the connection is closed. */
  readonly closeInfo: CloseInfo | undefined;
  /**
   * Queues `data` (it is copied) on `channel`. Before the connection is open, messages wait and go
   * out once it is. Never throws; the answer says what happened.
   */
  send(channel: number, data: Uint8Array): SendResult;
  /** Sends what is queued now instead of on the next turn of the event loop. */
  flush(): void;
  /** Closes the connection and tells the peer `code` (0–255, default 0). */
  close(code?: number): void;
  stats(): ConnectionStats;
  /** Called once, when the handshake completes. Not called if it already has. */
  onOpen(listener: () => void): Unsubscribe;
  /** Called for each message that arrives. `data` belongs to the listener. */
  onMessage(listener: (channel: number, data: Uint8Array) => void): Unsubscribe;
  /** Called once, when the connection closes for any reason. */
  onClose(listener: (info: CloseInfo) => void): Unsubscribe;
  /** Called when the link turns 'unstable' or 'ok'. */
  onHealth(listener: (health: LinkHealth) => void): Unsubscribe;
}

/** What a connection needs from its endpoint. */
export interface ConnectionHost {
  readonly clock: Clock;
  readonly tuning: TransportTuning;
  readonly channels: readonly ResolvedChannel[];
  readonly protocolId: number;
  readonly layoutHash: number;
  /** Hands one datagram to the socket. */
  transmit(datagram: Uint8Array, to: NetAddress): void;
  /** Asks to have `update` called at `at` (or earlier). */
  wake(at: number): void;
  /** Runs `fn` as one entry into the transport: listener errors caught inside surface when it returns. */
  run<T>(fn: () => T): T;
  /** The handshake completed. */
  connectionOpened(connection: ConnectionImpl): void;
  /**
   * The connection closed. `farewell` builds a disconnect packet for stray packets that still arrive;
   * `wasPending` says it closed before its handshake completed.
   */
  connectionClosed(connection: ConnectionImpl, farewell: (() => Uint8Array | undefined) | undefined, wasPending: boolean): void;
  /** A listener threw. */
  listenerFailed(error: unknown): void;
}

/** Duplicate handshake messages are answered at most this often. */
const HANDSHAKE_REPLY_GAP_MS = 50;
/** A packet unacked this long is counted lost, whatever the acks say (at least; see `lossAfterMs`). */
const MIN_LOSS_AFTER_MS = 1_000;

interface Carried {
  readonly sender: ReliableSender;
  readonly ref: FragmentRef;
}

interface Delivery {
  readonly channel: number;
  readonly data: Uint8Array;
}

/** The implementation behind `Connection`. Only the endpoint constructs and drives it. */
export class ConnectionImpl implements Connection {
  readonly id: number;
  readonly role: ConnectionRole;
  state: ConnectionState = 'connecting';
  health: LinkHealth = 'ok';
  remote: NetAddress;
  peer: unknown = undefined;
  closeInfo: CloseInfo | undefined = undefined;
  /** The id the peer gave the connection; 0 until its first handshake message. */
  remoteId = 0;
  /** Caps what is accepted from the peer's address. The endpoint asks it before anything is parsed. */
  readonly inbound: TokenBucket;

  private readonly host: ConnectionHost;
  private readonly driver: HandshakeDriver;
  private sentStep = -1;
  private sentPayload: Uint8Array | undefined = undefined;
  private recvStep: number;
  private awaitingReply = false;
  private resendAt = Infinity;
  private readonly connectDeadline: number;
  private lastReplyAt = -Infinity;
  private handshakeComplete = false;
  /** True once a data packet of the peer arrived: proof that the peer finished the handshake too. */
  private confirmed = false;
  private confirmDeadline = Infinity;

  private protector: PacketProtector | undefined = undefined;
  private writer: DataBodyWriter | undefined = undefined;
  private nextSeq = 1;
  private readonly sent = new SentPackets<readonly Carried[] | undefined>();
  private readonly recv = new ReceiveWindow();
  private readonly rtt = new RttEstimator();
  private readonly pacing: TokenBucket;
  private readonly reliableOut: (ReliableSender | undefined)[] = [];
  private readonly reliableIn: (ReliableReceiver | undefined)[] = [];
  private readonly sequencedOut: (SequencedSender | undefined)[] = [];
  private readonly sequencedIn: (SequencedReceiver | undefined)[] = [];
  private lastReceiveAt = 0;
  private lastSendAt = 0;
  private highestReceivedAt = 0;
  private ackDueAt = Infinity;
  private unackedPackets = 0;

  private readonly openListeners = new Set<() => void>();
  private readonly messageListeners = new Set<(channel: number, data: Uint8Array) => void>();
  private readonly closeListeners = new Set<(info: CloseInfo) => void>();
  private readonly healthListeners = new Set<(health: LinkHealth) => void>();

  private packetsSent = 0;
  private packetsReceived = 0;
  private duplicatePackets = 0;
  private oldPackets = 0;
  private refusedPackets = 0;
  private malformedPackets = 0;
  private unauthenticPackets = 0;
  private wrongAddressPackets = 0;
  private bytesSent = 0;
  private bytesReceived = 0;
  private messagesReceived = 0;
  private handshakeResends = 0;
  private migrations = 0;

  constructor(host: ConnectionHost, id: number, role: ConnectionRole, remote: NetAddress, driver: HandshakeDriver, now: number) {
    this.host = host;
    this.id = id;
    this.role = role;
    this.remote = remote;
    this.driver = driver;
    this.recvStep = role === 'initiator' ? -1 : -2;
    this.connectDeadline = now + host.tuning.connectTimeoutMs;
    this.pacing = new TokenBucket(host.tuning.sendRatePerSec, host.tuning.sendBurst, now);
    this.inbound = new TokenBucket(host.tuning.receiveRatePerSec, host.tuning.receiveBurst, now);
    for (const channel of host.channels) {
      const reliable = channel.kind === 'reliable';
      this.reliableOut.push(reliable ? new ReliableSender(channel) : undefined);
      this.reliableIn.push(reliable ? new ReliableReceiver(channel) : undefined);
      this.sequencedOut.push(reliable ? undefined : new SequencedSender(channel));
      this.sequencedIn.push(reliable ? undefined : new SequencedReceiver());
    }
  }

  // ───────────────────────────── public API ─────────────────────────────

  send(channel: number, data: Uint8Array): SendResult {
    if (this.state === 'closed') return 'closed';
    if (!Number.isInteger(channel) || channel < 0 || channel >= this.host.channels.length) return 'bad-channel';
    const result = (this.reliableOut[channel] ?? this.sequencedOut[channel])!.enqueue(data);
    if (result === 'exhausted') {
      this.host.run(() => this.shut('exhausted', 0, 0, true));
      return result;
    }
    if (result === 'ok' && this.state === 'connected') this.host.wake(this.host.clock.now());
    return result;
  }

  flush(): void {
    this.host.run(() => {
      const now = this.host.clock.now();
      this.host.wake(this.update(now));
    });
  }

  close(code = 0): void {
    this.host.run(() => this.shut('local', code & 0xff, 0, true));
  }

  onOpen(listener: () => void): Unsubscribe {
    this.openListeners.add(listener);
    return () => void this.openListeners.delete(listener);
  }

  onMessage(listener: (channel: number, data: Uint8Array) => void): Unsubscribe {
    this.messageListeners.add(listener);
    return () => void this.messageListeners.delete(listener);
  }

  onClose(listener: (info: CloseInfo) => void): Unsubscribe {
    this.closeListeners.add(listener);
    return () => void this.closeListeners.delete(listener);
  }

  onHealth(listener: (health: LinkHealth) => void): Unsubscribe {
    this.healthListeners.add(listener);
    return () => void this.healthListeners.delete(listener);
  }

  stats(): ConnectionStats {
    const now = this.host.clock.now();
    let sendQueueBytes = 0;
    let receiveBufferBytes = 0;
    let messagesSent = 0;
    let retransmits = 0;
    let staleMessages = 0;
    let droppedMessages = 0;
    let duplicateFrames = 0;
    for (let i = 0; i < this.host.channels.length; i++) {
      const ro = this.reliableOut[i];
      const ri = this.reliableIn[i];
      const so = this.sequencedOut[i];
      const si = this.sequencedIn[i];
      if (ro !== undefined) {
        sendQueueBytes += ro.queuedBytes;
        messagesSent += ro.messages;
        retransmits += ro.retransmits;
      }
      if (ri !== undefined) {
        receiveBufferBytes += ri.bufferedBytes;
        duplicateFrames += ri.duplicates;
      }
      if (so !== undefined) {
        sendQueueBytes += so.queuedBytes;
        messagesSent += so.messages;
        droppedMessages += so.dropped;
      }
      if (si !== undefined) staleMessages += si.stale;
    }
    return {
      state: this.state,
      health: this.health,
      silenceMs: this.state === 'connected' ? Math.max(0, now - this.lastReceiveAt) : 0,
      rttMs: this.rtt.srtt,
      rttVarMs: this.rtt.rttvar,
      rttMinMs: this.rtt.min,
      rtoMs: this.rto(),
      lossOut: this.sent.lossOut(),
      lossIn: this.recv.lossIn(),
      packetsSent: this.packetsSent,
      packetsReceived: this.packetsReceived,
      packetsAcked: this.sent.acked,
      packetsLost: this.sent.lost,
      duplicatePackets: this.duplicatePackets,
      oldPackets: this.oldPackets,
      refusedPackets: this.refusedPackets,
      malformedPackets: this.malformedPackets,
      unauthenticPackets: this.unauthenticPackets,
      wrongAddressPackets: this.wrongAddressPackets,
      bytesSent: this.bytesSent,
      bytesReceived: this.bytesReceived,
      messagesSent,
      messagesReceived: this.messagesReceived,
      retransmits,
      staleMessages,
      droppedMessages,
      duplicateFrames,
      rttSamplesRejected: this.rtt.rejected,
      handshakeResends: this.handshakeResends,
      migrations: this.migrations,
      sendQueueBytes,
      receiveBufferBytes,
      bufferedBytes: sendQueueBytes + receiveBufferBytes,
    };
  }

  // ───────────────────────────── handshake ─────────────────────────────

  /**
   * The initiator's first move. Throws TypeError when the driver does not start by sending a message
   * that fits: that is a bug in the driver handed to `connect`, and the caller should see it.
   */
  begin(now: number): void {
    const first = this.driver.step(undefined);
    if (first.type !== 'send') throw new TypeError("a handshake driver must answer its first call with { type: 'send' }");
    if (first.payload.length > MAX_HANDSHAKE_PAYLOAD_BYTES) throw new RangeError(`handshake payload of ${first.payload.length} bytes exceeds ${MAX_HANDSHAKE_PAYLOAD_BYTES}`);
    this.sendHandshake(0, first.payload, now, true);
  }

  private sendHandshake(step: number, payload: Uint8Array, now: number, awaitReply: boolean): void {
    this.sentStep = step;
    this.sentPayload = payload.slice();
    this.awaitingReply = awaitReply;
    // Only the initiator repeats itself on a timer. The responder speaks when spoken to: it answers
    // each message, and each repeat, with one packet. A first message with a forged source address
    // therefore makes this end send one packet to that address, never a series of them.
    this.resendAt = awaitReply && this.role === 'initiator' ? now + this.host.tuning.handshakeResendMs : Infinity;
    this.transmitHandshake();
  }

  private transmitHandshake(): void {
    if (this.sentPayload === undefined) return;
    const packet: HandshakePacket = {
      step: this.sentStep,
      sourceId: this.id,
      protocolId: this.host.protocolId,
      layoutHash: this.host.layoutHash,
      payload: this.sentPayload,
    };
    this.host.transmit(encodeHandshake(this.remoteId, packet), this.remote);
  }

  private runDriver(message: Uint8Array): HandshakeStep {
    try {
      const step = this.driver.step(message);
      if (step.type === 'send' || step.type === 'done') {
        if (step.payload !== undefined && step.payload.length > MAX_HANDSHAKE_PAYLOAD_BYTES) return { type: 'fail' };
      }
      return step;
    } catch {
      return { type: 'fail' };
    }
  }

  /** A handshake packet arrived for this connection. Returns false when it was dropped. */
  onHandshake(packet: HandshakePacket, from: NetAddress, now: number): boolean {
    if (this.state === 'closed' || !sameAddress(from, this.remote)) return false;
    if ((packet.step & 1) !== (this.role === 'initiator' ? 1 : 0)) return false;
    if (this.remoteId !== 0 && packet.sourceId !== this.remoteId) return false;
    if (packet.protocolId !== this.host.protocolId || packet.layoutHash !== this.host.layoutHash) {
      // The responder checked both before it made this connection; here the initiator learns of a mismatch.
      if (this.state === 'connecting' && this.role === 'initiator') {
        this.shut('rejected', packet.protocolId !== this.host.protocolId ? RejectReason.Protocol : RejectReason.Layout, 0, false);
      }
      return false;
    }
    if (packet.step === this.recvStep + 2 && !this.handshakeComplete) {
      this.remoteId = packet.sourceId;
      this.recvStep = packet.step;
      // The payload is a view into the datagram: the driver gets its own copy.
      const answer = this.runDriver(packet.payload.slice());
      const nextStep = packet.step + 1;
      if (answer.type === 'send') {
        if (nextStep >= MAX_HANDSHAKE_STEPS - 1) return this.refuse(0);
        this.sendHandshake(nextStep, answer.payload, now, true);
        return true;
      }
      if (answer.type === 'done') {
        if (answer.payload !== undefined) {
          if (nextStep >= MAX_HANDSHAKE_STEPS) return this.refuse(0);
          this.sendHandshake(nextStep, answer.payload, now, false);
        } else {
          this.awaitingReply = false;
          this.resendAt = Infinity;
        }
        this.handshakeComplete = true;
        this.open(answer.protector, answer.peer, now);
        return true;
      }
      return this.refuse(answer.code ?? 0);
    }
    if (packet.step === this.recvStep && this.sentStep === packet.step + 1) {
      // The peer repeats itself: our answer was lost. Give the same answer again, not too often.
      this.repeatHandshake(now);
      return true;
    }
    return false;
  }

  private repeatHandshake(now: number): void {
    if (this.sentPayload === undefined || now - this.lastReplyAt < HANDSHAKE_REPLY_GAP_MS) return;
    this.lastReplyAt = now;
    this.handshakeResends++;
    this.transmitHandshake();
  }

  private refuse(code: number): boolean {
    this.host.transmit(encodeReject(this.remoteId, RejectReason.Refused, code & 0xff), this.remote);
    this.shut('handshake-failed', code & 0xff, 0, false);
    return true;
  }

  /**
   * A reject packet arrived for this connection. It counts while the connection is being made, and
   * that includes the moment after this end finished the handshake and before the peer was heard
   * to have finished it: the peer may have given the place to someone else meanwhile.
   */
  onReject(reject: RejectPacket, from: NetAddress): void {
    if (this.state === 'closed' || this.confirmed || !sameAddress(from, this.remote)) return;
    this.shut('rejected', reject.reason, reject.detail, false);
  }

  private open(protector: PacketProtector | undefined, peer: unknown, now: number): void {
    let overhead = 0;
    if (protector !== undefined) {
      overhead = protector.overhead;
      if (!Number.isInteger(overhead) || overhead < 0 || overhead > MAX_PROTECTOR_OVERHEAD_BYTES) {
        this.shut('protection-failed', 0, 0, false);
        return;
      }
    }
    this.protector = protector;
    this.peer = peer;
    this.writer = new DataBodyWriter(MAX_PACKET_BYTES - PREFIX_BYTES - overhead);
    this.state = 'connected';
    this.lastReceiveAt = now;
    this.confirmDeadline = now + this.host.tuning.connectTimeoutMs;
    // A first packet goes out at once: it carries what was queued while connecting, or nothing, and
    // either way tells a peer that missed our last handshake message to ask for it again.
    this.lastSendAt = now - this.host.tuning.keepAliveMs;
    this.host.connectionOpened(this);
    this.emit(this.openListeners);
    this.host.wake(now);
  }

  // ───────────────────────────── receiving ─────────────────────────────

  private openBody(prefix: Uint8Array, body: Uint8Array, sealed: boolean, from: NetAddress): Uint8Array | undefined {
    if (this.protector !== undefined) {
      if (!sealed) {
        this.unauthenticPackets++;
        return undefined;
      }
      let opened: Uint8Array | undefined;
      try {
        opened = this.protector.open(prefix, body);
      } catch {
        opened = undefined;
      }
      if (opened === undefined) this.unauthenticPackets++;
      return opened;
    }
    if (sealed) {
      this.malformedPackets++;
      return undefined;
    }
    if (!sameAddress(from, this.remote)) {
      this.wrongAddressPackets++;
      return undefined;
    }
    return body;
  }

  /** The peer's address changed and the packet proving it was authentic. */
  private follow(from: NetAddress): void {
    if (this.protector === undefined || sameAddress(from, this.remote)) return;
    this.remote = { host: from.host, port: from.port };
    this.migrations++;
  }

  /** A data packet arrived for this connection: `prefix` is its first 10 bytes, `body` the rest. */
  onData(prefix: Uint8Array, body: Uint8Array, sealed: boolean, from: NetAddress, now: number): void {
    if (this.state !== 'connected') {
      // The peer finished the handshake and we did not: our copy of its last message was lost.
      if (this.state === 'connecting' && sameAddress(from, this.remote)) this.repeatHandshake(now);
      return;
    }
    this.bytesReceived += prefix.length + body.length;
    const opened = this.openBody(prefix, body, sealed, from);
    if (opened === undefined) return;
    const packet = decodeData(opened, this.host.channels);
    if (packet === undefined || packet.ack > this.nextSeq - 1) {
      this.malformedPackets++;
      return;
    }
    const verdict = this.recv.check(packet.seq);
    if (verdict === 'duplicate') {
      this.duplicatePackets++;
      return;
    }
    if (verdict === 'old') {
      this.oldPackets++;
      return;
    }
    this.follow(from);
    this.confirmed = true;
    this.heard(now);
    // A health listener may have closed the connection.
    if (this.state !== 'connected') return;

    this.sent.onAck(packet.ack, packet.ackBits, (acked, largest) => {
      if (largest) this.rtt.sample(now - acked.sentAt, packet.ackDelay * ACK_DELAY_UNIT_MS);
      if (acked.contents !== undefined) for (const c of acked.contents) c.sender.ack(c.ref);
    });

    let taken = true;
    let reliable = false;
    const deliveries: Delivery[] = [];
    for (const frame of packet.frames) {
      if (frame.kind === FrameKind.Sequenced) {
        if (this.sequencedIn[frame.channel]!.accept(frame.id)) deliveries.push({ channel: frame.channel, data: frame.data.slice() });
        continue;
      }
      reliable = true;
      const receiver = this.reliableIn[frame.channel]!;
      if (!receiver.accept(frame.id, frame.total, frame.index, frame.data)) {
        taken = false;
        continue;
      }
      for (const data of receiver.takeReady()) deliveries.push({ channel: frame.channel, data });
    }

    if (taken) {
      this.recv.mark(packet.seq);
      this.packetsReceived++;
      if (packet.seq === this.recv.highest) this.highestReceivedAt = now;
      this.unackedPackets++;
      if (reliable) this.ackDueAt = Math.min(this.ackDueAt, now + this.host.tuning.ackDelayMs);
      if (this.unackedPackets >= this.host.tuning.ackEveryPackets) this.ackDueAt = Math.min(this.ackDueAt, now);
    } else {
      // Not acked: the sender will offer its reliable frames again when the window has moved.
      this.refusedPackets++;
    }

    for (const d of deliveries) {
      if (this.state !== 'connected') break;
      this.messagesReceived++;
      for (const listener of [...this.messageListeners]) {
        try {
          listener(d.channel, d.data);
        } catch (error) {
          this.host.listenerFailed(error);
        }
      }
    }

    // A whole burst can arrive before the next timer runs (a socket hands over everything it has
    // queued in one turn of the event loop), and one ack names only 33 packets. So the ack that is
    // owed after `ackEveryPackets` goes out here and now, not when the timer fires.
    if (this.state === 'connected' && this.unackedPackets >= this.host.tuning.ackEveryPackets) this.pump(now);
  }

  /** A disconnect packet arrived for this connection. */
  onDisconnect(prefix: Uint8Array, body: Uint8Array, sealed: boolean, from: NetAddress): void {
    if (this.state !== 'connected') return;
    const opened = this.openBody(prefix, body, sealed, from);
    if (opened === undefined) return;
    const code = decodeDisconnect(opened);
    if (code === undefined) {
      this.malformedPackets++;
      return;
    }
    this.shut('remote', code, 0, false);
  }

  private heard(now: number): void {
    this.lastReceiveAt = now;
    if (this.health !== 'ok') {
      this.health = 'ok';
      this.emit(this.healthListeners, 'ok');
    }
  }

  // ───────────────────────────── sending ─────────────────────────────

  private rto(): number {
    const t = this.host.tuning;
    return this.rtt.rto(t.initialRtoMs, t.minRtoMs, t.maxRtoMs, t.ackDelayMs);
  }

  private hasSequencedQueued(): boolean {
    for (const s of this.sequencedOut) if (s !== undefined && s.queued > 0) return true;
    return false;
  }

  /** Builds and sends packets while there is something to send and the pacing allows it. */
  private pump(now: number): void {
    const writer = this.writer;
    if (writer === undefined) return;
    const t = this.host.tuning;
    const rto = this.rto();
    for (const s of this.reliableOut) s?.startScan();
    for (;;) {
      if (this.state !== 'connected') return;
      // The pacing bucket caps what this end sends. One exception: the ack owed after
      // `ackEveryPackets` packets goes out as a bare header even when the bucket is empty, or a peer
      // sending a burst while we are sending one would have packets fall off the end of the ack
      // bits and send them again for nothing. Such acks cannot outnumber an eighth of what arrives.
      const paced = this.pacing.ready(now);
      if (!paced && this.unackedPackets < t.ackEveryPackets) return;
      if (this.nextSeq > MAX_PACKET_SEQ) {
        this.shut('exhausted', 0, 0, true);
        return;
      }
      const ackDelay = this.recv.highest === 0 ? 0 : (now - this.highestReceivedAt) / ACK_DELAY_UNIT_MS;
      writer.begin(this.nextSeq, this.recv.highest, this.recv.ackBits(), ackDelay);
      let more = false;
      for (let i = 0; i < this.sequencedOut.length && paced && !more; i++) {
        const sender = this.sequencedOut[i];
        if (sender === undefined) continue;
        for (let m = sender.peek(); m !== undefined; m = sender.peek()) {
          if (sequencedFrameBytes(m.data.length) > writer.space) {
            more = true;
            break;
          }
          writer.sequenced(i, m.seq, m.data);
          sender.shift();
        }
      }
      let carried: Carried[] | undefined;
      for (let i = 0; i < this.reliableOut.length && paced && !more; i++) {
        const sender = this.reliableOut[i];
        if (sender === undefined) continue;
        for (;;) {
          const ref = sender.take(now, rto, t.maxRtoMs, writer.space);
          if (ref === undefined) break;
          if (ref === 'full') {
            more = true;
            break;
          }
          writer.reliable(i, ref.message.id, ref.message.data, ref.index);
          (carried ??= []).push({ sender, ref });
        }
      }
      if (writer.frames === 0 && now < this.ackDueAt && now - this.lastSendAt < t.keepAliveMs) return;
      if (!this.transmitData(writer.body(), now, carried, paced)) return;
      if (!more) return;
    }
  }

  private seal(type: typeof PacketType.Data | typeof PacketType.Disconnect, body: Uint8Array): Uint8Array | undefined {
    if (this.protector === undefined) return encodePacket(type, false, this.remoteId, body);
    let sealed: Uint8Array | undefined;
    try {
      sealed = this.protector.seal(encodePrefix(type, true, this.remoteId), body);
    } catch {
      sealed = undefined;
    }
    if (sealed === undefined || sealed.length > body.length + this.protector.overhead) return undefined;
    return encodePacket(type, true, this.remoteId, sealed);
  }

  private transmitData(body: Uint8Array, now: number, carried: Carried[] | undefined, paced: boolean): boolean {
    const datagram = this.seal(PacketType.Data, body);
    if (datagram === undefined) {
      this.shut('protection-failed', 0, 0, false);
      return false;
    }
    if (paced) this.pacing.take(now);
    this.sent.add(this.nextSeq, now, carried);
    this.nextSeq++;
    this.packetsSent++;
    this.bytesSent += datagram.length;
    this.lastSendAt = now;
    this.ackDueAt = Infinity;
    this.unackedPackets = 0;
    this.host.transmit(datagram, this.remote);
    return true;
  }

  /** A disconnect packet for the peer, freshly sealed; undefined when none can be built. */
  private farewell(code: number): Uint8Array | undefined {
    if (this.remoteId === 0) return undefined;
    return this.seal(PacketType.Disconnect, encodeDisconnectBody(code));
  }

  // ───────────────────────────── time ─────────────────────────────

  /**
   * Does what is due at `now` (resend a handshake message, send packets, notice silence) and returns
   * when it wants to be called next (Infinity when closed).
   */
  update(now: number): number {
    if (this.state === 'closed') return Infinity;
    const t = this.host.tuning;
    if (this.state === 'connecting') {
      if (now >= this.connectDeadline) {
        this.shut('connect-timeout', 0, 0, false);
        return Infinity;
      }
      if (this.awaitingReply && now >= this.resendAt) {
        this.resendAt = now + t.handshakeResendMs;
        this.handshakeResends++;
        this.transmitHandshake();
      }
      return this.nextWakeAt(now);
    }
    // This end finished the handshake; whether the peer did is known only when its first data
    // packet arrives. A peer that never sends one is not there (it gave up, or gave the place away).
    if (!this.confirmed && now >= this.confirmDeadline) {
      this.shut('connect-timeout', 0, 0, true);
      return Infinity;
    }
    const silence = now - this.lastReceiveAt;
    if (silence >= t.timeoutMs) {
      this.shut('timeout', 0, 0, true);
      return Infinity;
    }
    if (silence >= t.unstableAfterMs && this.health === 'ok') {
      this.health = 'unstable';
      this.emit(this.healthListeners, 'unstable');
      if (this.state !== 'connected') return Infinity;
    }
    this.sent.sweep(now, Math.max(MIN_LOSS_AFTER_MS, 4 * this.rto()));
    this.pump(now);
    return this.nextWakeAt(now);
  }

  /** When `update` next has something to do, without doing anything now. */
  nextWakeAt(now: number): number {
    if (this.state === 'closed') return Infinity;
    const t = this.host.tuning;
    if (this.state === 'connecting') return Math.min(this.connectDeadline, this.awaitingReply ? this.resendAt : Infinity);
    let at = this.lastReceiveAt + t.timeoutMs;
    if (!this.confirmed) at = Math.min(at, this.confirmDeadline);
    if (this.health === 'ok') at = Math.min(at, this.lastReceiveAt + t.unstableAfterMs);
    let sendAt = Math.min(this.lastSendAt + t.keepAliveMs, this.ackDueAt);
    if (sendAt > now) {
      if (this.hasSequencedQueued()) sendAt = now;
      else {
        const rto = this.rto();
        for (const s of this.reliableOut) if (s !== undefined) sendAt = Math.min(sendAt, s.nextDueAt(now, rto, t.maxRtoMs));
      }
    }
    // Something wants out but the pacing bucket is empty: come back when it holds a packet again.
    if (sendAt <= now && !this.pacing.ready(now)) sendAt = now + this.pacing.wait(now);
    return Math.min(at, sendAt);
  }

  // ───────────────────────────── closing ─────────────────────────────

  /** Closes for `reason`. With `tell`, a connected peer is sent a disconnect packet. */
  shut(reason: CloseReason, code: number, detail: number, tell: boolean): void {
    if (this.state === 'closed') return;
    const wasConnected = this.state === 'connected';
    this.state = 'closed';
    this.closeInfo = { reason, code, detail };
    let farewell: (() => Uint8Array | undefined) | undefined;
    if (wasConnected && reason !== 'remote' && reason !== 'protection-failed') {
      farewell = () => this.farewell(code);
      if (tell) {
        // Sent FAREWELL_COPIES times, each sealed afresh: one lost datagram must not leave the peer
        // waiting out its whole timeout to learn that this end has gone.
        for (let i = 0; i < FAREWELL_COPIES; i++) {
          const datagram = farewell();
          if (datagram === undefined) break;
          this.host.transmit(datagram, this.remote);
        }
      }
    }
    for (const s of this.reliableOut) s?.clear();
    for (const r of this.reliableIn) r?.clear();
    for (const s of this.sequencedOut) s?.clear();
    this.sent.clear();
    this.host.connectionClosed(this, farewell, !wasConnected);
    this.emit(this.closeListeners, this.closeInfo);
    this.openListeners.clear();
    this.messageListeners.clear();
    this.healthListeners.clear();
    this.closeListeners.clear();
  }

  private emit<A extends unknown[]>(listeners: Set<(...args: A) => void>, ...args: A): void {
    for (const listener of [...listeners]) {
      try {
        listener(...args);
      } catch (error) {
        this.host.listenerFailed(error);
      }
    }
  }
}

/** How many disconnect packets a closing end sends to a connected peer (the tombstone answers strays later). */
export const FAREWELL_COPIES = 3;

/** Bytes of the smallest data packet (prefix and an empty body), before any protector overhead. */
export const MIN_DATA_PACKET_BYTES = PREFIX_BYTES + DATA_HEADER_BYTES;
