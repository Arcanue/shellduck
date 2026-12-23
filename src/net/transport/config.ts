/**
 * Limits, channel layouts and timing of the transport.
 *
 * Every number a peer could push against has a cap here: datagram size, message size, messages and
 * bytes in flight, packets per second, connections per endpoint. The caps are part of the protocol
 * where both ends must agree (the channel layout: its hash travels in the handshake and a mismatch is
 * refused), and local where only this end is protected (queues, rates, timeouts).
 */

import { hash32 } from '../../engine/contracts/rng.js';

/** Version of the wire format (the byte after the magic). Bump on any incompatible change. */
export const WIRE_VERSION = 1;

/** No datagram larger than this is sent or accepted: it always fits one Ethernet or Wi-Fi frame (report 05 §4.3). */
export const MAX_DATAGRAM_BYTES = 1200;
/** Room left in every datagram for the envelope a relay would wrap it in (see the header of index.ts). */
export const RELAY_HEADROOM_BYTES = 16;
/** The largest packet this transport builds. */
export const MAX_PACKET_BYTES = MAX_DATAGRAM_BYTES - RELAY_HEADROOM_BYTES;
/** Bytes of the cleartext prefix every packet starts with. */
export const PREFIX_BYTES = 10;
/** Bytes of the header of a data packet's body (seq, ack, ack bits, ack delay). */
export const DATA_HEADER_BYTES = 14;
/** The most a packet protector (encryption) may add to a packet body: counter, tag and spare. */
export const MAX_PROTECTOR_OVERHEAD_BYTES = 48;
/** Payload bytes of every fragment of a large reliable message but the last. */
export const FRAGMENT_PAYLOAD_BYTES = 1024;
/** The largest message on an unreliable-sequenced channel: it must fit one datagram. */
export const MAX_SEQUENCED_PAYLOAD_BYTES = 1100;
/** The largest handshake payload (the security layer's handshake message). */
export const MAX_HANDSHAKE_PAYLOAD_BYTES = 1024;
/** The most messages one handshake may take, both directions together. */
export const MAX_HANDSHAKE_STEPS = 8;
/** The most channels a connection has (the channel index is 3 bits on the wire). */
export const MAX_CHANNELS = 8;
/** The most fragments one reliable message may have. */
export const MAX_FRAGMENTS = 256;
/** The largest reliable message any layout may allow. */
export const MAX_RELIABLE_MESSAGE_BYTES = MAX_FRAGMENTS * FRAGMENT_PAYLOAD_BYTES;
/** The most reliable messages in flight any layout may allow. */
export const MAX_WINDOW_MESSAGES = 256;
/** Bytes of a sequenced or whole-message frame header (kind/channel, number, length). */
export const SMALL_FRAME_HEADER_BYTES = 7;
/** Bytes of a fragment frame header (kind/channel, message id, total length, index, length). */
export const FRAGMENT_FRAME_HEADER_BYTES = 13;

/**
 * Default cap of a reliable message: a 64 KiB rollback snapshot (`MAX_SNAPSHOT_BYTES`) plus 1 KiB for
 * the envelope the session layer puts around it.
 */
export const DEFAULT_RELIABLE_MESSAGE_BYTES = 65 * FRAGMENT_PAYLOAD_BYTES;

/** How a channel delivers. */
export type ChannelKind =
  /** Every message arrives, once, in the order sent. Large messages are fragmented. */
  | 'reliable'
  /** Messages may be lost, but one that arrives is never older than one already delivered. */
  | 'sequenced';

/** One channel of a layout, as configured. Both ends must configure the same layout. */
export interface ChannelSpec {
  readonly kind: ChannelKind;
  /** A label for logs and stats. Not sent, not part of the layout hash. */
  readonly name?: string;
  /**
   * Largest message in bytes. Reliable: default DEFAULT_RELIABLE_MESSAGE_BYTES, at most
   * MAX_RELIABLE_MESSAGE_BYTES. Sequenced: default and at most MAX_SEQUENCED_PAYLOAD_BYTES.
   */
  readonly maxMessageBytes?: number;
  /** Reliable only: how many messages may be in flight (sent, and not yet delivered in order). Default 32. */
  readonly windowMessages?: number;
  /**
   * Reliable only: how many message bytes may be in flight. This is also what the receiver agrees to
   * hold while it waits for a missing piece. Default 4 × maxMessageBytes.
   */
  readonly windowBytes?: number;
  /** Local only: message bytes that may wait in the send queue before `send` answers 'backpressure'. */
  readonly sendQueueBytes?: number;
  /** Local only: messages that may wait in the send queue. */
  readonly sendQueueMessages?: number;
}

/** A channel with every default filled in. */
export interface ResolvedChannel {
  readonly index: number;
  readonly kind: ChannelKind;
  readonly name: string;
  readonly maxMessageBytes: number;
  readonly windowMessages: number;
  readonly windowBytes: number;
  readonly sendQueueBytes: number;
  readonly sendQueueMessages: number;
}

