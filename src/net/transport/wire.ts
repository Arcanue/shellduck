/**
 * Encoding and decoding of wire format version 1. The format itself is documented in the header of
 * `index.ts`; this file is its one implementation.
 *
 * Decoders take bytes from a peer. They never throw and never read outside the datagram: each one
 * reads its fields through a `ByteReader`, checks `failed` before trusting any of them, range-checks
 * every number, and requires the packet to end exactly where its fields end. A decoder that returns
 * undefined has changed nothing; the caller drops the datagram and counts it.
 */

import { ByteReader, ByteWriter, EMPTY_BYTES } from './bytes.js';
import {
  DATA_HEADER_BYTES,
  FRAGMENT_FRAME_HEADER_BYTES,
  FRAGMENT_PAYLOAD_BYTES,
  MAX_CHANNELS,
  MAX_DATAGRAM_BYTES,
  MAX_HANDSHAKE_PAYLOAD_BYTES,
  MAX_HANDSHAKE_STEPS,
  MAX_SEQUENCED_PAYLOAD_BYTES,
  PREFIX_BYTES,
  SMALL_FRAME_HEADER_BYTES,
  WIRE_VERSION,
} from './config.js';
import type { ResolvedChannel } from './config.js';

/** The four bytes every packet starts with: "DUCK". */
export const WIRE_MAGIC: readonly number[] = Object.freeze([0x44, 0x55, 0x43, 0x4b]);

/** Packet types (low four bits of byte 5). */
export const PacketType = Object.freeze({
  /** One message of the connection handshake; never sealed. */
  Handshake: 1,
  /** A refused handshake; never sealed. */
  Reject: 2,
  /** Acks and channel frames; sealed once the connection has a protector. */
  Data: 3,
  /** The sender closed the connection; sealed once the connection has a protector. */
  Disconnect: 4,
  /** A packet that only opens the sender's firewall for the answer (the "double knock"); ignored. */
  Knock: 5,
  /** Reserved for the envelope a relay will wrap packets in. Dropped today. */
  Relay: 7,
} as const);
/** One of the PacketType values. */
export type PacketTypeCode = (typeof PacketType)[keyof typeof PacketType];

/** Flag bit (byte 5): the body after the prefix is sealed by the connection's protector. */
export const FLAG_SEALED = 0x10;
/** Flag bits that must be zero in version 1. */
const RESERVED_FLAGS = 0xe0;

/** Why a handshake was refused (byte 10 of a reject packet). */
export const RejectReason = Object.freeze({
  /** The peer speaks another wire version; `detail` is the version this end speaks. */
  Version: 1,
  /** The application protocol ids differ. */
  Protocol: 2,
  /** The channel layouts differ. */
  Layout: 3,
  /** This endpoint holds as many connections as it allows. */
  Full: 4,
  /** The handshake driver (the security layer) refused; `detail` is its code. */
  Refused: 5,
} as const);
/** One of the RejectReason values. */
export type RejectReasonCode = (typeof RejectReason)[keyof typeof RejectReason];

/** Frame kinds (high four bits of a frame's first byte). */
export const FrameKind = Object.freeze({
  /** One message of an unreliable-sequenced channel. */
  Sequenced: 1,
  /** One whole message of a reliable channel (at most FRAGMENT_PAYLOAD_BYTES). */
  Message: 2,
  /** One fragment of a larger reliable message. */
  Fragment: 3,
} as const);

/** One unit of the ack-delay field: a tenth of a millisecond. */
export const ACK_DELAY_UNIT_MS = 0.1;
/** The largest ack delay the field can say (it saturates there). */
export const MAX_ACK_DELAY_TICKS = 0xffff;

/** Why a datagram was dropped before it reached a connection. */
export type PrefixDrop = 'too-short' | 'too-long' | 'bad-magic' | 'bad-flags';

/** The cleartext prefix of every packet. */
export interface Prefix {
  /** Wire version the sender speaks. The prefix layout is the same in every version. */
  readonly version: number;
  /** Packet type (a PacketType value, or a number this version does not know). */
  readonly type: number;
  /** True when the body is sealed. */
  readonly sealed: boolean;
  /** The id the receiver gave this connection; 0 when the sender does not know it yet. */
  readonly connectionId: number;
}

