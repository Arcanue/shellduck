/**
 * Merge Up's attract preview: the real game, played by the 'hard' bot, at 12 fps.
 *
 * A custom demo rather than the host's 'bot' kind, for a better story in 25 seconds:
 * - **A staged climb.** A fresh board is all 2s and 4s for a minute of play. Each preview run starts
 *   instead from a mid-game board (picked by the seed) with a chain of big tiles along one edge, so
 *   the first seconds already show merges cascading into 256, 512 and up, the new-tile callouts and
 *   the ladder filling in. Spawns still come from the run's seeded stream.
 * - **A clean ending.** The run plays until no move is left, lingers on the end card for two
 *   seconds, and hands over to the next seed (the host's bot demo would cut away at the result).
 * Everything is a pure function of the seed: same seed, same preview.
 */

import type { DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import type { Board } from './logic.js';
import { mergeBot } from './bot.js';
import type { MergeInput } from './module-keymap.js';
import { ANIM_STEPS, CARD_DELAY, SIM_HZ, drainMerge, initMerge, stepMerge, type MergeGame } from './module-state.js';
import { renderMerge } from './surface-render.js';

/** Preview frame rate, and simulation steps per preview frame (30 Hz over 12 fps: 2 or 3). */
export const DEMO_FPS = 12;
/** Longest a run may last before the host moves on. */
export const DEMO_LOOP_MS = 25_000;
/** Steps the run lingers on the end card before the next seed. */
export const DEMO_LINGER_STEPS = CARD_DELAY + 2 * SIM_HZ;
/** Seeds of the preview runs. */
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x3e7, 0x2048, 0xd0c5, 0x51de]);

/** Staged openings: a snake of big tiles hugging the bottom-left corner, one merge from cascading. */
export const DEMO_BOARDS: readonly (readonly (readonly number[])[])[] = Object.freeze([
  [
    [0, 2, 0, 0],
    [0, 0, 4, 2],
    [2, 8, 16, 64],
    [512, 256, 128, 64],
  ],
  [
    [2, 0, 0, 0],
    [4, 2, 0, 0],
    [4, 16, 32, 128],
    [1024, 512, 256, 128],
  ],
  [
    [0, 0, 0, 2],
    [2, 0, 4, 0],
    [8, 8, 16, 32],
    [256, 128, 64, 32],
  ],
  [
    [0, 0, 2, 0],
    [0, 2, 0, 4],
    [4, 16, 64, 128],
    [1024, 512, 256, 128],
  ],
]);

/** The staged board for `seed`. */
export function demoBoard(seed: number): Board {
  return DEMO_BOARDS[hash32(`merge-up/demo/board/${seed >>> 0}`) % DEMO_BOARDS.length]!.map((row) => [...row]);
}

/** One preview run (exported for tests). */
export class MergeDemoRun implements DemoRun {
  readonly state: MergeGame;
  private readonly rng: Rng;
  private readonly size: Size;
  /** Steps owed to the simulation (30 Hz) against preview frames (12 fps). */
  private acc = 0;

  constructor(size: Size, seed: number) {
    this.size = size;
    this.state = initMerge(seed, { mode: 'attract' });
    this.state.board = demoBoard(seed);
    this.state.anim = { tracks: [], merged: [], spawned: [], age: ANIM_STEPS };
    this.rng = createRng(seedRng(hash32(`merge-up/demo/bot/${seed >>> 0}`)));
  }

  /** True once the end card has had its time. */
  get finished(): boolean {
    return this.state.phase === 'over' && this.state.overFrames >= DEMO_LINGER_STEPS;
  }

  /** The view size the run was built for (unused by the simulation). */
  get view(): Size {
    return this.size;
  }

  step(): void {
    this.acc += SIM_HZ;
    while (this.acc >= DEMO_FPS && !this.finished) {
      this.acc -= DEMO_FPS;
      const st = this.state;
      // The bot plays the run but never starts another: the preview moves on to the next seed.
      const input: MergeInput | null = st.phase === 'over' ? null : mergeBot(st, 0, 'hard', this.rng);
      stepMerge(st, input === null ? [] : [{ player: 0, input }]);
      drainMerge(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderMerge(this.state, view, { ...ctx, mode: 'attract' });
  }
}

export const MERGE_UP_DEMO: DemoSpec<MergeInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new MergeDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
