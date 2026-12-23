/**
 * Pond Push with a friend: the game's network seat spec (`NetChoiceSpec`,
 * src/net/games/choice-screen.ts).
 *
 * A choice is a whole plan (plan-codec.ts, a byte per duck). The other computer learns only that a
 * plan is locked in until both are; then both slide the same ducks. The planning clock runs on each
 * player's own screen and locks the plan in as it stands when it is up.
 */

import { DIRECTIONS } from './physics.js';
import { OVER_DELAY, type PondInput, type PondState } from './module-state.js';
import { decodePlan, encodePlan } from './plan-codec.js';

const timedOut = (s: PondState): boolean => s.phase === 'plan' && s.phaseFrames >= s.planLimit - 1;

export const POND_NET = Object.freeze({
  netAbi: 'pond-net-1',
  maxChoiceBytes: 4,
  start(state: PondState, setup: { readonly round: number }): void {
    state.match = setup.round;
  },
  choosing: (s: PondState) => s.phase === 'plan',
  winner: (s: PondState): number | 'draw' | undefined => (s.phase !== 'over' ? undefined : s.winner < 0 ? 'draw' : s.winner),
  choice: (input: PondInput, state: PondState, seat: number): Uint8Array | undefined => (input.kind === 'lock' ? encodePlan(state.plans[seat]!) : undefined),
  valid(b: Uint8Array, state: PondState): boolean {
    try {
      return decodePlan(b, state.ducksPer).every((m) => m.dir < DIRECTIONS);
    } catch {
      return false;
    }
  },
  play(state: PondState, choices: readonly Uint8Array[]): void {
    choices.forEach((b, seat) => {
      state.plans[seat] = decodePlan(b, state.ducksPer).map((m, k) => (state.ducks[seat * state.ducksPer + k]!.alive ? m : { dir: m.dir, power: 0 }));
      state.locked[seat] = true;
    });
  },
  chosen(state: PondState, seat: number): void {
    state.locked[seat] = true;
  },
  before(s: PondState): void {
    if (timedOut(s)) s.phaseFrames = s.planLimit - 2;
  },
  auto: (s: PondState): PondInput | undefined => (timedOut(s) ? { kind: 'lock' } : undefined),
  shown: (s: PondState) => s.phaseFrames >= OVER_DELAY - 1,
  snapshot(s: PondState): Uint8Array {
    const words = [s.seed, ...s.rng, s.round, s.phase === 'over' ? 1 : 0, s.winner, s.floe.cx, s.floe.cy, s.floe.r, ...s.wins, ...s.knockoffs];
    for (const d of s.ducks) words.push(d.x, d.y, d.alive ? 1 : 0);
    return new Uint8Array(Int32Array.from(words).buffer);
  },
});
