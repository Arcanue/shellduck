/**
 * Pond Push's desync hash (`GameModule.hash`): the part of the match every LAN peer holds the same.
 *
 * During planning each peer edits only its own seat's draft; a rival's draft crosses the wire only
 * at the reveal (class B, commit-reveal). So these fields legitimately differ between peers and are
 * left out: every seat's draft (`plans`; the agreed plans live in `revealed`), the keyboard cursor,
 * the mouse drag (`drag`, `press`, `aimed`), who has locked in while planning is still open (a lock
 * is a commitment whose arrival the net layer sequences), the pause flag (never set over LAN) and
 * the undrained events. Everything the physics, the crack and the result depend on is hashed: the
 * seed, the RNG, the phase and its step count, the floes, every duck, the revealed plans, the
 * winner and the tallies.
 *
 * Canonical by construction: int32 words in a fixed order, little-endian, hashed with `hash32`.
 */

import { hash32 } from '../../engine/contracts/index.js';
import type { Phase, PondState } from './module-state.js';
import type { Floe } from './physics.js';

const PHASE_CODE: Readonly<Record<Phase, number>> = Object.freeze({ plan: 0, reveal: 1, slide: 2, shrink: 3, over: 4 });

/** `GameModule.hash`: the shared state's 32-bit hash. */
export function pondSyncHash(state: PondState): number {
  const words: number[] = [];
  const put = (v: number): void => {
    words.push(v | 0);
  };
  const floe = (f: Floe): void => {
    put(f.cx);
    put(f.cy);
    put(f.r);
  };
  put(state.seed);
  put(state.players);
  put(state.ducksPer);
  put(state.planLimit);
  for (const w of state.rng) put(w);
  put(state.match);
  put(state.round);
  put(PHASE_CODE[state.phase]);
  put(state.phaseFrames);
  floe(state.floe);
  floe(state.nextFloe);
  floe(state.oldFloe);
  for (const d of state.ducks) {
    put(d.owner);
    put(d.x);
    put(d.y);
    put(d.vx);
    put(d.vy);
    put(d.alive ? 1 : 0);
    put(d.fall);
    put(d.lastHit);
  }
  put(state.revealed.length);
  for (const plan of state.revealed) {
    for (const m of plan) {
      put(m.dir);
      put(m.power);
    }
  }
  // Locks are shared once planning has closed (everyone is locked then); while it is open they are not.
  if (state.phase !== 'plan') for (const l of state.locked) put(l ? 1 : 0);
  put(state.winner);
  for (const w of state.wins) put(w);
  for (const k of state.knockoffs) put(k);
  put(state.musicOn ? 1 : 0);
  const bytes = new Uint8Array(words.length * 4);
  const view = new DataView(bytes.buffer);
  words.forEach((w, i) => view.setInt32(i * 4, w, true));
  return hash32(bytes);
}
