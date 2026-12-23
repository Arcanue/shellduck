/**
 * Snake's juice: sparks from eaten apples and crashes, floating scores and the big banner. All of it
 * lives in the state and advances in the step (deterministic, from the cosmetic RNG stream), so a
 * replay or a restored snapshot shows exactly the same effects; the renderer only reads it.
 */

import { sfc32Next } from '../../engine/contracts/index.js';
import type { Pt } from './logic.js';

/** A spark from an eaten apple or a crash, in world cells. */
export interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  readonly max: number;
  /** Palette tone: 0 apple, 1 gold, 2 crash. */
  readonly tone: number;
}

/** A floating score, in world cells. */
export interface Popup {
  readonly x: number;
  readonly y: number;
  readonly text: string;
  life: number;
  readonly max: number;
  readonly tone: 'apple' | 'gold' | 'best';
}

/** A big centred word ("LEVEL 3", "NEW BEST!"). */
export interface Banner {
  readonly text: string;
  life: number;
  readonly max: number;
  readonly tone: 'level' | 'best';
}

/** What the juice reads and writes in the match state. */
export interface JuiceState {
  readonly fx: Uint32Array;
  sparks: Spark[];
  popups: Popup[];
  banner: Banner | null;
  flash: number;
  eatAge: number;
}

/** Unit vectors for eight spark directions (exact constants: no trigonometry in the step). */
const SPARK_DIRS: readonly (readonly [number, number])[] = Object.freeze([
  [1, 0],
  [0.7071, 0.7071],
  [0, 1],
  [-0.7071, 0.7071],
  [-1, 0],
  [-0.7071, -0.7071],
  [0, -1],
  [0.7071, -0.7071],
]);

/** Most sparks alive at once. */
export const MAX_SPARKS = 64;
const GRAVITY = 0.006;

function fxRand(state: JuiceState): number {
  return sfc32Next(state.fx) / 0x100000000;
}

/** Sparks flying out of cell `at` (cell centre), speed in cells per step. */
export function burst(state: JuiceState, at: Pt, n: number, tone: number, speed: number): void {
  for (let i = 0; i < n && state.sparks.length < MAX_SPARKS; i++) {
    const [dx, dy] = SPARK_DIRS[(i * 3 + state.sparks.length) % SPARK_DIRS.length]!;
    const v = speed * (0.55 + fxRand(state) * 0.7);
    const life = 18 + Math.floor(fxRand(state) * 16);
    state.sparks.push({ x: at.x + 0.5, y: at.y + 0.5, vx: dx * v, vy: dy * v * 0.8 - 0.02, life, max: life, tone });
  }
}

export function popup(state: JuiceState, at: Pt, text: string, tone: Popup['tone']): void {
  if (state.popups.length >= 6) state.popups.shift();
  state.popups.push({ x: at.x, y: at.y, text, life: 54, max: 54, tone });
}

/** Advances every effect by one step. */
export function tickJuice(state: JuiceState): void {
  if (state.sparks.length > 0) {
    let kept = 0;
    for (const sp of state.sparks) {
      sp.x += sp.vx;
      sp.y += sp.vy;
      sp.vy += GRAVITY;
      sp.vx *= 0.96;
      sp.life--;
      if (sp.life > 0) state.sparks[kept++] = sp;
    }
    state.sparks.length = kept;
  }
  if (state.popups.length > 0) {
    for (const p of state.popups) p.life--;
    state.popups = state.popups.filter((p) => p.life > 0);
  }
  if (state.banner !== null && --state.banner.life <= 0) state.banner = null;
  if (state.flash > 0) state.flash--;
  if (state.eatAge < 255) state.eatAge++;
}
