import { describe, expect, it } from 'vitest';
import { ANGLE_UNITS, FIXED_ONE, fixedCos, fixedSin, toFixed } from '../contracts/fixed.js';
import {
  type Box,
  GRID_MAX_STEPS,
  boxAt,
  boxesOverlap,
  circleBoxOverlap,
  circlesOverlap,
  gridHit,
  gridRaycast,
  pointInBox,
  pointInCircle,
  segmentBox,
  segmentHit,
} from './collide.js';

const B = BigInt;
const F = toFixed;

function* int32s(seed: number, count: number): Generator<number> {
  let x = seed | 0;
  for (let i = 0; i < count; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    yield (x | 0) >> (i % 32);
  }
}
const tuples = (seed: number, count: number, n: number): number[][] => {
  const v = [...int32s(seed, count * n)];
  return Array.from({ length: count }, (_, i) => v.slice(n * i, n * i + n));
};

/** ⌊a / b⌋ on BigInt (BigInt division truncates). */
const floorDiv = (a: bigint, b: bigint): bigint => {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
};
const sq = (v: bigint): bigint => v * v;

const BOX: Box = boxAt(F(1), F(2), F(3), F(4)); // [1, 4) × [2, 6)

describe('containment and overlap', () => {
  it('point in box is half-open', () => {
    expect(pointInBox(F(1), F(2), BOX)).toBe(true);
    expect(pointInBox(F(4), F(3), BOX)).toBe(false);
    expect(pointInBox(F(4) - 1, F(6) - 1, BOX)).toBe(true);
    expect(pointInBox(F(1) - 1, F(3), BOX)).toBe(false);
    // Two tiles sharing an edge: a point on it is in exactly one.
    const left = boxAt(0, 0, F(1), F(1));
    const right = boxAt(F(1), 0, F(1), F(1));
    expect([pointInBox(F(1), F(0.5), left), pointInBox(F(1), F(0.5), right)]).toEqual([false, true]);
    // Extreme corners.
    const all: Box = { minX: -0x80000000, minY: -0x80000000, maxX: 0x7fffffff, maxY: 0x7fffffff };
    expect(pointInBox(-0x80000000, -0x80000000, all)).toBe(true);
    expect(pointInBox(0x7fffffff, 0, all)).toBe(false);
  });

  it('point in circle includes the edge; circles touching do not overlap', () => {
    expect(pointInCircle(F(3), F(4), 0, 0, F(5))).toBe(true);
    expect(pointInCircle(F(3), F(4) + 1, 0, 0, F(5))).toBe(false);
    expect(pointInCircle(0, 0, 0, 0, 0)).toBe(true);
    expect(circlesOverlap(0, 0, F(1), F(2), 0, F(1))).toBe(false);
    expect(circlesOverlap(0, 0, F(1), F(2) - 1, 0, F(1))).toBe(true);
    expect(circlesOverlap(-0x80000000, -0x80000000, 0x7fffffff, 0x7fffffff, 0x7fffffff, 0x7fffffff)).toBe(false);
    expect(circlesOverlap(-0x80000000, 0, 0x7fffffff, 0, 0, 1)).toBe(false); // distance 2^31 = sum of radii
    expect(circlesOverlap(-0x80000000, 0, 0x7fffffff, 0, 0, 2)).toBe(true);
  });

  it('match the BigInt reference for every magnitude', () => {
    for (const [px, py, cx, cy, r, r2] of tuples(41, 3000, 6) as Array<[number, number, number, number, number, number]>) {
      const rr = r & 0x7fffffff;
      const rb = r2 & 0x7fffffff;
      const d2 = sq(B(px) - B(cx)) + sq(B(py) - B(cy));
      expect(pointInCircle(px, py, cx, cy, rr)).toBe(d2 <= sq(B(rr)));
      expect(circlesOverlap(px, py, rr, cx, cy, rb)).toBe(d2 < sq(B(rr) + B(rb)));
    }
  });

  it('boxes overlap only on interior points', () => {
    expect(boxesOverlap(BOX, boxAt(F(4), F(2), F(1), F(1)))).toBe(false); // touching on x = 4
    expect(boxesOverlap(BOX, boxAt(F(4) - 1, F(2), F(1), F(1)))).toBe(true);
    expect(boxesOverlap(BOX, boxAt(F(2), F(3), F(1), F(1)))).toBe(true); // inside
    expect(boxesOverlap(BOX, boxAt(0, 0, F(10), F(10)))).toBe(true); // around
    expect(boxesOverlap(BOX, boxAt(F(1), F(6), F(3), F(1)))).toBe(false); // touching on y = 6
  });

  it('boxAt, pointInBox and boxesOverlap match the BigInt reference, wrapping far edges like int32', () => {
    const W = (v: bigint): number => Number(BigInt.asIntN(32, v));
    expect(boxAt(0x7fffffff, 0, 1, 0)).toEqual({ minX: 0x7fffffff, minY: 0, maxX: -0x80000000, maxY: 0 }); // wraps
    expect(boxAt(-0x80000000, -0x80000000, 0x7fffffff, 0x7fffffff)).toEqual({ minX: -0x80000000, minY: -0x80000000, maxX: -1, maxY: -1 });
    expect(boxAt(0, 0, 0, 0)).toEqual({ minX: 0, minY: 0, maxX: 0, maxY: 0 });
    expect(pointInBox(0, 0, boxAt(0, 0, 0, 0))).toBe(false); // an empty box contains nothing
    expect(boxesOverlap(boxAt(0, 0, 0, 0), boxAt(-1, -1, 2, 2))).toBe(false);
    for (const [x, y, w, h, px, py, x2, y2] of tuples(61, 3000, 8) as Array<[number, number, number, number, number, number, number, number]>) {
      const ww = w & 0x7fffffff;
      const hh = h & 0x7fffffff;
      const box = boxAt(x, y, ww, hh);
      expect(box).toEqual({ minX: x, minY: y, maxX: W(B(x) + B(ww)), maxY: W(B(y) + B(hh)) });
      const inRef = B(px) >= B(box.minX) && B(px) < B(box.maxX) && B(py) >= B(box.minY) && B(py) < B(box.maxY);
      expect(pointInBox(px, py, box)).toBe(inRef);
      // Two boxes that do not wrap: overlap iff the open intervals intersect on both axes.
      const a = boxAt(x >> 2, y >> 2, ww >> 2, hh >> 2);
      const b = boxAt(x2 >> 2, y2 >> 2, (px & 0x7fffffff) >> 2, (py & 0x7fffffff) >> 2);
      const overlap1 = (lo1: number, hi1: number, lo2: number, hi2: number): boolean => (B(lo1) > B(lo2) ? B(lo1) : B(lo2)) < (B(hi1) < B(hi2) ? B(hi1) : B(hi2));
      expect(boxesOverlap(a, b)).toBe(overlap1(a.minX, a.maxX, b.minX, b.maxX) && overlap1(a.minY, a.maxY, b.minY, b.maxY));
    }
  });

  it('circle against box: nearest point closer than r', () => {
    expect(circleBoxOverlap(F(2), F(3), F(0.1), BOX)).toBe(true); // centre inside
    expect(circleBoxOverlap(F(5), F(3), F(1), BOX)).toBe(false); // touches the face x = 4
    expect(circleBoxOverlap(F(5), F(3), F(1) + 1, BOX)).toBe(true);
    expect(circleBoxOverlap(F(7), F(10), F(5), BOX)).toBe(false); // corner (4, 6) at distance exactly 5
    expect(circleBoxOverlap(F(7), F(10), F(5) + 1, BOX)).toBe(true);
    for (const [cx, cy, r, x, y, w] of tuples(43, 3000, 6) as Array<[number, number, number, number, number, number]>) {
      const box = boxAt(x >> 1, y >> 1, (w & 0x3fffffff) >> 1, (w & 0x3fffffff) >> 2);
      const rr = r & 0x7fffffff;
      const clamp = (v: number, lo: number, hi: number): bigint => B(v < lo ? lo : v > hi ? hi : v);
      const d2 = sq(B(cx) - clamp(cx, box.minX, box.maxX)) + sq(B(cy) - clamp(cy, box.minY, box.maxY));
      expect(circleBoxOverlap(cx, cy, rr, box)).toBe(d2 < sq(B(rr)));
    }
  });
});

