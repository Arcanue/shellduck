/**
 * Splash Arena's attract preview: the real game, four hard bots, at 12 fps (one tick a frame).
 *
 * A custom demo rather than the host's 'bot' kind, for a scripted opening: every run starts in play
 * with a row of seeds across the middle of the pond, the first about to burst, so the first second
 * of any preview shows a chain of five bursts rippling from one side to the other. After that the
 * bots play the round out on a short clock (the tide comes after twenty seconds), and the run ends
 * a few seconds after the round does.
 *
 * Everything is a pure function of the seed: same seed, same preview.
 */

import type { DemoRun, DemoSpec, DrawCtx, Size, Surface } from '../../engine/contracts/index.js';
import { CELLS, FUSE_TICKS, GRID_W, Item, Phase, TICK_HZ, Tile, cellAt, type SplashInput, type SplashState } from './rules.js';
import { initSplash, stepSplash } from './sim.js';
import { renderSplash } from './surface-render.js';

/** Preview frame rate: the simulation's own tick rate. */
export const DEMO_FPS = TICK_HZ;
/** Longest a run may last before the host moves on. */
export const DEMO_LOOP_MS = 30_000;
/** Ticks the run lingers on the winner. */
export const DEMO_LINGER_TICKS = 3 * TICK_HZ;
/** Seeds of the preview runs. */
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x51a5, 0x0d0c, 0xbead, 0x7e1d]);
/** The staged chain: seeds on the middle row at these columns, and ticks until the first bursts. */
export const DEMO_CHAIN_COLUMNS: readonly number[] = Object.freeze([3, 5, 7, 9, 11]);
export const DEMO_CHAIN_ROW = 6;
export const DEMO_FIRST_FUSE = 10;

/**
 * The scripted opening: the round already under way, the middle row cleared to open water, and five
 * seeds on it two cells apart. The first bursts after DEMO_FIRST_FUSE ticks and sets off the rest.
 */
export function stageOpening(state: SplashState): void {
  state.phase = Phase.Play;
  state.phaseT = 0;
  for (let x = 1; x < GRID_W - 1; x++) {
    const c = cellAt(x, DEMO_CHAIN_ROW);
    state.tiles[c] = Tile.Floor;
    state.hidden[c] = Item.None;
    state.items[c] = Item.None;
  }
  DEMO_CHAIN_COLUMNS.forEach((x, k) => {
    state.seeds.push({ x, y: DEMO_CHAIN_ROW, owner: k % state.ducksN, fuse: k === 0 ? DEMO_FIRST_FUSE : FUSE_TICKS, range: 2, dir: 0, slid: 0, link: 0, root: k % state.ducksN });
  });
}

/** One preview run (exported for tests). */
export class SplashDemoRun implements DemoRun {
  readonly state: SplashState;
  private over = 0;

  constructor(seed: number) {
    this.state = initSplash(seed, { mode: 'attract', seats: [], options: { bestOf: 1, roundSeconds: 20 } });
    stageOpening(this.state);
  }

  /** True once the round is over and the winner has had its time. */
  get finished(): boolean {
    return this.over >= DEMO_LINGER_TICKS;
  }

  step(): void {
    if (this.finished) return;
    const st = this.state;
    if (st.phase === Phase.RoundOver || st.phase === Phase.MatchOver) {
      this.over++;
      return;
    }
    stepSplash(st, []);
    st.ev.length = 0;
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderSplash(this.state, view, { ...ctx, mode: 'attract', alpha: 1, player: 0 });
  }
}

/** Wet cells in `state` (tests count the chain with it). */
export function wetCount(state: Pick<SplashState, 'wet'>): number {
  let n = 0;
  for (let c = 0; c < CELLS; c++) if (state.wet[c]! > 0) n++;
  return n;
}

export const SPLASH_DEMO: DemoSpec<SplashInput> = Object.freeze({
  kind: 'custom' as const,
  create: (_size: Size, seed: number): DemoRun => new SplashDemoRun(seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
