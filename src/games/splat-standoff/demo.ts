/**
 * Splat Standoff's attract preview, at 10 fps: a scripted opening, then bots.
 *
 * The first two rounds of every run are scripted so that the preview opens on what the game is:
 * both ducks pick a spot, then Pink's shot finds Blue while Blue's goes wide (SPLAT), then Blue
 * Braces and the next shot thuds into its cover (THUNK). After that, bots of seeded levels play on
 * until the loop ends. The preview is a spectator's view: both ducks are shown wherever they are.
 */

import type { BotLevel, DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { splatBot } from './bot.js';
import { SIM_HZ, arenaNow, drainSplat, initSplat, stepSplat, type SplatGame, type SplatInput } from './module-state.js';
import { isLegalPlan, type Plan } from './rules.js';
import { renderSplat } from './surface-render.js';

export const DEMO_FPS = 10;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
export const DEMO_LOOP_MS = 24_000;
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x5b1a7, 0x0d0c, 0x3e7, 0xa11]);

/** The scripted opening, one pair of plans per planning step: start spots, a hit and a miss, a block. */
export const OPENING: readonly (readonly [Plan, Plan])[] = Object.freeze([
  [
    { spot: 1, action: 'place', target: -1 },
    { spot: 3, action: 'place', target: -1 },
  ],
  [
    { spot: 1, action: 'shoot', target: 3 },
    { spot: 3, action: 'shoot', target: 2 },
  ],
  [
    { spot: 1, action: 'shoot', target: 3 },
    { spot: 3, action: 'brace', target: -1 },
  ],
] as const);
/** Steps of a planning phase before the scripted plans are locked in. */
export const SCRIPT_GAP = 12;

const LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'hard']);

/** One preview run (exported for tests). */
export class SplatDemoRun implements DemoRun {
  readonly state: SplatGame;
  private readonly rngs: readonly [Rng, Rng];
  private readonly levels: readonly [BotLevel, BotLevel];
  private scripted = 0;

  constructor(_size: Size, seed: number) {
    this.state = initSplat(seed, { mode: 'attract' });
    this.rngs = [createRng(seedRng(hash32(`splat/demo/0/${seed}`))), createRng(seedRng(hash32(`splat/demo/1/${seed}`)))];
    const h = hash32(`splat/demo/levels/${seed}`);
    this.levels = [LEVELS[h % 3]!, LEVELS[(h >>> 4) % 3]!];
  }

  /** The demo never ends early: the host's loop length ends it. */
  readonly finished = false;

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME; i++) {
      const st = this.state;
      const inputs: { player: number; input: SplatInput }[] = [];
      const planning = st.phase === 'place' || st.phase === 'plan';
      const script = this.scripted < OPENING.length ? OPENING[this.scripted] : undefined;
      if (script !== undefined) {
        if (planning && st.phaseFrames >= SCRIPT_GAP && st.commits[0] === null) {
          const arena = arenaNow(st);
          // A script that no longer fits the state (it always does) hands over to the bots.
          if (isLegalPlan(st.ducks[0], arena, script[0]) && isLegalPlan(st.ducks[1], arena, script[1])) {
            inputs.push({ player: 0, input: { kind: 'commit', plan: script[0] } }, { player: 1, input: { kind: 'commit', plan: script[1] } });
            this.scripted++;
          } else this.scripted = OPENING.length;
        }
      } else {
        for (const p of [0, 1] as const) {
          const input = splatBot(st, p, this.levels[p], this.rngs[p]);
          if (input !== null) inputs.push({ player: p, input });
        }
      }
      stepSplat(st, inputs);
      drainSplat(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderSplat(this.state, view, { ...ctx, mode: 'attract', player: 0 });
  }
}

export const SPLAT_DEMO: DemoSpec<SplatInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new SplatDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
