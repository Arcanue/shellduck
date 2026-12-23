/**
 * The wire codec: every packet type round-trips, and every decoder survives every truncation and
 * every out-of-range field without throwing. "Every parser path has a length check" is tested here
 * by cutting each valid packet at each length and by changing each byte.
 */

import { describe, expect, it } from 'vitest';
import { ByteReader, ByteWriter, EMPTY_BYTES, bytesEqual } from './bytes.js';
import {
  DATA_HEADER_BYTES,
  FRAGMENT_PAYLOAD_BYTES,
  MAX_DATAGRAM_BYTES,
  MAX_HANDSHAKE_PAYLOAD_BYTES,
  MAX_HANDSHAKE_STEPS,
  MAX_PACKET_BYTES,
  MAX_PROTECTOR_OVERHEAD_BYTES,
  MAX_SEQUENCED_PAYLOAD_BYTES,
  PREFIX_BYTES,
  WIRE_VERSION,
  resolveChannels,
} from './config.js';
import { patternBytes } from './testkit.js';
import {
  DataBodyWriter,
  FLAG_SEALED,
  FrameKind,
  HANDSHAKE_HEADER_BYTES,
  MAX_FRAGMENT_FRAME_BYTES,
  PacketType,
  decodeData,
  decodeDisconnect,
  decodeHandshake,
  decodePrefix,
  decodeReject,
  encodeDisconnectBody,
  encodeHandshake,
  encodeKnock,
  encodePacket,
  encodePrefix,
  encodeReject,
  fragmentCount,
  fragmentLength,
  reliableFrameBytes,
  sequencedFrameBytes,
} from './wire.js';

const LAYOUT = resolveChannels([{ kind: 'reliable' }, { kind: 'sequenced' }, { kind: 'reliable', maxMessageBytes: 500 }, { kind: 'sequenced', maxMessageBytes: 64 }]);

describe('ByteReader and ByteWriter', () => {
  it('read little-endian values and stop at the end without throwing', () => {
    const r = new ByteReader(Uint8Array.from([0x01, 0x34, 0x12, 0x78, 0x56, 0x34, 0x12, 0xaa, 0xbb]));
    expect(r.u8()).toBe(0x01);
    expect(r.u16()).toBe(0x1234);
    expect(r.u32()).toBe(0x12345678);
    expect(r.remaining).toBe(2);
    expect([...r.take(2)]).toEqual([0xaa, 0xbb]);
    expect(r.failed).toBe(false);
    expect(r.u8()).toBe(0);
    expect(r.failed).toBe(true);
    // Once failed, everything fails and nothing moves.
    expect(r.u32()).toBe(0);
    expect(r.take(1)).toHaveLength(0);
    expect(r.remaining).toBe(0);
  });

  it('refuse a read that only partly fits, and nonsense lengths', () => {
    const three = Uint8Array.from([1, 2, 3]);
    for (const read of [(r: ByteReader) => r.u32(), (r: ByteReader) => r.take(4), (r: ByteReader) => r.take(-1), (r: ByteReader) => r.take(1.5), (r: ByteReader) => r.take(NaN)]) {
      const r = new ByteReader(three);
      read(r);
      expect(r.failed).toBe(true);
    }
    expect(new ByteReader(three, 4).failed).toBe(true);
    expect(new ByteReader(three, 1, 3).failed).toBe(true);
    expect(new ByteReader(three, -1).failed).toBe(true);
    const sub = new ByteReader(three, 1, 2);
    expect(sub.u16()).toBe(0x0302);
    expect(sub.failed).toBe(false);
  });

  it('respect the offset of a view into a larger buffer', () => {
    const big = Uint8Array.from([9, 9, 0x11, 0x22, 0x33, 0x44, 9]);
    const view = big.subarray(2, 6);
    expect(new ByteReader(view).u32()).toBe(0x44332211);
    const out = new Uint8Array(8);
    const w = new ByteWriter(out.subarray(2, 6));
    w.u32(0xdeadbeef);
    expect([...out]).toEqual([0, 0, 0xef, 0xbe, 0xad, 0xde, 0, 0]);
  });

  it('write little-endian values and throw on overflow, which is always a local bug', () => {
    const w = new ByteWriter(new Uint8Array(7));
    w.u8(0x1ff).u16(0x1abcd).u32(-1);
    expect([...w.written()]).toEqual([0xff, 0xcd, 0xab, 0xff, 0xff, 0xff, 0xff]);
    expect(w.remaining).toBe(0);
    expect(() => w.u8(1)).toThrow(RangeError);
    w.reset();
    expect(w.length).toBe(0);
    expect(() => w.put(new Uint8Array(8))).toThrow(RangeError);
    expect(bytesEqual(w.put(Uint8Array.of(5, 6)).toBytes(), Uint8Array.of(5, 6))).toBe(true);
  });
});

