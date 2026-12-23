/**
 * Tactics golden replays: whole Tactics matches on fixed seeds, the computer in both seats at each
 * level, the state hash pinned every 10 simulated seconds (the scheme of ../golden.ts). A change to
 * the table, the bots, the timing or the animation that alters a recorded match fails here. Re-pin
 * deliberately (`printTacticsGolden()`), with the sim ABI.
 */

import type { BotLevel, SeatInfo } from '../../../engine/contracts/index.js';
import { runSimulation, type SimulationResult } from '../../../engine/game/sim.js';
import { beakBrawl } from '../engine.js';
import { CHECKPOINT_STEPS } from '../golden.js';
import { BEAK_BRAWL_SIM_ABI } from '../meta.js';
import type { BrawlInput } from '../module-keymap.js';
import type { BrawlState } from '../module-state.js';

export interface TacticsGoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly level: BotLevel;
  readonly options: Readonly<Record<string, string>>;
  readonly steps: number;
  readonly simAbi: string;
  readonly hashes: readonly number[];
}

export const TACTICS_GOLDEN: readonly TacticsGoldenRun[] = Object.freeze<readonly TacticsGoldenRun[]>([
  {
    name: 'tactics: quill against bruna, easy',
    seed: 0x7a01,
    level: 'easy',
    options: { fighter: 'quill', foe: 'bruna', stage: 'pond-dock' },
    steps: 16200,
    simAbi: 'beak-brawl/3',
    hashes: [1626446889, 1583734924, 877509218, 655155867, 1016229849, 409600906, 4286936290, 820453382, 885247252, 1017745513, 1947645906, 3320671905, 62195826, 1390015957, 3287742900, 268866946, 3852764315, 1543947256, 225425084, 2741808814, 2459364830, 3346198988, 844033705, 1384026606, 4246371684, 1723022762, 3843837063],
  },
  {
    name: 'tactics: zip against mandy, normal',
    seed: 0x7a02,
    level: 'normal',
    options: { fighter: 'zip', foe: 'mandy', stage: 'mill-roof' },
    steps: 16200,
    simAbi: 'beak-brawl/3',
    hashes: [4165602038, 1273794342, 1097416356, 3434385818, 1141627231, 3821240959, 800863449, 3764488211, 1366113046, 4145037589, 3163758807, 632835721, 2850473954, 520034187, 3087785646, 4093719271, 484068617, 1024007006, 1641670742, 2683586250, 2507601799, 3538151932, 853424018, 2818024637, 1161567395, 218585849, 549016696],
  },
  {
    name: 'tactics: mandy against zip, hard',
    seed: 0x7a03,
    level: 'hard',
    options: { fighter: 'mandy', foe: 'zip', stage: 'pond-dock' },
    steps: 16200,
    simAbi: 'beak-brawl/3',
    hashes: [1893842772, 1840800232, 217369947, 907850555, 1782639341, 3848110784, 1827289474, 1000191919, 3608945645, 999939404, 2996229799, 474691296, 18664953, 1776510080, 3464457001, 3058671167, 959547885, 2183039350, 3791924164, 1648640042, 173110963, 3372097, 1842820471, 4207948008, 928081982, 40310668, 2440204133],
  },
]);

export function runTacticsGolden(run: TacticsGoldenRun): SimulationResult<BrawlState, BrawlInput> {
  const seat: SeatInfo = { kind: 'bot', name: 'Bot', level: run.level };
  return runSimulation({
    game: beakBrawl,
    seed: run.seed,
    steps: run.steps,
    opts: { mode: 'vs-ai', seats: [seat, seat], options: { start: 'fight', mode: 'tactics', level: run.level, ...run.options } },
    hashEvery: CHECKPOINT_STEPS,
  });
}

/** Runs whose hashes no longer match, by name (empty when all hold). */
export function checkTacticsGolden(runs: readonly TacticsGoldenRun[] = TACTICS_GOLDEN): string[] {
  const out: string[] = [];
  for (const run of runs) {
    const actual = runTacticsGolden(run).hashes.map((h) => h.hash);
    if (run.simAbi !== BEAK_BRAWL_SIM_ABI || actual.length !== run.hashes.length || actual.some((h, i) => h !== run.hashes[i])) out.push(run.name);
  }
  return out;
}

export function printTacticsGolden(runs: readonly TacticsGoldenRun[] = TACTICS_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${runTacticsGolden(run).hashes.map((h) => h.hash).join(', ')}]`);
}