/** A rational num/den on BigInt with den > 0. */
type Q = { n: bigint; d: bigint };
/** Exact comparison of two rationals with positive denominators. */
const cmpQ = (a: Q, b: Q): number => {
  const l = a.n * b.d;
  const r = b.n * a.d;
  return l < r ? -1 : l > r ? 1 : 0;
};

/**
 * segmentBox on BigInt with EXACT rational slab times (no flooring until the reported t): the
 * reference decides hit or miss on the true geometry, so it catches any rounding in the decision.
 */
function segmentBoxRef(ax: number, ay: number, bx: number, by: number, box: Box): { t: number; nx: number; ny: number } | null {
  let enter: Q | null = null;
  let exit: Q | null = null;
  let nx = 0;
  let ny = 0;
  const axes: Array<[number, number, number, number, 'x' | 'y']> = [
    [ax, bx - ax, box.minX, box.maxX, 'x'],
    [ay, by - ay, box.minY, box.maxY, 'y'],
  ];
  for (const [p, d, lo, hi, axis] of axes) {
    if (d === 0) {
      if (p < lo || p > hi) return null;
      continue;
    }
    // (edge − p) / d with the sign moved into the numerator.
    const time = (edge: number): Q => (d > 0 ? { n: B(edge) - B(p), d: B(d) } : { n: B(p) - B(edge), d: -B(d) });
    const near = d > 0 ? time(lo) : time(hi);
    const far = d > 0 ? time(hi) : time(lo);
    if (enter === null || cmpQ(near, enter) > 0) {
      enter = near;
      [nx, ny] = axis === 'x' ? [d > 0 ? -1 : 1, 0] : [0, d > 0 ? -1 : 1];
    }
    if (exit === null || cmpQ(far, exit) < 0) exit = far;
  }
  if (enter === null || exit === null) return { t: 0, nx: 0, ny: 0 };
  if (cmpQ(enter, exit) > 0 || exit.n < 0n || enter.n > enter.d) return null;
  return enter.n < 0n ? { t: 0, nx: 0, ny: 0 } : { t: Number(floorDiv(enter.n << 16n, enter.d)), nx, ny };
}

