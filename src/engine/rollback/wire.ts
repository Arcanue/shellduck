/**
 * The rollback packet: one fixed layout, little-endian, parsed strictly (report 05 §4.12: explicit
 * lengths, a range check on every number from a peer, nothing trusted).
 *
 * ```text
 *  0  u8   magic 0xDC
 *  1  u8   version (WIRE_VERSION)
 *  2  u8   flags: bit 0 = BYE (the sender leaves the match); other bits 0
 *  3  u8   from: the sender's seat
 *  4  u8   to: the recipient's seat
 *  5  u8   players: seats in the match (2..4)
 *  6  u32  match id
 * 10  u32  frame: frames the sender has simulated
 * 14  i8   advantage: how far the sender thinks it runs ahead of the recipient, in quarter frames
 * 15  u32  sendTime: the sender's clock in ms (wraps)
 * 19  u32  echoTime: the recipient's sendTime the sender saw last (0xFFFFFFFF: none yet)
 * 23  u16  echoHold: ms the sender held that packet before sending this one (saturates)
 * 25  i32  checksumFrame: a confirmed frame count (-1: none) …
 * 29  u32  checksum: … and the state hash after that many frames
 * 33  players × { u8 flags (bit 0 = gone), i32 last }: per seat, the last frame of its input the
 *          sender holds without a gap (-1: none). The recipient's own entry is its acknowledgement.
 *  …  u8   sections (0..players)
 *  …  sections × { u8 player, i32 start, u8 count (1..64), count inputs in the game's codec }
 * ```
 *
 * A section carries one player's inputs for `count` consecutive frames from `start`: the sender's
 * own (everything the recipient has not acknowledged yet, so a lost datagram needs no retransmit),
 * or those of a player the sender has marked gone (so the remaining peers end with the same inputs).
 */

import type { InputCodec } from '../contracts/index.js';
import { ROLLBACK_LIMITS } from './types.js';

export const WIRE_MAGIC = 0xdc;
export const WIRE_VERSION = 1;
export const FLAG_BYE = 1;
export const STATUS_GONE = 1;
/** `echoTime` when the sender has not heard from the recipient yet. */
export const NO_ECHO = 0xffffffff;

const FIXED_BYTES = 33;
const STATUS_BYTES = 5;
const SECTION_HEAD_BYTES = 6;
/** Room past the datagram limit for the one input that turns out not to fit. */
const ENCODE_SLACK = 512;

/** What a sender knows about one seat. */
export interface WireStatus {
  readonly gone: boolean;
  readonly last: number;
}

/** A decoded input section. */
export interface WireSection<I> {
  readonly player: number;
  readonly start: number;
  readonly inputs: readonly I[];
}

/** A decoded packet. */
export interface WirePacket<I> {
  readonly bye: boolean;
  readonly from: number;
  readonly to: number;
  readonly frame: number;
  /** Quarter frames, -128..127. */
  readonly advantage: number;
  readonly sendTime: number;
  readonly echoTime: number;
  readonly echoHold: number;
  readonly checksumFrame: number;
  readonly checksum: number;
  readonly status: readonly WireStatus[];
  readonly sections: readonly WireSection<I>[];
}

/** A section to encode: `count` inputs of `player` from frame `start`, fetched one by one. */
export interface OutSection<I> {
  readonly player: number;
  readonly start: number;
  readonly count: number;
  input(frame: number): I;
}

/** A packet to encode. */
export interface OutPacket<I> extends Omit<WirePacket<I>, 'sections'> {
  readonly matchId: number;
  readonly sections: readonly OutSection<I>[];
}

/** Encodes packets into one scratch buffer and hands out exact-size copies. */
export interface WireEncoder<I> {
  /**
   * Encodes `packet` into a new datagram of at most `maxBytes`. Sections are cut short (oldest
   * inputs first, so the recipient's gap-free prefix still grows) when they do not fit.
   */
  encode(packet: OutPacket<I>): Uint8Array;
}

/** An encoder for `codec` that never produces more than `maxBytes` per datagram. */
export function createWireEncoder<I>(codec: InputCodec<I>, maxBytes: number): WireEncoder<I> {
  if (maxBytes < FIXED_BYTES + ROLLBACK_LIMITS.maxPlayers * STATUS_BYTES + 1) throw new RangeError(`maxDatagramBytes ${maxBytes} cannot hold a packet header`);
  const scratch = new Uint8Array(maxBytes + ENCODE_SLACK);
  const view = new DataView(scratch.buffer);
  return {
    encode(packet) {
      const players = packet.status.length;
      view.setUint8(0, WIRE_MAGIC);
      view.setUint8(1, WIRE_VERSION);
      view.setUint8(2, packet.bye ? FLAG_BYE : 0);
      view.setUint8(3, packet.from);
      view.setUint8(4, packet.to);
      view.setUint8(5, players);
      view.setUint32(6, packet.matchId >>> 0, true);
      view.setUint32(10, packet.frame >>> 0, true);
      view.setInt8(14, Math.max(-128, Math.min(127, Math.round(packet.advantage))));
      view.setUint32(15, packet.sendTime >>> 0, true);
      view.setUint32(19, packet.echoTime >>> 0, true);
      view.setUint16(23, Math.max(0, Math.min(0xffff, Math.round(packet.echoHold))), true);
      view.setInt32(25, packet.checksumFrame, true);
      view.setUint32(29, packet.checksum >>> 0, true);
      let at = FIXED_BYTES;
      for (const status of packet.status) {
        view.setUint8(at, status.gone ? STATUS_GONE : 0);
        view.setInt32(at + 1, status.last, true);
        at += STATUS_BYTES;
      }
      const countAt = at++;
      let sections = 0;
      for (const section of packet.sections) {
        if (section.count <= 0 || at + SECTION_HEAD_BYTES >= maxBytes) continue;
        const head = at;
        at += SECTION_HEAD_BYTES;
        let written = 0;
        const want = Math.min(section.count, ROLLBACK_LIMITS.maxInputsPerSection);
        while (written < want) {
          const size = codec.encode(section.input(section.start + written), view, at);
          if (at + size > maxBytes) break;
          at += size;
          written++;
        }
        if (written === 0) {
          at = head;
          continue;
        }
        view.setUint8(head, section.player);
        view.setInt32(head + 1, section.start, true);
        view.setUint8(head + 5, written);
        sections++;
      }
      view.setUint8(countAt, sections);
      return scratch.slice(0, at);
    },
  };
}

