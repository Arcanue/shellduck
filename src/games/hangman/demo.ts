/**
 * Hangman's attract preview, at 10 fps: a scripted opening, then bots.
 *
 * The first round of every run is scripted: the word is picked at once and its letters arrive five
 * a second, with two misses among them, so within three seconds the preview shows letters landing,
 * two balloons popping and the solved word lifting the basket. After that, bots of seeded levels
 * play further rounds, swapping roles each round, until the loop ends. A bot's letter costs a few
 * hundredths of a millisecond (a pass over the words of one length), so a preview frame stays far
 * inside its budget.
 */

import type { BotLevel, DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { hmBot } from './bot.js';
import { FREQ_ORDER } from './lexicon.js';
import { SIM_HZ, drainHm, initHm, setterOf, stepHm, type HmGame, type HmInput } from './module-state.js';
import { renderHm } from './surface-render.js';

export const DEMO_FPS = 10;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
export const DEMO_LOOP_MS = 24_000;
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x48a, 0x1c7, 0x93e, 0x5b]);

/** Steps between two scripted moves of the opening round. */
export const SCRIPT_GAP = 6;
/** Where the opening round's two misses fall among its guesses. */
const MISS_AT: readonly number[] = Object.freeze([2, 5]);

const LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'normal']);

/**
 * The opening round's guesses for `secret`: its letters in order of first appearance, with two
 * common letters that are not in it slipped in.
 */
export function openingGuesses(secret: string): string[] {
  const out = [...new Set(secret)];
  const misses = FREQ_ORDER.filter((l) => !secret.includes(l)).slice(0, MISS_AT.length);
  // Never after the last letter: the round ends with the word.
  misses.forEach((l, i) => out.splice(Math.min(MISS_AT[i]!, out.length - 1), 0, l));
  return out;
}

/** One preview run (exported for tests). */
export class HmDemoRun implements DemoRun {
  readonly state: HmGame;
  private readonly rngs: readonly [Rng, Rng];
  private readonly levels: readonly [BotLevel, BotLevel];
  private script: string[] | undefined;
  private wait = SCRIPT_GAP;

  constructor(_size: Size, seed: number) {
    this.state = initHm(seed, { mode: 'attract' });
    this.rngs = [createRng(seedRng(hash32(`hm/demo/0/${seed}`))), createRng(seedRng(hash32(`hm/demo/1/${seed}`)))];
    const h = hash32(`hm/demo/levels/${seed}`);
    this.levels = [LEVELS[h % 3]!, LEVELS[(h >>> 4) % 3]!];
  }

  /** The demo never ends early: the host's loop length ends it. */
  readonly finished = false;

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME; i++) {
      const st = this.state;
      const inputs: { player: number; input: HmInput }[] = [];
      if (st.round === 0 && st.phase !== 'over') {
        if (--this.wait <= 0) {
          this.wait = SCRIPT_GAP;
          if (st.phase === 'pick') {
            inputs.push({ player: setterOf(st), input: { kind: 'pick', index: 0 } });
          } else {
            this.script ??= openingGuesses(st.secret);
            const letter = this.script.shift();
            if (letter !== undefined) inputs.push({ player: st.guesser, input: { kind: 'guess', letter } });
          }
        }
      } else {
        for (const p of [0, 1] as const) {
          const input = hmBot(st, p, this.levels[p], this.rngs[p]);
          if (input !== null) inputs.push({ player: p, input });
        }
      }
      stepHm(st, inputs);
      drainHm(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderHm(this.state, view, { ...ctx, mode: 'attract', player: 0 });
  }
}

export const HM_DEMO: DemoSpec<HmInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new HmDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
