/**
 * Snake's attract preview: the real game, played by the 'normal' bot, at 12 fps.
 *
 * A custom demo rather than the host's 'bot' kind, for two reasons:
 * - **A scripted opening.** Every run starts mid-stride with an apple a few cells ahead and a golden
 *   apple just beyond, so the first three seconds of any preview show the snake eating, a golden
 *   burst and its floating score, instead of a snake idling on the ready screen.
 * - **A proper ending.** The host's bot demo cuts away on the first result event, which for Snake is
 *   the crash itself. Here the bot gives up after a seeded number of apples and runs into the
 *   hedge, and the run lingers on the crash and the game-over card before the next seed.
 * Everything is a pure function of the seed: same seed, same preview.
 */

import type { DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { snakeBot } from './bot.js';
import type { SnakeInput } from './module-keymap.js';
import { CARD_DELAY, SIM_HZ, WORLD_H, WORLD_W, drainSnake, initSnake, stepSnake, type SnakeGame } from './module-state.js';
import { renderSnake } from './surface-render.js';

/** Preview frame rate, and simulation steps per preview frame. */
export const DEMO_FPS = 12;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
/** Longest a run may last before the host moves on (every seed ends well before; demo.test.ts). */
export const DEMO_LOOP_MS = 30_000;
/** Steps the run lingers after the crash: the grey-out, then two seconds of game-over card. */
export const DEMO_LINGER_STEPS = CARD_DELAY + 2 * SIM_HZ;
/** Seeds of the preview runs (each one's give-up count and garden differ). */
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x5a4e, 0x0a99, 0x601d, 0xbe11]);

/** Apples the demo bot eats before it gives up: 5 to 8, from the seed. */
export function giveUpApples(seed: number): number {
  return 5 + (hash32(`snake/demo/give-up/${seed >>> 0}`) % 4);
}

/**
 * The scripted opening: the run already under way, an apple three cells ahead of the head and a
 * golden apple in reach beyond it (kept off the snake, the stones and the hedge).
 */
export function stageOpening(state: SnakeGame): void {
  stepSnake(state, [{ player: 0, input: { kind: 'go' } }]);
  drainSnake(state);
  const r = state.rules;
  const head = r.snake[0]!;
  const apple = { x: Math.min(WORLD_W - 1, head.x + 3), y: head.y };
  const golden = { x: Math.min(WORLD_W - 2, head.x + 6), y: Math.max(1, Math.min(WORLD_H - 2, head.y - 2)) };
  state.rules = { ...r, apple, golden: { pos: golden, ttl: 24, max: 24 } };
}

/** One preview run (exported for tests). */
export class SnakeDemoRun implements DemoRun {
  readonly state: SnakeGame;
  private readonly rng: Rng;
  private readonly giveUp: number;
  private size: Size;

  constructor(size: Size, seed: number) {
    this.size = size;
    this.state = initSnake(seed, { mode: 'attract' });
    this.rng = createRng(seedRng(hash32(`snake/demo/bot/${seed >>> 0}`)));
    this.giveUp = giveUpApples(seed);
    stageOpening(this.state);
  }

  /** True once the crash and the card have had their time. */
  get finished(): boolean {
    return this.state.phase === 'over' && this.state.overFrames >= DEMO_LINGER_STEPS;
  }

  /** The view size the run was built for (unused by the simulation, which has a fixed world). */
  get view(): Size {
    return this.size;
  }

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME && !this.finished; i++) {
      const st = this.state;
      // Past the give-up count the bot stops steering, and the snake runs on into whatever is ahead.
      const input: SnakeInput | null = st.phase === 'play' && st.rules.applesEaten >= this.giveUp ? null : st.phase === 'over' ? null : snakeBot(st, 0, 'normal', this.rng);
      stepSnake(st, input === null ? [] : [{ player: 0, input }]);
      drainSnake(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderSnake(this.state, view, { ...ctx, mode: 'attract' });
  }
}

export const SNAKE_DEMO: DemoSpec<SnakeInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new SnakeDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
