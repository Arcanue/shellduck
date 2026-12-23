/**
 * Byte Runner's golden replays: fixed seeds played by the autopilot, with the state hash pinned
 * after every 10 simulated seconds (the scheme of snake/golden.ts and cloud-hopper/golden.ts).
 *
 * The pins catch what a same-process determinism check cannot: a physics, level, flow or juice
 * change that alters what a recorded run does without bumping `BYTE_RUNNER_SIM_ABI`, and a JavaScript
 * engine that computes differently (the trig in trig.ts is there so none should). Re-pin
 * deliberately: bump the ABI in meta.ts and update the hashes together (`printGolden()` prints them).
 */

import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { byteRunner } from './engine.js';
import { BYTE_RUNNER_SIM_ABI } from './meta.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly level: BotLevel;
  /** Steps to run (at 30 Hz). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** The state hash after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
}

/** Steps between two pinned hashes: 10 simulated seconds. */
export const CHECKPOINT_STEPS = 300;

/**
 * The pinned runs: two autopilots (normal and easy) that each ship all four levels (bugs, lifts,
 * springs, conveyors, firewalls, results cards, the win result and its confetti), then play again
 * from level 1.
 */
export const BYTE_RUNNER_GOLDEN: readonly GoldenRun[] = Object.freeze([
  {
    name: 'normal autopilot, 120 s',
    seed: 0x5b8d,
    level: 'normal',
    steps: 3600,
    simAbi: 'byte-runner/1',
    hashes: [231139156, 4134847983, 3966867159, 3329866018, 2507147725, 2737271575, 912421445, 4182872968, 2183908683, 361087022, 2672738192, 556726031],
  },
  {
    name: 'easy autopilot, 150 s',
    seed: 7,
    level: 'easy',
    steps: 4500,
    simAbi: 'byte-runner/1',
    hashes: [2039290935, 3807457757, 226941210, 2269658642, 1799527890, 1370357, 406752107, 4043601894, 3319022729, 1538250025, 500414708, 2528514611, 1531926557, 1167360501, 3839834037],
  },
]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const seats: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: run.level }];
  const r = runSimulation({ game: byteRunner, seed: run.seed, steps: run.steps, opts: { seats }, hashEvery: CHECKPOINT_STEPS });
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
export function checkGolden(runs: readonly GoldenRun[] = BYTE_RUNNER_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== BYTE_RUNNER_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: BYTE_RUNNER_SIM_ABI });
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
export function printGolden(runs: readonly GoldenRun[] = BYTE_RUNNER_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
