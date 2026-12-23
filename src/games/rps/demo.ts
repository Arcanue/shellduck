/**
 * Rock Paper Scissors' attract preview: two hard bots (the Markov pattern readers) play match after
 * match at 10 fps. Attract bots lock in after a few steps, so the first count and reveal land inside
 * the first two seconds: the preview opens on the game's best moment, the hands opening at "SHOOT!".
 */

import type { DemoSpec } from '../../engine/contracts/index.js';
import type { RpsInput } from './module-state.js';

export const DEMO_FPS = 10;
export const DEMO_LOOP_MS = 24_000;
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x5e, 0x1a2b, 0x77, 0x303]);

export const RPS_DEMO: DemoSpec<RpsInput> = Object.freeze({
  kind: 'bot' as const,
  level: 'hard' as const,
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
