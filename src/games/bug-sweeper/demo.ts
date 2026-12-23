/**
 * Bug Sweeper's attract preview: the real game played by the autopilot (bot.ts), at 10 fps.
 *
 * A custom demo so every loop opens on the good part: the first step is the opening reveal, whose
 * cascade wave fills the first second, and the bot then deduces at a watchable pace ('normal': a
 * tile walked every other step, an action about four times a second). Each seed has its own board size, mostly small
 * boards that finish inside the loop; the run lingers on the cleared (or lost) board before the host
 * moves to the next seed. Everything is a pure function of the seed and the preview size.
 */

import type { DemoRun, DemoSpec, DrawCtx, Size, Surface } from '../../engine/contracts/index.js';
import { ATTRACT_LINGER, sweepBot } from './bot.js';
import { DIFFICULTIES } from './difficulty.js';
import { SIM_HZ, drainSweep, initSweep, stepSweep, type SweepGame, type SweepInput } from './module-state.js';
import { renderSweep } from './surface-render.js';

export const DEMO_FPS = 10;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
export const DEMO_LOOP_MS = 25_000;
/** How the preview's autopilot plays. */
export const DEMO_LEVEL = 'normal' as const;
/** Preview seeds, and the board each one plays. */
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x5eed, 0xb06, 0x1ce, 0x7a11]);
const DEMO_BOARDS: readonly string[] = Object.freeze(['beginner', 'intermediate', 'beginner', 'expert']);

/** The board a preview seed plays. */
export function demoDifficulty(seed: number): string {
  const i = DEMO_SEEDS.indexOf(seed);
  return i >= 0 ? DEMO_BOARDS[i]! : DIFFICULTIES[(seed >>> 0) % 3]!.id;
}

/** One preview run (exported for tests). */
export class SweepDemoRun implements DemoRun {
  readonly state: SweepGame;

  constructor(size: Size, seed: number) {
    this.state = initSweep(seed, { mode: 'attract', options: { difficulty: demoDifficulty(seed) }, viewport: size });
  }

  /** True once the ended board has lingered (the host then restarts with the next seed). */
  get finished(): boolean {
    return this.state.phase === 'over' && this.state.overFrames >= ATTRACT_LINGER - 1;
  }

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME && !this.finished; i++) {
      const st = this.state;
      const input: SweepInput | null = sweepBot(st, 0, DEMO_LEVEL);
      stepSweep(st, input === null ? [] : [{ player: 0, input }]);
      drainSweep(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderSweep(this.state, view, { ...ctx, mode: 'attract' });
  }
}

export const SWEEP_DEMO: DemoSpec<SweepInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new SweepDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
