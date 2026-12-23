/**
 * House players: seats beyond the host's (the `players` option or the setup card) that the match
 * plays itself. `stepMatch` is `GameModule.step`: each step it asks the same bot the host uses for
 * its bot seats for every house player's input (from that player's own stream in the state, so
 * replays and saves agree), then runs `stepPond` with them after the host's inputs.
 */

import type { SeatInput } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { pondBot } from './bot.js';
import { stepPond, type PondInput, type PondState } from './module-state.js';

/** The house players' inputs for this step (none while the setup card is up or the match is paused). */
export function houseInputs(st: PondState): SeatInput<PondInput>[] {
  const out: SeatInput<PondInput>[] = [];
  if (st.setup !== null || st.paused) return out;
  for (let p = 0; p < st.players; p++) {
    if (!st.house[p]) continue;
    const input = pondBot(st, p, st.houseLevel, createRng(st.houseRng[p]!));
    if (input !== null) out.push({ player: p, input });
  }
  return out;
}

/** `GameModule.step`: the host's inputs, then the house players'. */
export function stepMatch(st: PondState, inputs: readonly SeatInput<PondInput>[]): void {
  const house = houseInputs(st);
  stepPond(st, house.length === 0 ? inputs : [...inputs, ...house]);
}