describe('prefix', () => {
  it('round-trips type, the sealed flag and the connection id', () => {
    for (const sealed of [false, true]) {
      const packet = encodePacket(PacketType.Data, sealed, 0xfedcba98, Uint8Array.of(1, 2, 3));
      expect([...packet.subarray(0, 6)]).toEqual([0x44, 0x55, 0x43, 0x4b, WIRE_VERSION, PacketType.Data | (sealed ? FLAG_SEALED : 0)]);
      expect(decodePrefix(packet)).toEqual({ version: 1, type: PacketType.Data, sealed, connectionId: 0xfedcba98 });
      expect(bytesEqual(encodePrefix(PacketType.Data, sealed, 0xfedcba98), packet.subarray(0, PREFIX_BYTES))).toBe(true);
    }
  });

  it('names why a datagram is not ours', () => {
    const good = encodeKnock();
    expect(good).toHaveLength(PREFIX_BYTES);
    for (let n = 0; n < PREFIX_BYTES; n++) expect(decodePrefix(good.subarray(0, n))).toBe('too-short');
    expect(decodePrefix(new Uint8Array(MAX_DATAGRAM_BYTES + 1))).toBe('too-long');
    for (let i = 0; i < 4; i++) {
      const bad = good.slice();
      bad[i]! ^= 0x20;
      expect(decodePrefix(bad)).toBe('bad-magic');
    }
    for (const bit of [0x20, 0x40, 0x80]) {
      const bad = good.slice();
      bad[5]! |= bit;
      expect(decodePrefix(bad)).toBe('bad-flags');
    }
    // Another version still has a readable prefix: the endpoint decides what to do with it.
    const v2 = good.slice();
    v2[4] = 2;
    expect(decodePrefix(v2)).toMatchObject({ version: 2, type: PacketType.Knock });
    const exact = new Uint8Array(MAX_DATAGRAM_BYTES);
    exact.set(good);
    expect(typeof decodePrefix(exact)).toBe('object');
  });
});

describe('handshake and reject packets', () => {
  it('round-trip', () => {
    for (const size of [0, 1, 100, MAX_HANDSHAKE_PAYLOAD_BYTES]) {
      const packet = { step: 3, sourceId: 0x01020304, protocolId: 0xaabbccdd, layoutHash: 0x11223344, payload: patternBytes(size, size) };
      const bytes = encodeHandshake(0x99887766, packet);
      expect(bytes).toHaveLength(HANDSHAKE_HEADER_BYTES + size);
      expect(bytes.length).toBeLessThanOrEqual(MAX_PACKET_BYTES);
      expect(decodePrefix(bytes)).toEqual({ version: 1, type: PacketType.Handshake, sealed: false, connectionId: 0x99887766 });
      const back = decodeHandshake(bytes)!;
      expect({ ...back, payload: undefined }).toEqual({ ...packet, payload: undefined });
      expect(bytesEqual(back.payload, packet.payload)).toBe(true);
    }
    expect(decodeReject(encodeReject(7, 5, 200))).toEqual({ reason: 5, detail: 200 });
  });

  it('refuse to encode what the format cannot carry', () => {
    const base = { sourceId: 1, protocolId: 0, layoutHash: 0, payload: EMPTY_BYTES };
    expect(() => encodeHandshake(0, { ...base, step: 0, payload: new Uint8Array(MAX_HANDSHAKE_PAYLOAD_BYTES + 1) })).toThrow(RangeError);
    expect(() => encodeHandshake(0, { ...base, step: MAX_HANDSHAKE_STEPS })).toThrow(RangeError);
    expect(() => encodeHandshake(0, { ...base, step: -1 })).toThrow(RangeError);
  });

  it('reject every truncation, every trailing byte and every impossible field', () => {
    const bytes = encodeHandshake(5, { step: 2, sourceId: 9, protocolId: 1, layoutHash: 2, payload: patternBytes(1, 40) });
    for (let n = 0; n < bytes.length; n++) expect(decodeHandshake(bytes.subarray(0, n)), `cut at ${n}`).toBeUndefined();
    const longer = new Uint8Array(bytes.length + 1);
    longer.set(bytes);
    expect(decodeHandshake(longer)).toBeUndefined();
    const set = (offset: number, value: number, size: 1 | 2 | 4): Uint8Array => {
      const copy = bytes.slice();
      const view = new DataView(copy.buffer);
      if (size === 1) view.setUint8(offset, value);
      else if (size === 2) view.setUint16(offset, value, true);
      else view.setUint32(offset, value, true);
      return copy;
    };
    expect(decodeHandshake(set(10, MAX_HANDSHAKE_STEPS, 1))).toBeUndefined();
    expect(decodeHandshake(set(11, 0, 4))).toBeUndefined();
    expect(decodeHandshake(set(23, 39, 2))).toBeUndefined();
    expect(decodeHandshake(set(23, 41, 2))).toBeUndefined();
    expect(decodeHandshake(set(23, 0xffff, 2))).toBeUndefined();
    expect(decodeHandshake(set(10, MAX_HANDSHAKE_STEPS - 1, 1))).toBeDefined();

    const reject = encodeReject(1, 4, 0);
    for (let n = 0; n < reject.length; n++) expect(decodeReject(reject.subarray(0, n))).toBeUndefined();
    expect(decodeReject(Uint8Array.of(...reject, 0))).toBeUndefined();
    expect(decodeReject(encodeReject(1, 0, 0))).toBeUndefined();
    expect(decodeDisconnect(encodeDisconnectBody(300))).toBe(44);
    expect(decodeDisconnect(EMPTY_BYTES)).toBeUndefined();
    expect(decodeDisconnect(Uint8Array.of(1, 2))).toBeUndefined();
  });
});

