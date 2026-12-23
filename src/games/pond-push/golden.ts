/**
 * Pond Push's golden replays: bots against bots on fixed seeds (attract mode, so planning is short
 * and matches follow one another on their own), with the state hash pinned every 10 simulated
 * seconds. Same scheme and reasons as tic-tac-toe/golden.ts: a rules or physics change that alters a
 * recorded match without bumping `POND_PUSH_SIM_ABI`, or a runtime that computes differently, shows
 * up here. Re-pin deliberately with `printGolden()`.
 */

import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { pondPush } from './engine.js';
import { POND_PUSH_SIM_ABI } from './meta.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  /** Level of each seat (2–4 seats). */
  readonly levels: readonly BotLevel[];
  /** Steps to run (at 30 Hz). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** `canonicalHash` of the whole state after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
}

/** Steps between two pinned hashes: 10 simulated seconds at 30 Hz. */
export const CHECKPOINT_STEPS = 300;
const HZ = 30;

/** The pinned runs: a duel and a four-way melee. */
export const POND_GOLDEN: readonly GoldenRun[] = Object.freeze([
  { name: 'hard vs normal, 60 s', seed: 0x5eed, levels: ['hard', 'normal'], steps: 1800, simAbi: 'pond-push/2', hashes: [1336625414, 3875117590, 957402657, 3415645149, 1927958523, 1550410773] },
  { name: 'four-way melee, 60 s', seed: 0x4444, levels: ['easy', 'normal', 'hard', 'hard'], steps: 1800, simAbi: 'pond-push/2', hashes: [4219397024, 3321156127, 769237059, 2632455892, 623159798, 2156913959] },
]);

/**
 * Pond Push with its desync `hash` taken off, so the pins cover the whole state (every seat's
 * drafts and the mouse included) through `canonicalHash`, not only what LAN peers share.
 */
const { hash: _syncHash, ...FULL_STATE_GAME } = pondPush;

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const seats: readonly SeatInfo[] = run.levels.map((level, i) => ({ kind: 'bot' as const, name: `Bot ${i + 1}`, level }));
  const r = runSimulation({ game: FULL_STATE_GAME, seed: run.seed, steps: run.steps, opts: { seats, mode: 'attract' }, hashEvery: CHECKPOINT_STEPS });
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
export function checkGolden(runs: readonly GoldenRun[] = POND_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== POND_PUSH_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: POND_PUSH_SIM_ABI });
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
export function printGolden(runs: readonly GoldenRun[] = POND_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
