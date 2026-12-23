/**
 * Quack Bluff's golden replays: bots against bots on fixed seeds (attract mode, so matches follow one
 * another on their own), with the state hash pinned every 10 simulated seconds. Same scheme and
 * reasons as tic-tac-toe/golden.ts: a rules or bot change that alters a recorded match without
 * bumping `QB_SIM_ABI`, or a runtime that computes differently, shows up here. Re-pin deliberately
 * with `printGolden()`.
 */

import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { quackBluff } from './engine.js';
import { QB_SIM_ABI } from './meta.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  /** Level of each host bot seat. */
  readonly levels: readonly BotLevel[];
  /** Players at the table (more than the seats: house ducks fill the rest). */
  readonly table: number;
  /** Steps to run (at 30 Hz). */
  readonly steps: number;
  readonly simAbi: string;
  /** `stateHash` after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
}

/** Steps between two pinned hashes: 10 simulated seconds at 30 Hz. */
export const CHECKPOINT_STEPS = 300;
const HZ = 30;

export const QB_GOLDEN: readonly GoldenRun[] = Object.freeze([
  { name: 'two ducks, hard vs easy, 90 s', seed: 0x2d, levels: ['hard', 'easy'], table: 2, steps: 2700, simAbi: 'quack-bluff/3', hashes: [4213736403, 690521404, 4052156996, 3452945569, 2717438498, 1291565104, 226088171, 706466773, 2586999667] },
  { name: 'four ducks, mixed levels, 90 s', seed: 0x4d, levels: ['easy', 'normal', 'hard', 'normal'], table: 4, steps: 2700, simAbi: 'quack-bluff/3', hashes: [948215360, 1135851224, 1409306921, 4162101869, 611479329, 374175536, 2331686647, 101134718, 2208310841] },
  { name: 'six ducks, all normal, 90 s', seed: 0x6d, levels: ['normal', 'normal', 'normal', 'normal', 'normal', 'normal'], table: 6, steps: 2700, simAbi: 'quack-bluff/3', hashes: [656422703, 487747464, 3988300059, 3447355941, 3420155126, 4226012646, 3832533301, 251123134, 2512559527] },
  { name: 'two seats and three house ducks, 90 s', seed: 0x5e, levels: ['hard', 'hard'], table: 5, steps: 2700, simAbi: 'quack-bluff/3', hashes: [721943156, 237040751, 2407298649, 1209119062, 1007382504, 2440838482, 3767476728, 221191051, 619318129] },
]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const seats: readonly SeatInfo[] = run.levels.map((level, i) => ({ kind: 'bot', name: `Bot ${i + 1}`, level }));
  const r = runSimulation({ game: quackBluff, seed: run.seed, steps: run.steps, opts: { seats, mode: 'attract', options: { table: run.table } }, hashEvery: CHECKPOINT_STEPS });
  return r.hashes.map((h) => h.hash);
}

/** Where a replay left its pins. */
export interface GoldenMismatch {
  readonly name: string;
  readonly atSeconds: number;
  readonly expected: number | string;
  readonly actual: number | string;
}

/** Every pinned run that no longer replays to its hashes (empty when all hold). */
export function checkGolden(runs: readonly GoldenRun[] = QB_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== QB_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: QB_SIM_ABI });
      continue;
    }
    const actual = replayGolden(run);
    const i = actual.findIndex((h, k) => h !== run.hashes[k]);
    if (i >= 0 || actual.length !== run.hashes.length) {
      const k = i >= 0 ? i : Math.min(actual.length, run.hashes.length);
      out.push({ name: run.name, atSeconds: ((k + 1) * CHECKPOINT_STEPS) / HZ, expected: run.hashes[k] ?? 'none', actual: actual[k] ?? 'none' });
    }
  }
  return out;
}

/** The current hashes of every pinned run, one line each (for re-pinning). */
export function printGolden(runs: readonly GoldenRun[] = QB_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
