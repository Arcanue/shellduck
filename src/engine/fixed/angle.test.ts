import { describe, expect, it } from 'vitest';
import { ANGLE_UNITS, FIXED_ONE, QUARTER_TURN } from '../contracts/fixed.js';
import { EIGHTH_TURN, HALF_TURN, angleDiff, angleFromDegrees, angleLerp, angleToDegrees, angleTurnTowards } from './angle.js';

/** The BigInt-free reference: the representative of (to − from) mod 4096 in [−2048, 2047]. */
const diffRef = (from: number, to: number): number => {
  let d = (to - from) % ANGLE_UNITS;
  if (d < -HALF_TURN) d += ANGLE_UNITS;
  if (d >= HALF_TURN) d -= ANGLE_UNITS;
  return d | 0; // no −0
};

const EDGES = [0, 1, -1, QUARTER_TURN, HALF_TURN, HALF_TURN - 1, HALF_TURN + 1, ANGLE_UNITS - 1, ANGLE_UNITS, 0x7fffffff, -0x80000000, 123456789];

describe('angleDiff()', () => {
  it('is the signed short way, half a turn being −2048', () => {
    expect(angleDiff(0, 10)).toBe(10);
    expect(angleDiff(10, 0)).toBe(-10);
    expect(angleDiff(4090, 5)).toBe(11);
    expect(angleDiff(5, 4090)).toBe(-11);
    expect(angleDiff(0, HALF_TURN)).toBe(-HALF_TURN);
    expect(angleDiff(HALF_TURN, 0)).toBe(-HALF_TURN);
    expect(angleDiff(0, HALF_TURN - 1)).toBe(HALF_TURN - 1);
    expect(angleDiff(-0x80000000, 0x7fffffff)).toBe(diffRef(-0x80000000, 0x7fffffff));
  });

  it('matches the reference for every pair of edge angles and a sweep', () => {
    for (const a of EDGES) for (const b of EDGES) expect(angleDiff(a, b)).toBe(diffRef(a, b));
    for (let a = -5000; a < 5000; a += 37) for (let b = -5000; b < 5000; b += 41) expect(angleDiff(a, b)).toBe(diffRef(a, b));
  });
});

describe('angleTurnTowards()', () => {
  it('steps the short way and stops on the target', () => {
    expect(angleTurnTowards(0, 100, 30)).toBe(30);
    expect(angleTurnTowards(0, 4000, 30)).toBe(ANGLE_UNITS - 30);
    expect(angleTurnTowards(4090, 10, 100)).toBe(10);
    expect(angleTurnTowards(10, 10, 5)).toBe(10);
    expect(angleTurnTowards(0, 100, 0)).toBe(0);
    expect(angleTurnTowards(-1, 1, 1)).toBe(0);
    for (const a of EDGES) {
      for (const b of EDGES) {
        const r = angleTurnTowards(a, b, 7);
        expect(r).toBeGreaterThanOrEqual(0);
        expect(r).toBeLessThan(ANGLE_UNITS);
        const d = diffRef(a, b);
        if (Math.abs(d) <= 7) expect(r).toBe(b & (ANGLE_UNITS - 1));
        else expect(diffRef(a, r)).toBe(Math.sign(d) * 7);
      }
    }
  });
});

/** A deterministic int32 stream (xorshift) for property checks. */
function* int32s(seed: number, count: number): Generator<number> {
  let x = seed | 0;
  for (let i = 0; i < count; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    yield (x | 0) >> (i % 32);
  }
}
/** (v mod 4096) in [0, 4096) on BigInt. */
const wrapRef = (v: bigint): number => Number(((v % 4096n) + 4096n) % 4096n);
/** angleDiff on BigInt: the representative of (to − from) mod 4096 in [−2048, 2047]. */
const diffBig = (from: number, to: number): bigint => {
  const d = BigInt(wrapRef(BigInt(to) - BigInt(from)));
  return d >= 2048n ? d - 4096n : d;
};