/** Reads the prefix. Returns the reason as a string when the datagram is not one of ours. */
export function decodePrefix(datagram: Uint8Array): Prefix | PrefixDrop {
  if (datagram.length < PREFIX_BYTES) return 'too-short';
  if (datagram.length > MAX_DATAGRAM_BYTES) return 'too-long';
  for (let i = 0; i < 4; i++) if (datagram[i] !== WIRE_MAGIC[i]) return 'bad-magic';
  const r = new ByteReader(datagram, 4, PREFIX_BYTES - 4);
  const version = r.u8();
  const typeAndFlags = r.u8();
  const connectionId = r.u32();
  if (r.failed) return 'too-short';
  if ((typeAndFlags & RESERVED_FLAGS) !== 0) return 'bad-flags';
  return { version, type: typeAndFlags & 0x0f, sealed: (typeAndFlags & FLAG_SEALED) !== 0, connectionId };
}

function writePrefix(w: ByteWriter, type: number, sealed: boolean, connectionId: number): void {
  for (const b of WIRE_MAGIC) w.u8(b);
  w.u8(WIRE_VERSION);
  w.u8((type & 0x0f) | (sealed ? FLAG_SEALED : 0));
  w.u32(connectionId);
}

/** A packet made of the prefix and `body` (already sealed when `sealed` is true). */
export function encodePacket(type: PacketTypeCode, sealed: boolean, connectionId: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(PREFIX_BYTES + body.length);
  const w = new ByteWriter(out);
  writePrefix(w, type, sealed, connectionId);
  w.put(body);
  return out;
}

/** Just the prefix of a packet: what a protector authenticates along with the body. */
export function encodePrefix(type: PacketTypeCode, sealed: boolean, connectionId: number): Uint8Array {
  const out = new Uint8Array(PREFIX_BYTES);
  writePrefix(new ByteWriter(out), type, sealed, connectionId);
  return out;
}

/** A knock: the prefix alone, to connection 0. */
export function encodeKnock(): Uint8Array {
  return encodePacket(PacketType.Knock, false, 0, EMPTY_BYTES);
}

/** One handshake message. */
export interface HandshakePacket {
  /** Position in the handshake: 0 is the initiator's first message; even steps come from the initiator. */
  readonly step: number;
  /** The id the sender gave the connection (never 0). The peer addresses its packets to it. */
  readonly sourceId: number;
  /** The application's protocol id; both ends must use the same. */
  readonly protocolId: number;
  /** `channelLayoutHash` of the sender's layout. */
  readonly layoutHash: number;
  /** The security layer's handshake message, opaque to the transport. */
  readonly payload: Uint8Array;
}

/** Bytes of a handshake packet before its payload. */
export const HANDSHAKE_HEADER_BYTES = PREFIX_BYTES + 15;

/** Decodes a handshake packet (the whole datagram, prefix included). */
export function decodeHandshake(datagram: Uint8Array): HandshakePacket | undefined {
  const r = new ByteReader(datagram, PREFIX_BYTES);
  const step = r.u8();
  const sourceId = r.u32();
  const protocolId = r.u32();
  const layoutHash = r.u32();
  const length = r.u16();
  if (r.failed || length > MAX_HANDSHAKE_PAYLOAD_BYTES || r.remaining !== length) return undefined;
  if (step >= MAX_HANDSHAKE_STEPS || sourceId === 0) return undefined;
  const payload = r.take(length);
  if (r.failed) return undefined;
  return { step, sourceId, protocolId, layoutHash, payload };
}

/** Encodes a handshake packet for the connection the peer calls `connectionId` (0 when unknown). */
export function encodeHandshake(connectionId: number, packet: HandshakePacket): Uint8Array {
  if (packet.payload.length > MAX_HANDSHAKE_PAYLOAD_BYTES) throw new RangeError(`handshake payload of ${packet.payload.length} bytes exceeds ${MAX_HANDSHAKE_PAYLOAD_BYTES}`);
  if (!Number.isInteger(packet.step) || packet.step < 0 || packet.step >= MAX_HANDSHAKE_STEPS) throw new RangeError(`handshake step ${packet.step} is out of range`);
  const out = new Uint8Array(HANDSHAKE_HEADER_BYTES + packet.payload.length);
  const w = new ByteWriter(out);
  writePrefix(w, PacketType.Handshake, false, connectionId);
  w.u8(packet.step).u32(packet.sourceId).u32(packet.protocolId).u32(packet.layoutHash).u16(packet.payload.length).put(packet.payload);
  return out;
}

