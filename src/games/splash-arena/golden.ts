/**
 * Splash Arena's golden replays: fixed seeds played through the module the way a lockstep host
 * would (one byte per seat per tick), with the state hash pinned every 600 ticks (50 seconds).
 *
 * The pins catch what a same-process determinism check cannot: a rules or bot change that alters
 * what a recorded match does without bumping `SPLASH_SIM_ABI`, and a JavaScript engine that computes
 * differently. Re-pin deliberately: bump the ABI in meta.ts and update the hashes together
 * (`printGolden()` prints the current ones).
 *
 * Three runs are bots only (every seat sends the autopilot byte). The fourth has a scripted pad on
 * seat 0: both control schemes, seeds, kicks, the pause and the cards, so the paths only a person
 * reaches are pinned too.
 */

import type { BotLevel, OptionValue, SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { splashArena } from './engine.js';
import { SPLASH_SIM_ABI } from './meta.js';
import { CMD_AUTOPILOT, CMD_CONFIRM, CMD_HELP, CMD_PAUSE, CMD_SCHEME, IN_DOWN, IN_KICK, IN_LEFT, IN_RIGHT, IN_SEED, IN_STOP, IN_TAPS, IN_UP, type SplashInput, type SplashState } from './rules.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  /** Bot level of every seat (seat 0 is a person when `scripted`). */
  readonly levels: readonly BotLevel[];
  readonly options: Readonly<Record<string, OptionValue>>;
  /** Seat 0 plays `scriptedByte` instead of the bot. */
  readonly scripted: boolean;
  /** Ticks to run (12 a second). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** `stateHash` after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
}

/** Ticks between two pinned hashes: 50 simulated seconds. */
export const CHECKPOINT_STEPS = 600;

/**
 * Seat 0's byte at `frame` in the scripted run: a fixed pattern that walks, turns, drops and kicks
 * in both schemes, opens and closes the how-to and the pause, and confirms cards.
 */
export function scriptedByte(frame: number): SplashInput {
  const beat = frame % 240;
  if (beat === 100) return CMD_PAUSE;
  if (beat === 104) return CMD_HELP;
  if (beat === 108) return CMD_CONFIRM;
  if (beat === 112) return CMD_PAUSE;
  if (frame % 960 === 500) return CMD_SCHEME;
  if (beat === 0 || beat === 60) return CMD_CONFIRM;
  const taps = Math.floor(frame / 480) % 2 === 1 ? IN_TAPS : 0;
  const leg = Math.floor(frame / 9) % 8;
  const dirs = [IN_RIGHT, IN_DOWN, IN_LEFT, IN_UP, IN_RIGHT, IN_STOP, IN_DOWN, 0][leg]!;
  // With taps only, a direction is in the byte for one tick of each leg.
  const pad = taps !== 0 ? (frame % 9 === 0 ? dirs : 0) | IN_TAPS : dirs;
  return pad | (frame % 37 === 5 ? IN_SEED : 0) | (frame % 53 === 20 ? IN_KICK : 0);
}

/** The pinned runs. */
export const SPLASH_GOLDEN: readonly GoldenRun[] = Object.freeze<GoldenRun[]>([
  {
    name: 'a hard bot against an easy one, best of three, match after match',
    seed: 0x51a5,
    levels: ['hard', 'easy'],
    options: { quickStart: true, bestOf: 3, roundSeconds: 40 },
    scripted: false,
    steps: 3600,
    simAbi: 'splash-arena/1',
    hashes: [1384045852, 2341918841, 2277123324, 32198548, 1855161739, 1281574449],
  },
  {
    name: 'four bots of every level, classic',
    seed: 0xd0c5,
    levels: ['easy', 'normal', 'hard', 'hard'],
    options: { quickStart: true, bestOf: 5, roundSeconds: 30 },
    scripted: false,
    steps: 3600,
    simAbi: 'splash-arena/1',
    hashes: [3066547418, 3370560973, 3758144202, 1341799638, 3303842747, 3164218269],
  },
  {
    name: 'three normal bots, party',
    seed: 0xbead,
    levels: ['normal', 'normal', 'normal'],
    options: { quickStart: true, mode: 'party', bestOf: 3, roundSeconds: 30 },
    scripted: false,
    steps: 3600,
    simAbi: 'splash-arena/1',
    hashes: [2044348107, 4005108333, 2362940668, 1332950481, 1694971726, 2838021565],
  },
  {
    name: 'a scripted pad against two bots, from the setup card',
    seed: 0x7e1d,
    levels: ['normal', 'easy', 'hard'],
    options: { rivals: 2, roundSeconds: 30 },
    scripted: true,
    steps: 3600,
    simAbi: 'splash-arena/1',
    hashes: [3884809199, 1357356913, 3351631858, 1932796739, 2165164325, 2566604185],
  },
]);

function seatsOf(run: GoldenRun): SeatInfo[] {
  return run.levels.map((level, i) => (run.scripted && i === 0 ? { kind: 'local' as const, name: 'You' } : { kind: 'bot' as const, name: `Bot ${i + 1}`, level }));
}

/** Replays `run`: the hash at every checkpoint, and what the run saw (so a test can say the pins cover real play). */
export function replayGolden(run: GoldenRun): { readonly hashes: number[]; readonly results: number; readonly rounds: number; readonly cues: number; readonly state: SplashState } {
  const seats = seatsOf(run);
  let results = 0;
  let rounds = 0;
  let cues = 0;
  const result = runSimulation({
    game: splashArena,
    seed: run.seed,
    steps: run.steps,
    opts: { mode: 'vs-ai', seats, options: run.options },
    hashEvery: CHECKPOINT_STEPS,
    inputs: (frame): SeatInput<SplashInput>[] => seats.map((_seat, player) => ({ player, input: run.scripted && player === 0 ? scriptedByte(frame) : CMD_AUTOPILOT })),
    onStep: (_state, _frame, events) => {
      for (const e of events) {
        if (e.type === 'result') results++;
        else if (e.type === 'cue') cues++;
        else if (e.type === 'stat' && e.key === 'rounds') rounds++;
      }
    },
  });
  return { hashes: result.hashes.map((h) => h.hash), results, rounds, cues, state: result.state };
}

/** The current hashes of every run, as text to paste over the pins. */
export function printGolden(): string {
  return SPLASH_GOLDEN.map((run) => `${run.name}: [${replayGolden(run).hashes.join(', ')}]`).join('\n');
}

/** The ABI the pins belong to: a change of ABI without new pins fails the golden test. */
export const GOLDEN_ABI = SPLASH_SIM_ABI;
