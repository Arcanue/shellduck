/**
 * Wake Riders' attract preview: the real game, four hard computer riders in the small pond, at
 * 12 fps.
 *
 * The host's 'bot' demo runs it: a match in attract mode (no setup card, a half-second countdown, the
 * reeds closing in after ten seconds so every loop shows a round being decided), the two seats played
 * through `bot` and the other two riders by the simulation itself. The puddle is the pond that fits
 * a picker preview whole. Everything is a pure function of the seed: same seed, same preview.
 */

import type { DemoSpec } from '../../engine/contracts/index.js';
import type { WakeInput } from './module-input.js';

/** Preview frame rate. */
export const DEMO_FPS = 12;
/** Longest a preview match runs before the host moves on to the next seed. */
export const DEMO_LOOP_MS = 28_000;
/** Seeds of the preview matches. */
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x3a7e, 0x0d0c, 0x71de, 0xb0a7]);
/** How a preview match is set up. */
export const DEMO_OPTIONS = Object.freeze({ riders: 4, pond: 'puddle', level: 'hard', rounds: 3 });

export const WAKE_DEMO: DemoSpec<WakeInput> = Object.freeze({
  kind: 'bot' as const,
  level: 'hard' as const,
  options: DEMO_OPTIONS,
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
