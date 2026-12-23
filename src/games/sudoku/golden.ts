/**
 * Sudoku's golden replays: the autopilot on fixed seeds (attract mode, so puzzles follow one another
 * on their own) and a scripted mouse player whose every move is a click resolved through the layout,
 * with the state hash pinned every 10 simulated seconds. Same scheme and reasons as
 * cloud-hopper/golden.ts: a change to the generator, its node budget, the rules, the scoring or the
 * click resolution that alters a recorded run without bumping `SUDOKU_SIM_ABI`, or a runtime that
 * computes differently, shows up here. Re-pin deliberately with `printGolden()`.
 */

import type { BotLevel, SeatInput } from '../../engine/contracts/index.js';
import { runSimulation } from '../../engine/game/sim.js';
import { planFor } from './bot.js';
import { sudoku } from './engine.js';
import { SUDOKU_SIM_ABI } from './meta.js';
import type { SudokuGame, SudokuInput } from './module-state.js';
import { cellRect, sudokuLayout } from './surface-layout.js';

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

export const SUDOKU_GOLDEN: readonly GoldenRun[] = Object.freeze([
  { name: 'hard, easy puzzles, 60 s', seed: 0x51, difficulty: 'easy', player: 'hard', view: { width: 80, height: 24 }, steps: 1800, simAbi: 'sudoku/1', hashes: [1258954251, 295770219, 3830073101, 1253100818, 2482887720, 2775810471] },
  { name: 'normal, medium at 120x40, 60 s', seed: 0x2b, difficulty: 'medium', player: 'normal', view: { width: 120, height: 40 }, steps: 1800, simAbi: 'sudoku/1', hashes: [1602726008, 3678660979, 3377065629, 2903082235, 653929013, 4131196788] },
  { name: 'easy, hard puzzle, 60 s', seed: 0x99, difficulty: 'hard', player: 'easy', view: { width: 80, height: 24 }, steps: 1800, simAbi: 'sudoku/1', hashes: [2932281426, 4181508261, 296080491, 2635951348, 1327295457, 3480565716] },
  { name: 'hard, expert at 200x60, 60 s', seed: 0x7e, difficulty: 'expert', player: 'hard', view: { width: 200, height: 60 }, steps: 1800, simAbi: 'sudoku/1', hashes: [125513206, 533804813, 2048439450, 2279467599, 1972623907, 59322485] },
  { name: 'mouse clicks, easy at 120x40, 60 s', seed: 0x3c, difficulty: 'easy', player: 'mouse', view: { width: 120, height: 40 }, steps: 1800, simAbi: 'sudoku/1', hashes: [3237956076, 2880813663, 3764179860, 2683219477, 36485808, 1687569179] },
  { name: 'mouse clicks, medium at 44x16 (pad row), 60 s', seed: 0x44, difficulty: 'medium', player: 'mouse', view: { width: 44, height: 16 }, steps: 1800, simAbi: 'sudoku/1', hashes: [895130906, 3419812360, 4007328240, 2265384293, 246981516, 4110359099] },
]);

/** Steps between two clicks of the scripted mouse player. */
const CLICK_GAP = 5;

/**
 * The scripted mouse player: every CLICK_GAP steps it clicks the cell the autopilot would fill next,
 * then that digit on the number pad; every seventh entry it first right-clicks the pad to pencil the
 * digit in (a mark the left click then replaces). On a solved puzzle it clicks the grid for the next
 * one. Every input is a click in view coordinates, so the run exercises the step's click resolution.
 */
export function mouseScript(view: { readonly width: number; readonly height: number }): (frame: number, state: SudokuGame) => readonly SeatInput<SudokuInput>[] | undefined {
  const vw = view.width;
  const vh = view.height;
  return (frame, st) => {
    if (frame % CLICK_GAP !== CLICK_GAP - 1) return undefined;
    const lay = sudokuLayout(vw, vh);
    const click = (x: number, y: number, button: 'left' | 'right' = 'left'): SeatInput<SudokuInput>[] => [{ player: 0, input: { kind: 'click', x, y, vw, vh, button } }];
    if (st.phase === 'over') return st.overFrames >= 20 ? click(lay.frame.x + 2, lay.frame.y + 2) : undefined;
    if (st.phase !== 'play') return undefined;
    const plan = planFor(st);
    if (plan === undefined) return undefined;
    if (st.cursor !== plan.cell) {
      const r = cellRect(lay, plan.cell);
      return click(r.x + Math.floor(r.width / 2), r.y);
    }
    const key = lay.pad.find((k) => k.digit === plan.digit);
    if (key === undefined) return undefined;
    const marked = (st.notes[plan.cell]! & (1 << plan.digit)) !== 0;
    const pencil = !marked && plan.cell % 7 === 0;
    return click(key.rect.x + 1, key.rect.y, pencil ? 'right' : 'left');
  };
}

/** Replays `run` and returns its hash after every checkpoint. */
export function replayGolden(run: GoldenRun): number[] {
  const mouse = run.player === 'mouse';
  const r = runSimulation({
    game: sudoku,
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
export function checkGolden(runs: readonly GoldenRun[] = SUDOKU_GOLDEN): GoldenMismatch[] {
  const out: GoldenMismatch[] = [];
  for (const run of runs) {
    if (run.simAbi !== SUDOKU_SIM_ABI) {
      out.push({ name: run.name, atSeconds: -1, expected: run.simAbi, actual: SUDOKU_SIM_ABI });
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
export function printGolden(runs: readonly GoldenRun[] = SUDOKU_GOLDEN): string[] {
  return runs.map((run) => `${run.name}: [${replayGolden(run).join(', ')}]`);
}
