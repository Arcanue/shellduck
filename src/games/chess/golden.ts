/**
 * Chess's golden replays: bots against bots on fixed seeds, with the state hash pinned every 10
 * simulated seconds. Two attract runs (games follow one another on their own, attract search
 * budgets) and two vs-ai runs with the full play budgets, one of them on a clock (so the bots'
 * time budgeting and the clocks themselves are pinned too). A rules, search or clock change that
 * alters a recorded match without bumping `CHESS_SIM_ABI`, or a runtime that computes differently,
 * shows up here. Re-pin deliberately with `printGolden()`.
 */

import type { BotLevel, OptionValue, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { chess } from './engine.js';
import { CHESS_SIM_ABI } from './meta.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly mode: 'attract' | 'vs-ai';
  /** Levels of seat 0 and seat 1. */
  readonly levels: readonly [BotLevel, BotLevel];
  /** Match options (side, clock). */
  readonly options?: Readonly<Record<string, OptionValue>>;
  /** Steps to run (at 30 Hz). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** `stateHash` after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
}

/** Steps between two pinned hashes: 10 simulated seconds at 30 Hz. */
export const CHECKPOINT_STEPS = 300;

const HZ = 30;

/** The pinned runs. */
export const CHESS_GOLDEN: readonly GoldenRun[] = Object.freeze<GoldenRun[]>([
  {
    name: 'attract: normal vs easy, 60 s',
    seed: 0x4a,
    mode: 'attract',
    levels: ['normal', 'easy'],
    steps: 1800,
    simAbi: 'chess/1',
    hashes: [2478230958, 1423828967, 3790772212, 1088611708, 1225382036, 2445121666],
  },
  {
    name: 'attract: hard vs normal, 60 s',
    seed: 0x1d,
    mode: 'attract',
    levels: ['hard', 'normal'],
    steps: 1800,
    simAbi: 'chess/1',
    hashes: [3345665268, 2633551508, 1076716368, 1605754229, 3388642235, 359334690],
  },
  {
    name: 'vs-ai: hard vs hard, 60 s',
    seed: 0x5e,
    mode: 'vs-ai',
    levels: ['hard', 'hard'],
    options: { side: 'black' },
    steps: 1800,
    simAbi: 'chess/1',
    hashes: [2069991296, 3338760612, 1179910870, 4055640162, 618619909, 470535526],
  },
  {
    name: 'vs-ai on a 3 minute clock: normal vs hard, 60 s',
    seed: 0x2b,
    mode: 'vs-ai',
    levels: ['normal', 'hard'],
    options: { side: 'random', clock: '3' },
    steps: 1800,
    simAbi: 'chess/1',
    hashes: [373332728, 1187343015, 361237120, 1262720962, 2802229953, 2932014291],
  },
]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const seats: readonly SeatInfo[] = [
    { kind: 'bot', name: 'One', level: run.levels[0] },
    { kind: 'bot', name: 'Two', level: run.levels[1] },
  ];
  const r = runSimulation({ game: chess, seed: run.seed, steps: run.steps, opts: { seats, mode: run.mode, ...(run.options !== undefined ? { options: run.options } : {}) }, hashEvery: CHECKPOINT_STEPS });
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
export function checkGolden(runs: readonly GoldenRun[] = CHESS_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== CHESS_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: CHESS_SIM_ABI });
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
export function printGolden(runs: readonly GoldenRun[] = CHESS_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
