/**
 * Quack Bluff's attract preview, at 10 fps: a scripted opening, then bots.
 *
 * Every loop starts on the game's best moment: four ducks roll, two bids go round ("three 4s",
 * "four 4s"), a third raises to "five 4s", and the fourth calls BLUFF!: the cups lift and the 4s
 * (and wild 1s) are counted one by one, then the verdict. That takes about four seconds. Then the
 * same ducks play on as bots of seeded levels until the loop ends.
 */

import type { BotLevel, DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { qbBot } from './bot.js';
import { renderQb } from './render.js';
import { SIM_HZ, type QbGame, type QbInput } from './state.js';
import { drainQb, newQb, stepQb } from './step.js';

export const DEMO_FPS = 10;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
export const DEMO_LOOP_MS = 24_000;
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x51ab, 0x0d1ce, 0x7e7, 0xbeef]);
/** Players in the preview. */
export const DEMO_PLAYERS = 4;

/** The scripted opening, one input per entry, `gap` steps apart once the cups have settled. */
export const DEMO_SCRIPT: readonly QbInput[] = Object.freeze([
  { kind: 'bid', qty: 3, face: 4 },
  { kind: 'bid', qty: 4, face: 4 },
  { kind: 'bid', qty: 5, face: 4 },
  { kind: 'call' },
]);
/** Steps between scripted moves. */
export const SCRIPT_GAP = 9;

const LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'hard']);

/** One preview run (exported for tests). */
export class QbDemoRun implements DemoRun {
  readonly state: QbGame;
  private readonly rngs: readonly Rng[];
  private readonly levels: readonly BotLevel[];
  private scripted = 0;
  private wait = SCRIPT_GAP;

  constructor(_size: Size, seed: number) {
    const seats = Array.from({ length: DEMO_PLAYERS }, () => ({ kind: 'bot' as const, name: 'Bot', level: 'normal' as const }));
    this.state = newQb(seed, { mode: 'attract', seats, options: {} });
    this.rngs = seats.map((_, p) => createRng(seedRng(hash32(`qb/demo/${p}/${seed}`))));
    const h = hash32(`qb/demo/levels/${seed}`);
    this.levels = seats.map((_, p) => LEVELS[(h >>> (p * 3)) % 3]!);
  }

  /** The demo never ends early: the host's loop length ends it. */
  readonly finished = false;

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME; i++) {
      const st = this.state;
      const inputs: { player: number; input: QbInput }[] = [];
      if (st.match === 0 && st.round === 1 && this.scripted < DEMO_SCRIPT.length) {
        if (st.phase === 'bid' && --this.wait <= 0) {
          inputs.push({ player: st.turn, input: DEMO_SCRIPT[this.scripted++]! });
          this.wait = SCRIPT_GAP;
        }
      } else {
        for (let p = 0; p < st.n; p++) {
          const input = qbBot(st, p, this.levels[p]!, this.rngs[p]!);
          if (input !== null) inputs.push({ player: p, input });
        }
      }
      stepQb(st, inputs);
      drainQb(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderQb(this.state, view, { ...ctx, mode: 'attract', player: -1 });
  }
}

export const QB_DEMO: DemoSpec<QbInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new QbDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
