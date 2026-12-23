/**
 * Loudness and pan of Pond Push's cue events. These are the one place the game turns fixed-point
 * values into floats inside `step`: cue options are 0–1 floats by contract (CueOptions), they go out
 * to the audio engine and nothing reads them back, so the simulation stays fixed-point only (the
 * source scan in determinism.test.ts covers physics.ts and module-state.ts, not this file). The
 * maths is still exact-rounded (+ − × ÷ and Math.round), so the events replay identically too.
 */

import type { Fixed } from '../../engine/contracts/index.js';
import { FIXED_ONE } from '../../engine/contracts/index.js';

/** The countdown tick in the last three seconds of planning. */
export const TICK_VOLUME = 0.5;

/** A bump: louder for harder knocks (impulses run up to about 0.6 units per step). */
export function bumpVolume(impulse: Fixed): number {
  return Math.min(1, 0.25 + (impulse * 2) / FIXED_ONE);
}

/** The launch whoosh: louder with more ducks moving. */
export function launchVolume(moving: number): number {
  return Math.min(1, 0.4 + moving * 0.08);
}

/** Pan −1…1 from a world x, relative to the floe's radius, to one decimal. */
export function cuePan(x: Fixed, radius: Fixed): number {
  const r = radius === 0 ? FIXED_ONE : radius;
  return Math.max(-1, Math.min(1, Math.round((x / r) * 10) / 10)) || 0;
}
