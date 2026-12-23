/**
 * Block Drop's golden replays: fixed seeds played by the seeded bots, with the state hash pinned
 * after every 10 simulated seconds (the same scheme as snake/golden.ts and cloud-hopper/golden.ts).
 *
 * The pins catch what a same-process determinism check cannot: a rules or juice change that alters
 * what a recorded replay does without bumping `BLOCK_DROP_SIM_ABI`, and a JavaScript engine that
 * computes differently (vitest checks them under Node). Re-pin deliberately: bump the ABI in meta.ts
 * and update the hashes together (`printGolden()` prints the current ones).
 */

import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { blockDrop } from './engine.js';
import { BLOCK_DROP_SIM_ABI } from './meta.js';
import { INPUT } from './module-keymap.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly level: BotLevel;
  /**
   * 'bot' (default): the seat is a bot at `level`. 'dropper': a scripted player who drops every
   * piece where it appears every DROPPER_EVERY steps, so the pond fills, the run ends and restarts.
   */
  readonly driver?: 'bot' | 'dropper';
  /** Steps to run (at 60 Hz). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** `stateHash` after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
}

/** Steps between two pinned hashes: 10 simulated seconds. */
export const CHECKPOINT_STEPS = 600;
/** The dropper's rhythm, in steps. */
export const DROPPER_EVERY = 10;

/**
 * The pinned runs: a hard bot deep into the speed table (clears, chains, levels), a normal bot, and
 * an easy bot that sinks by hand and slips now and then.
 */
export const BLOCK_DROP_GOLDEN: readonly GoldenRun[] = Object.freeze([
  { name: 'hard bot, 90 s', seed: 0xb10c, level: 'hard', steps: 5400, simAbi: 'block-drop/1', hashes: [389553993, 2326623138, 2222796556, 3510661193, 659583262, 4180372903, 1502451579, 4189783401, 2893141844] },
  { name: 'normal bot, 60 s', seed: 7, level: 'normal', steps: 3600, simAbi: 'block-drop/1', hashes: [811549630, 521300162, 3501133113, 3907764045, 3409564947, 3210841475] },
  { name: 'easy bot, 60 s', seed: 0xe5, level: 'easy', steps: 3600, simAbi: 'block-drop/1', hashes: [1244997535, 4210615084, 378340484, 1124850451, 1509395243, 1004224633] },
  { name: 'dropper, 60 s (fills, ends, restarts)', seed: 0xd0, level: 'normal', driver: 'dropper', steps: 3600, simAbi: 'block-drop/1', hashes: [622346027, 3892149416, 1033086744, 715589308, 506133938, 1410639782] },
]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  if (run.driver === 'dropper') {
    const seats: readonly SeatInfo[] = [{ kind: 'local', name: 'Dropper' }];
    const r = runSimulation({
      game: blockDrop,
      seed: run.seed,
      steps: run.steps,
      opts: { seats },
      inputs: (frame) => (frame % DROPPER_EVERY === 0 ? [{ player: 0, input: INPUT.drop }] : undefined),
      hashEvery: CHECKPOINT_STEPS,
    });
    return r.hashes.map((h) => h.hash);
  }
  const seats: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: run.level }];
  const r = runSimulation({ game: blockDrop, seed: run.seed, steps: run.steps, opts: { seats }, hashEvery: CHECKPOINT_STEPS });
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
export function checkGolden(runs: readonly GoldenRun[] = BLOCK_DROP_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== BLOCK_DROP_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: BLOCK_DROP_SIM_ABI });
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

/** The current hashes of every pinned run, one line each (for re-pinning). */
export function printGolden(runs: readonly GoldenRun[] = BLOCK_DROP_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
