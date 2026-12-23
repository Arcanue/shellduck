/**
 * Bread Lobbers' attract preview, at 10 fps: an aimed throw first, then bots.
 *
 * Every run opens on the point of the game: within the first half second the first duck shows its
 * aim (the dotted arc), then it throws the best shot the planner can find, so the bread is in the air
 * by the first second and its crater is open, with sand sliding into it, inside three or four. After
 * that, bots of seeded strengths play the round out and start the next one, until the host's loop
 * ends. Two, three or four ducks, by seed.
 *
 * The opening throw is worked out a little every step before the aim shows (bot.ts `planBestSteps`),
 * as the bots' own turns are, so no frame of a preview pays for a whole turn's thinking.
 */

import type { BotLevel, DemoRun, DemoSpec, DrawCtx, Rng, SeatInfo, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { lobBot, planBestSteps, type BotPlan } from './bot.js';
import { drainLob, initLob, stepLob } from './module-state.js';
import type { Thinking } from './predict.js';
import { SIM_HZ } from './rules.js';
import { renderLob } from './surface-render.js';
import type { LobGame, LobInput } from './types.js';

export const DEMO_FPS = 10;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
export const DEMO_LOOP_MS = 24_000;
/**
 * Seeds for the picker: two, three and four ducks on all five kinds of bank, each with an opening
 * throw that comes down on a duck inside the first seconds (demo.test.ts checks every one).
 */
export const DEMO_SEEDS: readonly number[] = Object.freeze([0xd0c5, 0x1ce, 0xfeed, 0x900d, 0x153]);

/** Steps into the opening turn at which the aim shows, and at which the bread is thrown. */
export const OPENING_AIM_AT = 12;
export const OPENING_FIRE_AT = 24;
/** Units of thinking per step before the opening aim (bot.ts: a unit is one arc refined or one throw played out). */
const OPENING_THINK_PER_STEP = 3;

const LEVELS: readonly BotLevel[] = Object.freeze(['normal', 'hard', 'hard', 'easy']);

/** One preview run (exported for tests). */
export class LobDemoRun implements DemoRun {
  readonly state: LobGame;
  private readonly seats: readonly SeatInfo[];
  private readonly levels: readonly BotLevel[];
  private readonly rngs: readonly Rng[];
  /** The opening throw has been made: from here on the bots play. */
  private opened = false;
  /** The opening throw being worked out, and the answer once there is one. */
  private readonly opening: Thinking<BotPlan>;
  private openingPlan: BotPlan | undefined;

  constructor(_size: Size, seed: number) {
    const h = hash32(`bread-lobbers/demo/${seed >>> 0}`);
    const ducks = 2 + (h % 3);
    this.levels = Array.from({ length: ducks }, (_, i) => LEVELS[((h >>> 4) + i) % LEVELS.length]!);
    this.seats = this.levels.map((level, i) => ({ kind: 'bot' as const, name: `Duck ${i + 1}`, level }));
    this.state = initLob(seed, { mode: 'attract', seats: this.seats });
    this.rngs = this.levels.map((_, i) => createRng(seedRng(hash32(`bread-lobbers/demo/${seed >>> 0}/${i}`))));
    this.opening = planBestSteps(this.state, this.state.turn);
  }

  /** Does up to `units` units of the opening's thinking (all of it when `units` is not given). */
  private ponder(units?: number): BotPlan | undefined {
    for (let i = 0; this.openingPlan === undefined && (units === undefined || i < units); i++) {
      const r = this.opening.next();
      if (r.done === true) this.openingPlan = r.value;
    }
    return this.openingPlan;
  }

  /** The demo never ends early: the host's loop length ends it. */
  readonly finished = false;

  step(): void {
    const st = this.state;
    for (let k = 0; k < DEMO_STEPS_PER_FRAME; k++) {
      const inputs: { player: number; input: LobInput }[] = [];
      if (!this.opened) {
        if (st.phase !== 'aim') this.opened = true;
        else if (st.turnFrames < OPENING_AIM_AT) this.ponder(OPENING_THINK_PER_STEP);
        else if (st.turnFrames === OPENING_AIM_AT) inputs.push({ player: st.turn, input: { kind: 'set', ...this.ponder()! } });
        else if (st.turnFrames >= OPENING_FIRE_AT) {
          inputs.push({ player: st.turn, input: { kind: 'fire' } });
          this.opened = true;
        }
      } else {
        for (let p = 0; p < st.seats; p++) {
          const input = lobBot(st, p, this.levels[p]!, this.rngs[p]!);
          if (input !== null) inputs.push({ player: p, input });
        }
      }
      stepLob(st, inputs);
      drainLob(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderLob(this.state, view, { ...ctx, mode: 'attract', player: 0, seats: this.seats });
  }
}

export const LOB_DEMO: DemoSpec<LobInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new LobDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
