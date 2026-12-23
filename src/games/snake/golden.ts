/**
 * Snake's golden replays: fixed seeds played by the seeded bots, with the state hash pinned after
 * every 10 simulated seconds (the same scheme as cloud-hopper/golden.ts).
 *
 * The pins catch what a same-process determinism check cannot: a rules or juice change that alters
 * what a recorded replay does without bumping `SNAKE_SIM_ABI`, and a JavaScript engine that computes
 * differently (vitest checks them under Node; `npx tsx` / `bun` on scripts that import this file check
 * them elsewhere). Re-pin deliberately: bump the ABI in meta.ts and update the hashes together
 * (`printGolden()` prints the current ones).
 */

import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { snake } from './engine.js';
import { SNAKE_SIM_ABI } from './meta.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly level: BotLevel;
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
 * The pinned runs: a hard bot through several levels (stones, golden apples, speed-ups), a normal
 * bot and an easy bot that crash, report and start again (restart reseeds the garden).
 */
export const SNAKE_GOLDEN: readonly GoldenRun[] = Object.freeze([
  {
    name: 'hard bot, 90 s',
    seed: 0x5a4e,
    level: 'hard',
    steps: 5400,
    simAbi: 'snake/1',
    hashes: [228982761, 3969819468, 3113206964, 2461498470, 3408233695, 2552036898, 4076072870, 433809576, 485570611],
  },
  {
    name: 'normal bot, 60 s',
    seed: 7,
    level: 'normal',
    steps: 3600,
    simAbi: 'snake/1',
    hashes: [2957307676, 3502347647, 3433616966, 3603338996, 755066493, 2263786106],
  },
  {
    name: 'easy bot, 60 s',
    seed: 0xe5,
    level: 'easy',
    steps: 3600,
    simAbi: 'snake/1',
    hashes: [3089914424, 1559670403, 257267794, 1671260023, 742650663, 492334106],
  },
]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const seats: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: run.level }];
  const r = runSimulation({ game: snake, seed: run.seed, steps: run.steps, opts: { seats }, hashEvery: CHECKPOINT_STEPS });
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
export function checkGolden(runs: readonly GoldenRun[] = SNAKE_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== SNAKE_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: SNAKE_SIM_ABI });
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
export function printGolden(runs: readonly GoldenRun[] = SNAKE_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
