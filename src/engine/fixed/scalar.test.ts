import { describe, expect, it } from 'vitest';
import { FIXED_ONE, fixedSqrt, isqrtExact, toFixed } from '../contracts/fixed.js';
import {
  FIXED_MAX,
  FIXED_MIN,
  compareProducts,
  compareSumOfSquares,
  fixedAbs,
  fixedAddSat,
  fixedClamp,
  fixedFrac,
  fixedLerp,
  fixedMax,
  fixedMin,
  fixedMulSat,
  fixedSign,
  floorMulDiv,
  isqrtSumOfSquares,
} from './scalar.js';

/** ⌊√n⌋ for a BigInt n ≥ 0 (Newton's method on BigInt: the reference). */
function isqrtBig(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/** A deterministic int32 stream (xorshift) whose magnitudes vary (shifted right by 0…31). */
function* int32s(seed: number, count: number): Generator<number> {
  let x = seed | 0;
  for (let i = 0; i < count; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    yield (x | 0) >> (i % 32);
  }
}

const pairs = (seed: number, count: number): Array<[number, number]> => {
  const v = [...int32s(seed, count * 2)];
  return Array.from({ length: count }, (_, i) => [v[2 * i]!, v[2 * i + 1]!]);
};

const EDGES = [0, 1, -1, 2, -2, FIXED_ONE, -FIXED_ONE, 0x7fff, 0x8000, 0xffff, 0x10000, 0x7fffffff, -0x80000000, -0x7fffffff, 1 << 26, (1 << 26) - 1, -(1 << 26)];

describe('isqrtExact()', () => {
  it('is exact at the edges', () => {
    const cases = [0, 1, 2, 3, 4, 15, 16, 17, 2 ** 32 - 1, 2 ** 32, 2 ** 47, 2 ** 47 - 1, 2 ** 52, 2 ** 53 - 1];
    for (const n of cases) expect(isqrtExact(n)).toBe(Number(isqrtBig(BigInt(n))));
    // Perfect squares and their neighbours up to 2^53.
    for (const r of [1, 255, 256, 65535, 65536, 46340, 46341, 2 ** 26 - 1, 94906265]) {
      const sq = r * r;
      if (sq >= 2 ** 53) continue;
      expect(isqrtExact(sq)).toBe(r);
      expect(isqrtExact(sq - 1)).toBe(r - 1);
      expect(isqrtExact(sq + 1)).toBe(r);
    }
  });

  it('matches the BigInt reference on 20 000 values across the range', () => {
    let x = 0x2545f491;
    for (let i = 0; i < 20_000; i++) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      const n = ((x >>> 0) * 2097152 + (i * 7919) % 2097152) / 2 ** (i % 53); // spread over [0, 2^53)
      const v = Math.floor(n);
      expect(isqrtExact(v)).toBe(Number(isqrtBig(BigInt(v))));
    }
  });

  it('gives fixedSqrt the floor of √(a·2^16) for every magnitude', () => {
    for (const a of [0, 1, 2, FIXED_ONE, 0x7fffffff, ...[...int32s(99, 2000)].map((v) => v & 0x7fffffff)]) {
      expect(fixedSqrt(a)).toBe(Number(isqrtBig(BigInt(a) << 16n)));
    }
  });
});

