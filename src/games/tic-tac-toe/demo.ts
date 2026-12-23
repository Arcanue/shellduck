/**
 * Tic-Tac-Toe's attract preview, at 10 fps: a scripted opening, then bots.
 *
 * The first round of every run is a short scripted game in which X sets up a fork (two threats at
 * once) and wins in seven moves, about two and a half seconds: the preview opens on the game's
 * best trick, and the win line. Then bots of seeded levels play further rounds until the loop ends.
 */

import type { BotLevel, DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { tttBot } from './bot.js';
import { SIM_HZ, drainTtt, initTtt, stepTtt, type TttGame, type TttInput } from './module-state.js';
import { renderTtt } from './surface-render.js';

export const DEMO_FPS = 10;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
export const DEMO_LOOP_MS = 20_000;
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x7a1, 0x0b0e, 0x3c4, 0x99]);

/** The scripted opening: X corner, O edge (the slip), X centre, O blocks, X forks, O blocks one, X wins. */
export const FORK_SCRIPT: readonly number[] = Object.freeze([0, 1, 4, 8, 6, 3, 2]);
/** Steps between scripted moves. */
export const SCRIPT_GAP = 10;

const LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'hard']);

/** One preview run (exported for tests). */
export class TttDemoRun implements DemoRun {
  readonly state: TttGame;
  private readonly rngs: readonly [Rng, Rng];
  private readonly levels: readonly [BotLevel, BotLevel];
  private scripted = 0;
  private wait = SCRIPT_GAP;

  constructor(_size: Size, seed: number) {
    this.state = initTtt(seed, { mode: 'attract' });
    this.rngs = [createRng(seedRng(hash32(`ttt/demo/0/${seed}`))), createRng(seedRng(hash32(`ttt/demo/1/${seed}`)))];
    const h = hash32(`ttt/demo/levels/${seed}`);
    this.levels = [LEVELS[h % 3]!, LEVELS[(h >>> 4) % 3]!];
  }

  /** The demo never ends early: the host's loop length ends it. */
  readonly finished = false;

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME; i++) {
      const st = this.state;
      const inputs: { player: number; input: TttInput }[] = [];
      if (st.round === 0 && this.scripted < FORK_SCRIPT.length) {
        if (--this.wait <= 0) {
          inputs.push({ player: st.turn, input: { kind: 'place', cell: FORK_SCRIPT[this.scripted++]! } });
          this.wait = SCRIPT_GAP;
        }
      } else {
        for (const p of [0, 1] as const) {
          const input = tttBot(st, p, this.levels[p], this.rngs[p]);
          if (input !== null) inputs.push({ player: p, input });
        }
      }
      stepTtt(st, inputs);
      drainTtt(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderTtt(this.state, view, { ...ctx, mode: 'attract', player: 0 });
  }
}

export const TTT_DEMO: DemoSpec<TttInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new TttDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
