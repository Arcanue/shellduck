/**
 * The juice: particles, rings, words and shake. It is part of the state, so a replay looks the same
 * twice, but draws from a random stream of its own: nothing here can change how a run plays.
 */

import type { Rng } from '../../engine/contracts/index.js';
import { MAX, WATER_Y } from './tuning.js';
import type { BeamState } from './types.js';

/** Looks of a particle and of a ring (palette.ts gives them their colours). */
export const Bit = Object.freeze({ Spark: 0, FeatherDark: 1, FeatherLight: 2, Trinket: 3, Splash: 4, Ember: 5, Thorn: 6 } as const);

export function burst(state: BeamState, rng: Rng, x: number, y: number, n: number, looks: readonly number[], speed: number): void {
  for (let i = 0; i < n && state.parts.length < MAX.parts; i++) {
    const max = 18 + rng.int(26);
    state.parts.push({ x, y, vx: (rng.next() - 0.5) * 2 * speed, vy: (rng.next() - 0.65) * 1.6 * speed, life: 0, max, c: rng.pick(looks) });
  }
}

export function ring(state: BeamState, x: number, y: number, c: number): void {
  if (state.rings.length >= MAX.rings) state.rings.shift();
  state.rings.push({ x, y, t: 0, c });
}

export function popup(state: BeamState, x: number, y: number, text: string): void {
  // The same word again takes the place of the last one: two over each other cannot be read.
  const same = state.popups.findIndex((p) => p.text === text);
  if (same >= 0) state.popups.splice(same, 1);
  if (state.popups.length >= MAX.popups) state.popups.shift();
  state.popups.push({ x, y, t: 0, text });
}

export const RING_STEPS = 26;
export const POPUP_STEPS = 44;

export function tickFx(state: BeamState): void {
  let n = 0;
  for (const p of state.parts) {
    p.x += p.vx;
    p.y += p.vy;
    p.vx *= 0.97;
    p.vy = p.vy * 0.97 + (p.c === Bit.Spark || p.c === Bit.Thorn ? 0.004 : 0.022);
    if (++p.life < p.max && p.y < WATER_Y + 1) state.parts[n++] = p;
  }
  state.parts.length = n;
  n = 0;
  for (const r of state.rings) if (++r.t < RING_STEPS) state.rings[n++] = r;
  state.rings.length = n;
  n = 0;
  for (const p of state.popups) if (++p.t < POPUP_STEPS) state.popups[n++] = p;
  state.popups.length = n;
  if (state.shake > 0) state.shake--;
}