describe('fragment arithmetic', () => {
  it('counts and sizes fragments at the boundaries', () => {
    const F = FRAGMENT_PAYLOAD_BYTES;
    expect(fragmentCount(0)).toBe(1);
    expect(fragmentCount(1)).toBe(1);
    expect(fragmentCount(F)).toBe(1);
    expect(fragmentCount(F + 1)).toBe(2);
    expect(fragmentCount(2 * F)).toBe(2);
    expect(fragmentCount(2 * F + 1)).toBe(3);
    expect(fragmentLength(F + 1, 0)).toBe(F);
    expect(fragmentLength(F + 1, 1)).toBe(1);
    expect(fragmentLength(2 * F, 1)).toBe(F);
    expect(fragmentLength(0, 0)).toBe(0);
    for (const total of [1, F - 1, F, F + 1, 3 * F - 1, 3 * F, 3 * F + 1, 65 * F]) {
      let sum = 0;
      for (let i = 0; i < fragmentCount(total); i++) sum += fragmentLength(total, i);
      expect(sum).toBe(total);
    }
  });

  it('leaves room for the largest frame under the largest protector overhead', () => {
    const capacity = MAX_PACKET_BYTES - PREFIX_BYTES - MAX_PROTECTOR_OVERHEAD_BYTES - DATA_HEADER_BYTES;
    expect(MAX_FRAGMENT_FRAME_BYTES).toBeLessThanOrEqual(capacity);
    expect(sequencedFrameBytes(MAX_SEQUENCED_PAYLOAD_BYTES)).toBeLessThanOrEqual(capacity);
    expect(reliableFrameBytes(FRAGMENT_PAYLOAD_BYTES, 0)).toBeLessThanOrEqual(capacity);
    expect(reliableFrameBytes(FRAGMENT_PAYLOAD_BYTES + 1, 0)).toBe(MAX_FRAGMENT_FRAME_BYTES);
    expect(reliableFrameBytes(FRAGMENT_PAYLOAD_BYTES + 1, 1)).toBe(13 + 1);
    expect(reliableFrameBytes(10, 0)).toBe(7 + 10);
  });
});

/** A data body with one frame of each kind, built by the real writer. */
function sampleBody(): { body: Uint8Array; big: Uint8Array } {
  const w = new DataBodyWriter(MAX_PACKET_BYTES - PREFIX_BYTES);
  const big = patternBytes(3, FRAGMENT_PAYLOAD_BYTES + 300);
  w.begin(7, 5, 0b1011, 123);
  w.sequenced(1, 44, Uint8Array.of(1, 2, 3));
  w.reliable(0, 9, Uint8Array.of(4, 5), 0);
  w.reliable(0, 10, big, 1);
  w.reliable(2, 0, EMPTY_BYTES, 0);
  expect(w.frames).toBe(4);
  return { body: w.body().slice(), big };
}

