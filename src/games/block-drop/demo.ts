/**
 * Block Drop's attract preview: the real game, played by the 'normal' bot, at 12 fps.
 *
 * A custom demo rather than the host's 'bot' kind, for two reasons:
 * - **A scripted opening.** Every run starts with four rows of sediment open in one column and the
 *   long pebble falling, so the first seconds of any preview show the bot turning it, sliding it
 *   over and clearing four rows at once (bubbles, "TIDAL!"), not an empty pond.
 * - **A proper ending.** The bot gives up after a seeded number of pieces and drops the rest where
 *   they appear, so every run ends with the pond filling, the freeze and the card before the next
 *   seed, well inside the loop.
 * Everything is a pure function of the seed: same seed, same preview.
 */

import type { DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { blockDropBot } from './bot.js';
import { INPUT, type BlockDropInput } from './module-keymap.js';
import { CARD_DELAY, SIM_HZ, drainBlockDrop, initBlockDrop, stepBlockDrop, type BlockDropGame } from './module-state.js';
import { POND_H, POND_W, spawnPiece } from './rules.js';
import { renderBlockDrop } from './surface-render.js';

/** Preview frame rate, and simulation steps per preview frame. */
export const DEMO_FPS = 12;
export const DEMO_STEPS_PER_FRAME = SIM_HZ / DEMO_FPS;
/** Longest a run may last before the host moves on (every seed ends well before; tests). */
export const DEMO_LOOP_MS = 30_000;
/** Steps the run lingers after the pond fills: the freeze, then two seconds of card. */
export const DEMO_LINGER_STEPS = CARD_DELAY + 2 * SIM_HZ;
/** Seeds of the preview runs. */
export const DEMO_SEEDS: readonly number[] = Object.freeze([0xb10c, 0x0d20, 0x7a11, 0x5eed]);
/** The column left open in the staged sediment (the long pebble's slot). */
export const DEMO_SLOT = 9;

/** Pieces the demo bot places before it gives up: 18 to 25, from the seed. */
export function giveUpPieces(seed: number): number {
  return 18 + (hash32(`block-drop/demo/give-up/${seed >>> 0}`) % 8);
}

/**
 * The scripted opening: the run under way, four rows of sediment open only in DEMO_SLOT, a ragged
 * row above them, and the long pebble falling.
 */
export function stageOpening(state: BlockDropGame): void {
  stepBlockDrop(state, [{ player: 0, input: INPUT.go }]);
  drainBlockDrop(state);
  const r = state.rules;
  const rng = createRng(seedRng(hash32(`block-drop/demo/stage/${state.seed}`)));
  r.board = Array.from({ length: POND_W * POND_H }, () => 0);
  for (let y = POND_H - 4; y < POND_H; y++) {
    for (let x = 0; x < POND_W; x++) if (x !== DEMO_SLOT) r.board[y * POND_W + x] = 1 + rng.int(7);
  }
  for (let x = 0; x < POND_W; x++) if (x !== DEMO_SLOT && rng.chance(0.45)) r.board[(POND_H - 5) * POND_W + x] = 1 + rng.int(7);
  r.piece = spawnPiece(0);
  r.lowestY = r.piece.y;
}

/** One preview run (exported for tests). */
export class BlockDropDemoRun implements DemoRun {
  readonly state: BlockDropGame;
  private readonly rng: Rng;
  private readonly giveUp: number;
  private readonly size: Size;

  constructor(size: Size, seed: number) {
    this.size = size;
    this.state = initBlockDrop(seed, { mode: 'attract' });
    this.rng = createRng(seedRng(hash32(`block-drop/demo/bot/${seed >>> 0}`)));
    this.giveUp = giveUpPieces(seed);
    stageOpening(this.state);
  }

  /** True once the freeze and the card have had their time. */
  get finished(): boolean {
    return this.state.phase === 'over' && this.state.overFrames >= DEMO_LINGER_STEPS;
  }

  /** The view size the run was built for (unused by the simulation, which has a fixed pond). */
  get view(): Size {
    return this.size;
  }

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME && !this.finished; i++) {
      const st = this.state;
      let input: BlockDropInput | null = null;
      if (st.phase === 'play') {
        // Past the give-up count the bot drops every piece where it appears, and the pond fills.
        if (st.rules.dealt > this.giveUp) input = st.frames % 6 === 0 ? INPUT.drop : null;
        else input = blockDropBot(st, 0, 'normal', this.rng);
      }
      stepBlockDrop(st, input === null ? [] : [{ player: 0, input }]);
      drainBlockDrop(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderBlockDrop(this.state, view, { ...ctx, mode: 'attract' });
  }
}

export const BLOCK_DROP_DEMO: DemoSpec<BlockDropInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new BlockDropDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
