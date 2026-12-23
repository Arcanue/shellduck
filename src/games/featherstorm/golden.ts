/**
 * Featherstorm's golden replays: fixed seeds played from the ready card to the outflow hatch, with
 * the state hash pinned after every 10 simulated seconds (the scheme of snake/golden.ts).
 *
 * Three runs are the autopilot's whole level (the secret, the valve wheel, every pest, both
 * blasters, the hatch). The fourth is a fixed list of inputs in the latch scheme with some mouse
 * look, so the commands the autopilot never sends are pinned too.
 *
 * The pins catch what a same-process determinism check cannot: a rules or tuning change that alters
 * what a recorded replay does without bumping `FEATHERSTORM_SIM_ABI`, and a JavaScript engine that
 * computes differently. Re-pin deliberately: bump the ABI in meta.ts and update the hashes together
 * (`printGolden()` prints the current ones).
 */

import type { BotLevel, DemoInput, SeatInfo } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { featherstorm } from './engine.js';
import { FEATHERSTORM_SIM_ABI } from './meta.js';
import { BTN, type FsInput, type FsState } from './sim-types.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  /** The autopilot's level, or 'script' for `LATCH_SCRIPT`. */
  readonly level: BotLevel | 'script';
  /** Steps to run (at 60 Hz). */
  readonly steps: number;
  /** The sim ABI the hashes were recorded with. */
  readonly simAbi: string;
  /** `stateHash` after every CHECKPOINT_STEPS steps, in order. */
  readonly hashes: readonly number[];
  /** Where the run must stand at its end. */
  readonly ends: { readonly phase: FsState['phase']; readonly pops: number; readonly secrets: number };
}

/** Steps between two pinned hashes: 10 simulated seconds. */
export const CHECKPOINT_STEPS = 600;

const L = BTN.LATCH;
const at = (frame: number, b: number, t = 0): DemoInput<FsInput> => ({ frame, player: 0, input: { b, t } });
const span = (from: number, to: number, b: number, t = 0): DemoInput<FsInput>[] => Array.from({ length: to - from }, (_, i) => at(from + i, b, t));

/**
 * Twenty seconds of the latch scheme: start, walk on to the hall door, open it, walk through, stop,
 * turn by taps, tapped shots, a sidestep, the map, a pause, a look with the mouse and a held shot,
 * then a walk on into the Pump Room, where the Snapjaw ends the run: the lost card is pinned too.
 */
export const LATCH_SCRIPT: readonly DemoInput<FsInput>[] = Object.freeze([
  at(0, L),
  at(5, L | BTN.TAP_FWD),
  at(6, L | BTN.TAP_FWD),
  at(60, L | BTN.USE),
  at(150, L | BTN.TAP_STOP),
  at(160, L | BTN.TAP_TURN_L),
  at(170, L | BTN.TAP_TURN_R),
  at(171, L | BTN.TAP_TURN_R),
  at(200, L | BTN.TAP_FIRE),
  at(230, L | BTN.TAP_FIRE),
  at(260, L | BTN.TAP_LEFT),
  at(300, L | BTN.TAP_RIGHT),
  at(340, L | BTN.MAP),
  at(380, L | BTN.MAP),
  at(400, L | BTN.PAUSE),
  at(430, L | BTN.PAUSE),
  at(440, L | BTN.WEAPON_NEXT),
  at(450, L | BTN.TAP_BACK),
  at(451, L | BTN.TAP_BACK),
  at(500, L | BTN.TAP_STOP),
  ...span(520, 560, 0, -7),
  ...span(560, 640, BTN.FIRE, 3),
  at(700, L | BTN.TAP_FWD),
  at(820, L | BTN.USE),
  at(1100, L | BTN.TAP_STOP),
]);

export const FEATHERSTORM_GOLDEN: readonly GoldenRun[] = Object.freeze([
  { name: 'autopilot, the whole level', seed: 0xfea7, level: 'normal', steps: 2400, simAbi: 'featherstorm/1', hashes: [3399164738, 1583638216, 2181630427, 3266008801], ends: { phase: 'won', pops: 9, secrets: 1 } },
  { name: 'autopilot, seed 7', seed: 7, level: 'hard', steps: 2400, simAbi: 'featherstorm/1', hashes: [1732807736, 3222816674, 3493429625, 2917842108], ends: { phase: 'won', pops: 9, secrets: 1 } },
  { name: 'autopilot, seed 0x5eed', seed: 0x5eed, level: 'easy', steps: 2400, simAbi: 'featherstorm/1', hashes: [3026579540, 1164887620, 1150629196, 4260359388], ends: { phase: 'won', pops: 9, secrets: 1 } },
  { name: 'latch script, 20 s (it ends soaked in the Pump Room)', seed: 3, level: 'script', steps: 1200, simAbi: 'featherstorm/1', hashes: [4030426182, 3165392841], ends: { phase: 'lost', pops: 2, secrets: 0 } },
]);

/** Replays `run`: its hash after every checkpoint, and the state it ended in. */
export function replayGolden(run: GoldenRun): { readonly hashes: number[]; readonly state: FsState } {
  const r =
    run.level === 'script'
      ? runSimulation({ game: featherstorm, seed: run.seed, steps: run.steps, inputs: LATCH_SCRIPT, hashEvery: CHECKPOINT_STEPS })
      : runSimulation({ game: featherstorm, seed: run.seed, steps: run.steps, opts: { seats: [{ kind: 'bot', name: 'Bot', level: run.level }] satisfies SeatInfo[] }, hashEvery: CHECKPOINT_STEPS });
  return { hashes: r.hashes.map((h) => h.hash), state: r.state };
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
export function checkGolden(runs: readonly GoldenRun[] = FEATHERSTORM_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== FEATHERSTORM_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: FEATHERSTORM_SIM_ABI });
      continue;
    }
    const { hashes: actual, state } = replayGolden(run);
    const i = actual.findIndex((h, k) => h !== run.hashes[k]);
    if (i >= 0 || actual.length !== run.hashes.length) {
      const k = i >= 0 ? i : Math.min(actual.length, run.hashes.length);
      out.push({ name: run.name, atSeconds: ((k + 1) * CHECKPOINT_STEPS) / 60, expected: run.hashes[k] ?? 'none', actual: actual[k] ?? 'none' });
    }
    const ends = `${state.phase}, ${state.pops} pops, ${state.secrets} secrets`;
    const want = `${run.ends.phase}, ${run.ends.pops} pops, ${run.ends.secrets} secrets`;
    if (ends !== want) out.push({ name: run.name, atSeconds: -2, expected: want, actual: ends });
  }
  return out;
}

/** The current hashes and ending of every pinned run, one line each (for re-pinning). */
export function printGolden(runs: readonly GoldenRun[] = FEATHERSTORM_GOLDEN): string[] {
  return runs.map((run) => {
    const { hashes, state } = replayGolden(run);
    return `${run.name}: [${hashes.join(', ')}] ends ${state.phase}, ${state.pops} pops, ${state.secrets} secrets, frame ${state.frame}, hp ${state.player.hp}, x ${(state.player.x / 65536).toFixed(2)}`;
  });
}
