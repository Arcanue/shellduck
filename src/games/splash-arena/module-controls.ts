/**
 * Splash Arena's control schemes, behind one small seam.
 *
 * THE SEAM: `padFromActions` is the only place where held and pressed actions become the direction
 * bits of the input byte, and `schemeOf` the only place that says which scheme applies. The realtime
 * stream adds control schemes to the engine (`GameModule.controls`, `InputCtx.controls` with
 * `moveX`/`moveY`, schemes 'hold' | 'latch' | 'cruise' | 'turn', `src/engine/input/schemes`); that
 * work is not in this worktree. After the merge this file is what to replace: read the direction
 * from `ctx.controls` here, drop IN_TAPS and the latch bookkeeping in sim.ts (`Duck.heading`,
 * `turn`, `flip`, `latch`), and bump the sim ABI.
 *
 * The two schemes this game needs until then:
 * - hold: one cell per tap, and on while the key is held. The default where the terminal reports
 *   key releases.
 * - latch: a tap sets the duck going that way until something stops it or Stop is pressed; a tap to
 *   the side is a turn taken at the next opening. The default where there are no key releases, so
 *   that a duck never needs a held key it cannot see.
 *
 * The scheme is applied inside the simulation, from the byte alone (the IN_TAPS bit says "these
 * direction bits are key presses, there are no holds"), and a player may swap it (T): that swap is
 * part of the duck's state, so replays and LAN peers agree on it.
 */

import type { ActionId, ActionState, InputCaps } from '../../engine/contracts/index.js';
import { IN_DOWN, IN_LEFT, IN_RIGHT, IN_STOP, IN_TAPS, IN_UP } from './rules.js';

export type ControlScheme = 'hold' | 'latch';

/** The scheme a terminal starts with. */
export function defaultScheme(caps: Pick<InputCaps, 'releaseEvents'>): ControlScheme {
  return caps.releaseEvents ? 'hold' : 'latch';
}

/** The scheme in force for a duck: the terminal's default, swapped when the player asked (T). */
export function schemeOf(tapsOnly: boolean, swapped: boolean): ControlScheme {
  return tapsOnly !== swapped ? 'latch' : 'hold';
}

/** The four direction actions and the Stop action, as the keymap names them. */
export interface PadActions {
  readonly up: ActionId;
  readonly right: ActionId;
  readonly down: ActionId;
  readonly left: ActionId;
  readonly stop: ActionId;
}

/**
 * The direction bits of the input byte for this step.
 *
 * With key releases a direction bit is set while its key is down (and for a tap that began and ended
 * between two steps). Without them a bit is set only in the step its key was pressed or repeated,
 * and IN_TAPS is set in every byte so the simulation knows not to wait for a hold.
 */
export function padFromActions(state: ActionState, caps: Pick<InputCaps, 'releaseEvents'>, actions: PadActions): number {
  const holds = caps.releaseEvents;
  let pad = holds ? 0 : IN_TAPS;
  if (state.pressed(actions.stop)) return pad | IN_STOP;
  if (state.pressed(actions.up) || (holds && state.isHeld(actions.up))) pad |= IN_UP;
  if (state.pressed(actions.right) || (holds && state.isHeld(actions.right))) pad |= IN_RIGHT;
  if (state.pressed(actions.down) || (holds && state.isHeld(actions.down))) pad |= IN_DOWN;
  if (state.pressed(actions.left) || (holds && state.isHeld(actions.left))) pad |= IN_LEFT;
  // Two opposite keys held: the newer press wins while it is fresh, else they cancel to "no way".
  if ((pad & IN_STOP) === IN_STOP) pad &= state.pressed(actions.up) ? ~IN_DOWN : state.pressed(actions.down) ? ~IN_UP : ~IN_STOP;
  if ((pad & (IN_LEFT | IN_RIGHT)) === (IN_LEFT | IN_RIGHT)) {
    pad &= state.pressed(actions.left) ? ~IN_RIGHT : state.pressed(actions.right) ? ~IN_LEFT : ~(IN_LEFT | IN_RIGHT);
  }
  return pad;
}
