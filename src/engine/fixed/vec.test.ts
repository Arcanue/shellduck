import { describe, expect, it } from 'vitest';
import { ANGLE_UNITS, FIXED_ONE, QUARTER_TURN, fixedCos, fixedSin, toFixed } from '../contracts/fixed.js';
import { FIXED_MAX } from './scalar.js';
import {
  VEC_ZERO,
  compareLength,
  fixedCross,
  fixedDot,
  fixedLength,
  vec2,
  vecAdd,
  vecAngle,
  vecClampLength,
  vecCross,
  vecDistance,
  vecDot,
  vecEquals,
  vecFromAngle,
  vecLength,
  vecLerp,
  vecNeg,
  vecNormalize,
  vecPerp,
  vecRotate,
  vecScale,
  vecSub,
} from './vec.js';

const isqrtBig = (n: bigint): bigint => {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
};

function* int32s(seed: number, count: number): Generator<number> {
  let x = seed | 0;
  for (let i = 0; i < count; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    yield (x | 0) >> (i % 32);
  }
}
const quads = (seed: number, count: number): number[][] => {
  const v = [...int32s(seed, count * 4)];
  return Array.from({ length: count }, (_, i) => v.slice(4 * i, 4 * i + 4));
};

const I32 = (v: bigint): number => Number(BigInt.asIntN(32, v));
const B = BigInt;
const EDGES = [0, 1, -1, FIXED_ONE, -FIXED_ONE, 0x7fffffff, -0x80000000, 1 << 26, -(1 << 26)];

describe('dot and cross', () => {
  it('table cases', () => {
    expect(fixedDot(FIXED_ONE, 0, 0, FIXED_ONE)).toBe(0);
    expect(fixedDot(toFixed(2), toFixed(3), toFixed(4), toFixed(-1))).toBe(toFixed(5));
    expect(fixedCross(FIXED_ONE, 0, 0, FIXED_ONE)).toBe(FIXED_ONE); // +y lies "left" of +x: positive
    expect(fixedCross(0, FIXED_ONE, FIXED_ONE, 0)).toBe(-FIXED_ONE);
    expect(fixedDot(-1, 0, 1, 0)).toBe(-1); // floor, not truncation
    expect(vecDot(vec2(0x7fffffff, 0), vec2(0x7fffffff, 0))).toBe(I32((B(0x7fffffff) * B(0x7fffffff)) >> 16n)); // wraps
  });

  it('match the BigInt reference (each product floored, sum wrapped)', () => {
    for (const [ax, ay, bx, by] of quads(17, 3000) as Array<[number, number, number, number]>) {
      expect(fixedDot(ax, ay, bx, by)).toBe(I32(((B(ax) * B(bx)) >> 16n) + ((B(ay) * B(by)) >> 16n)));
      expect(fixedCross(ax, ay, bx, by)).toBe(I32(((B(ax) * B(by)) >> 16n) - ((B(ay) * B(bx)) >> 16n)));
    }
  });
});

describe('length', () => {
  it('table cases', () => {
    expect(fixedLength(0, 0)).toBe(0);
    expect(fixedLength(toFixed(3), toFixed(4))).toBe(toFixed(5));
    expect(fixedLength(-FIXED_ONE, 0)).toBe(FIXED_ONE);
    expect(fixedLength(1, 1)).toBe(1);
    expect(fixedLength(0x7fffffff, 0)).toBe(0x7fffffff);
    expect(fixedLength(-0x80000000, 0)).toBe(FIXED_MAX); // 2^31 saturates
    expect(fixedLength(0x7fffffff, 0x7fffffff)).toBe(FIXED_MAX);
    expect(vecLength(vec2(toFixed(-6), toFixed(8)))).toBe(toFixed(10));
    expect(vecDistance(vec2(toFixed(1), toFixed(1)), vec2(toFixed(4), toFixed(5)))).toBe(toFixed(5));
  });

  it('is the exact floor root (saturated) against BigInt', () => {
    const cases = [...quads(23, 3000).map((q) => [q[0]!, q[1]!]), ...EDGES.flatMap((x) => EDGES.map((y) => [x, y]))];
    for (const [x, y] of cases as Array<[number, number]>) {
      const ref = isqrtBig(B(x) * B(x) + B(y) * B(y));
      expect(fixedLength(x, y)).toBe(Number(ref > B(FIXED_MAX) ? B(FIXED_MAX) : ref));
    }
  });

  it('compareLength agrees with the exact length', () => {
    for (const [x, y, r] of quads(29, 3000) as Array<[number, number, number]>) {
      const s = B(x) * B(x) + B(y) * B(y);
      const rr = B(r) * B(r);
      expect(compareLength(x, y, r)).toBe(s < rr ? -1 : s > rr ? 1 : 0);
    }
    expect(compareLength(toFixed(3), toFixed(4), toFixed(5))).toBe(0);
  });
});

