/**
 * Token Muncher's golden replays: fixed seeds played by the seeded autopilots, with the state hash pinned after
 * every 10 simulated seconds (the same scheme as cloud-hopper/golden.ts).
 *
 * The pins catch what a same-process determinism check cannot: a rules or juice change that alters
 * what a recorded replay does without bumping `TOKEN_MUNCHER_SIM_ABI`, and a JavaScript engine that computes
 * differently (vitest checks them under Node; `npx tsx` / `bun` on scripts that import this file check
 * them elsewhere). Re-pin deliberately: bump the ABI in meta.ts and update the hashes together
 * (`printGolden()` prints the current ones).
 */

import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { tokenMuncher } from './engine.js';
import { TOKEN_MUNCHER_SIM_ABI } from './meta.js';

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
 * The pinned runs: a hard autopilot that clears the first maze (at 111 s) into the second one
 * (Debuggers, squashed bugs, bonuses), a normal one that loses a life, and an easy one that reaches
 * game over (at 57 s) and plays again (a new run reseeds the rules). Hashes from `printGolden()`.
 */
export const TM_GOLDEN: readonly GoldenRun[] = Object.freeze([
  { name: 'hard bot, 130 s', seed: 7, level: 'hard', steps: 7800, simAbi: 'token-muncher/2', hashes: [1632385465, 1343193433, 1323061027, 2625090533, 3340524688, 4061124147, 3563864302, 2919252371, 2582460423, 227703975, 1975969185, 2392274425, 517515376] },
  { name: 'normal bot, 60 s', seed: 7, level: 'normal', steps: 3600, simAbi: 'token-muncher/2', hashes: [3478614732, 2732565549, 2115849284, 4278863136, 2895459181, 1550871290] },
  { name: 'easy bot, 90 s', seed: 1, level: 'easy', steps: 5400, simAbi: 'token-muncher/2', hashes: [3632890105, 4067588314, 2594548804, 2269580769, 1088923146, 1305942910, 3813391790, 4206800520, 3558364652] },
]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const seats: readonly SeatInfo[] = [{ kind: 'bot', name: 'Bot', level: run.level }];
  const r = runSimulation({ game: tokenMuncher, seed: run.seed, steps: run.steps, opts: { seats }, hashEvery: CHECKPOINT_STEPS });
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
export function checkGolden(runs: readonly GoldenRun[] = TM_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== TOKEN_MUNCHER_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: TOKEN_MUNCHER_SIM_ABI });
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
export function printGolden(runs: readonly GoldenRun[] = TM_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
