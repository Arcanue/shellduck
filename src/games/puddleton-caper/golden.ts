/**
 * Puddleton Caper's golden replays: fixed seeds with the state hash pinned after every 10 simulated
 * seconds (the scheme of snake/golden.ts).
 *
 * Three runs are the autopilot at the story: the first delivery in the afternoon, the van and its
 * lock, a chase at night. The fourth is a fixed list of inputs in the Cruise scheme with the map, the
 * market and the log, so what the autopilot never sends is pinned too.
 *
 * The pins catch what a same-process determinism check cannot: a change of rules, tuning or city
 * that alters what a recorded run does without bumping `CAPER_SIM_ABI` (old saves would then break),
 * and a JavaScript engine that computes differently. Re-pin deliberately: bump the ABI in meta.ts
 * and update the hashes together (`printGolden()` prints the current ones).
 */

import { createRng, seedRng } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { caperBot } from './bot.js';
import { CAPER_SIM_ABI } from './meta.js';
import { drainCaper, initCaper, stepCaper } from './module-state.js';
import { addHeat } from './sim-patrol.js';
import { BTN, type CaperInput, type CaperState } from './sim-types.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  /** The story job it starts at, and geese to begin with. */
  readonly story: number;
  readonly heat: number;
  readonly by: 'autopilot' | 'script';
  /** Steps to run (at 60 Hz). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** `canonicalHash` after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
  /** Where the run must stand at its end. */
  readonly ends: { readonly story: number; readonly crumbs: number };
}

/** Steps between two pinned hashes: 10 simulated seconds. */
export const CHECKPOINT_STEPS = 600;

const K = BTN.CRUISE;
/** Thirty seconds of taps: start, hop on, gears, turns, the map with a mark, the jobs, out and on foot, honks, a pause. */
export const CRUISE_SCRIPT: ReadonlyMap<number, CaperInput> = new Map<number, CaperInput>([
  [5, { b: K | BTN.USE }],
  [40, { b: K | BTN.USE }],
  [70, { b: K | BTN.USE }],
  [120, { b: K | BTN.TAP_UP }],
  [150, { b: K | BTN.TAP_UP }],
  [200, { b: K | BTN.TAP_LEFT }],
  [260, { b: K | BTN.HONK }],
  [300, { b: K | BTN.TAP_LEFT }],
  [340, { b: K | BTN.TAP_UP }],
  [420, { b: K | BTN.TAP_RIGHT }],
  [480, { b: K | BTN.MAP }],
  [490, { b: K | BTN.TAP_RIGHT }],
  [500, { b: K | BTN.TAP_DOWN }],
  [510, { b: K | BTN.USE }],
  [520, { b: K | BTN.CLICK, x: 900.5, y: 700.25 }],
  [530, { b: K | BTN.MAP }],
  [560, { b: K | BTN.BRAKE }],
  [600, { b: K | BTN.LOG }],
  [630, { b: K | BTN.LOG }],
  [700, { b: K | BTN.TAP_DOWN }],
  [740, { b: K | BTN.STOP }],
  [900, { b: K | BTN.USE }],
  [940, { b: K | BTN.TAP_DOWN }],
  [1040, { b: K | BTN.TAP_RIGHT }],
  [1100, { b: K | BTN.TAP_RIGHT }],
  [1200, { b: K | BTN.PAUSE }],
  [1230, { b: K | BTN.PAUSE }],
  [1300, { b: K | BTN.RETRY }],
  [1500, { b: K | BTN.TAP_LEFT }],
]);

export const CAPER_GOLDEN: readonly GoldenRun[] = Object.freeze([
  { name: 'autopilot, the first deliveries', seed: 0xcafe, story: 0, heat: 0, by: 'autopilot', steps: 3600, simAbi: 'puddleton-caper/2', hashes: [1944398962, 252901834, 1845678907, 3138604033, 3507640150, 3441014021], ends: { story: 1, crumbs: 140 } },
  { name: 'autopilot, the loaner', seed: 7, story: 2, heat: 0, by: 'autopilot', steps: 3000, simAbi: 'puddleton-caper/2', hashes: [2581555622, 1997550439, 1744808146, 804015445, 85218086], ends: { story: 2, crumbs: 60 } },
  { name: 'autopilot, hot crossed run', seed: 3, story: 5, heat: 3.5, by: 'autopilot', steps: 3000, simAbi: 'puddleton-caper/2', hashes: [1152992174, 3258890174, 864045852, 3288710829, 2294944036], ends: { story: 5, crumbs: 60 } },
  { name: 'cruise script', seed: 11, story: 0, heat: 0, by: 'script', steps: 1800, simAbi: 'puddleton-caper/2', hashes: [2243527622, 3450621783, 300055176], ends: { story: 0, crumbs: 60 } },
]);

/** Replays `run`: its hash after every checkpoint, and the state it ended in. */
export function replayGolden(run: GoldenRun): { readonly hashes: number[]; readonly state: CaperState } {
  const state = initCaper(run.seed);
  state.story = run.story;
  if (run.heat > 0) addHeat(state, run.heat);
  const rng = createRng(seedRng(run.seed));
  const hashes: number[] = [];
  for (let i = 0; i < run.steps; i++) {
    const input = run.by === 'script' ? (CRUISE_SCRIPT.get(i) ?? { b: K }) : caperBot(state, 0, 'normal', rng);
    stepCaper(state, input === null ? [] : [{ player: 0, input }]);
    drainCaper(state);
    if ((i + 1) % CHECKPOINT_STEPS === 0) hashes.push(canonicalHash(state));
  }
  return { hashes, state };
}

/** Where a replay left its pins. */
export interface GoldenMismatch {
  readonly name: string;
  /** Seconds into the run of the first differing checkpoint, -1 for an ABI mismatch, -2 for a wrong ending. */
  readonly atSeconds: number;
  readonly expected: number | string;
  readonly actual: number | string;
}

/** Every pinned run that no longer replays to its hashes or its ending (empty when all hold). */
export function checkGolden(runs: readonly GoldenRun[] = CAPER_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== CAPER_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: CAPER_SIM_ABI });
      continue;
    }
    const { hashes: actual, state } = replayGolden(run);
    const i = actual.findIndex((h, k) => h !== run.hashes[k]);
    if (i >= 0 || actual.length !== run.hashes.length) {
      const k = i >= 0 ? i : Math.min(actual.length, run.hashes.length);
      out.push({ name: run.name, atSeconds: ((k + 1) * CHECKPOINT_STEPS) / 60, expected: run.hashes[k] ?? 'none', actual: actual[k] ?? 'none' });
    }
    const ends = `story ${state.story}, ${state.crumbs} crumbs`;
    const want = `story ${run.ends.story}, ${run.ends.crumbs} crumbs`;
    if (ends !== want) out.push({ name: run.name, atSeconds: -2, expected: want, actual: ends });
  }
  return out;
}

/** The current hashes and ending of every pinned run, one line each (for re-pinning). */
export function printGolden(runs: readonly GoldenRun[] = CAPER_GOLDEN): string[] {
  return runs.map((run) => {
    const { hashes, state } = replayGolden(run);
    return `${run.name}: [${hashes.join(', ')}] ends story ${state.story}, ${state.crumbs} crumbs, geese ${state.heat.pts.toFixed(2)}, panel ${state.panel}, car ${state.player.car}, way ${state.way.on}, job ${state.job.kind}.${state.job.id}.${state.job.stage}`;
  });
}
