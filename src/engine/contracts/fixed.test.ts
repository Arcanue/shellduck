import { describe, expect, it } from 'vitest';
import {
  ANGLE_UNITS,
  FIXED_HALF,
  FIXED_ONE,
  QUARTER_TURN,
  fixedAtan2,
  fixedCos,
  fixedDiv,
  fixedFloor,
  fixedFromInt,
  fixedMul,
  fixedRound,
  fixedSin,
  fixedSqrt,
  fromFixed,
  toFixed,
  wrapAngle,
} from './fixed.js';
import { hash32 } from './rng.js';

/** Reference fixedMul with BigInt: floor(a·b / 2^16) wrapped to int32. */
const mulRef = (a: number, b: number): number => Number(BigInt.asIntN(32, (BigInt(a) * BigInt(b)) >> 16n));
/** Reference fixedDiv with BigInt: floor(a·2^16 / b) wrapped to int32 (BigInt division truncates). */
const divRef = (a: number, b: number): number => {
  const n = BigInt(a) << 16n;
  const d = BigInt(b);
  let q = n / d;
  if (n % d !== 0n && (n < 0n) !== (d < 0n)) q -= 1n;
  return Number(BigInt.asIntN(32, q));
};

/** A deterministic int32 stream (xorshift) for property checks. */
function* int32s(seed: number, count: number): Generator<number> {
  let x = seed | 0;
  for (let i = 0; i < count; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    yield x | 0;
  }
}

describe('conversions', () => {
  it('round-trips simple values', () => {
    expect(toFixed(1)).toBe(FIXED_ONE);
    expect(toFixed(0.5)).toBe(FIXED_HALF);
    expect(toFixed(-1.25)).toBe(-81920);
    expect(fromFixed(toFixed(3.75))).toBe(3.75);
    expect(fixedFromInt(-3)).toBe(-3 * FIXED_ONE);
  });

  it('floors and rounds towards the expected integers', () => {
    expect(fixedFloor(toFixed(2.75))).toBe(2);
    expect(fixedFloor(toFixed(-2.25))).toBe(-3);
    expect(fixedRound(toFixed(2.5))).toBe(3);
    expect(fixedRound(toFixed(-2.5))).toBe(-2);
  });
});

/** The int32 limits and their neighbours. */
const LIMITS = [0, 1, -1, 2, -2, FIXED_HALF, -FIXED_HALF, FIXED_ONE, -FIXED_ONE, 0x7fff8000, 0x7fff7fff, 0x7fffffff, 0x7ffffffe, -0x80000000, -0x7fffffff, -0x7fff8000];
/** ⌊a / b⌋ on BigInt (BigInt division truncates). */
const floorDivBig = (a: bigint, b: bigint): bigint => {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
};

describe('conversions at the int32 limits', () => {
  it('fixedFloor and fixedRound are exact for every int32 (FIXED_MAX rounds to 32768, not −32768)', () => {
    expect(fixedFloor(0x7fffffff)).toBe(32767);
    expect(fixedFloor(-0x80000000)).toBe(-32768);
    expect(fixedFloor(-1)).toBe(-1);
    expect(fixedRound(0x7fffffff)).toBe(32768);
    expect(fixedRound(0x7fff8000)).toBe(32768);
    expect(fixedRound(0x7fff7fff)).toBe(32767);
    expect(fixedRound(-0x80000000)).toBe(-32768);
    expect(fixedRound(-FIXED_HALF)).toBe(0); // −0.5 rounds up
    expect(fixedRound(-FIXED_HALF - 1)).toBe(-1);
    for (const a of [...LIMITS, ...int32s(0xf100, 4000)]) {
      expect(fixedFloor(a)).toBe(Number(floorDivBig(BigInt(a), 65536n)));
      expect(fixedRound(a)).toBe(Number(floorDivBig(BigInt(a) + 32768n, 65536n)));
    }
  });

  it('fixedFromInt wraps like int32 outside ±32767', () => {
    expect(fixedFromInt(32767)).toBe(0x7fff0000);
    expect(fixedFromInt(32768)).toBe(-0x80000000);
    expect(fixedFromInt(-32768)).toBe(-0x80000000);
    expect(fixedFromInt(-32769)).toBe(0x7fff0000);
    expect(fixedFromInt(0)).toBe(0);
    for (const n of [...LIMITS, ...int32s(0xf101, 2000)]) expect(fixedFromInt(n)).toBe(Number(BigInt.asIntN(32, BigInt(n) << 16n)));
  });

  it('toFixed rounds half up, never gives −0, and wraps past the range', () => {
    expect(toFixed(32767 + 65535 / 65536)).toBe(0x7fffffff);
    expect(toFixed(-32768)).toBe(-0x80000000);
    expect(toFixed(32768)).toBe(-0x80000000); // wraps
    expect(toFixed(0.5 / 65536)).toBe(1);
    expect(Object.is(toFixed(-0.5 / 65536), 0)).toBe(true); // half up, and +0
    expect(Object.is(toFixed(-1e-9), 0)).toBe(true);
    expect(toFixed(-1.5 / 65536)).toBe(-1);
  });

  it('fixedDiv matches the BigInt reference for every pair of limits (wrapping like int32)', () => {
    for (const a of LIMITS) for (const b of LIMITS) if (b !== 0) expect(fixedDiv(a, b)).toBe(divRef(a, b));
    expect(fixedDiv(-0x80000000, -1)).toBe(0); // 2^47 wraps to 0
    expect(fixedDiv(-0x80000000, -0x80000000)).toBe(FIXED_ONE);
    expect(fixedDiv(0x7fffffff, -0x80000000)).toBe(-FIXED_ONE); // −0.99999… floored
    expect(fixedDiv(-1, 0x7fffffff)).toBe(-1);
    expect(Object.is(fixedDiv(0, -5), 0)).toBe(true);
  });
});

