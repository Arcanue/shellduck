import { describe, expect, it } from 'vitest';
import { createRng, type InputCodec } from '../contracts/index.js';
import { ROLLBACK_LIMITS } from './types.js';
import { NO_ECHO, WIRE_MAGIC, WIRE_VERSION, createWireEncoder, decodePacket, type OutPacket, type WireExpect, type WirePacket } from './wire.js';
import { bumperCodec } from './testing/toy-sims.js';

const expect3: WireExpect = { players: 3, from: 1, to: 0, matchId: 77 };

/** A packet from seat 1 to seat 0 in a 3-player match. */
function packet(over: Partial<OutPacket<number>> = {}): OutPacket<number> {
  return {
    matchId: 77,
    bye: false,
    from: 1,
    to: 0,
    frame: 120,
    advantage: -6,
    sendTime: 5000,
    echoTime: 4990,
    echoHold: 3,
    checksumFrame: 60,
    checksum: 0xdeadbeef,
    status: [
      { gone: false, last: 118 },
      { gone: false, last: 121 },
      { gone: false, last: 117 },
    ],
    sections: [{ player: 1, start: 119, count: 3, input: (frame) => frame & 31 }],
    ...over,
  };
}

const encoder = createWireEncoder(bumperCodec, 1200);
const ok = <I>(result: WirePacket<I> | string): WirePacket<I> => {
  if (typeof result === 'string') throw new Error(`expected a packet, got "${result}"`);
  return result;
};

/** A variable-size codec: a length byte, then that many bytes. */
const blobCodec: InputCodec<number[]> = {
  size: 0,
  neutral: [],
  encode(input, out, offset) {
    out.setUint8(offset, input.length);
    input.forEach((b, i) => out.setUint8(offset + 1 + i, b));
    return 1 + input.length;
  },
  decode(src, offset) {
    const n = src.getUint8(offset);
    if (n > 40) throw new RangeError('blob too long');
    const input: number[] = [];
    for (let i = 0; i < n; i++) input.push(src.getUint8(offset + 1 + i));
    return { input, size: 1 + n };
  },
};

