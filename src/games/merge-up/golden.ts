/**
 * Merge Up's golden replays: fixed seeds played by the seeded bots, with the state hash pinned every
 * 20 simulated seconds (the same scheme as snake/golden.ts).
 *
 * The pins catch what a same-process determinism check cannot: a rules, spawn or undo change that
 * alters what a recorded replay does without bumping `MERGE_UP_SIM_ABI`, and a JavaScript engine that
 * computes differently. Re-pin deliberately: bump the ABI in meta.ts and update the hashes together
 * (`printGolden()` prints the current ones).
 */

import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { mergeUp } from './engine.js';
import { MERGE_UP_SIM_ABI } from './meta.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly level: BotLevel;
  /** Steps to run (at 30 Hz). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** `stateHash` after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
}

/** Steps between two pinned hashes: 20 simulated seconds. */
export const CHECKPOINT_STEPS = 600;

/**
 * The pinned runs: a hard bot deep into a run, a normal bot, and an easy bot that runs out of moves,
 * reports and starts again (a new run reseeds the spawn stream).
 */
export const MERGE_UP_GOLDEN: readonly GoldenRun[] = Object.freeze([
  { name: 'hard bot, 2 min', seed: 0x2048, level: 'hard', steps: 3600, simAbi: 'merge-up/1', hashes: [1105857048, 2039722843, 350737275, 2904860186, 2316302213, 3192902370] },
  { name: 'normal bot, 2 min', seed: 7, level: 'normal', steps: 3600, simAbi: 'merge-up/1', hashes: [420805005, 2693284865, 3316640216, 2750466499, 2854571716, 370322636] },
  { name: 'easy bot, 2 min', seed: 0xe5, level: 'easy', steps: 3600, simAbi: 'merge-up/1', hashes: [2106486934, 4208994001, 2175318889, 736636509, 2982289767, 1122993890] },
]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const seats: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: run.level }];
  const r = runSimulation({ game: mergeUp, seed: run.seed, steps: run.steps, opts: { seats }, hashEvery: CHECKPOINT_STEPS });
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
export function checkGolden(runs: readonly GoldenRun[] = MERGE_UP_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== MERGE_UP_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: MERGE_UP_SIM_ABI });
      continue;
    }
    const actual = replayGolden(run);
    const i = actual.findIndex((h, k) => h !== run.hashes[k]);
    if (i >= 0 || actual.length !== run.hashes.length) {
      const k = i >= 0 ? i : Math.min(actual.length, run.hashes.length);
      out.push({ name: run.name, atSeconds: ((k + 1) * CHECKPOINT_STEPS) / 30, expected: run.hashes[k] ?? 'none', actual: actual[k] ?? 'none' });
    }
  }
  return out;
}

/** The current hashes of every pinned run, one line each (for re-pinning). */
export function printGolden(runs: readonly GoldenRun[] = MERGE_UP_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