/** The layout used when none is given: channel 0 reliable ("control"), channel 1 sequenced ("state"). */
export const DEFAULT_CHANNELS: readonly ChannelSpec[] = Object.freeze([
  Object.freeze({ kind: 'reliable', name: 'control' } as const),
  Object.freeze({ kind: 'sequenced', name: 'state' } as const),
]);
/** Index of the reliable control channel in DEFAULT_CHANNELS (lobby, turns, resync). */
export const CHANNEL_CONTROL = 0;
/** Index of the sequenced state channel in DEFAULT_CHANNELS (inputs, positions). */
export const CHANNEL_STATE = 1;

function intInRange(value: number | undefined, fallback: number, min: number, max: number, what: string): number {
  const v = value ?? fallback;
  if (!Number.isInteger(v) || v < min || v > max) throw new RangeError(`${what} must be an integer in ${min}..${max}, got ${v}`);
  return v;
}

/**
 * Fills in the defaults of a layout and checks it. Throws RangeError for a layout that cannot work:
 * that is a mistake in our own configuration, never something a peer causes.
 */
export function resolveChannels(specs: readonly ChannelSpec[] = DEFAULT_CHANNELS): readonly ResolvedChannel[] {
  if (specs.length < 1 || specs.length > MAX_CHANNELS) throw new RangeError(`a layout has 1..${MAX_CHANNELS} channels, got ${specs.length}`);
  const out: ResolvedChannel[] = [];
  specs.forEach((spec, index) => {
    const name = spec.name ?? `channel-${index}`;
    if (spec.kind === 'reliable') {
      const maxMessageBytes = intInRange(spec.maxMessageBytes, DEFAULT_RELIABLE_MESSAGE_BYTES, 1, MAX_RELIABLE_MESSAGE_BYTES, `${name}.maxMessageBytes`);
      const windowMessages = intInRange(spec.windowMessages, 32, 1, MAX_WINDOW_MESSAGES, `${name}.windowMessages`);
      const windowBytes = intInRange(spec.windowBytes, 4 * maxMessageBytes, maxMessageBytes, 64 * MAX_RELIABLE_MESSAGE_BYTES, `${name}.windowBytes`);
      const sendQueueBytes = intInRange(spec.sendQueueBytes, Math.max(1024 * 1024, windowBytes), maxMessageBytes, 256 * 1024 * 1024, `${name}.sendQueueBytes`);
      const sendQueueMessages = intInRange(spec.sendQueueMessages, 1024, 1, 65536, `${name}.sendQueueMessages`);
      out.push(Object.freeze({ index, kind: spec.kind, name, maxMessageBytes, windowMessages, windowBytes, sendQueueBytes, sendQueueMessages }));
    } else if (spec.kind === 'sequenced') {
      const maxMessageBytes = intInRange(spec.maxMessageBytes, MAX_SEQUENCED_PAYLOAD_BYTES, 1, MAX_SEQUENCED_PAYLOAD_BYTES, `${name}.maxMessageBytes`);
      if (spec.windowMessages !== undefined || spec.windowBytes !== undefined) throw new RangeError(`${name}: a sequenced channel has no window`);
      const sendQueueBytes = intInRange(spec.sendQueueBytes, 64 * 1024, maxMessageBytes, 16 * 1024 * 1024, `${name}.sendQueueBytes`);
      const sendQueueMessages = intInRange(spec.sendQueueMessages, 256, 1, 65536, `${name}.sendQueueMessages`);
      out.push(Object.freeze({ index, kind: spec.kind, name, maxMessageBytes, windowMessages: 0, windowBytes: 0, sendQueueBytes, sendQueueMessages }));
    } else {
      throw new RangeError(`${name}: unknown channel kind ${JSON.stringify((spec as { kind: unknown }).kind)}`);
    }
  });
  return Object.freeze(out);
}

/**
 * The 32-bit fingerprint of a layout: everything both ends must agree on (kinds, message caps,
 * windows), and nothing local (names, queue sizes). It travels in every handshake packet.
 */
export function channelLayoutHash(channels: readonly ResolvedChannel[]): number {
  const parts = channels.map((c) => (c.kind === 'reliable' ? `r:${c.maxMessageBytes}:${c.windowMessages}:${c.windowBytes}` : `s:${c.maxMessageBytes}`));
  return hash32(`ducky-transport/${WIRE_VERSION}|${parts.join('|')}`);
}

/**
 * The most message bytes one connection can hold at once with this layout: send queues, plus what
 * each reliable receiver agrees to buffer (its window, and one more message so the oldest missing
 * message can always complete). Stats never report more than this; the tests hold the transport to it.
 */
export function connectionMemoryBound(channels: readonly ResolvedChannel[]): number {
  let total = 0;
  for (const c of channels) {
    total += c.sendQueueBytes;
    if (c.kind === 'reliable') total += c.windowBytes + c.maxMessageBytes;
  }
  return total;
}