describe('normalise and clamp', () => {
  it('normalises to within 2 units of length FIXED_ONE, never longer than FIXED_ONE + 1', () => {
    expect(vecNormalize(VEC_ZERO)).toEqual(VEC_ZERO);
    expect(vecNormalize(vec2(toFixed(5), 0))).toEqual(vec2(FIXED_ONE, 0));
    expect(vecNormalize(vec2(0, -1))).toEqual(vec2(0, -FIXED_ONE));
    expect(vecNormalize(vec2(-0x80000000, -0x80000000))).toEqual(vec2(-46341, -46341));
    for (const [x, y] of quads(31, 3000) as Array<[number, number]>) {
      if (x === 0 && y === 0) continue;
      const n = vecNormalize(vec2(x, y));
      const len = isqrtBig(B(n.x) * B(n.x) + B(n.y) * B(n.y));
      expect(Number(len)).toBeGreaterThanOrEqual(FIXED_ONE - 2);
      expect(Number(len)).toBeLessThanOrEqual(FIXED_ONE + 1);
      // Each component within one unit of the true (real-valued) unit vector, floored: compare
      // n·√S with x·2^16 exactly through squares (S = x² + y²).
      const S = B(x) * B(x) + B(y) * B(y);
      for (const [c, v] of [[n.x, x], [n.y, y]] as Array<[number, number]>) {
        const t = B(v) << 16n; // the true component is t / √S
        // floor(t/√S) − 1 ≤ c ≤ floor(t/√S) + 1  ⇔  (c − 1)·√S ≤ t < (c + 2)·√S.
        // sign(k·√S − t), exactly, through squares.
        const cmp = (k: bigint): number => {
          if (k >= 0n && t <= 0n) return k === 0n && t === 0n ? 0 : 1;
          if (k <= 0n && t >= 0n) return k === 0n && t === 0n ? 0 : -1;
          const d = k * k * S - t * t;
          return k > 0n ? Math.sign(Number(d)) : -Math.sign(Number(d));
        };
        expect(cmp(B(c - 1))).toBeLessThanOrEqual(0);
        expect(cmp(B(c + 2))).toBe(1);
      }
    }
    // Tiny vectors are as accurate as long ones.
    expect(vecNormalize(vec2(1, 1))).toEqual(vec2(46340, 46340));
    expect(vecNormalize(vec2(-1, 0))).toEqual(vec2(-FIXED_ONE, 0));
    expect(vecNormalize(vec2(3, 4))).toEqual(vec2(39321, 52428));
  });

  it('clamps long vectors to at most the limit and keeps short ones', () => {
    const v = vec2(toFixed(3), toFixed(4));
    expect(vecClampLength(v, toFixed(10))).toBe(v);
    expect(vecClampLength(v, toFixed(5))).toBe(v);
    const c = vecClampLength(v, toFixed(1));
    expect(c.x).toBeLessThanOrEqual(toFixed(0.6));
    expect(vecLength(c)).toBeLessThanOrEqual(FIXED_ONE);
    expect(vecLength(c)).toBeGreaterThanOrEqual(FIXED_ONE - 3);
    expect(vecClampLength(v, 0)).toEqual(VEC_ZERO);
    for (const [x, y, m] of quads(37, 2000) as Array<[number, number, number]>) {
      const max = m & 0x7fffffff;
      const c2 = vecClampLength(vec2(x, y), max);
      expect(compareLength(c2.x, c2.y, max)).toBeLessThanOrEqual(0);
    }
  });

  it('lands within 3 units of the limit (the old Q16.16 scale factor fell to 0.9155 or 2048 of 2913)', () => {
    expect(vecClampLength(vec2(toFixed(30000), 0), FIXED_ONE)).toEqual(vec2(FIXED_ONE, 0));
    const c = vecClampLength(vec2(67108864, -7470), 2913);
    expect(fixedLength(c.x, c.y)).toBeGreaterThan(2913 - 3);
    expect(compareLength(c.x, c.y, 2913)).toBeLessThanOrEqual(0);
    expect(vecClampLength(vec2(5, 5), -3)).toEqual(VEC_ZERO); // a negative limit counts as 0
    // Every magnitude: never longer than the limit, never more than 3 units short; each component is
    // ⌊|v|·max / ⌈|a|⌉⌋ with v's sign (BigInt reference).
    const cases = [...quads(41, 4000), ...EDGES.flatMap((x) => EDGES.flatMap((y) => EDGES.map((m) => [x, y, m, 0])))];
    for (const [x, y, m] of cases as Array<[number, number, number]>) {
      const max = m & 0x7fffffff;
      const r = vecClampLength(vec2(x, y), max);
      const S = B(x) * B(x) + B(y) * B(y);
      if (S <= B(max) * B(max)) {
        expect(r).toEqual(vec2(x, y));
        continue;
      }
      let len = isqrtBig(S);
      if (len * len !== S) len += 1n;
      const comp = (v: number): number => {
        const q = (B(v < 0 ? -v : v) * B(max)) / len;
        return Number(v < 0 ? -q : q) | 0;
      };
      expect(r).toEqual({ x: comp(x), y: comp(y) });
      // The true length (not floored) lies in (max − 3, max]: compared exactly through squares.
      const R = B(r.x) * B(r.x) + B(r.y) * B(r.y);
      expect(R <= B(max) * B(max)).toBe(true);
      if (max >= 3) expect(R > (B(max) - 3n) ** 2n).toBe(true);
    }
  });
});

