/**
 * Splat Standoff's golden replays: fixed seeds with the state hash pinned every 10 simulated
 * seconds. Bots against bots in attract mode (cards move on by themselves), and one match against a
 * seat that never plans, so every round of it ends on the planning timer, which counts steps. A
 * rules, bot or timing change that alters a recorded match without bumping `SPLAT_SIM_ABI`, or a
 * runtime that computes differently, shows up here. Re-pin deliberately with `printGolden()`.
 */

import type { BotLevel, SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { splatStandoff } from './engine.js';
import { SPLAT_SIM_ABI } from './meta.js';
import { NEXT_DELAY, type SplatGame, type SplatInput } from './module-state.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  /** Levels of seat 0 and seat 1; 'idle' is a person who never touches a key (the timer plays for them). */
  readonly levels: readonly [BotLevel | 'idle', BotLevel];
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

export const SPLAT_GOLDEN: readonly GoldenRun[] = Object.freeze([
  {
    name: 'hard vs normal, 120 s',
    seed: 0x5a17,
    levels: ['hard', 'normal'],
    steps: 3600,
    simAbi: 'splat-standoff/1',
    hashes: [3617176319, 251393524, 124675105, 353488410, 1682826518, 652102860, 1053942085, 627716110, 3686474589, 3705814279, 3410510024, 3491328614],
  },
  {
    name: 'easy vs hard, 120 s',
    seed: 0xd0c5,
    levels: ['easy', 'hard'],
    steps: 3600,
    simAbi: 'splat-standoff/1',
    hashes: [1398379841, 663245738, 1841155837, 1904528847, 1476897375, 887627731, 320329966, 3954776138, 1518225506, 384934810, 4064052231, 3058075379],
  },
  {
    name: 'the timer plays seat 0 (5 s) vs normal, 120 s',
    seed: 0x71e,
    levels: ['idle', 'normal'],
    steps: 3600,
    simAbi: 'splat-standoff/1',
    hashes: [4170662250, 57529913, 3251838663, 3462737535, 2345909758, 1616530696, 3701064590, 3680006451, 3682503979, 3600406370, 2205291090, 1265889150],
  },
]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const idle = run.levels[0] === 'idle';
  const seats: readonly SeatInfo[] = [idle ? { kind: 'local', name: 'Idle' } : { kind: 'bot', name: 'A', level: run.levels[0] as BotLevel }, { kind: 'bot', name: 'B', level: run.levels[1] }];
  // The idle seat only moves the cards on, so the match keeps going; it never plans.
  const inputs = (_frame: number, state: SplatGame): readonly SeatInput<SplatInput>[] | undefined =>
    idle && (state.phase === 'set-over' || state.phase === 'match-over') && state.phaseFrames === NEXT_DELAY + 10 ? [{ player: 0, input: { kind: 'next' } }] : undefined;
  const r = runSimulation({
    game: splatStandoff,
    seed: run.seed,
    steps: run.steps,
    opts: idle ? { seats, mode: 'vs-ai', options: { howto: 'off', planSeconds: 5 } } : { seats, mode: 'attract' },
    inputs,
    hashEvery: CHECKPOINT_STEPS,
  });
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
export function checkGolden(runs: readonly GoldenRun[] = SPLAT_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== SPLAT_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: SPLAT_SIM_ABI });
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
export function printGolden(runs: readonly GoldenRun[] = SPLAT_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
