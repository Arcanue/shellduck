/**
 * Attract mode and the local bot, both built on logic.ts's autopilot (`autopilotWantsFlap`), which
 * the legacy tests already fly through 60 spires.
 *
 * A perfect autopilot makes a dull preview: it never crashes, so the picker would never show the
 * crash, the feathers or the game-over card. So each run the bot also gets a "give-up score" from
 * its level, after which it stops flapping and Cinder drops like a player who lost the rhythm. The
 * give-up score is a pure function of the match seed, the run and the level: the bot keeps no memory
 * (it may not modify the state), and two peers running the same bot agree without sharing anything.
 */

import type { BotLevel, DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { MEDALS, autopilotWantsFlap } from './logic.js';
import type { HopInput } from './module-keymap.js';
import { drainHopper, initHopper, stepHopper, type HopperState } from './module-state.js';
import { renderHopper } from './surface-render.js';

/** Seconds the bot hovers on the Get Ready screen before its first flap (lets the title read). */
export const BOT_READY_S = 0.5;
/** Seconds the bot waits on the game-over card before flying again (when anyone is still watching). */
export const BOT_RETRY_S = 1.2;

/** Give-up score ranges per level: `[lowest, span]`, so the score is `lowest + hash % span`. */
const GIVE_UP: Readonly<Record<Exclude<BotLevel, 'hard'>, readonly [number, number]>> = Object.freeze({
  easy: [2, 4],
  normal: [5, 7],
});

/** 32-bit integer mix (a splitmix-style finalizer): spreads (seed, run, level) over all bits. */
function mix32(a: number, b: number, c: number): number {
  let h = (Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35) ^ c) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

const LEVEL_SALT: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 0x1e5, normal: 0x2a7, hard: 0x3f1 });

/** The score at which the bot stops flapping this run (Infinity for 'hard', which never gives up). */
export function giveUpScore(state: Pick<HopperState, 'seed' | 'run'>, level: BotLevel): number {
  if (level === 'hard') return Number.POSITIVE_INFINITY;
  const [lowest, span] = GIVE_UP[level];
  return lowest + (mix32(state.seed, state.run, LEVEL_SALT[level]) % span);
}

/**
 * `GameModule.bot`: flap when the autopilot wants to, start the run after a short hover, fly again
 * after the card, and stop trying at the level's give-up score. Never reads or changes anything but
 * the state; the host RNG is not needed because the give-up score already varies per seed and run.
 */
export function hopperBot(state: HopperState, _player: number, level: BotLevel, _rng: Rng): HopInput | null {
  if (state.paused) return null;
  const s = state.sim;
  if (state.over) return state.overT >= BOT_RETRY_S ? 'flap' : null;
  if (s.phase === 'ready') return s.t >= BOT_READY_S ? 'flap' : null;
  if (s.phase !== 'play' || s.score >= giveUpScore(state, level)) return null;
  return autopilotWantsFlap(s) ? 'flap' : null;
}

/** Preview rate: the most the host allows, so spires move fewer columns per frame (hubIdle's 4 KB). */
export const DEMO_FPS = 15;
/** Simulation steps per preview frame (60 Hz / 15 fps). */
export const DEMO_STEPS_PER_FRAME = 4;
/** Longest a run may last before the host moves on (every seed ends well before; demo.test.ts). */
export const DEMO_LOOP_MS = 25_000;
/** Seconds the run lingers on the game-over card before the next seed. */
export const DEMO_LINGER_S = 2;
/** Seeds of the preview runs. */
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x5eed, 0xc10d, 0xf00d, 0xcafe, 0xd0c5]);
/**
 * The scripted opening: every run starts one spire short of the first medal, so within the first
 * seconds of any preview Cinder threads a spire, the Copper Feather callout flies in and the medal
 * chimes, instead of the preview spending its opening on the Get Ready hover and the easy spires.
 */
export const OPENING_SCORE = MEDALS[0]!.at - 1;
/** Steps the opening may fast-forward at most (the hard bot never needs this many). */
const OPENING_MAX_STEPS = 60 * 60;

/** The score at which the preview bot gives up: 2 to 5 spires past the medal, from the seed. */
export function demoGiveUp(seed: number): number {
  return OPENING_SCORE + 3 + (mix32(seed >>> 0, 0, 0x4d1) % 4);
}

/**
 * Fast-forwards a fresh run to the opening: the hard bot flies, unseen, until the score is
 * OPENING_SCORE (just past a spire, so the next one, and the medal, are about two seconds away).
 * Events of the skipped flight are dropped.
 */
export function stageOpening(state: HopperState): void {
  for (let i = 0; i < OPENING_MAX_STEPS && state.sim.score < OPENING_SCORE && !state.over; i++) {
    const input = hopperBot(state, 0, 'hard', OPENING_RNG);
    stepHopper(state, input === null ? [] : [{ player: 0, input }]);
  }
  drainHopper(state);
}

/** The bot takes an RNG but never draws from it (its choices come from the state alone). */
const OPENING_RNG: Rng = createRng(0);

/**
 * One preview run (exported for tests). The real game, in attract mode, flown by the autopilot from
 * the scripted opening until the seed's give-up score; then Cinder drops, the game-over card shows
 * for DEMO_LINGER_S and the run is over (the host shows the title card and the next seed).
 */
export class HopperDemoRun implements DemoRun {
  readonly state: HopperState;
  private readonly giveUp: number;

  constructor(_size: Size, seed: number) {
    this.state = initHopper(seed, {});
    this.giveUp = demoGiveUp(seed);
    stageOpening(this.state);
  }

  /** True once the game-over card has had its time. */
  get finished(): boolean {
    return this.state.over && this.state.overT >= DEMO_LINGER_S;
  }

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME && !this.finished; i++) {
      const st = this.state;
      const fly = !st.over && st.sim.phase === 'play' && st.sim.score < this.giveUp && autopilotWantsFlap(st.sim);
      stepHopper(st, fly ? [{ player: 0, input: 'flap' }] : []);
      drainHopper(st);
    }
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderHopper(this.state, view, { ...ctx, mode: 'attract' });
  }
}

/**
 * The picker preview: a custom demo of the real game (see HopperDemoRun), so every run opens on a
 * medal and ends on the game-over card, at 15 fps with the preview look (the renderer holds the
 * backdrop still in attract mode).
 */
export const CLOUD_HOPPER_DEMO: DemoSpec<HopInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new HopperDemoRun(size, seed),
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
