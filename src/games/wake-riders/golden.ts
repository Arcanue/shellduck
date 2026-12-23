/**
 * Wake Riders' golden replays: fixed seeds and fixed inputs, with the state hash pinned after every
 * 10 simulated seconds (the same scheme as snake/golden.ts).
 *
 * The pins catch what a same-process determinism check cannot: a rules or bot change that alters
 * what a recorded match does without bumping `WAKE_SIM_ABI` (which would desync LAN peers on
 * different builds), and a JavaScript engine that computes differently (vitest checks them under
 * Node; `npx tsx` / `bun` on a script that imports this file checks them elsewhere). Re-pin
 * deliberately: bump the ABI in meta.ts and update the hashes together (`printGolden()` prints the
 * current ones).
 */

import { createRng, type GameOpts, type OptionValue, type SeatInfo, type SeatInput } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { decide } from './bot.js';
import { wakeRiders } from './engine.js';
import { WAKE_SIM_ABI } from './meta.js';
import { IN_BOOST, IN_DOWN, IN_GO, IN_HOLD, IN_LEFT, IN_PAUSE, IN_REL, IN_RIGHT, IN_STEER_LEFT, IN_STEER_RIGHT, IN_UP, type WakeInput } from './module-input.js';
import type { WakeState } from './module-state.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly mode: GameOpts['mode'];
  readonly seats: readonly SeatInfo[];
  readonly options: Readonly<Record<string, OptionValue>>;
  /** Who presses the keys of the seats no host bot plays. */
  readonly keys: 'none' | 'masher' | 'pilots';
  /** Steps to run (at 60 Hz). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** `stateHash` after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
}

/** Steps between two pinned hashes: 10 simulated seconds. */
export const CHECKPOINT_STEPS = 600;

const person = (name: string): SeatInfo => ({ kind: 'local', name });
const bot = (level: 'easy' | 'normal' | 'hard', name = 'Bot'): SeatInfo => ({ kind: 'bot', name, level });

/**
 * A person who cannot play: keys from a seeded stream, a function of the step number alone. Walks
 * the setup card, starts, then steers at random (absolute keys in even ten-second stretches,
 * relative steering in odd ones), boosts, pauses now and then, and confirms every card.
 */
export function masherKeys(seed: number): (frame: number) => WakeInput {
  const rng = createRng(seed);
  const script: WakeInput[] = [];
  return (frame) => {
    while (script.length <= frame) {
      const f = script.length;
      const roll = rng.int(1000);
      let v = 0;
      if (f < 40) {
        // The setup card: up to the pond row and across, down again, then Start.
        v = f === 4 || f === 8 ? IN_UP : f === 12 || f === 16 ? IN_RIGHT : f === 20 ? IN_UP : f === 24 ? IN_LEFT : f === 30 ? IN_DOWN : f === 36 ? IN_GO : 0;
      } else if (((f / CHECKPOINT_STEPS) | 0) % 2 === 1) {
        v = IN_REL | (roll < 25 ? IN_STEER_LEFT : roll < 50 ? IN_STEER_RIGHT : 0) | (roll >= 900 ? IN_HOLD : 0);
      } else if (roll < 12) v = IN_UP;
      else if (roll < 24) v = IN_RIGHT;
      else if (roll < 36) v = IN_DOWN;
      else if (roll < 48) v = IN_LEFT;
      else if (roll < 54) v = IN_BOOST;
      else if (roll < 56) v = IN_PAUSE;
      else if (roll < 70) v = IN_GO;
      script.push(v);
    }
    return script[frame]!;
  };
}

const RUNS: GoldenRun[] = [
  {
    name: 'four computer riders on tour, 120 s',
    seed: 0x3a7e,
    mode: 'vs-ai',
    seats: [bot('hard'), bot('normal')],
    options: { setup: false, riders: 4, rounds: 5 },
    keys: 'none',
    steps: 7200,
    simAbi: 'wake-riders/1',
    hashes: [482351576, 844802700, 2620994850, 75654471, 1161845476, 3917153635, 2977633360, 2456451116, 780225970, 2592338093, 4068840813, 2357742275],
  },
  {
    name: 'a key masher against two rivals, 90 s',
    seed: 77,
    mode: 'vs-ai',
    seats: [person('You'), bot('easy')],
    options: {},
    keys: 'masher',
    steps: 5400,
    simAbi: 'wake-riders/1',
    hashes: [1606766364, 338303977, 1962953029, 2055604054, 50046917, 1192568780, 297134862, 979405422, 1041506697],
  },
  {
    name: 'four seats on the LAN, bot pilots, 90 s',
    seed: 0xd0c5,
    mode: 'lan',
    seats: [person('A'), person('B'), person('C'), person('D')],
    options: { pond: 'narrows', rounds: 3 },
    keys: 'pilots',
    steps: 5400,
    simAbi: 'wake-riders/1',
    hashes: [3418468323, 1741029695, 971434079, 1975870154, 3261559619, 2207659082, 3767069398, 935756042, 1881109327],
  },
];

/**
 * The pinned runs: an all-computer tour (seat bots and riders beyond the seats, every pond, the
 * reeds), a person mashing keys through cards, pauses, wipeouts, fast-forward and rematches, and a
 * four-seat LAN match steered by four bot pilots of three skills.
 */
export const WAKE_GOLDEN: readonly GoldenRun[] = Object.freeze(RUNS);

/** Skills of the pilots of a 'pilots' run, by seat: hard, normal, easy, normal. */
const PILOT_SKILL: readonly number[] = Object.freeze([2, 1, 0, 1]);

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const mash = masherKeys(run.seed);
  const pilots = run.seats.map((_, i) => createRng(run.seed * 4 + i));
  const inputs =
    run.keys === 'none'
      ? undefined
      : (frame: number, state: WakeState): SeatInput<WakeInput>[] => {
          if (run.keys === 'masher') return [{ player: 0, input: mash(frame) }];
          // Pilots of three skills, whatever level the state keeps for computer riders.
          return run.seats.map((_, player) => ({ player, input: decide(state, player, PILOT_SKILL[player % PILOT_SKILL.length]!, pilots[player]!) }));
        };
  const r = runSimulation({
    game: wakeRiders,
    seed: run.seed,
    steps: run.steps,
    opts: { mode: run.mode, seats: run.seats, options: run.options },
    ...(inputs !== undefined ? { inputs } : {}),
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
export function checkGolden(runs: readonly GoldenRun[] = WAKE_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== WAKE_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: WAKE_SIM_ABI });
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
export function printGolden(runs: readonly GoldenRun[] = WAKE_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
