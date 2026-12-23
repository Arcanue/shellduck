/**
 * Token Muncher's attract preview: the real game, played by the 'hard' autopilot (bot.ts) through
 * the host's bot demo at 12 fps. Every loop starts on a new seed, so the bugs' clocks, roams and the
 * pickups differ between loops; the run is muted and shows no prompts or record (attract mode).
 */

import type { DemoSpec } from '../../engine/contracts/index.js';
import type { TmInput } from './module-keymap.js';

/** Preview frame rate (the host runs SIM_HZ / DEMO_FPS steps per frame). */
export const DEMO_FPS = 12;
/** Loop length before the next seed. */
export const DEMO_LOOP_MS = 25_000;
export const DEMO_SEEDS: readonly number[] = Object.freeze([0x70c, 0xb06, 0x5ee7, 0xd0d0]);

export const TOKEN_MUNCHER_DEMO: DemoSpec<TmInput> = Object.freeze({
  kind: 'bot' as const,
  level: 'hard' as const,
  seeds: DEMO_SEEDS,
  fps: DEMO_FPS,
  loopMs: DEMO_LOOP_MS,
});