describe('segmentBox()', () => {
  const out = segmentHit();
  const hit = (ax: number, ay: number, bx: number, by: number, box: Box = BOX): object | null =>
    segmentBox(ax, ay, bx, by, box, out) ? { ...out } : null;

  it('table cases', () => {
    // From the left through the face x = 1, a quarter of the way along.
    expect(hit(0, F(3), F(4), F(3))).toEqual({ t: F(0.25), nx: -1, ny: 0 });
    // From above (smaller y) through y = 2.
    expect(hit(F(2), 0, F(2), F(4))).toEqual({ t: F(0.5), nx: 0, ny: -1 });
    // From the right going left, through x = 4.
    expect(hit(F(6), F(3), F(2), F(3))).toEqual({ t: F(0.5), nx: 1, ny: 0 });
    // Starting inside.
    expect(hit(F(2), F(3), F(10), F(3))).toEqual({ t: 0, nx: 0, ny: 0 });
    // Ending exactly on the face: a hit at t = 1.
    expect(hit(0, F(3), F(1), F(3))).toEqual({ t: FIXED_ONE, nx: -1, ny: 0 });
    // Stopping short of it, passing beside it, pointing away.
    expect(hit(0, F(3), F(1) - 1, F(3))).toBeNull();
    expect(hit(0, F(1), F(10), F(1))).toBeNull();
    expect(hit(0, F(3), -F(4), F(3))).toBeNull();
    // A point (zero-length segment) inside, on the closed edge, and outside.
    expect(hit(F(2), F(3), F(2), F(3))).toEqual({ t: 0, nx: 0, ny: 0 });
    expect(hit(F(4), F(6), F(4), F(6))).toEqual({ t: 0, nx: 0, ny: 0 });
    expect(hit(F(5), F(3), F(5), F(3))).toBeNull();
    // Grazing along the face y = 2 (closed box: touching counts).
    expect(hit(0, F(2), F(10), F(2))).toEqual({ t: Math.floor(FIXED_ONE / 10), nx: -1, ny: 0 }); // floored
    // The int32 extremes.
    expect(hit(-0x80000000, -0x80000000, 0x7fffffff, 0x7fffffff)).toEqual(segmentBoxRef(-0x80000000, -0x80000000, 0x7fffffff, 0x7fffffff, BOX));
  });

  it('misses segments that stop a few raw units short of a face (exact, not floored, decision)', () => {
    // The floored slab time of x = 100001 along dx = 100000 is exactly FIXED_ONE: a floored
    // comparison called this a hit at t = 1.
    expect(hit(0, 0, 100000, 0, boxAt(100001, -65536, 65536, 131072))).toBeNull();
    expect(hit(0, 0, 100001, 0, boxAt(100001, -65536, 65536, 131072))).toEqual({ t: FIXED_ONE, nx: -1, ny: 0 });
    // The same from the far side and along y.
    expect(hit(300000, 0, 200002, 0, boxAt(100000, -10, 100001, 20))).toBeNull();
    expect(hit(0, 0, 0, 100000, boxAt(-10, 100001, 20, 65536))).toBeNull();
    // Diagonal: the slab overlap is a sliver smaller than a floored time step.
    expect(hit(0, 0, 3_000_000, 1_000_001, boxAt(2_999_998, 1_000_000, 10, 10))).toEqual(
      segmentBoxRef(0, 0, 3_000_000, 1_000_001, boxAt(2_999_998, 1_000_000, 10, 10)),
    );
    // Through a corner exactly: both slabs are entered at the same time and the x face is reported.
    expect(hit(0, 0, F(2), F(2), boxAt(F(1), F(1), F(1), F(1)))).toEqual({ t: F(0.5), nx: -1, ny: 0 });
  });

  it('matches the exact reference on segments ending near faces (where flooring used to lie)', () => {
    let x = 0x1badb002;
    const next = (): number => {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return x >>> 0;
    };
    for (let i = 0; i < 20000; i++) {
      const box = boxAt((next() % 2_000_000) - 1_000_000, (next() % 2_000_000) - 1_000_000, (next() % 500_000) + 1, (next() % 500_000) + 1);
      // Aim the end point at a face or a corner, then nudge it by −4…4 raw units on each axis.
      const ex = [box.minX, box.maxX][next() % 2]! + ((next() % 9) - 4);
      const ey = [box.minY, box.maxY, box.minY + ((next() % 1000) | 0)][next() % 3]! + ((next() % 9) - 4);
      const sx = ex + ((next() % 4_000_000) - 2_000_000);
      const sy = ey + ((next() % 4_000_000) - 2_000_000);
      expect(hit(sx, sy, ex, ey, box)).toEqual(segmentBoxRef(sx, sy, ex, ey, box));
    }
  });

  it('matches the BigInt reference on random segments and boxes', () => {
    for (const [ax, ay, bx, by, x, y, s] of tuples(47, 4000, 7) as Array<[number, number, number, number, number, number, number]>) {
      const box = boxAt(x >> 2, y >> 2, (s & 0x3fffffff) >> 1, (s & 0x3fffffff) >> 3);
      expect(hit(ax >> 1, ay >> 1, bx >> 1, by >> 1, box)).toEqual(segmentBoxRef(ax >> 1, ay >> 1, bx >> 1, by >> 1, box));
    }
    // Small coordinates make hits common: check those too.
    for (const [ax, ay, bx, by] of tuples(53, 4000, 4) as Array<[number, number, number, number]>) {
      const s = (v: number): number => (v % (8 * FIXED_ONE)) | 0;
      expect(hit(s(ax), s(ay), s(bx), s(by))).toEqual(segmentBoxRef(s(ax), s(ay), s(bx), s(by), BOX));
    }
  });
});

