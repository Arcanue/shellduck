/**
 * Sudoku's attract preview: the real game played by the autopilot (bot.ts), at 10 fps.
 *
 * A custom demo so the loop is all solving: each seed opens straight on a puzzle (no menu), the
 * autopilot walks and fills at one action a frame (`hard` pace), so an Easy or Medium grid fills in
 * well inside the loop, then the solved grid lingers before the host moves to the next seed. Only
 * Easy and Medium puzzles are previewed: they generate in well under a millisecond, so no preview
 * frame pays for a slow Expert generation. Everything is a pure function of the seed and the size.
 */

import type { DemoRun, DemoSpec, DrawCtx, Size, Surface } from '../../engine/contracts/index.js';
import { ATTRACT_LINGER, sudokuBot } from './bot.js';
import { SIM_HZ, drainSudoku, initSudoku, stepSudoku, type SudokuGame, type SudokuInput } from './module-state.js';
import { renderSudoku } from './surface-render.js';

export const DEMO_FPS = 10;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
export const DEMO_LOOP_MS = 28_000;
/** How the preview's autopilot plays. */
export const DEMO_LEVEL = 'hard' as const;
/** Preview seeds, and the difficulty each one plays. */
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x5eed, 0x50d0, 0xb0a7, 0x9e11]);
const DEMO_DIFFS: readonly string[] = Object.freeze(['easy', 'medium', 'easy', 'medium']);

/** The difficulty a preview seed plays. */
export function demoDifficulty(seed: number): string {
  const i = DEMO_SEEDS.indexOf(seed);
  return i >= 0 ? DEMO_DIFFS[i]! : (seed >>> 0) % 2 === 0 ? 'easy' : 'medium';
}

/** One preview run (exported for tests). */
export class SudokuDemoRun implements DemoRun {
  readonly state: SudokuGame;

  constructor(size: Size, seed: number) {
    this.state = initSudoku(seed, { mode: 'attract', options: { difficulty: demoDifficulty(seed) }, viewport: size });
  }

  /** True once the solved grid has lingered (the host then restarts with the next seed). */
  get finished(): boolean {
    return this.state.phase === 'over' && this.state.overFrames >= ATTRACT_LINGER - 1;
  }

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME && !this.finished; i++) {
      const st = this.state;
      const input: SudokuInput | null = sudokuBot(st, 0, DEMO_LEVEL);
      stepSudoku(st, input === null ? [] : [{ player: 0, input }]);
      drainSudoku(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderSudoku(this.state, view, { ...ctx, mode: 'attract' });
  }
}

export const SUDOKU_DEMO: DemoSpec<SudokuInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new SudokuDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