describe('rollback wire format', () => {
  it('round-trips every field', () => {
    const bytes = encoder.encode(packet());
    expect(bytes[0]).toBe(WIRE_MAGIC);
    expect(bytes[1]).toBe(WIRE_VERSION);
    // 33 fixed + 3 × 5 status + 1 count + (6 head + 3 inputs).
    expect(bytes.length).toBe(33 + 15 + 1 + 9);
    expect(ok(decodePacket(bytes, bumperCodec, expect3))).toEqual({
      bye: false,
      from: 1,
      to: 0,
      frame: 120,
      advantage: -6,
      sendTime: 5000,
      echoTime: 4990,
      echoHold: 3,
      checksumFrame: 60,
      checksum: 0xdeadbeef,
      status: [
        { gone: false, last: 118 },
        { gone: false, last: 121 },
        { gone: false, last: 117 },
      ],
      sections: [{ player: 1, start: 119, inputs: [119 & 31, 120 & 31, 121 & 31] }],
    });
  });

  it('carries goodbye, "no echo", "no checksum", empty sections and a relayed section', () => {
    const bye = ok(decodePacket(encoder.encode(packet({ bye: true, echoTime: NO_ECHO, checksumFrame: -1, sections: [] })), bumperCodec, expect3));
    expect(bye.bye).toBe(true);
    expect(bye.echoTime).toBe(NO_ECHO);
    expect(bye.checksumFrame).toBe(-1);
    expect(bye.sections).toEqual([]);
    const relay = packet({
      status: [
        { gone: false, last: 118 },
        { gone: false, last: 121 },
        { gone: true, last: 117 },
      ],
      sections: [
        { player: 1, start: 119, count: 1, input: () => 3 },
        { player: 2, start: 110, count: 8, input: (frame) => frame % 5 },
      ],
    });
    const decoded = ok(decodePacket(encoder.encode(relay), bumperCodec, expect3));
    expect(decoded.status[2]).toEqual({ gone: true, last: 117 });
    expect(decoded.sections[1]).toEqual({ player: 2, start: 110, inputs: [0, 1, 2, 3, 4, 0, 1, 2] });
  });

  it('clamps what does not fit its field instead of wrapping', () => {
    const decoded = ok(decodePacket(encoder.encode(packet({ advantage: 4000, echoHold: 1e9 })), bumperCodec, expect3));
    expect(decoded.advantage).toBe(127);
    expect(decoded.echoHold).toBe(0xffff);
    expect(ok(decodePacket(encoder.encode(packet({ advantage: -4000, echoHold: -5 })), bumperCodec, expect3)).advantage).toBe(-128);
  });

  it('caps a section at 64 inputs and a datagram at maxBytes, keeping the oldest inputs', () => {
    const many = ok(decodePacket(encoder.encode(packet({ sections: [{ player: 1, start: 0, count: 500, input: (frame) => frame & 31 }] })), bumperCodec, expect3));
    expect(many.sections[0]!.inputs).toHaveLength(ROLLBACK_LIMITS.maxInputsPerSection);
    expect(many.sections[0]!.start).toBe(0);

    // 96 bytes leave room for the header (49) and one section head (6): 41 one-byte inputs.
    const small = createWireEncoder(bumperCodec, 96);
    const bytes = small.encode(packet({ sections: [{ player: 1, start: 10, count: 64, input: (frame) => frame & 31 }] }));
    expect(bytes.length).toBeLessThanOrEqual(96);
    const cut = ok(decodePacket(bytes, bumperCodec, expect3));
    expect(cut.sections[0]!.start).toBe(10);
    expect(cut.sections[0]!.inputs).toHaveLength(96 - 49 - 6);
    expect(cut.sections[0]!.inputs[0]).toBe(10);
    expect(() => createWireEncoder(bumperCodec, 40)).toThrow(RangeError);
  });

  it('drops a section that does not fit at all rather than sending an empty one', () => {
    const small = createWireEncoder(blobCodec, 96);
    const big = Array.from({ length: 40 }, (_, i) => i);
    const bytes = small.encode({ ...packet(), sections: [{ player: 1, start: 5, count: 3, input: () => big }] } as unknown as OutPacket<number[]>);
    const decoded = ok(decodePacket(bytes, blobCodec, expect3));
    // One 41-byte blob fits after the 55 header bytes; the second would not.
    expect(decoded.sections).toEqual([{ player: 1, start: 5, inputs: [big] }]);
    const none = small.encode({ ...packet(), sections: [{ player: 1, start: 5, count: 3, input: () => [...big, 1, 2, 3, 4, 5] }] } as unknown as OutPacket<number[]>);
    expect(none.length).toBe(49);
  });

  it('round-trips a variable-size codec', () => {
    const enc = createWireEncoder(blobCodec, 1200);
    const inputs = [[], [1], [9, 8, 7], [], [255, 0]];
    const bytes = enc.encode({ ...packet(), sections: [{ player: 1, start: 40, count: inputs.length, input: (frame: number) => inputs[frame - 40]! }] } as unknown as OutPacket<number[]>);
    expect(ok(decodePacket(bytes, blobCodec, expect3)).sections[0]).toEqual({ player: 1, start: 40, inputs });
  });

  it('refuses every malformed datagram with a reason', () => {
    const good = encoder.encode(packet());
    const mutate = (change: (bytes: Uint8Array, view: DataView) => void): string | WirePacket<number> => {
      const bytes = good.slice();
      change(bytes, new DataView(bytes.buffer));
      return decodePacket(bytes, bumperCodec, expect3);
    };
    expect(decodePacket(new Uint8Array(0), bumperCodec, expect3)).toBe('too short');
    expect(decodePacket(good.subarray(0, 48), bumperCodec, expect3)).toBe('too short');
    expect(mutate((b) => (b[0] = 0x44))).toBe('bad magic');
    expect(mutate((b) => (b[1] = 2))).toBe('unknown version');
    expect(mutate((b) => (b[2] = 0x82))).toBe('unknown flags');
    expect(mutate((b) => (b[3] = 2))).toBe('wrong sender');
    expect(mutate((b) => (b[4] = 2))).toBe('wrong recipient');
    expect(mutate((b) => (b[5] = 4))).toBe('wrong player count');
    expect(mutate((_, v) => v.setUint32(6, 78, true))).toBe('other match');
    expect(mutate((_, v) => v.setUint32(10, 0xffffffff, true))).toBe('frame out of range');
    expect(mutate((_, v) => v.setInt32(25, -2, true))).toBe('checksum frame out of range');
    expect(mutate((b) => (b[33] = 0x10))).toBe('unknown status flags');
    expect(mutate((_, v) => v.setInt32(34, -7, true))).toBe('status frame out of range');
    expect(mutate((_, v) => v.setInt32(34, 0x7fffffff, true))).toBe('status frame out of range');
    expect(mutate((b) => (b[48] = 9))).toBe('too many sections');
    expect(mutate((b) => (b[48] = 2))).toBe('section cut off');
    expect(mutate((b) => (b[49] = 7))).toBe('section player out of range');
    expect(mutate((b) => (b[49] = 2))).toBe('relayed inputs of a live player');
    expect(mutate((b) => (b[49] = 0))).toBe('relayed inputs of a live player');
    expect(mutate((_, v) => v.setInt32(50, -1, true))).toBe('section frame out of range');
    expect(mutate((_, v) => v.setInt32(50, ROLLBACK_LIMITS.maxFrame, true))).toBe('section frame out of range');
    expect(mutate((b) => (b[54] = 0))).toBe('section count out of range');
    expect(mutate((b) => (b[54] = 65))).toBe('section count out of range');
    expect(mutate((b) => (b[54] = 4))).toBe('inputs cut off');
    expect(mutate((b) => (b[54] = 2))).toBe('trailing bytes');
    expect(mutate((b) => (b[55] = 200))).toBe('bad input');
    expect(decodePacket(Uint8Array.from([...good, 0]), bumperCodec, expect3)).toBe('trailing bytes');
    expect(decodePacket(good.subarray(0, good.length - 1), bumperCodec, expect3)).toBe('inputs cut off');
  });

  it('refuses a second section for the same player and inputs addressed back to the recipient', () => {
    const twice = encoder.encode(packet({ sections: [{ player: 1, start: 119, count: 1, input: () => 1 }, { player: 1, start: 120, count: 1, input: () => 1 }] }));
    expect(decodePacket(twice, bumperCodec, expect3)).toBe('duplicate section');
    const gone = [
      { gone: true, last: 118 },
      { gone: false, last: 121 },
      { gone: false, last: 117 },
    ];
    const back = encoder.encode(packet({ status: gone, sections: [{ player: 0, start: 119, count: 1, input: () => 1 }] }));
    expect(decodePacket(back, bumperCodec, expect3)).toBe('inputs of the recipient');
  });

  it('refuses a codec that reports a nonsensical size, and a cut-off variable-size input', () => {
    const liar: InputCodec<number> = { ...bumperCodec, size: 0, decode: () => ({ input: 0, size: 0 }) };
    expect(decodePacket(encoder.encode(packet()), liar, expect3)).toBe('bad input size');
    const enc = createWireEncoder(blobCodec, 1200);
    const bytes = enc.encode({ ...packet(), sections: [{ player: 1, start: 40, count: 1, input: () => [1, 2, 3, 4] }] } as unknown as OutPacket<number[]>);
    // The blob says 4 bytes follow; cut two off.
    expect(decodePacket(bytes.subarray(0, bytes.length - 2), blobCodec, expect3)).toBe('bad input');
  });

  it('reads a datagram that is a view into a larger buffer', () => {
    const good = encoder.encode(packet());
    const big = new Uint8Array(good.length + 20).fill(0xee);
    big.set(good, 7);
    expect(ok(decodePacket(big.subarray(7, 7 + good.length), bumperCodec, expect3)).frame).toBe(120);
  });

  it('never throws and never accepts out-of-range numbers, whatever the bytes (fuzz)', () => {
    const rng = createRng(2026);
    const good = encoder.encode(packet());
    let accepted = 0;
    for (let i = 0; i < 20_000; i++) {
      let bytes: Uint8Array;
      if (i % 4 === 0) {
        bytes = Uint8Array.from({ length: rng.int(120) }, () => rng.int(256));
      } else {
        // A valid packet with one to four bytes changed, or cut short, or with junk appended.
        bytes = good.slice();
        for (let k = rng.range(1, 4); k > 0; k--) bytes[rng.int(bytes.length)] = rng.int(256);
        if (i % 7 === 0) bytes = bytes.subarray(0, rng.int(bytes.length + 1));
        if (i % 11 === 0) bytes = Uint8Array.from([...bytes, ...Array.from({ length: rng.int(5) }, () => rng.int(256))]);
      }
      const result = decodePacket(bytes, bumperCodec, expect3);
      if (typeof result === 'string') continue;
      accepted++;
      expect(result.from).toBe(1);
      expect(result.to).toBe(0);
      expect(result.status).toHaveLength(3);
      expect(result.frame).toBeLessThanOrEqual(ROLLBACK_LIMITS.maxFrame);
      for (const status of result.status) expect(status.last >= -1 && status.last <= ROLLBACK_LIMITS.maxFrame).toBe(true);
      for (const section of result.sections) {
        expect(section.player === 1 || result.status[section.player]!.gone).toBe(true);
        expect(section.start).toBeGreaterThanOrEqual(0);
        expect(section.inputs.length >= 1 && section.inputs.length <= ROLLBACK_LIMITS.maxInputsPerSection).toBe(true);
        for (const input of section.inputs) expect(input >= 0 && input <= 31).toBe(true);
      }
    }
    // Changes to free-form fields (times, checksum, advantage) still parse: the fuzz reaches both outcomes.
    expect(accepted).toBeGreaterThan(1000);
    expect(accepted).toBeLessThan(19_000);
  });
});