/** What the recipient expects of a packet from one peer. */
export interface WireExpect {
  readonly players: number;
  readonly from: number;
  readonly to: number;
  readonly matchId: number;
}

/**
 * Decodes a datagram. Returns the packet, or a short reason when the datagram is malformed (the
 * caller drops and counts it). Nothing is taken on trust: every length, index and frame number is
 * range-checked, an input the codec rejects fails the whole packet, and no byte may be left over.
 */
export function decodePacket<I>(bytes: Uint8Array, codec: InputCodec<I>, expect: WireExpect): WirePacket<I> | string {
  const length = bytes.length;
  if (length < FIXED_BYTES + expect.players * STATUS_BYTES + 1) return 'too short';
  const view = new DataView(bytes.buffer, bytes.byteOffset, length);
  if (view.getUint8(0) !== WIRE_MAGIC) return 'bad magic';
  if (view.getUint8(1) !== WIRE_VERSION) return 'unknown version';
  const flags = view.getUint8(2);
  if ((flags & ~FLAG_BYE) !== 0) return 'unknown flags';
  const from = view.getUint8(3);
  const to = view.getUint8(4);
  const players = view.getUint8(5);
  if (players !== expect.players) return 'wrong player count';
  if (from !== expect.from) return 'wrong sender';
  if (to !== expect.to) return 'wrong recipient';
  if (view.getUint32(6, true) !== expect.matchId >>> 0) return 'other match';
  const frame = view.getUint32(10, true);
  if (frame > ROLLBACK_LIMITS.maxFrame) return 'frame out of range';
  const checksumFrame = view.getInt32(25, true);
  if (checksumFrame < -1 || checksumFrame > ROLLBACK_LIMITS.maxFrame) return 'checksum frame out of range';

  let at = FIXED_BYTES;
  const status: WireStatus[] = [];
  for (let p = 0; p < players; p++) {
    const statusFlags = view.getUint8(at);
    if ((statusFlags & ~STATUS_GONE) !== 0) return 'unknown status flags';
    const last = view.getInt32(at + 1, true);
    if (last < -1 || last > ROLLBACK_LIMITS.maxFrame) return 'status frame out of range';
    status.push({ gone: (statusFlags & STATUS_GONE) !== 0, last });
    at += STATUS_BYTES;
  }

  const sectionCount = view.getUint8(at++);
  if (sectionCount > players) return 'too many sections';
  const sections: WireSection<I>[] = [];
  let seen = 0;
  for (let s = 0; s < sectionCount; s++) {
    if (at + SECTION_HEAD_BYTES > length) return 'section cut off';
    const player = view.getUint8(at);
    const start = view.getInt32(at + 1, true);
    const count = view.getUint8(at + 5);
    at += SECTION_HEAD_BYTES;
    if (player >= players) return 'section player out of range';
    if ((seen & (1 << player)) !== 0) return 'duplicate section';
    seen |= 1 << player;
    // Inputs come from their own player, or are relayed for a player the sender has marked gone.
    if (player !== from && !status[player]!.gone) return 'relayed inputs of a live player';
    if (player === to) return 'inputs of the recipient';
    if (count < 1 || count > ROLLBACK_LIMITS.maxInputsPerSection) return 'section count out of range';
    if (start < 0 || start + count - 1 > ROLLBACK_LIMITS.maxFrame) return 'section frame out of range';
    if (codec.size > 0 && at + count * codec.size > length) return 'inputs cut off';
    const inputs: I[] = [];
    for (let i = 0; i < count; i++) {
      if (at >= length) return 'inputs cut off';
      let decoded: { readonly input: I; readonly size: number };
      try {
        decoded = codec.decode(view, at);
      } catch {
        return 'bad input';
      }
      if (!(Number.isInteger(decoded.size) && decoded.size > 0) || at + decoded.size > length) return 'bad input size';
      if (codec.size > 0 && decoded.size !== codec.size) return 'bad input size';
      inputs.push(decoded.input);
      at += decoded.size;
    }
    sections.push({ player, start, inputs });
  }
  if (at !== length) return 'trailing bytes';

  return {
    bye: (flags & FLAG_BYE) !== 0,
    from,
    to,
    frame,
    advantage: view.getInt8(14),
    sendTime: view.getUint32(15, true),
    echoTime: view.getUint32(19, true),
    echoHold: view.getUint16(23, true),
    checksumFrame,
    checksum: view.getUint32(29, true),
    status,
    sections,
  };
}
