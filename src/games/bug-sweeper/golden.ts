/**
 * Bug Sweeper's golden replays: the autopilot on fixed seeds (attract mode, so boards follow one
 * another on their own) and a scripted mouse player whose every move is a click resolved through
 * the layout, with the state hash pinned every 10 simulated seconds. Same scheme and reasons as
 * cloud-hopper/golden.ts: a change to the rules, the layout seeding, the scoring or the click
 * resolution that alters a recorded run without bumping `SWEEP_SIM_ABI`, or a runtime that computes
 * differently, shows up here. Re-pin deliberately with `printGolden()`.
 */

import type { BotLevel, SeatInput } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { planFor } from './bot.js';
import { bugSweeper } from './engine.js';
import { SWEEP_SIM_ABI } from './meta.js';
import type { SweepGame, SweepInput } from './module-state.js';
import { clampCamera, followCamera, sweepLayout, tileRect } from './surface-layout.js';

/** One pinned replay. */
export interface GoldenRun {
  readonly name: string;
  readonly seed: number;
  readonly difficulty: string;
  /** The autopilot's level, or 'mouse' for the scripted clicker. */
  readonly player: BotLevel | 'mouse';
  readonly view: { readonly width: number; readonly height: number };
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

export const SWEEP_GOLDEN: readonly GoldenRun[] = Object.freeze([
  { name: 'hard, beginner boards, 60 s', seed: 0x51, difficulty: 'beginner', player: 'hard', view: { width: 80, height: 24 }, steps: 1800, simAbi: 'bug-sweeper/1', hashes: [1812873209, 3237874442, 2993067489, 2216090240, 2824749224, 558270250] },
  { name: 'normal, intermediate, 60 s', seed: 0x2b, difficulty: 'intermediate', player: 'normal', view: { width: 120, height: 40 }, steps: 1800, simAbi: 'bug-sweeper/1', hashes: [3933857048, 1982318449, 2337454769, 1518551511, 2522783661, 3241699702] },
  { name: 'easy, expert, 60 s', seed: 0x99, difficulty: 'expert', player: 'easy', view: { width: 80, height: 24 }, steps: 1800, simAbi: 'bug-sweeper/1', hashes: [3355080272, 2387861404, 1114892206, 1491112946, 2859277538, 3717371048] },
  { name: 'hard, monorepo scrolling at 80x24, 60 s', seed: 0x7e, difficulty: 'monorepo', player: 'hard', view: { width: 80, height: 24 }, steps: 1800, simAbi: 'bug-sweeper/1', hashes: [1504694692, 3509624547, 3707439674, 1770065421, 2898651534, 3858509377] },
  { name: 'mouse clicks, expert at 120x40, 60 s', seed: 0x3c, difficulty: 'expert', player: 'mouse', view: { width: 120, height: 40 }, steps: 1800, simAbi: 'bug-sweeper/1', hashes: [4001140427, 3966684332, 1481218404, 1168172901, 2837991469, 3496490642] },
]);

/** Steps between two clicks of the scripted mouse player. */
const CLICK_GAP = 6;

/**
 * The scripted mouse player: every CLICK_GAP steps it clicks the tile the normal autopilot would go
 * for (right button for a flag, middle for a chord, left otherwise), scrolling first when the tile
 * is off screen; on an ended board it clicks the board to start the next. Every input is a click or
 * a wheel notch in view coordinates, so the run exercises the step's click resolution.
 */
export function mouseScript(view: { readonly width: number; readonly height: number }): (frame: number, state: SweepGame) => readonly SeatInput<SweepInput>[] | undefined {
  const vw = view.width;
  const vh = view.height;
  return (frame, st) => {
    if (frame % CLICK_GAP !== CLICK_GAP - 1) return undefined;
    const b = st.board;
    const lay = sweepLayout(vw, vh, b.w, b.h);
    if (st.phase === 'over') return [{ player: 0, input: { kind: 'click', x: lay.area.x, y: lay.area.y, vw, vh, button: 'left' } }];
    if (st.phase !== 'play') return undefined;
    const plan = planFor(b, 'normal', st.cursor);
    if (plan === undefined) return undefined;
    const tx = plan.cell % b.w;
    const ty = Math.floor(plan.cell / b.w);
    const cam = clampCamera(lay, b.w, b.h, st.camX, st.camY);
    const r = tileRect(lay, cam, tx, ty);
    if (r === undefined) {
      const want = followCamera(lay, b.w, b.h, cam.x, cam.y, tx, ty);
      return [{ player: 0, input: { kind: 'scroll', dx: Math.sign(want.x - cam.x), dy: Math.sign(want.y - cam.y), vw, vh } }];
    }
    const button = plan.op === 'flag' ? 'right' : plan.op === 'chord' ? 'middle' : 'left';
    return [{ player: 0, input: { kind: 'click', x: r.x + 1, y: r.y, vw, vh, button } }];
  };
}

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const mouse = run.player === 'mouse';
  const r = runSimulation({
    game: bugSweeper,
    seed: run.seed,
    steps: run.steps,
    opts: {
      seats: [mouse ? { kind: 'local', name: 'You' } : { kind: 'bot', name: 'Bot', level: run.player as BotLevel }],
      mode: mouse ? 'solo' : 'attract',
      options: { difficulty: run.difficulty },
      viewport: run.view,
    },
    ...(mouse ? { inputs: mouseScript(run.view) } : {}),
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
export function checkGolden(runs: readonly GoldenRun[] = SWEEP_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== SWEEP_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: SWEEP_SIM_ABI });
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
export function printGolden(runs: readonly GoldenRun[] = SWEEP_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
