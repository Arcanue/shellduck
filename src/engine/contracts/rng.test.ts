import { describe, expect, it } from 'vitest';
import { RNG_STATE_WORDS, cloneRngState, createRng, hash32, seedRng, sfc32Next } from './rng.js';

/**
 * Golden vectors. These pin the algorithm, the seeding and the helpers: if one changes, every
 * recorded replay and every LAN peer on another version diverges, so a failing vector here means
 * "bump simAbi everywhere", never "update the numbers".
 */
describe('sfc32 golden vectors', () => {
  it('matches the reference sfc32 for a raw state', () => {
    // Reference: Chris Doty-Humphrey's sfc32 as published in PractRand (JS port by bryc).
    const state = new Uint32Array([1, 2, 3, 4]);
    expect([sfc32Next(state), sfc32Next(state), sfc32Next(state), sfc32Next(state)]).toEqual([7, 34, 56623200, 188882296]);
  });

  it('seeds deterministically (splitmix32 + 12 discarded outputs)', () => {
    expect(Array.from(seedRng(42))).toEqual([3065872313, 3222285957, 2957042829, 13]);
    const s = seedRng(42);
    expect(Array.from({ length: 5 }, () => sfc32Next(s))).toEqual([1993190987, 4072157077, 2129827487, 149584286, 1073498579]);
  });

  it('pins seed 0 and the int() helper', () => {
    const r = createRng(0);
    expect([r.u32(), r.u32(), r.u32()]).toEqual([2721659564, 1909999512, 2145316057]);
    const dice = createRng(7);
    expect(Array.from({ length: 10 }, () => dice.int(6))).toEqual([4, 1, 5, 4, 0, 3, 2, 5, 5, 0]);
  });
});

describe('seedRng()', () => {
  it('uses only the low 32 bits of the seed', () => {
    expect(Array.from(seedRng(2 ** 32 + 5))).toEqual(Array.from(seedRng(5)));
    expect(Array.from(seedRng(-1))).toEqual(Array.from(seedRng(0xffffffff)));
  });

  it('gives unrelated streams for adjacent seeds', () => {
    const a = createRng(1000);
    const b = createRng(1001);
    const same = Array.from({ length: 64 }, () => a.u32() === b.u32()).filter(Boolean).length;
    expect(same).toBe(0);
  });
});

describe('createRng()', () => {
  it('returns floats in [0, 1)', () => {
    const r = createRng(123);
    for (let i = 0; i < 10_000; i++) {
      const x = r.next();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('int(n) stays in range and covers every value', () => {
    const r = createRng(9);
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const v = r.int(7);
      expect(Number.isInteger(v) && v >= 0 && v < 7).toBe(true);
      seen.add(v);
    }
    expect(seen.size).toBe(7);
    expect(r.int(1)).toBe(0);
  });

  it('int(n) is roughly uniform', () => {
    const r = createRng(2024);
    const counts = new Array<number>(10).fill(0);
    const n = 100_000;
    for (let i = 0; i < n; i++) counts[r.int(10)]!++;
    for (const c of counts) expect(Math.abs(c - n / 10)).toBeLessThan(n / 100); // within 10% of expected
  });

  it('int(n) accepts the full 2^32 range and rejects bad n', () => {
    const r = createRng(1);
    expect(r.int(2 ** 32)).toBeLessThan(2 ** 32);
    for (const bad of [0, -3, 1.5, 2 ** 32 + 1, Number.NaN]) expect(() => r.int(bad)).toThrow(RangeError);
  });

  it('range(min, max) is inclusive on both ends', () => {
    const r = createRng(5);
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) seen.add(r.range(-2, 2));
    expect([...seen].sort((a, b) => a - b)).toEqual([-2, -1, 0, 1, 2]);
    expect(() => r.range(3, 2)).toThrow(RangeError);
  });

  it('chance() respects its edges', () => {
    const r = createRng(77);
    for (let i = 0; i < 100; i++) {
      expect(r.chance(0)).toBe(false);
      expect(r.chance(1)).toBe(true);
    }
  });

  it('pick() and shuffle() are deterministic and shuffle is a permutation', () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'];
    const a = createRng(31);
    const b = createRng(31);
    expect(a.pick(items)).toBe(b.pick(items));
    const s1 = a.shuffle([...items]);
    const s2 = b.shuffle([...items]);
    expect(s1).toEqual(s2);
    expect([...s1].sort()).toEqual(items);
    expect(() => a.pick([])).toThrow(RangeError);
  });

  it('snapshot() and restore() replay the same stream', () => {
    const r = createRng(99);
    r.u32();
    const snap = r.snapshot();
    const first = [r.u32(), r.int(100), r.next()];
    r.restore(snap);
    expect([r.u32(), r.int(100), r.next()]).toEqual(first);
  });

  it('advances a shared state array in place, so state stored in a game snapshot stays in sync', () => {
    const state = seedRng(3);
    const r = createRng(state);
    const before = cloneRngState(state);
    const value = r.u32();
    expect(Array.from(state)).not.toEqual(Array.from(before));
    // A generator over the saved copy reproduces the value, as a restored game snapshot would.
    expect(createRng(before).u32()).toBe(value);
  });

  it('snapshot() returns a copy, not the live array', () => {
    const r = createRng(4);
    const snap = r.snapshot();
    r.u32();
    expect(Array.from(snap)).not.toEqual(Array.from(r.snapshot()));
  });

  it('rejects states of the wrong size', () => {
    expect(() => createRng(new Uint32Array(3))).toThrow(RangeError);
    expect(() => createRng(1).restore(new Uint32Array(RNG_STATE_WORDS + 1))).toThrow(RangeError);
  });
});

describe('hash32()', () => {
  it('matches published FNV-1a 32-bit values', () => {
    expect(hash32('')).toBe(0x811c9dc5);
    expect(hash32('a')).toBe(0xe40c292c);
    expect(hash32('foobar')).toBe(0xbf9cf968);
  });

  it('hashes bytes the same as the equivalent ASCII string', () => {
    expect(hash32(new TextEncoder().encode('foobar'))).toBe(hash32('foobar'));
  });
});
