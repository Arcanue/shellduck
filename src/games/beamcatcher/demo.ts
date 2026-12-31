/**
 * The picker's preview: the real game flown by the hard bot. Each seed opens in the middle of the
 * action, on a wave of another chapter, so that the preview shows a flagship within a minute and not
 * the first card five times over.
 */

import type { DemoRun, DemoSpec, DrawCtx, Rng, Size, Surface } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { beamBot } from './bot.js';
import { beginWave } from './logic.js';
import { drainBeam, initBeam, stepBeam } from './module-state.js';
import { renderBeam } from './surface-render.js';
import { OVER_DELAY } from './tuning.js';
import { B, Phase, type BeamInput, type BeamState } from './types.js';
import { Up, takeUpgrade } from './upgrades.js';

export const DEMO_FPS = 15;
export const DEMO_STEPS_PER_FRAME = 4;
export const DEMO_LOOP_MS = 24_000;
/** Steps the last card stays. */
export const DEMO_LINGER = 100;
/** Seeds, and the wave each preview opens on. */
export const DEMO_OPENINGS: readonly (readonly [seed: number, wave: number])[] = Object.freeze([
  [0xbea1, 4],
  [0xca7c, 7],
  [0x5a11, 2],
  [0xd0c1, 9],
]);
/** Steps flown unseen, so that the first picture has ships in it. */
const SKIPPED = 40;
/** The bot never draws from it. */
const RNG: Rng = createRng(0);

/** Puts a fresh run on `wave`, with the cards a player would have by then. */
export function openAt(state: BeamState, wave: number): void {
  stepBeam(state, [{ player: 0, input: { b: B.Shield, m: 0, x: -1, c: -1 } }]);
  state.wave = wave;
  const cards = [Up.Twin, Up.Quick, Up.Wide, Up.Ducklings, Up.Quick, Up.Long, Up.Ducklings, Up.Fork, Up.Twin];
  for (const up of cards.slice(0, wave)) takeUpgrade(state, up);
  state.charge = 40;
  beginWave(state, createRng(state.rng));
  for (let i = 0; i < SKIPPED; i++) fly(state);
}

function fly(state: BeamState): void {
  const input = beamBot(state, 0, 'hard', RNG);
  stepBeam(state, input === null ? [] : [{ player: 0, input }]);
  drainBeam(state);
}

export class BeamDemoRun implements DemoRun {
  readonly state: BeamState;

  constructor(_size: Size, seed: number) {
    this.state = initBeam(seed, {});
    openAt(this.state, DEMO_OPENINGS.find(([s]) => s === seed)?.[1] ?? 1);
  }

  get finished(): boolean {
    return this.state.phase === Phase.Over && this.state.phaseT >= OVER_DELAY + DEMO_LINGER;
  }

  step(): void {
    for (let i = 0; i < DEMO_STEPS_PER_FRAME && !this.finished; i++) fly(this.state);
  }

  draw(view: Surface, ctx: DrawCtx): void {
    renderBeam(this.state, view, { ...ctx, mode: 'attract' });
  }
}

export const BEAMCATCHER_DEMO: DemoSpec<BeamInput> = Object.freeze({
  kind: 'custom' as const,
  create: (size: Size, seed: number): DemoRun => new BeamDemoRun(size, seed),
  seeds: Object.freeze(DEMO_OPENINGS.map(([s]) => s)),
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