/** A 10×8 test map ('#' solid), outside the map solid. */
const MAP = [
  '##########', //
  '#........#',
  '#...#....#',
  '#........#',
  '#.....#..#',
  '#........#',
  '#..#.....#',
  '##########',
];
const solid = (x: number, y: number): boolean => y < 0 || y >= MAP.length || x < 0 || x >= MAP[0]!.length || MAP[y]![x] === '#';

/**
 * The reference DDA on BigInt rationals: crossing order and reach decided on the exact times
 * (num·2^16/|d|, cross-multiplied), never on floored ones; only the reported t is floored. Exact
 * ties step x first.
 */
function raycastRef(ox: number, oy: number, dx: number, dy: number, maxT: number, maxSteps = 1024): object | null {
  let cx = ox >> 16;
  let cy = oy >> 16;
  if (solid(cx, cy)) return { cellX: cx, cellY: cy, side: -1, t: 0, x: ox, y: oy };
  const fx = B(dx < 0 ? ox & 0xffff : FIXED_ONE - (ox & 0xffff));
  const fy = B(dy < 0 ? oy & 0xffff : FIXED_ONE - (oy & 0xffff));
  const adx = B(Math.abs(dx));
  const ady = B(Math.abs(dy));
  // Time k of an axis as the fraction num/den (den 0: never).
  const num = (first: bigint, k: number): bigint => (first + B(k) * 65536n) << 16n;
  let kx = 0;
  let ky = 0;
  for (let i = 0; i < maxSteps; i++) {
    const nx = num(fx, kx);
    const ny = num(fy, ky);
    const xFirst = ady === 0n ? true : adx === 0n ? false : nx * ady <= ny * adx;
    if ((xFirst && adx === 0n) || (!xFirst && ady === 0n)) return null;
    const [n, d] = xFirst ? [nx, adx] : [ny, ady];
    if (n > B(maxT) * d) return null;
    const now = n / d;
    if (xFirst) {
      cx += dx < 0 ? -1 : 1;
      kx++;
    } else {
      cy += dy < 0 ? -1 : 1;
      ky++;
    }
    if (solid(cx, cy)) {
      const at = (o: number, dd: number): number => Number(BigInt.asIntN(32, B(o) + ((B(dd) * now) >> 16n)));
      return { cellX: cx, cellY: cy, side: xFirst ? 0 : 1, t: Number(now), x: at(ox, dx), y: at(oy, dy) };
    }
  }
  return null;
}