describe('scalar helpers', () => {
  it('abs, sign, min, max and clamp at the edges', () => {
    expect(fixedAbs(0)).toBe(0);
    expect(fixedAbs(-1)).toBe(1);
    expect(fixedAbs(FIXED_MIN)).toBe(FIXED_MIN); // int32 wrap, documented
    expect(fixedAbs(FIXED_MAX)).toBe(FIXED_MAX);
    expect(fixedSign(-5)).toBe(-1);
    expect(fixedSign(0)).toBe(0);
    expect(fixedSign(FIXED_MAX)).toBe(1);
    expect(fixedMin(FIXED_MIN, FIXED_MAX)).toBe(FIXED_MIN);
    expect(fixedMax(FIXED_MIN, FIXED_MAX)).toBe(FIXED_MAX);
    expect(fixedClamp(5, 0, 3)).toBe(3);
    expect(fixedClamp(-5, 0, 3)).toBe(0);
    expect(fixedClamp(2, 0, 3)).toBe(2);
    expect(fixedClamp(2, 4, 3)).toBe(4);
    expect(fixedClamp(5, 4, 3)).toBe(4); // lo > hi and a above both: lo still wins
  });

  it('abs, sign, min, max, clamp and frac match the BigInt reference for every int32', () => {
    const I32 = (v: bigint): number => Number(BigInt.asIntN(32, v));
    const values = [...EDGES, ...int32s(13, 3000)];
    for (let i = 0; i < values.length; i++) {
      const a = values[i]!;
      const b = values[(i * 7 + 3) % values.length]!;
      const c = values[(i * 13 + 5) % values.length]!;
      const A = BigInt(a);
      expect(fixedAbs(a)).toBe(I32(A < 0n ? -A : A));
      expect(fixedSign(a)).toBe(A > 0n ? 1 : A < 0n ? -1 : 0);
      expect(fixedMin(a, b)).toBe(A < BigInt(b) ? a : b);
      expect(fixedMax(a, b)).toBe(A > BigInt(b) ? a : b);
      // clamp: lo wins when lo > hi (documented), so the reference is max(lo, min(a, hi)).
      const hiRef = A < BigInt(c) ? A : BigInt(c);
      expect(fixedClamp(a, b, c)).toBe(Number(hiRef > BigInt(b) ? hiRef : BigInt(b)));
      // frac: a − floor(a / 2^16)·2^16, always in [0, 2^16).
      expect(fixedFrac(a)).toBe(Number(A - ((A >> 16n) << 16n)));
    }
  });

  it('frac is the part above the floor, also for negatives', () => {
    expect(fixedFrac(toFixed(2.25))).toBe(toFixed(0.25));
    expect(fixedFrac(toFixed(-2.25))).toBe(toFixed(0.75));
    expect(fixedFrac(FIXED_MIN)).toBe(0);
    expect(fixedFrac(-1)).toBe(0xffff);
  });

  it('lerp hits both ends and matches the BigInt reference', () => {
    expect(fixedLerp(toFixed(2), toFixed(6), 0)).toBe(toFixed(2));
    expect(fixedLerp(toFixed(2), toFixed(6), FIXED_ONE)).toBe(toFixed(6));
    expect(fixedLerp(toFixed(2), toFixed(6), FIXED_ONE / 4)).toBe(toFixed(3));
    expect(fixedLerp(toFixed(-1), toFixed(1), FIXED_ONE / 2)).toBe(0);
    for (const [a, b] of pairs(7, 2000)) {
      const lo = a >> 1;
      const hi = b >> 1;
      const t = (a ^ b) & 0x1ffff;
      const ref = BigInt.asIntN(32, BigInt(lo) + ((BigInt(hi - lo) * BigInt(t)) >> 16n));
      expect(fixedLerp(lo, hi, t)).toBe(Number(ref));
    }
  });

  it('saturating add and multiply clamp instead of wrapping', () => {
    expect(fixedAddSat(FIXED_MAX, 1)).toBe(FIXED_MAX);
    expect(fixedAddSat(FIXED_MIN, -1)).toBe(FIXED_MIN);
    expect(fixedAddSat(1, 2)).toBe(3);
    expect(fixedMulSat(FIXED_MAX, FIXED_MAX)).toBe(FIXED_MAX);
    expect(fixedMulSat(FIXED_MIN, FIXED_MAX)).toBe(FIXED_MIN);
    expect(fixedMulSat(FIXED_MIN, FIXED_MIN)).toBe(FIXED_MAX);
    expect(fixedMulSat(-1, 1)).toBe(-1);
    const clamp = (v: bigint): number => Number(v > BigInt(FIXED_MAX) ? BigInt(FIXED_MAX) : v < BigInt(FIXED_MIN) ? BigInt(FIXED_MIN) : v);
    for (const [a, b] of [...pairs(11, 3000), ...EDGES.flatMap((x) => EDGES.map((y): [number, number] => [x, y]))]) {
      expect(fixedMulSat(a, b)).toBe(clamp((BigInt(a) * BigInt(b)) >> 16n));
      expect(fixedAddSat(a, b)).toBe(clamp(BigInt(a) + BigInt(b)));
    }
  });
});