describe('fixedMul()', () => {
  it('multiplies exactly', () => {
    expect(fixedMul(fixedFromInt(3), FIXED_HALF)).toBe(toFixed(1.5));
    expect(fixedMul(toFixed(-2.5), toFixed(4))).toBe(toFixed(-10));
    expect(fixedMul(-1, 1)).toBe(-1); // floor, not truncation
  });

  it('matches a BigInt reference over the whole int32 range, wrapping like int32_t', () => {
    const values = [...int32s(0x1234567, 400)];
    for (let i = 0; i + 1 < values.length; i += 2) {
      const a = values[i] ?? 0;
      const b = values[i + 1] ?? 0;
      expect(fixedMul(a, b)).toBe(mulRef(a, b));
    }
    expect(fixedMul(0x7fffffff, 0x7fffffff)).toBe(mulRef(0x7fffffff, 0x7fffffff));
    expect(fixedMul(-0x80000000, -0x80000000)).toBe(mulRef(-0x80000000, -0x80000000));
  });
});

describe('fixedDiv()', () => {
  it('divides with floor rounding', () => {
    expect(fixedDiv(FIXED_ONE, fixedFromInt(3))).toBe(21845);
    expect(fixedDiv(-FIXED_ONE, fixedFromInt(3))).toBe(-21846);
    expect(fixedDiv(fixedFromInt(7), FIXED_HALF)).toBe(fixedFromInt(14));
  });

  it('matches a BigInt reference', () => {
    const values = [...int32s(0x7654321, 400)];
    for (let i = 0; i + 1 < values.length; i += 2) {
      const a = values[i] ?? 0;
      const b = (values[i + 1] ?? 1) >> (i % 24) || 1;
      expect(fixedDiv(a, b)).toBe(divRef(a, b));
    }
  });

  it('throws on division by zero instead of producing Infinity', () => {
    expect(() => fixedDiv(FIXED_ONE, 0)).toThrow(RangeError);
  });
});

describe('fixedSqrt()', () => {
  it('returns the floor of the square root', () => {
    expect(fixedSqrt(fixedFromInt(4))).toBe(fixedFromInt(2));
    expect(fixedSqrt(fixedFromInt(2))).toBe(92681);
    expect(fixedSqrt(0)).toBe(0);
    expect(fixedSqrt(1)).toBe(256);
    const max = fixedSqrt(0x7fffffff);
    expect(max * max).toBeLessThanOrEqual(0x7fffffff * FIXED_ONE);
    expect((max + 1) * (max + 1)).toBeGreaterThan(0x7fffffff * FIXED_ONE);
  });

  it('rejects negative input', () => {
    expect(() => fixedSqrt(-1)).toThrow(RangeError);
  });
});

