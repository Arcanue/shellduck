/**
 * Four in a Row's golden replays: bots against bots on fixed seeds, with the state hash pinned every
 * 10 simulated seconds. Attract runs (rounds follow one another on their own, attract search
 * budgets) and one vs-ai run with the full play budgets (one round each: in play the next round
 * waits for a person). Same scheme and reasons as cloud-hopper/golden.ts: a rules or search change
 * that alters a recorded match without bumping `FIAR_SIM_ABI`, or a runtime that computes
 * differently, shows up here. Re-pin deliberately with `printGolden()`.
 */

import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { fourInARow } from './engine.js';
import { FIAR_SIM_ABI } from './meta.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly mode: 'attract' | 'vs-ai';
  /** Levels of seat 0 (cream) and seat 1 (plum). */
  readonly levels: readonly [BotLevel, BotLevel];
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
export const FIAR_GOLDEN: readonly GoldenRun[] = Object.freeze([
  {
    name: 'attract: normal vs easy, 60 s',
    seed: 0x4a,
    mode: 'attract',
    levels: ['normal', 'easy'],
    steps: 1800,
    simAbi: 'four-in-a-row/1',
    hashes: [576938058, 898833406, 2510294349, 1614076776, 2368986530, 2717855101],
  },
  {
    name: 'attract: hard vs normal, 60 s',
    seed: 0x1d,
    mode: 'attract',
    levels: ['hard', 'normal'],
    steps: 1800,
    simAbi: 'four-in-a-row/1',
    hashes: [2791144093, 2901423186, 1759037452, 3184465291, 1335434391, 3873029713],
  },
  {
    name: 'vs-ai: hard vs hard, 60 s',
    seed: 0x5e,
    mode: 'vs-ai',
    levels: ['hard', 'hard'],
    steps: 1800,
    simAbi: 'four-in-a-row/1',
    hashes: [1323781476, 4224021898, 32140423, 631598604, 3655235562, 1092904302],
  },
] satisfies GoldenRun[]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const seats: readonly SeatInfo[] = [
    { kind: 'bot', name: 'Cream', level: run.levels[0] },
    { kind: 'bot', name: 'Plum', level: run.levels[1] },
  ];
  const r = runSimulation({ game: fourInARow, seed: run.seed, steps: run.steps, opts: { seats, mode: run.mode }, hashEvery: CHECKPOINT_STEPS });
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
export function checkGolden(runs: readonly GoldenRun[] = FIAR_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== FIAR_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: FIAR_SIM_ABI });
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
export function printGolden(runs: readonly GoldenRun[] = FIAR_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
