import { describe, expect, it } from 'vitest';
import { StateHasher, digestEquals, digestHex, hashState, hashState32 } from './hash.js';

const same = (a: unknown, b: unknown): boolean => digestEquals(hashState(a), hashState(b));

describe('hashState(): equal states hash equal', () => {
  it('objects built in different key orders', () => {
    const a: Record<string, unknown> = {};
    a.x = 1;
    a.y = [2, 3];
    a.z = { p: 'q', r: null };
    const b: Record<string, unknown> = {};
    b.z = { r: null, p: 'q' };
    b.y = [2, 3];
    b.x = 1;
    expect(same(a, b)).toBe(true);
    expect(digestHex(hashState(a))).toMatch(/^[0-9a-f]{16}$/);
  });

  it('Maps and Sets filled in different orders', () => {
    const m1 = new Map<string, number>([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ]);
    const m2 = new Map<string, number>([
      ['c', 3],
      ['a', 1],
      ['b', 2],
    ]);
    expect(same(m1, m2)).toBe(true);
    expect(same(new Set([1, 2, 3]), new Set([3, 1, 2]))).toBe(true);
    expect(same(m1, new Map([...m1].map(([k, v]) => [k, v + 1])))).toBe(false);
  });

  it('typed arrays filled in different orders, and views at different offsets', () => {
    const a = new Int32Array(64);
    const b = new Int32Array(64);
    for (let i = 0; i < 64; i++) a[i] = i * 0x01010101;
    for (let i = 63; i >= 0; i--) b[i] = i * 0x01010101;
    expect(same(a, b)).toBe(true);
    const big = new Int32Array(80);
    big.set(a, 16);
    expect(same(a, big.subarray(16))).toBe(true);
    expect(same(new Uint8Array([1, 2, 3, 4, 5]), new Uint8Array([0, 1, 2, 3, 4, 5]).subarray(1))).toBe(true);
  });

  it('−0 and 0, and every NaN, hash alike', () => {
    expect(same(-0, 0)).toBe(true);
    expect(same({ v: -0 }, { v: 0 })).toBe(true);
    expect(same(Number.NaN, 0 / 0)).toBe(true);
    expect(same(new Float64Array([-0]), new Float64Array([0]))).toBe(true);
    const nanBits = new DataView(new ArrayBuffer(8));
    nanBits.setUint32(0, 0x7ff80001);
    expect(same(new Float64Array([nanBits.getFloat64(0)]), new Float64Array([Number.NaN]))).toBe(true);
  });
});

describe('hashState(): a one-bit change changes the hash', () => {
  it('in every bit of a typed-array state', () => {
    const base = new Int32Array(32);
    for (let i = 0; i < base.length; i++) base[i] = Math.imul(i + 1, 0x9e3779b1);
    const h0 = hashState(base);
    const seen = new Set<string>([digestHex(h0)]);
    for (let i = 0; i < base.length; i++) {
      for (let bit = 0; bit < 32; bit++) {
        const copy = base.slice();
        copy[i] = copy[i]! ^ (1 << bit);
        seen.add(digestHex(hashState(copy)));
      }
    }
    expect(seen.size).toBe(1 + 32 * 32); // every flip differs from the base and from each other
  });

  it('in plain numbers, strings, booleans, bigints and bytes', () => {
    expect(same({ x: 1 }, { x: 3 })).toBe(false);
    expect(same({ x: 0.5 }, { x: 0.5000000000000001 })).toBe(false); // last mantissa bit
    expect(same({ x: 'a' }, { x: 'c' })).toBe(false);
    expect(same(true, false)).toBe(false);
    expect(same(1n, 3n)).toBe(false);
    expect(same(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 7]))).toBe(false);
    expect(same(new Uint8Array(7), new Uint8Array([0, 0, 0, 0, 0, 0, 1]))).toBe(false);
    expect(same('abc', 'abd')).toBe(false);
  });

  it('types and shapes are part of the encoding', () => {
    expect(same(1, '1')).toBe(false);
    expect(same(1, 1n)).toBe(false);
    expect(same(1, true)).toBe(false);
    expect(same(null, undefined)).toBe(false);
    expect(same([1, 2], [[1], 2])).toBe(false);
    expect(same([], {})).toBe(false);
    expect(same({ a: undefined }, {})).toBe(false);
    expect(same(new Int32Array([1]), new Uint32Array([1]))).toBe(false);
    expect(same(new Int32Array([1, 2]), [1, 2])).toBe(false);
    expect(same(new Uint8Array([0]), new Uint8Array([]))).toBe(false);
    expect(same(['ab', 'c'], ['a', 'bc'])).toBe(false);
    expect(same(2 ** 31, -(2 ** 31))).toBe(false); // 2^31 is not int32: hashed as a float
  });
});

describe('golden digests (the encoding is frozen: changing one changes replays and peers)', () => {
  it('pins a few values', () => {
    expect(digestHex(hashState(0))).toBe(GOLDEN.zero);
    expect(digestHex(hashState({ frame: 120, pos: new Int32Array([65536, -32768]), name: 'pip', alive: true }))).toBe(GOLDEN.state);
    expect(digestHex(new StateHasher().digest())).toBe(GOLDEN.empty);
    expect(hashState32({ frame: 120 })).toBe(GOLDEN.frame32);
  });

  it('streams equal the value encoding of the same words, and the seed matters', () => {
    const a = new StateHasher().u32(1).u32(2).digest();
    const b = new StateHasher().words32(new Uint32Array([1, 2])).digest();
    expect(digestEquals(a, b)).toBe(false); // words32 adds the length
    expect(digestEquals(new StateHasher().u32(2).words32(new Uint32Array([1, 2])).digest(), new StateHasher().u32(2).u32(2).u32(1).u32(2).digest())).toBe(true);
    expect(digestEquals(hashState(5, 1), hashState(5, 2))).toBe(false);
    const h = new StateHasher(7).u32(9);
    h.reset();
    expect(digestEquals(h.digest(), new StateHasher(7).digest())).toBe(true);
  });
});

describe('unsupported values throw', () => {
  it('functions, symbols, class instances and cycles', () => {
    expect(() => hashState(() => 1)).toThrow(TypeError);
    expect(() => hashState(Symbol('s'))).toThrow(TypeError);
    expect(() => hashState(new Date(0))).toThrow(TypeError);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => hashState(cyclic)).toThrow(TypeError);
    const m = new Map<string, unknown>();
    m.set('m', m);
    expect(() => hashState(m)).toThrow(TypeError);
    // A shared (non-cyclic) reference is fine.
    const shared = { v: 1 };
    expect(() => hashState({ a: shared, b: shared })).not.toThrow();
    expect(hashState(Object.create(null) as object)).toEqual(hashState({}));
  });
});

/** Computed on Node 24.20 and Bun 1.4.4 (identical). */
const GOLDEN = {
  zero: '5e57c9b259c4f985',
  state: '07f0ead81ceef792',
  empty: '11fd02eb00000000',
  frame32: 1716698503,
};
