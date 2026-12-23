/**
 * Four in a Row's attract preview, at 10 fps: a scripted opening, then bots.
 *
 * The first round of every run is a short scripted game in which cream builds a rising diagonal
 * while plum stacks the right edge, and wins with the eleventh disc, a little over two seconds in:
 * the preview opens on the game's best moment, discs falling and the winning line lighting up. Then
 * bots of seeded levels (easy or normal, with the attract search budgets) play further rounds until
 * the loop ends. Their searches are sliced like a real match's (bot.ts), so a preview frame never
 * pays for a whole search.
 */

import type { BotLevel, DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { fiarBot } from './bot.js';
import { SIM_HZ, drainFiar, initFiar, stepFiar, type FiarGame, type FiarInput } from './module-state.js';
import { renderFiar } from './surface-render.js';

export const DEMO_FPS = 10;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
export const DEMO_LOOP_MS = 24_000;
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x4f1, 0x0c4e, 0x2d9, 0x81]);

/** The scripted opening (columns, cream first): cream wins on the rising diagonal 4-5-6-7. */
export const OPENING_SCRIPT: readonly number[] = Object.freeze([3, 4, 4, 5, 6, 5, 5, 6, 6, 2, 6]);
/** Steps between scripted drops. */
export const SCRIPT_GAP = 6;

const LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'normal']);

/** One preview run (exported for tests). */
export class FiarDemoRun implements DemoRun {
  readonly state: FiarGame;
  private readonly rngs: readonly [Rng, Rng];
  private readonly levels: readonly [BotLevel, BotLevel];
  private scripted = 0;
  private wait = SCRIPT_GAP;

  constructor(_size: Size, seed: number) {
    this.state = initFiar(seed, { mode: 'attract' });
    this.rngs = [createRng(seedRng(hash32(`fiar/demo/0/${seed}`))), createRng(seedRng(hash32(`fiar/demo/1/${seed}`)))];
    const h = hash32(`fiar/demo/levels/${seed}`);
    this.levels = [LEVELS[h % 3]!, LEVELS[(h >>> 4) % 3]!];
  }

  /** The demo never ends early: the host's loop length ends it. */
  readonly finished = false;

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME; i++) {
      const st = this.state;
      const inputs: { player: number; input: FiarInput }[] = [];
      if (st.round === 0 && this.scripted < OPENING_SCRIPT.length) {
        if (--this.wait <= 0) {
          const col = OPENING_SCRIPT[this.scripted++]!;
          // Aim first (the waiting disc slides over), then drop on the same step.
          inputs.push({ player: st.turn, input: { kind: 'aim', col } }, { player: st.turn, input: { kind: 'drop', col } });
          this.wait = SCRIPT_GAP;
        }
      } else {
        for (const p of [0, 1] as const) {
          const input = fiarBot(st, p, this.levels[p], this.rngs[p]);
          if (input !== null) inputs.push({ player: p, input });
        }
      }
      stepFiar(st, inputs);
      drainFiar(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderFiar(this.state, view, { ...ctx, mode: 'attract', player: 0 });
  }
}

export const FIAR_DEMO: DemoSpec<FiarInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new FiarDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