describe('exact wide products', () => {
  const sign = (v: bigint): number => (v < 0n ? -1 : v > 0n ? 1 : 0);
  /** Integers spread over (−2^34, 2^34), edges included. */
  const wides = (seed: number, count: number): number[] => {
    const out = [0, 1, -1, 2 ** 34 - 1, -(2 ** 34 - 1), 2 ** 32, -(2 ** 32), 2 ** 26, 2 ** 26 + 1, 0x7fffffff, -0x80000000];
    let i = 0;
    for (const v of int32s(seed, count)) out.push(v * (1 + (i++ % 8)) + (i % 3) - 1);
    return out;
  };

  it('compareProducts is exact on both the fast and the wide path', () => {
    const v = wides(71, 4000);
    for (let i = 0; i < v.length; i++) {
      const a = v[i]!;
      const b = v[(i * 5 + 1) % v.length]!;
      const c = v[(i * 11 + 2) % v.length]!;
      const d = v[(i * 17 + 3) % v.length]!;
      expect(compareProducts(a, b, c, d)).toBe(sign(BigInt(a) * BigInt(b) - BigInt(c) * BigInt(d)));
      // Equal products through swapped factors, and the product against itself ± one unit.
      expect(compareProducts(a, b, b, a)).toBe(0);
      if (Math.abs(b) < 2 ** 34 - 1) {
        expect(compareProducts(a, b + 1, a, b)).toBe(sign(BigInt(a)));
        expect(compareProducts(a, b, a, b + 1)).toBe(sign(-BigInt(a)));
      }
    }
    // Products that differ by one past 2^53, where doubles round them to the same value.
    const p = 2 ** 33 + 1;
    expect(compareProducts(p, p, 2 ** 33, 2 ** 33 + 2)).toBe(1); // (2^33+1)² = 2^33·(2^33+2) + 1
    expect(compareProducts(-p, p, 2 ** 33, -(2 ** 33 + 2))).toBe(-1);
    expect(compareProducts(-p, -p, 2 ** 33, 2 ** 33 + 2)).toBe(1);
    // Equal negative products on the wide path give +0, never −0 (−0 leaks into hashes).
    expect(Object.is(compareProducts(-p, p, p, -p), 0)).toBe(true);
  });

  it('floorMulDiv is the exact floor of a·b / c', () => {
    const v = wides(73, 4000).map((x) => Math.abs(x));
    for (let i = 0; i < v.length; i++) {
      const c = v[i]! || 1;
      const a = v[(i * 3 + 1) % v.length]! % (c + 1); // a ≤ c
      const b = v[(i * 7 + 2) % v.length]! % 2 ** 32;
      expect(floorMulDiv(a, b, c)).toBe(Number((BigInt(a) * BigInt(b)) / BigInt(c)));
    }
    expect(floorMulDiv(0, 0x7fffffff, 1)).toBe(0);
    expect(floorMulDiv(2 ** 34 - 1, 2 ** 32 - 1, 2 ** 34 - 1)).toBe(2 ** 32 - 1);
    expect(floorMulDiv(2 ** 34 - 2, 2 ** 32 - 1, 2 ** 34 - 1)).toBe(Number(((2n ** 34n - 2n) * (2n ** 32n - 1n)) / (2n ** 34n - 1n)));
  });
});

describe('wide sums of squares', () => {
  const ref = (a: number, b: number): bigint => BigInt(a) * BigInt(a) + BigInt(b) * BigInt(b);

  it('compareSumOfSquares is exact on both the fast and the wide path', () => {
    const cases: Array<[number, number]> = [...pairs(3, 3000), ...EDGES.flatMap((x) => EDGES.map((y): [number, number] => [x, y]))];
    for (const [a, b] of cases) {
      const exact = isqrtBig(ref(a, b));
      for (const c of [exact - 1n, exact, exact + 1n]) {
        const want = ref(a, b) < c * c ? -1 : ref(a, b) > c * c ? 1 : 0;
        expect(compareSumOfSquares(a, b, Number(c))).toBe(want);
        expect(compareSumOfSquares(a, b, -Number(c))).toBe(want);
      }
    }
    // Differences of two int32 values reach ±(2^32 − 1).
    expect(compareSumOfSquares(2 ** 32 - 1, 2 ** 32 - 1, 2 ** 32 * 1.5)).toBe(-1);
    expect(compareSumOfSquares(2 ** 32 - 1, 0, 2 ** 32 - 1)).toBe(0);
    expect(compareSumOfSquares(0, 0, 0)).toBe(0);
  });

  it('isqrtSumOfSquares is the exact floor root for every int32 pair', () => {
    for (const [a, b] of [...pairs(5, 3000), ...EDGES.flatMap((x) => EDGES.map((y): [number, number] => [x, y]))]) {
      expect(isqrtSumOfSquares(a, b)).toBe(Number(isqrtBig(ref(a, b))));
    }
    expect(isqrtSumOfSquares(-0x80000000, -0x80000000)).toBe(Number(isqrtBig(2n ** 63n)));
    expect(isqrtSumOfSquares(3, 4)).toBe(5);
  });
});
