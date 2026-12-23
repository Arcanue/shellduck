/**
 * Bread Lobbers' golden replays: bots against bots on fixed seeds (attract mode, so rounds follow one
 * another on their own), with the state hash pinned every 10 simulated seconds and the tally pinned
 * at the end. Each run plays whole matches: terrain generation, every kind of bread the bots use,
 * craters, sliding sand, falls, the pond, the tide, the turn order and the next round's map.
 *
 * A rules change that alters a recorded match without bumping `LOB_SIM_ABI`, or a runtime that
 * computes differently (a float that crept in, an engine that orders something another way), shows
 * up here as a hash that moved. Re-pin deliberately with `printGolden()`.
 */

import type { BotLevel, OptionValue, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { breadLobbers } from './engine.js';
import { LOB_SIM_ABI } from './meta.js';
import { SIM_HZ } from './rules.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  /** Bot level per seat (two to four ducks). */
  readonly levels: readonly BotLevel[];
  /** House ducks after the seats (house.ts): how many, and their level. */
  readonly house?: { readonly count: number; readonly level: BotLevel };
  /** Steps to run (at 30 Hz). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** `stateHash` after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
  /** Rounds won per seat and rounds nobody won when the run ends: whole matches were played. */
  readonly wins: readonly number[];
  readonly draws: number;
}

/** Steps between two pinned hashes: 10 simulated seconds at 30 Hz. */
export const CHECKPOINT_STEPS = 300;

/** The pinned runs: a duel, three ducks and four, with every level in the mix, and two house ducks. */
export const LOB_GOLDEN: readonly GoldenRun[] = Object.freeze([
  {
    name: 'hard vs normal, 120 s',
    seed: 0x10af,
    levels: ['hard', 'normal'],
    steps: 3600,
    simAbi: 'bread-lobbers/2',
    hashes: [963366062, 2037402811, 4121593918, 3250987243, 2924469500, 2853095596, 3793004099, 1162716607, 3782600002, 2935449227, 3400353836, 132738804],
    wins: [2, 1],
    draws: 0,
  },
  {
    name: 'easy vs hard vs normal, 150 s',
    seed: 0xd0c5,
    levels: ['easy', 'hard', 'normal'],
    steps: 4500,
    simAbi: 'bread-lobbers/2',
    hashes: [3832157253, 1126477760, 3464177606, 1732624455, 1066669759, 1804175583, 1627840113, 3283805172, 3005789354, 1878692799, 1645803777, 809673440, 1246426965, 2797081556, 75031944],
    wins: [0, 1, 0],
    draws: 0,
  },
  {
    name: 'four ducks (normal, easy, hard, normal), 180 s',
    seed: 0x5eed5,
    levels: ['normal', 'easy', 'hard', 'normal'],
    steps: 5400,
    simAbi: 'bread-lobbers/2',
    hashes: [1700753499, 1779814611, 2699649944, 4015753783, 3494866087, 271229004, 3001521120, 1260079993, 1348675350, 940117579, 3091812545, 889052619, 2991114749, 4178193291, 1816937883, 1892991838, 2627327276, 1871222818],
    wins: [0, 0, 1, 0],
    draws: 0,
  },
  {
    name: 'two bot seats and two hard house ducks, 150 s',
    seed: 0x40fe,
    levels: ['normal', 'easy'],
    house: { count: 2, level: 'hard' },
    steps: 4500,
    simAbi: 'bread-lobbers/2',
    hashes: [596854330, 753915933, 554806603, 2147175797, 2119543733, 4139514055, 327141702, 527406738, 2405057419, 3231305660, 2976411792, 3897611658, 3926620780, 523161389, 127361748],
    wins: [0, 0, 1, 0],
    draws: 0,
  },
]);

/** What a replay came to. */
export interface GoldenResult {
  readonly hashes: number[];
  readonly wins: number[];
  readonly draws: number;
}

/** Replays `run`: its hash after every checkpoint, and the tally at the end. */
export function replayGolden(run: GoldenRun): GoldenResult {
  const seats: readonly SeatInfo[] = run.levels.map((level, i) => ({ kind: 'bot' as const, name: `Duck ${i + 1}`, level }));
  const options: Readonly<Record<string, OptionValue>> = run.house === undefined ? {} : { ducks: run.levels.length + run.house.count, level: run.house.level };
  const r = runSimulation({ game: breadLobbers, seed: run.seed, steps: run.steps, opts: { seats, mode: 'attract', options }, hashEvery: CHECKPOINT_STEPS });
  return { hashes: r.hashes.map((h) => h.hash), wins: [...r.state.wins], draws: r.state.draws };
}

/** Where a replay left its pins. */
export interface GoldenMismatch {
  readonly name: string;
  /** Seconds into the run of the first differing checkpoint, -1 for an ABI mismatch, -2 for the tally. */
  readonly atSeconds: number;
  readonly expected: number | string;
  readonly actual: number | string;
}

/** Every pinned run that no longer replays to its pins (empty when all hold). */
export function checkGolden(runs: readonly GoldenRun[] = LOB_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== LOB_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: LOB_SIM_ABI });
      continue;
    }
    const actual = replayGolden(run);
    const i = actual.hashes.findIndex((h, k) => h !== run.hashes[k]);
    if (i >= 0 || actual.hashes.length !== run.hashes.length) {
      const k = i >= 0 ? i : Math.min(actual.hashes.length, run.hashes.length);
      out.push({ name: run.name, atSeconds: ((k + 1) * CHECKPOINT_STEPS) / SIM_HZ, expected: run.hashes[k] ?? 'none', actual: actual.hashes[k] ?? 'none' });
      continue;
    }
    const tally = `${actual.wins.join('-')} (${actual.draws} drawn)`;
    const pinned = `${run.wins.join('-')} (${run.draws} drawn)`;
    if (tally !== pinned) out.push({ name: run.name, atSeconds: -2, expected: pinned, actual: tally });
  }
  return out;
}

/** The current pins of every run, one line each (for re-pinning). */
export function printGolden(runs: readonly GoldenRun[] = LOB_GOLDEN): string[] {
  return runs.map((run) => {
    const r = replayGolden(run);
    return `${run.name}: hashes: [${r.hashes.join(', ')}], wins: [${r.wins.join(', ')}], draws: ${r.draws},`;
  });
}