describe('the other vector helpers', () => {
  it('add, sub, neg, scale, perp, lerp, equals', () => {
    const a = vec2(toFixed(1.5), toFixed(-2));
    const b = vec2(toFixed(0.5), toFixed(4));
    expect(vecAdd(a, b)).toEqual(vec2(toFixed(2), toFixed(2)));
    expect(vecSub(a, b)).toEqual(vec2(toFixed(1), toFixed(-6)));
    expect(vecNeg(a)).toEqual(vec2(toFixed(-1.5), toFixed(2)));
    expect(vecScale(a, toFixed(2))).toEqual(vec2(toFixed(3), toFixed(-4)));
    expect(vecPerp(vec2(FIXED_ONE, 0))).toEqual(vec2(0, FIXED_ONE));
    expect(vecLerp(a, b, 0)).toEqual(a);
    expect(vecLerp(a, b, FIXED_ONE)).toEqual(b);
    expect(vecLerp(a, b, FIXED_ONE / 2)).toEqual(vec2(toFixed(1), toFixed(1)));
    expect(vecEquals(a, vec2(a.x, a.y))).toBe(true);
    expect(vecEquals(a, b)).toBe(false);
    expect(vecAdd(vec2(0x7fffffff, 0), vec2(1, 0)).x).toBe(-0x80000000); // wraps like int32
    expect(Object.is(vecNeg(VEC_ZERO).x, 0)).toBe(true); // never −0
    expect(Object.is(vec2(-0, 0).x, 0)).toBe(true);
    expect(vecCross(vec2(FIXED_ONE, 0), vec2(0, FIXED_ONE))).toBe(FIXED_ONE);
  });

  it('add, sub, neg, scale, perp and lerp match the BigInt reference (wrapped like int32)', () => {
    const cases = [...quads(43, 3000), ...EDGES.flatMap((x) => EDGES.map((y) => [x, y, -y, x ^ y]))];
    for (const [ax, ay, bx, by] of cases as Array<[number, number, number, number]>) {
      const a = vec2(ax, ay);
      const b = vec2(bx, by);
      const t = (ax ^ by) & 0x1ffff; // 0 … 2 in Q16.16 (extrapolates past b)
      expect(vecAdd(a, b)).toEqual({ x: I32(B(ax) + B(bx)), y: I32(B(ay) + B(by)) });
      expect(vecSub(a, b)).toEqual({ x: I32(B(ax) - B(bx)), y: I32(B(ay) - B(by)) });
      expect(vecNeg(a)).toEqual({ x: I32(-B(ax)), y: I32(-B(ay)) });
      expect(vecPerp(a)).toEqual({ x: I32(-B(ay)), y: ax });
      expect(vecScale(a, by)).toEqual({ x: I32((B(ax) * B(by)) >> 16n), y: I32((B(ay) * B(by)) >> 16n) });
      // Lerp: the difference wraps to int32 first (documented), then the floored product is added.
      const lerp = (p: number, q: number): number => I32(B(p) + ((B(I32(B(q) - B(p))) * B(t)) >> 16n));
      expect(vecLerp(a, b, t)).toEqual({ x: lerp(ax, bx), y: lerp(ay, by) });
    }
    // The extremes: −FIXED_MIN wraps to itself.
    expect(vecNeg(vec2(-0x80000000, 0x7fffffff))).toEqual(vec2(-0x80000000, -0x7fffffff));
    expect(vecPerp(vec2(0, -0x80000000))).toEqual(vec2(-0x80000000, 0));
    expect(vecScale(vec2(0x7fffffff, -0x80000000), FIXED_ONE)).toEqual(vec2(0x7fffffff, -0x80000000));
    expect(vecScale(vec2(-1, 1), 1)).toEqual(vec2(-1, 0)); // floored
  });

  it('rotates and builds directions from the tables', () => {
    expect(vecRotate(vec2(FIXED_ONE, 0), QUARTER_TURN)).toEqual(vec2(0, FIXED_ONE));
    expect(vecRotate(vec2(FIXED_ONE, 0), 2 * QUARTER_TURN)).toEqual(vec2(-FIXED_ONE, 0));
    expect(vecRotate(vec2(toFixed(2), toFixed(3)), 0)).toEqual(vec2(toFixed(2), toFixed(3)));
    expect(vecRotate(vec2(toFixed(2), toFixed(3)), ANGLE_UNITS)).toEqual(vec2(toFixed(2), toFixed(3)));
    expect(vecFromAngle(0)).toEqual(vec2(FIXED_ONE, 0));
    expect(vecFromAngle(QUARTER_TURN * 3, toFixed(2))).toEqual(vec2(0, -toFixed(2)));
    for (let a = 0; a < ANGLE_UNITS; a += 13) {
      const v = vecFromAngle(a);
      expect(v).toEqual(vec2(fixedCos(a), fixedSin(a)));
      const back = vecAngle(v);
      expect(Math.abs((((back - a) & (ANGLE_UNITS - 1)) ^ 2048) - 2048)).toBeLessThanOrEqual(1);
      // Rotation matches the BigInt reference of the formula.
      const p = vec2(toFixed(3.25), toFixed(-1.5));
      const c = B(fixedCos(a));
      const s = B(fixedSin(a));
      expect(vecRotate(p, a)).toEqual({
        x: I32(((B(p.x) * c) >> 16n) - ((B(p.y) * s) >> 16n)),
        y: I32(((B(p.x) * s) >> 16n) + ((B(p.y) * c) >> 16n)),
      });
    }
    expect(vecAngle(VEC_ZERO)).toBe(0);
  });
});
