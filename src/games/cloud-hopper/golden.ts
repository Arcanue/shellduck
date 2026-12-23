/**
 * Cloud Hopper's golden replays: fixed seeds flown by the seeded bots, with the hash of the state
 * pinned after every 10 simulated seconds.
 *
 * Why pin numbers when `checkDeterminism` already replays a run twice? Two runs in one process agree
 * even when both are wrong in the same way. The pins catch the two failures that matter for replays
 * and LAN play (decision D5) and that a same-process check cannot see:
 * - a change to the simulation that alters what a recorded replay does, made without bumping
 *   `CLOUD_HOPPER_SIM_ABI` (so old replays and peers on the old version would silently diverge);
 * - a JavaScript engine that computes differently: the same pins are checked under Node (vitest)
 *   and under Bun's JavaScriptCore in CI (`scripts/harness/sim-golden.ts`), so a `Math` function
 *   whose last bit differs between engines shows up here and not as a LAN desync.
 *
 * Re-pinning is deliberate: when a simulation change is intended, bump the sim ABI in meta.ts and
 * update the hashes below together (`npx tsx scripts/harness/sim-golden.ts --print`).
 */

import type { SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { cloudHopper } from './engine.js';
import { CLOUD_HOPPER_SIM_ABI } from './meta.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly level: 'normal' | 'hard';
  /** Steps to run (at 60 Hz). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** `stateHash` after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
}

/** Steps between two pinned hashes: 10 simulated seconds. */
export const CHECKPOINT_STEPS = 600;

/**
 * The pinned runs: a hard bot that flies through every sky (35 spires, day to night with every fade,
 * three medals), and a normal bot that crashes, takes its result and starts again.
 */
export const CLOUD_HOPPER_GOLDEN: readonly GoldenRun[] = Object.freeze([
  {
    name: 'hard bot, 60 s',
    seed: 0x5eed,
    level: 'hard',
    steps: 3600,
    simAbi: 'cloud-hopper/2',
    hashes: [3803955992, 3300767956, 2058978154, 1500061863, 1278792773, 1396691325],
  },
  {
    name: 'normal bot, 30 s',
    seed: 3,
    level: 'normal',
    steps: 1800,
    simAbi: 'cloud-hopper/2',
    hashes: [2167852623, 1378891358, 3803633005],
  },
]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const seats: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: run.level }];
  const r = runSimulation({ game: cloudHopper, seed: run.seed, steps: run.steps, opts: { seats }, hashEvery: CHECKPOINT_STEPS });
  return r.hashes.map((h) => h.hash);
}

/** Where a replay left its pins. */
export interface GoldenMismatch {
  readonly name: string;
  /** Seconds into the run of the first differing checkpoint, or -1 for an ABI mismatch. */
  readonly atSeconds: number;
  readonly expected: number | string;
  readonly actual: number | string;
}

/** Every pinned run that no longer replays to its hashes (empty when all hold). */
export function checkGolden(runs: readonly GoldenRun[] = CLOUD_HOPPER_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== CLOUD_HOPPER_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: CLOUD_HOPPER_SIM_ABI });
      continue;
    }
    const actual = replayGolden(run);
    const i = actual.findIndex((h, k) => h !== run.hashes[k]);
    if (i >= 0 || actual.length !== run.hashes.length) {
      const k = i >= 0 ? i : Math.min(actual.length, run.hashes.length);
      out.push({ name: run.name, atSeconds: ((k + 1) * CHECKPOINT_STEPS) / 60, expected: run.hashes[k] ?? 'none', actual: actual[k] ?? 'none' });
    }
  }
  return out;
}