describe('trigonometry', () => {
  it('hits the exact values at the cardinal angles', () => {
    expect(fixedSin(0)).toBe(0);
    expect(fixedSin(QUARTER_TURN)).toBe(FIXED_ONE);
    expect(fixedSin(2 * QUARTER_TURN)).toBe(0);
    expect(fixedSin(3 * QUARTER_TURN)).toBe(-FIXED_ONE);
    expect(fixedCos(0)).toBe(FIXED_ONE);
    expect(fixedCos(2 * QUARTER_TURN)).toBe(-FIXED_ONE);
    expect(fixedSin(512)).toBe(46341); // sin 45° · 65536 = 46340.95
  });

  it('stays within one unit of Math.sin everywhere', () => {
    for (let a = 0; a < ANGLE_UNITS; a++) {
      const exact = Math.sin((a / ANGLE_UNITS) * 2 * Math.PI) * FIXED_ONE;
      expect(Math.abs(fixedSin(a) - exact)).toBeLessThanOrEqual(1);
    }
  });

  it('wraps negative and large angles', () => {
    expect(fixedSin(-QUARTER_TURN)).toBe(-FIXED_ONE);
    expect(fixedSin(ANGLE_UNITS + 100)).toBe(fixedSin(100));
    expect(wrapAngle(-1)).toBe(ANGLE_UNITS - 1);
  });

  it('builds the same table on every machine (golden hash)', () => {
    const bytes = new DataView(new ArrayBuffer(ANGLE_UNITS * 4));
    for (let a = 0; a < ANGLE_UNITS; a++) bytes.setInt32(a * 4, fixedSin(a), true);
    expect(hash32(new Uint8Array(bytes.buffer))).toBe(GOLDEN_SIN_HASH);
  });

  it('inverts sin and cos with fixedAtan2 to within one unit', () => {
    for (let a = 0; a < ANGLE_UNITS; a += 7) {
      const back = fixedAtan2(fixedSin(a), fixedCos(a));
      const diff = Math.abs(((back - a + ANGLE_UNITS / 2) & (ANGLE_UNITS - 1)) - ANGLE_UNITS / 2);
      expect(diff).toBeLessThanOrEqual(1);
    }
    expect(fixedAtan2(0, 0)).toBe(0);
    expect(fixedAtan2(0, -FIXED_ONE)).toBe(2 * QUARTER_TURN);
    expect(fixedAtan2(-FIXED_ONE, 0)).toBe(3 * QUARTER_TURN);
  });

  it('fixedAtan2 handles the int32 limits and stays within one unit of the true angle', () => {
    expect(fixedAtan2(0, 0x7fffffff)).toBe(0);
    expect(fixedAtan2(0x7fffffff, 0)).toBe(QUARTER_TURN);
    expect(fixedAtan2(-0x80000000, 0)).toBe(3 * QUARTER_TURN);
    expect(fixedAtan2(0, -0x80000000)).toBe(2 * QUARTER_TURN);
    expect(fixedAtan2(-0x80000000, -0x80000000)).toBe(5 * (QUARTER_TURN / 2));
    expect(fixedAtan2(0x7fffffff, 0x7fffffff)).toBe(QUARTER_TURN / 2);
    expect(fixedAtan2(1, 1)).toBe(QUARTER_TURN / 2);
    const values = [...int32s(0x5eed, 4000)];
    for (let i = 0; i + 1 < values.length; i += 2) {
      const y = (values[i] ?? 0) >> (i % 31);
      const x = (values[i + 1] ?? 0) >> ((i * 7) % 31);
      if (x === 0 && y === 0) continue;
      // The test may use a float reference; the library may not.
      const exact = ((Math.atan2(y, x) / (2 * Math.PI)) * ANGLE_UNITS + ANGLE_UNITS) % ANGLE_UNITS;
      const got = fixedAtan2(y, x);
      expect(got).toBeGreaterThanOrEqual(0);
      expect(got).toBeLessThan(ANGLE_UNITS);
      const err = Math.abs(((got - exact + ANGLE_UNITS * 1.5) % ANGLE_UNITS) - ANGLE_UNITS / 2);
      expect(err).toBeLessThanOrEqual(1);
    }
  });

  it('fixedSqrt is exact at the edges', () => {
    const ref = (a: number): number => {
      const n = BigInt(a) << 16n;
      let x = n;
      let y = (x + 1n) / 2n;
      while (y < x) {
        x = y;
        y = (x + n / x) / 2n;
      }
      return Number(n < 2n ? n : x);
    };
    for (const a of [0, 1, 2, 3, FIXED_HALF, FIXED_ONE - 1, FIXED_ONE, FIXED_ONE + 1, 0x7ffffffe, 0x7fffffff]) expect(fixedSqrt(a)).toBe(ref(a));
    expect(fixedSqrt(0x7fffffff)).toBe(11863283); // √32768 · 65536 = 11863283.2
  });
});

