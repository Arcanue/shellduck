/**
 * Rock Paper Scissors' controls: R, P and S (or 1, 2 and 3) throw at once; Left/Right (A/D, H/L)
 * move a cursor over the three throw buttons and Enter or Space throws it; Enter or Space also goes
 * on after a reveal or a finished match. A click on a throw button throws it; a click anywhere else
 * goes on after a reveal or a match. Q quits to the hub. Every input is a press: nothing needs a key
 * release.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { RPS_ID } from './meta.js';
import type { RpsInput } from './module-state.js';
import { buttonAtView } from './surface-layout.js';

export const ACTION_LEFT: ActionId = `${RPS_ID}.left`;
export const ACTION_RIGHT: ActionId = `${RPS_ID}.right`;
export const ACTION_THROW: ActionId = `${RPS_ID}.throw`;
export const ACTION_ROCK: ActionId = `${RPS_ID}.rock`;
export const ACTION_PAPER: ActionId = `${RPS_ID}.paper`;
export const ACTION_SCISSORS: ActionId = `${RPS_ID}.scissors`;
export const ACTION_CLICK: ActionId = `${RPS_ID}.click`;
export const ACTION_QUIT: ActionId = 'game.quit';

/** The direct-throw actions, by throw (0 rock, 1 paper, 2 scissors). */
export const THROW_ACTIONS: readonly ActionId[] = Object.freeze([ACTION_ROCK, ACTION_PAPER, ACTION_SCISSORS]);

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const RPS_KEYMAP: Keymap = Object.freeze({
  context: `game:${RPS_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_ROCK, label: 'Rock', description: 'Throw rock', group: 'primary' as const, priority: 10, chip: Object.freeze({ ascii: 'R/1', unicode: 'R/1' }) }),
    Object.freeze({ id: ACTION_PAPER, label: 'Paper', description: 'Throw paper', group: 'primary' as const, priority: 11, chip: Object.freeze({ ascii: 'P/2', unicode: 'P/2' }) }),
    Object.freeze({ id: ACTION_SCISSORS, label: 'Scissors', description: 'Throw scissors', group: 'primary' as const, priority: 12, chip: Object.freeze({ ascii: 'S/3', unicode: 'S/3' }) }),
    Object.freeze({ id: ACTION_LEFT, label: 'Choose', description: 'Move the cursor to the throw on the left', group: 'nav' as const, priority: 10, chip: Object.freeze({ ascii: 'Left/Right', unicode: '←→' }) }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Move the cursor to the throw on the right', group: 'nav' as const, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_THROW, label: 'Throw / next', description: 'Throw the highlighted move, or go on to the next round or match', group: 'primary' as const, priority: 20 }),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Click a throw button to throw it; click elsewhere to go on', group: 'nav' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_ROCK, chords: keys('r', '1', 'kp1') }),
    Object.freeze({ action: ACTION_PAPER, chords: keys('p', '2', 'kp2') }),
    Object.freeze({ action: ACTION_SCISSORS, chords: keys('s', '3', 'kp3') }),
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_THROW, chords: keys('enter', 'space', 'kpenter') }),
    Object.freeze({ action: ACTION_CLICK, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function rpsInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): RpsInput | null {
  const actions = ctx.actions;
  for (let m = 0; m < 3; m++) if (actions.includes(THROW_ACTIONS[m]!)) return { kind: 'throw', move: m };
  if (actions.includes(ACTION_LEFT)) return { kind: 'move', dir: -1 };
  if (actions.includes(ACTION_RIGHT)) return { kind: 'move', dir: 1 };
  if (actions.includes(ACTION_THROW)) return { kind: 'confirm' };
  if (actions.includes(ACTION_CLICK) && ev.type === 'mouse') {
    const m = buttonAtView(ctx.view.width, ctx.view.height, ev.x, ev.y);
    return m === undefined ? { kind: 'next' } : { kind: 'throw', move: m };
  }
  return null;
}

/** True when `value` is a well-formed RpsInput (replays, saves and LAN relays are untrusted). */
export function isRpsInput(value: unknown): value is RpsInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { kind?: unknown; move?: unknown; dir?: unknown };
  switch (v.kind) {
    case 'throw':
      return v.move === 0 || v.move === 1 || v.move === 2;
    case 'move':
      return v.dir === -1 || v.dir === 1;
    case 'confirm':
    case 'next':
      return true;
    default:
      return false;
  }
}