/** A refusal. */
export interface RejectPacket {
  /** A RejectReason value (unknown numbers are passed on as they are). */
  readonly reason: number;
  /** The driver's code for `Refused`, the speaker's version for `Version`, else 0. */
  readonly detail: number;
}

/** Decodes a reject packet (the whole datagram). Its layout is the same in every wire version. */
export function decodeReject(datagram: Uint8Array): RejectPacket | undefined {
  const r = new ByteReader(datagram, PREFIX_BYTES);
  const reason = r.u8();
  const detail = r.u8();
  if (r.failed || r.remaining !== 0 || reason === 0) return undefined;
  return { reason, detail };
}

/** Encodes a reject packet. */
export function encodeReject(connectionId: number, reason: number, detail: number): Uint8Array {
  const body = new Uint8Array(2);
  body[0] = reason & 0xff;
  body[1] = detail & 0xff;
  return encodePacket(PacketType.Reject, false, connectionId, body);
}

/** Decodes the (opened) body of a disconnect packet: one byte, the closer's code. */
export function decodeDisconnect(body: Uint8Array): number | undefined {
  return body.length === 1 ? body[0]! : undefined;
}

/** The body of a disconnect packet. */
export function encodeDisconnectBody(code: number): Uint8Array {
  const body = new Uint8Array(1);
  body[0] = code & 0xff;
  return body;
}

/** One frame of a data packet. Whole messages decode as a one-fragment message. */
export interface Frame {
  /** A FrameKind value. */
  readonly kind: number;
  readonly channel: number;
  /** Sequenced: the message's sequence number. Reliable: the message id. */
  readonly id: number;
  /** Reliable: length of the whole message. Sequenced: length of this message. */
  readonly total: number;
  /** Reliable: which fragment this is (0 for a whole message). Sequenced: 0. */
  readonly index: number;
  /** The payload: a view into the packet body. */
  readonly data: Uint8Array;
}

/** The body of a data packet. */
export interface DataPacket {
  /** This packet's sequence number (1 and up; never reused on a connection). */
  readonly seq: number;
  /** The highest sequence number the sender has received; 0 when none. */
  readonly ack: number;
  /** Bit i set: packet `ack − 1 − i` was received too. */
  readonly ackBits: number;
  /** How long the sender held packet `ack` before sending this one, in ACK_DELAY_UNIT_MS. */
  readonly ackDelay: number;
  readonly frames: readonly Frame[];
}

/** Number of fragments a reliable message of `total` bytes travels in (an empty message takes one frame). */
export function fragmentCount(total: number): number {
  return total <= FRAGMENT_PAYLOAD_BYTES ? 1 : Math.ceil(total / FRAGMENT_PAYLOAD_BYTES);
}

/** Bytes fragment `index` of a `total`-byte message carries. */
export function fragmentLength(total: number, index: number): number {
  const count = fragmentCount(total);
  return index < count - 1 ? FRAGMENT_PAYLOAD_BYTES : total - (count - 1) * FRAGMENT_PAYLOAD_BYTES;
}

/**
 * Decodes the (opened) body of a data packet against the connection's channel layout. Every frame is
 * checked against its channel: the kind must match, lengths must be within the channel's caps, a
 * fragment must have exactly the length its index implies. One bad frame voids the whole packet.
 */
export function decodeData(body: Uint8Array, channels: readonly ResolvedChannel[]): DataPacket | undefined {
  const r = new ByteReader(body);
  const seq = r.u32();
  const ack = r.u32();
  const ackBits = r.u32();
  const ackDelay = r.u16();
  if (r.failed || seq === 0) return undefined;
  if (ack === 0 && ackBits !== 0) return undefined;
  const frames: Frame[] = [];
  while (r.remaining > 0) {
    const head = r.u8();
    const kind = head >> 4;
    const channelIndex = head & 0x07;
    if ((head & 0x08) !== 0 || channelIndex >= channels.length || channelIndex >= MAX_CHANNELS) return undefined;
    const channel = channels[channelIndex]!;
    if (kind === FrameKind.Sequenced) {
      const id = r.u32();
      const length = r.u16();
      if (r.failed || channel.kind !== 'sequenced' || length > channel.maxMessageBytes || length > MAX_SEQUENCED_PAYLOAD_BYTES) return undefined;
      const data = r.take(length);
      if (r.failed) return undefined;
      frames.push({ kind, channel: channelIndex, id, total: length, index: 0, data });
    } else if (kind === FrameKind.Message) {
      const id = r.u32();
      const length = r.u16();
      if (r.failed || channel.kind !== 'reliable' || length > channel.maxMessageBytes || length > FRAGMENT_PAYLOAD_BYTES) return undefined;
      const data = r.take(length);
      if (r.failed) return undefined;
      frames.push({ kind, channel: channelIndex, id, total: length, index: 0, data });
    } else if (kind === FrameKind.Fragment) {
      const id = r.u32();
      const total = r.u32();
      const index = r.u16();
      const length = r.u16();
      if (r.failed || channel.kind !== 'reliable') return undefined;
      // A fragmented message is larger than one fragment; smaller ones travel as a Message frame.
      if (total <= FRAGMENT_PAYLOAD_BYTES || total > channel.maxMessageBytes) return undefined;
      if (index >= fragmentCount(total) || length !== fragmentLength(total, index)) return undefined;
      const data = r.take(length);
      if (r.failed) return undefined;
      frames.push({ kind, channel: channelIndex, id, total, index, data });
    } else {
      return undefined;
    }
  }
  if (r.failed) return undefined;
  return { seq, ack, ackBits, ackDelay, frames };
}