describe('angle helpers against the BigInt reference', () => {
  const values = [...EDGES, ...int32s(0x51ed, 4000)];

  it('angleTurnTowards: the step clamped to ±maxStep, the result wrapped', () => {
    for (let i = 0; i < values.length; i++) {
      const a = values[i]!;
      const b = values[(i * 7 + 1) % values.length]!;
      for (const m of [0, 1, (values[(i * 3 + 2) % values.length]! >>> 0) % 4097, HALF_TURN, ANGLE_UNITS]) {
        const d = diffBig(a, b);
        const M = BigInt(m);
        const step = d > M ? M : d < -M ? -M : d;
        expect(angleTurnTowards(a, b, m)).toBe(wrapRef(BigInt(a) + step));
      }
    }
  });

  it('angleLerp: a + ⌊diff·t⌋ (t in [0, FIXED_ONE]), wrapped', () => {
    for (let i = 0; i < values.length; i++) {
      const a = values[i]!;
      const b = values[(i * 5 + 3) % values.length]!;
      for (const t of [0, 1, FIXED_ONE - 1, FIXED_ONE, (values[(i * 11 + 4) % values.length]! >>> 0) % (FIXED_ONE + 1)]) {
        const step = (diffBig(a, b) * BigInt(t)) >> 16n; // floor
        expect(angleLerp(a, b, t)).toBe(wrapRef(BigInt(a) + step));
      }
    }
  });

  it('angleFromDegrees: nearest of deg·4096/360 for every int32 degree count', () => {
    for (const deg of [...values, 180, -180, 359, -359, 0x7fffffff, -0x80000000, 0x7fffffff - 359]) {
      const d = ((BigInt(deg) % 360n) + 360n) % 360n;
      // round(d·4096/360) = ⌊(2·d·4096 + 360) / 720⌋ (never a tie: 4096·d/360 has no .5).
      expect(angleFromDegrees(deg)).toBe(wrapRef((2n * d * 4096n + 360n) / 720n));
    }
  });
});

describe('angleLerp()', () => {
  it('goes the short way and hits both ends', () => {
    expect(angleLerp(100, 200, 0)).toBe(100);
    expect(angleLerp(100, 200, FIXED_ONE)).toBe(200);
    expect(angleLerp(100, 200, FIXED_ONE / 2)).toBe(150);
    expect(angleLerp(4000, 100, FIXED_ONE / 2)).toBe(2); // 4000 + 98, across 0
    expect(angleLerp(100, 4000, FIXED_ONE / 2)).toBe(2); // 100 − 98
    expect(angleLerp(0, 3, FIXED_ONE / 2)).toBe(1); // floored
    expect(angleLerp(3, 0, FIXED_ONE / 2)).toBe(1); // floored towards −∞: 3 + (−1.5) → 1
    for (const a of EDGES) for (const b of EDGES) expect(angleLerp(a, b, FIXED_ONE)).toBe(b & (ANGLE_UNITS - 1));
  });
});

describe('degrees', () => {
  it('converts whole degrees with rounding and wraps', () => {
    expect(angleFromDegrees(0)).toBe(0);
    expect(angleFromDegrees(90)).toBe(QUARTER_TURN);
    expect(angleFromDegrees(45)).toBe(EIGHTH_TURN);
    expect(angleFromDegrees(360)).toBe(0);
    expect(angleFromDegrees(-90)).toBe(3 * QUARTER_TURN);
    expect(angleFromDegrees(1)).toBe(11); // 11.38
    expect(angleFromDegrees(359)).toBe(4085); // 4084.62
    expect(angleFromDegrees(-0x80000000)).toBe(angleFromDegrees(-0x80000000 % 360));
    for (let d = -720; d <= 720; d++) {
      const exact = ((((d % 360) + 360) % 360) * 4096) / 360;
      expect(angleFromDegrees(d)).toBe(Math.round(exact) & (ANGLE_UNITS - 1));
    }
    expect(angleToDegrees(QUARTER_TURN)).toBe(90);
    expect(angleToDegrees(-QUARTER_TURN)).toBe(270);
  });
});
