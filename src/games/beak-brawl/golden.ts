/**
 * Beak Brawl's golden replays: whole matches on fixed seeds, played through the module by the
 * seeded bots in both seats, with the state hash pinned after every 10 simulated seconds (the same
 * scheme as snake/golden.ts and cloud-hopper/golden.ts).
 *
 * The pins catch what a same-process determinism check cannot: a change to frame data, the rules
 * or a bot that alters what a recorded match does without bumping `BEAK_BRAWL_SIM_ABI`, and a
 * JavaScript engine that computes differently (vitest checks them under Node; a script that
 * imports this file checks them elsewhere). Re-pin deliberately: bump the ABI in meta.ts and
 * update the hashes together (`printGolden()` prints the current ones).
 */

import type { BotLevel, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation, type SimulationResult } from '../../engine/game/sim.js';
import { beakBrawl } from './engine.js';
import { BEAK_BRAWL_SIM_ABI } from './meta.js';
import type { BrawlInput } from './module-keymap.js';
import type { BrawlState } from './module-state.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  /** 'attract': the picker preview (its own pairings and scripted opening). */
  readonly mode: 'vs-ai' | 'attract';
  readonly level: BotLevel;
  /** Fighter, opponent and stage ids (versus runs). */
  readonly options: Readonly<Record<string, string>>;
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
 * The pinned runs: every fighter in both seats, both stages, all three bot levels, each to the
 * result screen and a little beyond; and the preview, through its scripted opening into its
 * second match.
 */
export const BEAK_BRAWL_GOLDEN: readonly GoldenRun[] = Object.freeze<readonly GoldenRun[]>([
  {
    name: 'quill against bruna, hard, pond dock',
    seed: 0xbb01,
    mode: 'vs-ai',
    level: 'hard',
    options: { fighter: 'quill', foe: 'bruna', stage: 'pond-dock' },
    steps: 3000,
    simAbi: 'beak-brawl/3',
    hashes: [2137100800, 3926557022, 1801479308, 1231503535, 3098425216],
  },
  {
    name: 'zip against mandy, normal, mill roof',
    seed: 0xbb02,
    mode: 'vs-ai',
    level: 'normal',
    options: { fighter: 'zip', foe: 'mandy', stage: 'mill-roof' },
    steps: 5400,
    simAbi: 'beak-brawl/3',
    hashes: [1553744801, 4257653427, 2657359528, 410025143, 122592245, 441226099, 2924365894, 699494652, 2066153237],
  },
  {
    name: 'mandy against quill, easy, pond dock',
    seed: 0xbb03,
    mode: 'vs-ai',
    level: 'easy',
    options: { fighter: 'mandy', foe: 'quill', stage: 'pond-dock' },
    steps: 4200,
    simAbi: 'beak-brawl/3',
    hashes: [2786312264, 1652781357, 2652003691, 1447558231, 12460557, 1193629248, 2794035835],
  },
  {
    name: 'bruna against zip, hard, mill roof',
    seed: 0xbb04,
    mode: 'vs-ai',
    level: 'hard',
    options: { fighter: 'bruna', foe: 'zip', stage: 'mill-roof' },
    steps: 4200,
    simAbi: 'beak-brawl/3',
    hashes: [4226859728, 2706376951, 3370781502, 1465196437, 4193308016, 2087515162, 3257983113],
  },
  {
    name: 'the preview, 60 s',
    seed: 0xb0a0,
    mode: 'attract',
    level: 'normal',
    options: {},
    steps: 3600,
    simAbi: 'beak-brawl/3',
    hashes: [2717536073, 4168679720, 2615367734, 2663289189, 3614681200, 3240535949],
  },
]);

/** Runs `run` from its first step. */
export function runGolden(run: GoldenRun): SimulationResult<BrawlState, BrawlInput> {
  const seat: SeatInfo = { kind: 'bot', name: 'Bot', level: run.level };
  const options = run.mode === 'attract' ? {} : { start: 'fight', level: run.level, ...run.options };
  return runSimulation({ game: beakBrawl, seed: run.seed, steps: run.steps, opts: { mode: run.mode, seats: [seat, seat], options }, hashEvery: CHECKPOINT_STEPS });
}

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  return runGolden(run).hashes.map((h) => h.hash);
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
export function checkGolden(runs: readonly GoldenRun[] = BEAK_BRAWL_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== BEAK_BRAWL_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: BEAK_BRAWL_SIM_ABI });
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
export function printGolden(runs: readonly GoldenRun[] = BEAK_BRAWL_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