/** Bytes a sequenced frame of `length` payload bytes takes in a packet. */
export function sequencedFrameBytes(length: number): number {
  return SMALL_FRAME_HEADER_BYTES + length;
}

/** Bytes the frame for fragment `index` of a `total`-byte reliable message takes in a packet. */
export function reliableFrameBytes(total: number, index: number): number {
  return total <= FRAGMENT_PAYLOAD_BYTES ? SMALL_FRAME_HEADER_BYTES + total : FRAGMENT_FRAME_HEADER_BYTES + fragmentLength(total, index);
}

/** Builds the body of one data packet in a buffer it reuses. */
export class DataBodyWriter {
  private readonly buffer: Uint8Array;
  private readonly w: ByteWriter;
  private frameCount = 0;

  /** `capacity`: the most body bytes one packet may have (the datagram cap less prefix and protector overhead). */
  constructor(capacity: number) {
    if (capacity < DATA_HEADER_BYTES + SMALL_FRAME_HEADER_BYTES) throw new RangeError(`a data body needs at least ${DATA_HEADER_BYTES + SMALL_FRAME_HEADER_BYTES} bytes`);
    this.buffer = new Uint8Array(capacity);
    this.w = new ByteWriter(this.buffer);
  }

  /** Starts a packet with its header. */
  begin(seq: number, ack: number, ackBits: number, ackDelay: number): void {
    this.w.reset();
    this.frameCount = 0;
    this.w.u32(seq).u32(ack).u32(ackBits).u16(Math.min(MAX_ACK_DELAY_TICKS, Math.max(0, Math.round(ackDelay))));
  }

  /** Bytes still free in this packet. */
  get space(): number {
    return this.w.remaining;
  }

  /** Frames written since `begin`. */
  get frames(): number {
    return this.frameCount;
  }

  /** Appends a sequenced frame. The caller checked that `sequencedFrameBytes` fits. */
  sequenced(channel: number, seq: number, data: Uint8Array): void {
    this.w.u8((FrameKind.Sequenced << 4) | channel).u32(seq).u16(data.length).put(data);
    this.frameCount++;
  }

  /** Appends the frame for fragment `index` of `message`. The caller checked that `reliableFrameBytes` fits. */
  reliable(channel: number, id: number, message: Uint8Array, index: number): void {
    const total = message.length;
    if (total <= FRAGMENT_PAYLOAD_BYTES) {
      this.w.u8((FrameKind.Message << 4) | channel).u32(id).u16(total).put(message);
    } else {
      const start = index * FRAGMENT_PAYLOAD_BYTES;
      const length = fragmentLength(total, index);
      this.w.u8((FrameKind.Fragment << 4) | channel).u32(id).u32(total).u16(index).u16(length).put(message.subarray(start, start + length));
    }
    this.frameCount++;
  }

  /** The body written so far: a view that the next `begin` overwrites. */
  body(): Uint8Array {
    return this.w.written();
  }
}

/** The smallest valid data body: a header with no frames (an ack or a keep-alive). */
export const MIN_DATA_BODY_BYTES = DATA_HEADER_BYTES;
/** The largest fragment frame, header included. */
export const MAX_FRAGMENT_FRAME_BYTES = FRAGMENT_FRAME_HEADER_BYTES + FRAGMENT_PAYLOAD_BYTES;