describe('data packets', () => {
  it('round-trip a header and one frame of each kind', () => {
    const { body, big } = sampleBody();
    const packet = decodeData(body, LAYOUT)!;
    expect(packet).toMatchObject({ seq: 7, ack: 5, ackBits: 0b1011, ackDelay: 123 });
    expect(packet.frames.map((f) => ({ ...f, data: [...f.data].length }))).toEqual([
      { kind: FrameKind.Sequenced, channel: 1, id: 44, total: 3, index: 0, data: 3 },
      { kind: FrameKind.Message, channel: 0, id: 9, total: 2, index: 0, data: 2 },
      { kind: FrameKind.Fragment, channel: 0, id: 10, total: big.length, index: 1, data: 300 },
      { kind: FrameKind.Message, channel: 2, id: 0, total: 0, index: 0, data: 0 },
    ]);
    expect(bytesEqual(packet.frames[2]!.data, big.subarray(FRAGMENT_PAYLOAD_BYTES))).toBe(true);
  });

  it('round-trip an ack-only body and saturate the ack delay', () => {
    const w = new DataBodyWriter(100);
    w.begin(0xffffffff, 0xfffffffe, 0xffffffff, 1e9);
    expect(w.body()).toHaveLength(DATA_HEADER_BYTES);
    expect(decodeData(w.body(), LAYOUT)).toEqual({ seq: 0xffffffff, ack: 0xfffffffe, ackBits: 0xffffffff, ackDelay: 0xffff, frames: [] });
    w.begin(1, 0, 0, -5);
    expect(decodeData(w.body(), LAYOUT)).toEqual({ seq: 1, ack: 0, ackBits: 0, ackDelay: 0, frames: [] });
    expect(() => new DataBodyWriter(10)).toThrow(RangeError);
  });

  it('reject every truncation: a cut never yields a shorter valid packet with a damaged frame', () => {
    const { body } = sampleBody();
    const whole = decodeData(body, LAYOUT)!;
    // Offsets at which the body ends exactly after a complete frame (or after the header).
    const ends = new Set<number>([DATA_HEADER_BYTES]);
    let offset = DATA_HEADER_BYTES;
    for (const f of whole.frames) {
      offset += (f.kind === FrameKind.Fragment ? 13 : 7) + f.data.length;
      ends.add(offset);
    }
    for (let n = 0; n < body.length; n++) {
      const cut = decodeData(body.subarray(0, n), LAYOUT);
      if (ends.has(n)) expect(cut, `cut at ${n}`).toBeDefined();
      else expect(cut, `cut at ${n}`).toBeUndefined();
    }
  });

  it('reject frames that do not belong to their channel or exceed its limits', () => {
    const header = (): ByteWriter => new ByteWriter(new Uint8Array(1300)).u32(1).u32(0).u32(0).u16(0);
    const ok = (w: ByteWriter): boolean => decodeData(w.written(), LAYOUT) !== undefined;
    // Valid baselines.
    expect(ok(header().u8((1 << 4) | 1).u32(1).u16(2).put(Uint8Array.of(1, 2)))).toBe(true);
    expect(ok(header().u8((2 << 4) | 0).u32(1).u16(2).put(Uint8Array.of(1, 2)))).toBe(true);
    // A sequenced frame on a reliable channel and the other way round.
    expect(ok(header().u8((1 << 4) | 0).u32(1).u16(2).put(Uint8Array.of(1, 2)))).toBe(false);
    expect(ok(header().u8((2 << 4) | 1).u32(1).u16(2).put(Uint8Array.of(1, 2)))).toBe(false);
    expect(ok(header().u8((3 << 4) | 1).u32(1).u32(2000).u16(0).u16(1024).put(new Uint8Array(1024)))).toBe(false);
    // A channel that does not exist, the reserved bit, unknown kinds.
    expect(ok(header().u8((1 << 4) | 4).u32(1).u16(0))).toBe(false);
    expect(ok(header().u8((1 << 4) | 7).u32(1).u16(0))).toBe(false);
    expect(ok(header().u8((1 << 4) | 8 | 1).u32(1).u16(0))).toBe(false);
    for (const kind of [0, 4, 5, 15]) expect(ok(header().u8((kind << 4) | 0).u32(1).u16(0))).toBe(false);
    // Over the channel's cap: channel 3 takes 64 bytes, channel 2 takes 500.
    expect(ok(header().u8((1 << 4) | 3).u32(1).u16(64).put(new Uint8Array(64)))).toBe(true);
    expect(ok(header().u8((1 << 4) | 3).u32(1).u16(65).put(new Uint8Array(65)))).toBe(false);
    expect(ok(header().u8((2 << 4) | 2).u32(1).u16(500).put(new Uint8Array(500)))).toBe(true);
    expect(ok(header().u8((2 << 4) | 2).u32(1).u16(501).put(new Uint8Array(501)))).toBe(false);
    expect(ok(header().u8((1 << 4) | 1).u32(1).u16(MAX_SEQUENCED_PAYLOAD_BYTES + 1).put(new Uint8Array(MAX_SEQUENCED_PAYLOAD_BYTES + 1)))).toBe(false);
    expect(ok(header().u8((2 << 4) | 0).u32(1).u16(1025).put(new Uint8Array(1025)))).toBe(false);
    // A length that claims more than is there.
    expect(ok(header().u8((2 << 4) | 0).u32(1).u16(3).put(Uint8Array.of(1, 2)))).toBe(false);
    expect(ok(header().u8((1 << 4) | 1).u32(1).u16(0xffff))).toBe(false);
  });

  it('reject fragments whose numbers do not add up', () => {
    const F = FRAGMENT_PAYLOAD_BYTES;
    const frag = (total: number, index: number, length: number, channel = 0): boolean => {
      const w = new ByteWriter(new Uint8Array(1300)).u32(1).u32(0).u32(0).u16(0);
      w.u8((3 << 4) | channel).u32(5).u32(total).u16(index).u16(length).put(new Uint8Array(Math.min(length, 1200)));
      return decodeData(w.written(), LAYOUT) !== undefined;
    };
    expect(frag(F + 1, 0, F)).toBe(true);
    expect(frag(F + 1, 1, 1)).toBe(true);
    expect(frag(3 * F, 2, F)).toBe(true);
    // A "fragmented" message that would fit one frame.
    expect(frag(F, 0, F)).toBe(false);
    expect(frag(0, 0, 0)).toBe(false);
    // Index out of range, wrong length for the index.
    expect(frag(F + 1, 2, 1)).toBe(false);
    expect(frag(F + 1, 0, F - 1)).toBe(false);
    expect(frag(F + 1, 1, 2)).toBe(false);
    expect(frag(F + 1, 1, 0)).toBe(false);
    expect(frag(3 * F, 2, F - 1)).toBe(false);
    // Larger than the channel allows: channel 0 takes 65 KiB, channel 2 takes 500 bytes.
    expect(frag(65 * F, 64, F)).toBe(true);
    expect(frag(65 * F + 1, 0, F)).toBe(false);
    expect(frag(0xffffffff, 0, F)).toBe(false);
    expect(frag(F + 1, 0, F, 2)).toBe(false);
  });

  it('reject a header that acks nothing with ack bits set, and sequence number 0', () => {
    const w = new ByteWriter(new Uint8Array(14));
    w.u32(1).u32(0).u32(1).u16(0);
    expect(decodeData(w.written(), LAYOUT)).toBeUndefined();
    w.reset();
    w.u32(0).u32(0).u32(0).u16(0);
    expect(decodeData(w.written(), LAYOUT)).toBeUndefined();
  });

  it('never throws on a changed byte, and what still decodes stays inside the layout', () => {
    const { body } = sampleBody();
    for (let i = 0; i < body.length; i++) {
      for (const flip of [0x01, 0x80, 0xff]) {
        const bad = body.slice();
        bad[i]! ^= flip;
        const packet = decodeData(bad, LAYOUT);
        if (packet === undefined) continue;
        for (const f of packet.frames) {
          expect(f.channel).toBeLessThan(LAYOUT.length);
          expect(f.data.length).toBeLessThanOrEqual(LAYOUT[f.channel]!.maxMessageBytes);
          expect(f.total).toBeLessThanOrEqual(LAYOUT[f.channel]!.maxMessageBytes);
        }
      }
    }
  });
});
