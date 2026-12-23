/** Achievements: what they are, and giving each once. */

import { ACHIEVEMENTS } from './achievements.js';
import { emit } from './sim-events.js';
import type { CaperState } from './sim-types.js';

/** Bit numbers of `CaperState.got`: the places in `ACHIEVEMENTS`. */
export const ACH = Object.freeze({ FIRST: 0, COLD: 1, DRIFT: 2, STORY: 3, GOLDEN: 4, MARKET: 5, CLEAN: 6, COVER: 7 });

/** Steps of one slide that make a long drift; Golden Crumbs that make half a loaf. */
export const LONG_DRIFT = 150;
export const HALF_LOAF = 25;
/** Geese to lose in one chase. */
export const COLD_TRAIL = 4;

export function award(state: CaperState, n: number): void {
  if ((state.got & (1 << n)) !== 0) return;
  state.got |= 1 << n;
  emit(state, { type: 'achievement', id: ACHIEVEMENTS[n]!.id });
}

/** Part of the way there (0 to 1): for the ones that are counted. */
export function progress(state: CaperState, n: number, share: number): void {
  if (share >= 1) award(state, n);
  else if ((state.got & (1 << n)) === 0) emit(state, { type: 'achievement', id: ACHIEVEMENTS[n]!.id, progress: share });
}
