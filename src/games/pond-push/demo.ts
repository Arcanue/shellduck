/**
 * Pond Push's attract preview, at 10 fps (three steps a frame): a scripted opening, then bots.
 *
 * Round one of every loop is scripted: both teams launch every duck at once, the lines crash in the
 * middle and three ducks careen off the edge with splashes, then the floe cracks smaller. That is
 * the game's whole pitch in about six seconds. After it, a normal bot and an easy bot (cheap enough
 * for the preview's 2 ms a frame) play on until the loop ends; a finished match restarts itself.
 */

import type { BotLevel, DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32 } from '../../engine/contracts/index.js';
import { pondBot } from './bot.js';
import { SIM_HZ, drainPond, initPond, stepPond, type Plan, type PondInput, type PondState } from './module-state.js';
import { renderPond } from './surface-render.js';

export const DEMO_FPS = 10;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
export const DEMO_LOOP_MS = 24_000;
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x51ab, 0x0f10e, 0x7c3, 0x2d2d]);

/** The opening: team A charges east in a fan, team B answers a little softer; three ducks go in. */
export const OPENING: readonly Plan[] = Object.freeze([
  Object.freeze([
    { dir: 14, power: 5 },
    { dir: 2, power: 5 },
    { dir: 15, power: 5 },
    { dir: 0, power: 5 },
  ]),
  Object.freeze([
    { dir: 8, power: 3 },
    { dir: 10, power: 4 },
    { dir: 10, power: 4 },
    { dir: 9, power: 3 },
  ]),
]);
/** Steps into the opening round before both teams lock their scripted plans. */
const OPENING_LOCK_AT = 12;

const LEVELS: readonly [BotLevel, BotLevel] = Object.freeze(['normal', 'easy'] as const);

/** One preview run (exported for tests). */
export class PondDemoRun implements DemoRun {
  readonly state: PondState;
  private readonly rngs: readonly [Rng, Rng];

  constructor(_size: Size, seed: number) {
    const seats = LEVELS.map((level, i) => ({ kind: 'bot' as const, name: String.fromCharCode(65 + i), level }));
    this.state = initPond(seed, { mode: 'attract', seats });
    this.rngs = [createRng(hash32(`pond-push/demo/0/${seed}`)), createRng(hash32(`pond-push/demo/1/${seed}`))];
  }

  /** The demo never ends early: the host's loop length ends it. */
  readonly finished = false;

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME; i++) {
      const st = this.state;
      const inputs: { player: number; input: PondInput }[] = [];
      const scripted = st.match === 0 && st.round === 0;
      for (const p of [0, 1] as const) {
        if (scripted) {
          if (st.phase === 'plan' && st.phaseFrames === OPENING_LOCK_AT) inputs.push({ player: p, input: { kind: 'plan', moves: OPENING[p]!, lock: true } });
          continue;
        }
        const input = pondBot(st, p, LEVELS[p], this.rngs[p]);
        if (input !== null) inputs.push({ player: p, input });
      }
      stepPond(st, inputs);
      drainPond(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderPond(this.state, view, { ...ctx, mode: 'attract', player: -1 });
  }
}

export const POND_DEMO: DemoSpec<PondInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new PondDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