/** Timing and local limits. Every field has a default; see DEFAULT_TUNING. */
export interface TransportTuning {
  /** Send something at least this often while connected (4 Hz heartbeat, synthesis §3.10). */
  readonly keepAliveMs: number;
  /** Silence after which the link is reported 'unstable'. */
  readonly unstableAfterMs: number;
  /** Silence after which the connection is closed with reason 'timeout' (the 30 s reconnect window). */
  readonly timeoutMs: number;
  /** How long a connection attempt may take before it fails with 'connect-timeout'. */
  readonly connectTimeoutMs: number;
  /** How often an unanswered handshake message is sent again (the 250 ms knock of report 05 §4.3). */
  readonly handshakeResendMs: number;
  /** The longest an ack waits for a packet to ride on. */
  readonly ackDelayMs: number;
  /** An ack goes out at the latest after this many packets arrived unanswered. */
  readonly ackEveryPackets: number;
  /** Retransmit timeout before the first round-trip sample. */
  readonly initialRtoMs: number;
  /** Floor of the retransmit timeout. */
  readonly minRtoMs: number;
  /** Ceiling of the retransmit timeout, backoff included. */
  readonly maxRtoMs: number;
  /** Packets per second this end sends to one peer, sustained. */
  readonly sendRatePerSec: number;
  /** Packets this end may send to one peer in one burst. */
  readonly sendBurst: number;
  /** Packets per second accepted from one connected peer, sustained (report 05 §4.12: rate limits per peer). */
  readonly receiveRatePerSec: number;
  /** Packets accepted from one connected peer in one burst. */
  readonly receiveBurst: number;
  /** Packets per second accepted from all addresses without a connection, together. */
  readonly strangerRatePerSec: number;
  /** Burst allowance for the same. */
  readonly strangerBurst: number;
  /** Connections one endpoint holds, connecting ones included. */
  readonly maxConnections: number;
  /** Incoming connections that may be in their handshake at once. */
  readonly maxPending: number;
  /** How long a closed connection keeps answering stray packets with a disconnect. */
  readonly tombstoneMs: number;
  /** Interval of the firewall-opening knocks of `Endpoint.knock`. */
  readonly knockEveryMs: number;
  /** How long `Endpoint.knock` keeps knocking by default. */
  readonly knockForMs: number;
}

/** The defaults (synthesis §3.10 and report 05 §4.3, §4.10, §4.12). */
export const DEFAULT_TUNING: TransportTuning = Object.freeze({
  keepAliveMs: 250,
  unstableAfterMs: 500,
  timeoutMs: 30_000,
  connectTimeoutMs: 5_000,
  handshakeResendMs: 250,
  ackDelayMs: 8,
  ackEveryPackets: 8,
  initialRtoMs: 100,
  minRtoMs: 30,
  maxRtoMs: 1_000,
  sendRatePerSec: 200,
  sendBurst: 60,
  receiveRatePerSec: 480,
  receiveBurst: 160,
  strangerRatePerSec: 60,
  strangerBurst: 60,
  maxConnections: 8,
  maxPending: 16,
  tombstoneMs: 5_000,
  knockEveryMs: 250,
  knockForMs: 5_000,
});

/** DEFAULT_TUNING with `overrides` applied. Throws RangeError on a value that cannot work (a local mistake). */
export function resolveTuning(overrides: Partial<TransportTuning> = {}): TransportTuning {
  const t: TransportTuning = { ...DEFAULT_TUNING, ...overrides };
  const positive: (keyof TransportTuning)[] = [
    'keepAliveMs',
    'unstableAfterMs',
    'timeoutMs',
    'connectTimeoutMs',
    'handshakeResendMs',
    'initialRtoMs',
    'minRtoMs',
    'maxRtoMs',
    'sendRatePerSec',
    'sendBurst',
    'receiveRatePerSec',
    'receiveBurst',
    'strangerRatePerSec',
    'strangerBurst',
    'maxConnections',
    'maxPending',
    'ackEveryPackets',
    'knockEveryMs',
    'knockForMs',
  ];
  for (const key of positive) {
    const v = t[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new RangeError(`tuning.${key} must be a positive number, got ${String(v)}`);
  }
  if (!(t.ackDelayMs >= 0) || !Number.isFinite(t.ackDelayMs)) throw new RangeError(`tuning.ackDelayMs must be ≥ 0, got ${t.ackDelayMs}`);
  if (!(t.tombstoneMs >= 0) || !Number.isFinite(t.tombstoneMs)) throw new RangeError(`tuning.tombstoneMs must be ≥ 0, got ${t.tombstoneMs}`);
  if (t.minRtoMs > t.maxRtoMs) throw new RangeError('tuning.minRtoMs must not exceed maxRtoMs');
  // One ack names the newest packet and the 32 before it; waiting longer would leave packets unacked.
  if (t.ackEveryPackets > 32) throw new RangeError(`tuning.ackEveryPackets must not exceed 32, got ${t.ackEveryPackets}`);
  if (t.sendBurst < 1 || t.receiveBurst < 1 || t.strangerBurst < 1) throw new RangeError('tuning: a burst must allow at least one packet');
  if (!Number.isInteger(t.maxConnections) || !Number.isInteger(t.maxPending) || !Number.isInteger(t.ackEveryPackets)) {
    throw new RangeError('tuning: maxConnections, maxPending and ackEveryPackets are whole numbers');
  }
  return Object.freeze(t);
}
