/**
 * House ducks (types.ts CTRL_HOUSE): the bots the match plays itself, for the ducks beyond the seats
 * the host filled. The hub seats `meta.players.min` (two: you and one bot); the match-setup card and
 * `options.ducks` add up to two more, and this is what gives them a turn.
 *
 * A house duck runs exactly the code a bot seat runs (`lobBot`), reading the state before the step
 * as the host's bots do, with its dice from `houseRng` in the state. So a replay, a restored save
 * and every LAN peer throw the very same bread, and a house duck is as strong as a bot seat of its
 * level (bot.test.ts plays them against each other).
 */

import type { SeatInput } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { lobBot } from './bot.js';
import { stepLob } from './module-state.js';
import { CTRL_HOUSE, LEVELS, type LobGame, type LobInput } from './types.js';

/** What the house duck that may act now does this step, with its seat, or null. */
export function houseInput(st: LobGame): SeatInput<LobInput> | null {
  if (st.phase !== 'aim' && st.phase !== 'over') return null;
  for (let p = 0; p < st.seats; p++) {
    if (st.ctrl[p] !== CTRL_HOUSE) continue;
    // Only the duck whose turn it is acts while aiming (and only a demo's winner starts the next round).
    if (st.phase === 'aim' && p !== st.turn) continue;
    const input = lobBot(st, p, LEVELS[st.levels[p]!] ?? 'normal', createRng(st.houseRng));
    if (input !== null) return { player: p, input };
  }
  return null;
}

/** `GameModule.step`: the seats' inputs, plus the house duck's when one acts, then one step. */
export function stepMatch(st: LobGame, inputs: readonly SeatInput<LobInput>[]): void {
  const house = houseInput(st);
  stepLob(st, house === null ? inputs : [...inputs, house]);
}