/*
 * An independent BigInt reference for the trigonometry: π from Machin's formula (not the library's
 * literal), sin and cos by their Taylor series over the whole turn (not the quarter-wave table),
 * at a 2^128 scale.
 */
const REF_SCALE = 1n << 128n;
const arctanInv = (n: bigint): bigint => {
  // atan(1/n) · REF_SCALE = Σ (−1)^k / ((2k+1)·n^(2k+1))
  let power = REF_SCALE / n;
  let sum = power;
  const n2 = n * n;
  for (let k = 1n; power !== 0n; k++) {
    power /= n2;
    sum += (k % 2n === 0n ? 1n : -1n) * (power / (2n * k + 1n));
  }
  return sum;
};
const PI_REF = 16n * arctanInv(5n) - 4n * arctanInv(239n);
/** [sin, cos] × REF_SCALE of `units` angle units (0 ≤ units < 4096). */
const sinCosRef = (units: number): [bigint, bigint] => {
  const x = (BigInt(units) * 2n * PI_REF) / 4096n;
  const x2 = (x * x) / REF_SCALE;
  let sinTerm = x;
  let sinSum = x;
  let cosTerm = REF_SCALE;
  let cosSum = REF_SCALE;
  for (let k = 1n; k <= 90n; k++) {
    sinTerm = -(sinTerm * x2) / REF_SCALE / (2n * k * (2n * k + 1n));
    cosTerm = -(cosTerm * x2) / REF_SCALE / ((2n * k - 1n) * (2n * k));
    sinSum += sinTerm;
    cosSum += cosTerm;
  }
  return [sinSum, cosSum];
};
const REF_TABLE = Array.from({ length: ANGLE_UNITS }, (_, a) => sinCosRef(a));

describe('trigonometry against the BigInt reference', () => {
  it('every fixedSin and fixedCos entry is the nearest Q16.16 value of the true sine and cosine', () => {
    const nearest = (v: bigint): number => Number(floorDivBig(v * 65536n + REF_SCALE / 2n, REF_SCALE));
    for (let a = 0; a < ANGLE_UNITS; a++) {
      const [s, c] = REF_TABLE[a]!;
      expect(fixedSin(a)).toBe(nearest(s));
      expect(fixedCos(a)).toBe(nearest(c));
      // No entry is within 2^-20 of a rounding tie, so "nearest" is unambiguous.
      const frac = ((s * 65536n) % REF_SCALE + REF_SCALE) % REF_SCALE;
      const fromHalf = frac > REF_SCALE / 2n ? frac - REF_SCALE / 2n : REF_SCALE / 2n - frac;
      expect(fromHalf > REF_SCALE >> 20n).toBe(true);
    }
  });

  it('fixedAtan2 lies within one unit of the true angle (exact cross-product test on BigInt)', () => {
    /** (x, y) lies in the 2-unit arc [g − 1, g + 1]: towards +y of ray g − 1 and not past ray g + 1. */
    const within = (g: number, y: number, x: number): boolean => {
      const [s1, c1] = REF_TABLE[(g - 1) & (ANGLE_UNITS - 1)]!;
      const [s2, c2] = REF_TABLE[(g + 1) & (ANGLE_UNITS - 1)]!;
      const X = BigInt(x);
      const Y = BigInt(y);
      return c1 * Y - s1 * X >= 0n && X * s2 - Y * c2 >= 0n;
    };
    const values = [...LIMITS, ...int32s(0xa7a2, 6000)];
    for (let i = 0; i < values.length; i++) {
      const y = values[i]! >> (i % 31);
      const x = values[(i * 7 + 1) % values.length]! >> ((i * 3) % 31);
      if (x === 0 && y === 0) continue;
      expect(within(fixedAtan2(y, x), y, x)).toBe(true);
    }
    for (const y of LIMITS) for (const x of LIMITS) if (x !== 0 || y !== 0) expect(within(fixedAtan2(y, x), y, x)).toBe(true);
    // Exact directions of the table come back to within one unit too.
    for (let a = 0; a < ANGLE_UNITS; a++) expect(within(fixedAtan2(fixedSin(a), fixedCos(a)), fixedSin(a), fixedCos(a))).toBe(true);
  });
});

/** hash32 of fixedSin over one turn. Changing it changes every netplay game's `simAbi`. */
const GOLDEN_SIN_HASH = 2042330326;
