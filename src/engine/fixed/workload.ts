/**
 * The cross-runtime determinism workload (roadmap Phase 4, risk R6): a long, seeded sequence that
 * exercises every function of the fixed-point library, the trig tables, the RNG and the state hash,
 * and folds every result into one digest. Node and Bun must print the same digest
 * (scripts/gate/realtime-hash.mts runs it; src/engine/fixed/cross-runtime.test.ts compares them and
 * pins the golden value). Changing this file changes the golden digest: update it deliberately.
 */

import { ANGLE_UNITS, FIXED_ONE, fixedAtan2, fixedCos, fixedDiv, fixedMul, fixedSin, fixedSqrt } from '../contracts/fixed.js';
import { seedRng, sfc32Next } from '../contracts/rng.js';
import { angleDiff, angleLerp, angleTurnTowards } from './angle.js';
import {
  boxAt,
  circleBoxOverlap,
  circlesOverlap,
  gridHit,
  gridRaycast,
  pointInBox,
  pointInCircle,
  segmentBox,
  segmentHit,
} from './collide.js';
import { StateHasher, digestHex } from './hash.js';
import { fixedClamp, fixedLerp, fixedMulSat, isqrtSumOfSquares } from './scalar.js';
import { compareLength, fixedCross, fixedDot, fixedLength, vec2, vecClampLength, vecNormalize, vecRotate } from './vec.js';

/** The number of operations the gate runs: a million. */
export const WORKLOAD_OPS = 1_000_000;

/** The workload's seed (any fixed value; part of the golden digest). */
export const WORKLOAD_SEED = 0x0d0c_c0de;

/** A 16×16 map for the grid raycasts: a border wall and a scatter of pillars. */
const MAP_SIZE = 16;
const MAP: Uint8Array = (() => {
  const map = new Uint8Array(MAP_SIZE * MAP_SIZE);
  for (let y = 0; y < MAP_SIZE; y++) {
    for (let x = 0; x < MAP_SIZE; x++) {
      const edge = x === 0 || y === 0 || x === MAP_SIZE - 1 || y === MAP_SIZE - 1;
      map[y * MAP_SIZE + x] = edge || (x * 7 + y * 13) % 11 === 0 ? 1 : 0;
    }
  }
  return map;
})();
const solid = (x: number, y: number): boolean => x < 0 || y < 0 || x >= MAP_SIZE || y >= MAP_SIZE || MAP[y * MAP_SIZE + x] === 1;

/** The result of a run. */
export interface WorkloadResult {
  readonly ops: number;
  readonly hex: string;
}

/** Runs `ops` operations from `seed` and returns the digest of every result. */
export function runWorkload(ops: number = WORKLOAD_OPS, seed: number = WORKLOAD_SEED): WorkloadResult {
  const rng = seedRng(seed);
  const h = new StateHasher();
  /** A random int32 with a random magnitude, so small, medium and limit values all occur. */
  const operand = (): number => (sfc32Next(rng) | 0) >> (sfc32Next(rng) % 32);
  const nonZero = (): number => operand() || 1;
  const seg = segmentHit();
  const grid = gridHit();
  for (let i = 0; i < ops; i++) {
    const a = operand();
    const b = operand();
    switch (sfc32Next(rng) % 18) {
      case 0:
        h.i32(fixedMul(a, b));
        break;
      case 1:
        h.i32(fixedDiv(a, nonZero()));
        break;
      case 2:
        h.i32(fixedSqrt(a < 0 ? -(a + 1) : a));
        break;
      case 3:
        h.i32(fixedSin(a)).i32(fixedCos(b));
        break;
      case 4:
        h.i32(fixedAtan2(a, b));
        break;
      case 5:
        h.i32(fixedLength(a, b)).i32(compareLength(a, b, operand()));
        break;
      case 6: {
        const n = vecNormalize(vec2(a, b));
        h.i32(n.x).i32(n.y);
        break;
      }
      case 7:
        h.i32(fixedDot(a, b, operand(), operand())).i32(fixedCross(a, b, operand(), operand()));
        break;
      case 8: {
        const r = vecRotate(vec2(a >> 8, b >> 8), operand());
        h.i32(r.x).i32(r.y);
        break;
      }
      case 9: {
        const c = vecClampLength(vec2(a, b), operand() & 0x7fffffff);
        h.i32(c.x).i32(c.y);
        break;
      }
      case 10:
        h.i32(fixedLerp(a >> 2, b >> 2, operand() & 0x1ffff)).i32(fixedClamp(a, b >> 1, b)).i32(fixedMulSat(a, b));
        break;
      case 11:
        h.i32(angleDiff(a, b)).i32(angleTurnTowards(a, b, operand() & 0x3ff)).i32(angleLerp(a, b, operand() & 0xffff));
        break;
      case 12:
        h.bool(pointInCircle(a >> 4, b >> 4, operand() >> 4, operand() >> 4, operand() & 0x7ffffff));
        h.bool(circlesOverlap(a >> 2, b >> 2, operand() & 0xffffff, operand() >> 2, operand() >> 2, operand() & 0xffffff));
        break;
      case 13: {
        const box = boxAt(a >> 8, b >> 8, operand() & 0xfffff, operand() & 0xfffff);
        h.bool(pointInBox(operand() >> 8, operand() >> 8, box)).bool(circleBoxOverlap(operand() >> 8, operand() >> 8, operand() & 0xfffff, box));
        break;
      }
      case 14: {
        const box = boxAt(a >> 12, b >> 12, operand() & 0x7ffff, operand() & 0x7ffff);
        const hit = segmentBox(operand() >> 12, operand() >> 12, operand() >> 12, operand() >> 12, box, seg);
        h.bool(hit);
        if (hit) h.i32(seg.t).i32(seg.nx).i32(seg.ny);
        break;
      }
      case 15: {
        // A ray from a free cell's interior, in any direction, as a raycaster casts it.
        const ox = (1 + (sfc32Next(rng) % (MAP_SIZE - 2))) * FIXED_ONE + (sfc32Next(rng) & 0xffff);
        const oy = (1 + (sfc32Next(rng) % (MAP_SIZE - 2))) * FIXED_ONE + (sfc32Next(rng) & 0xffff);
        const angle = sfc32Next(rng) % ANGLE_UNITS;
        const hit = gridRaycast(ox, oy, fixedCos(angle), fixedSin(angle), 32 * FIXED_ONE, solid, grid);
        h.bool(hit);
        if (hit) h.i32(grid.cellX).i32(grid.cellY).i32(grid.side).i32(grid.t).i32(grid.x).i32(grid.y);
        break;
      }
      case 16:
        h.u32(isqrtSumOfSquares(a, b));
        break;
      default:
        // A small nested state, built in an order that depends on the stream.
        h.value(sfc32Next(rng) & 1 ? { p: [a, b], q: a / 8, s: `w${b & 0xff}` } : { s: `w${b & 0xff}`, q: a / 8, p: [a, b] });
        break;
    }
  }
  return { ops, hex: digestHex(h.digest()) };
}
