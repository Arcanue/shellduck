/**
 * The deterministic maths of real-time games: Q16.16 fixed point (contracts/fixed.ts, re-exported
 * here), vectors, angles, collision tests, a grid raycast and a state hash. Everything gives the same
 * bits on every machine and runtime (Node 22/24/26, Bun; x64, arm64): the cross-runtime gate
 * (scripts/gate/realtime-hash.mts, cross-runtime.test.ts) proves it on a million-operation run.
 *
 * HOW TO WRITE A DETERMINISTIC SIMULATION WITH IT
 *
 * 1. Keep all simulation state as integers: positions, velocities and timers as Fixed (Q16.16 int32;
 *    1.0 = FIXED_ONE = 65536), angles as Angle (4096 units per turn), counters as frame counts. Put it
 *    in plain objects or, better for rollback, Int32Arrays.
 * 2. Make Fixed values with `fixedFromInt(n)`, `toFixed(literal)` for constants, or arithmetic on
 *    other Fixed values. Add and subtract with `(a + b) | 0`; multiply with `fixedMul` (never `a * b`
 *    on two Fixed values), divide with `fixedDiv`, take roots with `fixedSqrt` and `fixedLength`.
 * 3. Take sin, cos and atan2 from `fixedSin`, `fixedCos`, `fixedAtan2` (tables) and build directions
 *    with `vecFromAngle`; turn with `angleTurnTowards` and compare headings with `angleDiff`.
 * 4. Test ranges with `compareLength` / `pointInCircle` / `circlesOverlap` (exact, no square root),
 *    boxes with `pointInBox` / `boxesOverlap` / `circleBoxOverlap`, sweeps with `segmentBox`, and
 *    walls and lines of sight with `gridRaycast`. Reuse their `out` objects in hot loops.
 * 5. Randomness only from the seeded sfc32 in the state (contracts/rng.ts).
 * 6. Hash the state with `hashState` (plain values) or a `StateHasher` fed in a fixed order (typed
 *    arrays): the rollback sync-test and the turn-based hash exchange compare these digests.
 * 7. Convert to floats (`fromFixed`, `angleToDegrees`) only in `render`, and never feed them back.
 *
 * WHAT TO AVOID inside `init` and `step`
 *
 * - `Math.sin`, `cos`, `tan`, `atan2`, `pow`, `exp`, `log`, `hypot`, `cbrt` and the `**` operator:
 *   their results are left to each engine and differ between Node versions and Bun. (`Math.floor`,
 *   `Math.imul`, `Math.abs`, `Math.min`/`max` and `+ − × ÷` on integers are exact; this module uses
 *   nothing else.)
 * - Floats in state, `toFixed`/`Math.round` on computed values, `Number.prototype.toFixed`, `Intl`.
 * - `Math.random`, `Date.now`, `performance.now`, timers or anything that reads the outside world.
 * - Iterating Maps, Sets or objects filled in network-arrival or other non-simulation order; sorting
 *   with a comparator that is not total.
 * - Plain `*` of two Fixed values (it loses the low bits beyond 2^53) and `/` without a floor.
 * - Values outside the documented ranges: sums of positions wrap like int32 beyond ±32767, so keep
 *   world coordinates within ±16383 units and velocities well below that.
 *
 * Changing a table, a rounding rule or the hash encoding changes replays and peers: bump every
 * affected game's `simAbi` and update the golden values in the tests.
 */

export * from '../contracts/fixed.js';
export * from './angle.js';
export * from './collide.js';
export * from './hash.js';
export * from './scalar.js';
export * from './vec.js';
