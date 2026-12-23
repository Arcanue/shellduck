/** What the simulation tells the host (sounds, achievements), and little effects. */

import type { CueId, GameEvent } from '../../engine/contracts/index.js';
import { CUE, type CueName } from './module-cues.js';
import { MAX_FX } from './sim-tuning.js';
import type { CaperState } from './sim-types.js';

/** Farther than this from the player, a sound is not heard. */
const EARSHOT = 130;

/** Queues a sound. With a place, it is heard from that side, and not at all from afar. */
export function cue(state: CaperState, name: CueName, x?: number, y?: number): void {
  if (state.ev.length > 48) return;
  const id: CueId = CUE[name];
  if (x === undefined || y === undefined) {
    state.ev.push({ type: 'cue', cue: id });
    return;
  }
  const dx = x - state.player.x;
  const dy = y - state.player.y;
  if (Math.abs(dx) + Math.abs(dy) > EARSHOT) return;
  const far = Math.min(1, (Math.abs(dx) + Math.abs(dy)) / EARSHOT);
  state.ev.push({ type: 'cue', cue: id, pan: Math.max(-1, Math.min(1, dx / 90)), volume: 1 - far * 0.7 });
}

export function emit(state: CaperState, ev: GameEvent): void {
  state.ev.push(ev);
}

export function fx(state: CaperState, k: number, x: number, y: number, vx: number, vy: number, max: number): void {
  if (state.fx.length >= MAX_FX) state.fx.shift();
  state.fx.push({ k, x, y, vx, vy, t: 0, max });
}