describe('gridRaycast()', () => {
  const out = gridHit();
  const cast = (ox: number, oy: number, dx: number, dy: number, maxT = F(100), steps?: number): object | null =>
    gridRaycast(ox, oy, dx, dy, maxT, solid, out, steps) ? { ...out } : null;

  it('table cases', () => {
    // East along y = 1.5 from x = 1.5: the wall at x = 9 is 7.5 away.
    expect(cast(F(1.5), F(1.5), FIXED_ONE, 0)).toEqual({ cellX: 9, cellY: 1, side: 0, t: F(7.5), x: F(9), y: F(1.5) });
    // West: the wall cell x = 0, crossed at x = 1.
    expect(cast(F(1.5), F(1.5), -FIXED_ONE, 0)).toEqual({ cellX: 0, cellY: 1, side: 0, t: F(0.5), x: F(1), y: F(1.5) });
    // South along x = 4.5 from y = 1.25: the pillar at (4, 2), crossed at y = 2.
    expect(cast(F(4.5), F(1.25), 0, FIXED_ONE)).toEqual({ cellX: 4, cellY: 2, side: 1, t: F(0.75), x: F(4.5), y: F(2) });
    // North: the border row y = 0, crossed at y = 1.
    expect(cast(F(2.5), F(3.5), 0, -FIXED_ONE)).toEqual({ cellX: 2, cellY: 0, side: 1, t: F(2.5), x: F(2.5), y: F(1) });
    // A non-unit direction scales t: twice as fast, half the time.
    expect(cast(F(1.5), F(1.5), 2 * FIXED_ONE, 0)).toMatchObject({ cellX: 9, t: F(3.75) });
    // Starting inside a wall.
    expect(cast(F(4.5), F(2.5), FIXED_ONE, 0)).toEqual({ cellX: 4, cellY: 2, side: -1, t: 0, x: F(4.5), y: F(2.5) });
    // Exactly through a grid corner: x is stepped first (to (2, 1), free), then y.
    expect(cast(F(1.5), F(1.5), FIXED_ONE, FIXED_ONE, F(100))).toEqual(raycastRef(F(1.5), F(1.5), FIXED_ONE, FIXED_ONE, F(100)));
    // Out of reach: a segment (maxT = FIXED_ONE) to (5, 1.5) hits nothing; to (9.5, 1.5) hits the wall.
    expect(cast(F(1.5), F(1.5), F(3.5), 0, FIXED_ONE)).toBeNull();
    expect(cast(F(1.5), F(1.5), F(8), 0, FIXED_ONE)).toMatchObject({ cellX: 9, t: Math.floor((F(7.5) * FIXED_ONE) / F(8)) });
    // A crossing exactly at maxT counts.
    expect(cast(F(1.5), F(1.5), FIXED_ONE, 0, F(7.5))).toMatchObject({ cellX: 9, t: F(7.5) });
    expect(cast(F(1.5), F(1.5), FIXED_ONE, 0, F(7.5) - 1)).toBeNull();
    // A zero direction never reaches anything; maxSteps bounds the walk.
    expect(cast(F(1.5), F(1.5), 0, 0)).toBeNull();
    expect(cast(F(1.5), F(1.5), FIXED_ONE, 0, F(100), 3)).toBeNull();
    expect(GRID_MAX_STEPS).toBe(1 << 20);
  });

  // Integrator open point (finish): decisions used to be made on floored crossing times.
  it('decides on exact times: a segment one raw unit short of a wall misses, and a near-corner ray visits the right cell first', () => {
    // Reach: the segment from x = 1.5 ends at 589823, one raw unit before the wall line x = 9.
    expect(cast(F(1.5), F(1.5), 491519, 0, FIXED_ONE)).toBeNull();
    expect(cast(F(1.5), F(1.5), 491520, 0, FIXED_ONE)).toMatchObject({ cellX: 9, t: FIXED_ONE, x: F(9) });
    // Order: the true y crossing (50185.05) comes before the x crossing (50185.47); both floor to
    // 50185. Stepping y first enters the pillar row (2, 2); stepping x first walked past it.
    const pillar = (x: number, y: number): boolean => x <= 0 || (x === 2 && y === 2);
    const hit = gridHit();
    expect(gridRaycast(168257, 230310, -48559, -44011, F(40), pillar, hit)).toBe(true);
    expect(hit).toMatchObject({ cellX: 2, cellY: 2, side: 1 });
    expect(cast(168257, 230310, -48559, -44011, F(40))).toEqual(raycastRef(168257, 230310, -48559, -44011, F(40)));
  });

  it('matches the exact reference on rays aimed near grid corners and segments ending near lines', () => {
    let n = 0;
    for (const [a, b, c, d] of tuples(97, 4000, 4) as Array<[number, number, number, number]>) {
      const ox = F(1) + (a % (7 * FIXED_ONE));
      const oy = F(1) + (b % (5 * FIXED_ONE));
      // Directions toward a grid corner, nudged by a few raw units; lengths that end within a few
      // raw units of a line.
      const cornerX = F(1 + (c % 8)) + ((d % 9) - 4);
      const cornerY = F(1 + (d % 6)) + ((c % 9) - 4);
      const dx = cornerX - ox;
      const dy = cornerY - oy;
      if (dx === 0 && dy === 0) continue;
      expect(cast(ox, oy, dx, dy, FIXED_ONE), `${ox},${oy},${dx},${dy}`).toEqual(raycastRef(ox, oy, dx, dy, FIXED_ONE));
      expect(cast(ox, oy, dx, dy, F(40))).toEqual(raycastRef(ox, oy, dx, dy, F(40)));
      n++;
    }
    expect(n).toBeGreaterThan(3000);
  });

  it('matches the BigInt reference DDA for rays in every direction from many origins', () => {
    for (const [a, b, c, d] of tuples(59, 3000, 4) as Array<[number, number, number, number]>) {
      const ox = F(1) + ((a >>> 0) % F(8));
      const oy = F(1) + ((b >>> 0) % F(6));
      const angle = (c >>> 0) % ANGLE_UNITS;
      const len = (d & 0x3ffff) + 1;
      const dx = Number((B(fixedCos(angle)) * B(len)) >> 16n);
      const dy = Number((B(fixedSin(angle)) * B(len)) >> 16n);
      expect(cast(ox, oy, dx, dy, F(40))).toEqual(raycastRef(ox, oy, dx, dy, F(40)));
    }
  });

  it('never skips a solid cell (fine sampling along the ray finds nothing solid before the hit)', () => {
    for (let angle = 0; angle < ANGLE_UNITS; angle += 5) {
      const ox = F(2.3);
      const oy = F(3.7);
      const dx = fixedCos(angle);
      const dy = fixedSin(angle);
      const h = cast(ox, oy, dx, dy, F(40)) as { t: number } | null;
      expect(h).not.toBeNull();
      const stop = h!.t;
      for (let t = 0; t < stop - 256; t += 512) {
        const x = ox + Number((B(dx) * B(t)) >> 16n);
        const y = oy + Number((B(dy) * B(t)) >> 16n);
        expect(solid(x >> 16, y >> 16)).toBe(false);
      }
    }
  });
});
