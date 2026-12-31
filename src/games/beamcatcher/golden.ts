/**
 * Beamcatcher's golden replays: fixed seeds flown by the bots, with the hash of the state pinned every
 * 10 simulated seconds. They catch a change to the rules made without a new sim ABI, and a JavaScript
 * engine that computes differently (vitest runs them under Node, scripts/harness/sim-golden.ts also
 * under Bun).
 *
 * A change that is meant: bump BEAMCATCHER_SIM_ABI in meta.ts and take the new hashes from
 * `npx tsx scripts/harness/sim-golden.ts --print`.
 */

import type { SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { beamcatcher } from './engine.js';
import { BEAMCATCHER_SIM_ABI } from './meta.js';

export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly level: 'easy' | 'normal' | 'hard';
  readonly steps: number;
  readonly simAbi: string;
  readonly hashes: readonly number[];
}

export const CHECKPOINT_STEPS = 600;

/** A hard run through flagships of the story, and an easy one that ends and starts over. */
export const BEAMCATCHER_GOLDEN: readonly GoldenRun[] = Object.freeze([
  { name: 'hard bot, 150 s', seed: 7, level: 'hard', steps: 9000, simAbi: 'beamcatcher/1', hashes: [3860434301, 3799391361, 3011104394, 3393947567, 2134963406, 1342482573, 1416216405, 1034992984, 2990023844, 830484450, 1106576007, 253683227, 3650082780, 3100616751, 3448822485] },
  { name: 'easy bot, 120 s', seed: 3, level: 'easy', steps: 7200, simAbi: 'beamcatcher/1', hashes: [3534016542, 3127661248, 1884072253, 2916801045, 956426965, 170368224, 251438998, 1617650631, 4127279834, 437335686, 4116356073, 823788353] },
]);

export function replayGolden(run: GoldenRun): number[] {
  const seats: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: run.level }];
  return runSimulation({ game: beamcatcher, seed: run.seed, steps: run.steps, opts: { seats }, hashEvery: CHECKPOINT_STEPS }).hashes.map((h) => h.hash);
}

export interface GoldenMismatch {
  readonly name: string;
  /** Seconds into the run of the first differing checkpoint, or -1 for an ABI mismatch. */
  readonly atSeconds: number;
  readonly expected: number | string;
  readonly actual: number | string;
}

export function checkGolden(runs: readonly GoldenRun[] = BEAMCATCHER_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== BEAMCATCHER_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: BEAMCATCHER_SIM_ABI });
      continue;
    }
    const actual = replayGolden(run);
    for (let k = 0; k < Math.max(actual.length, run.hashes.length); k++) {
      if (actual[k] === run.hashes[k]) continue;
      out.push({ name: run.name, atSeconds: ((k + 1) * CHECKPOINT_STEPS) / 60, expected: run.hashes[k] ?? 'none', actual: actual[k] ?? 'none' });
      break;
    }
  }
  return out;
}

export const printGolden = (): string[] => BEAMCATCHER_GOLDEN.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
