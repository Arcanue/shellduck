/**
 * Four in a Row's controls: ←/→ (or A/D, H/L) move the disc over the columns, Enter, Space or ↓
 * drops it, digits 1–7 drop straight into a column (the numbers under the board), and the mouse
 * points and clicks: a click anywhere on a column drops there, the wheel moves the disc, and plain
 * motion (where the terminal reports it) aims. Enter, Space or a click also start the next round.
 * Q quits to the hub. Nothing needs a key release.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { COLS } from './logic.js';
import { FIAR_ID } from './meta.js';
import type { Dir, FiarInput } from './module-state.js';
import { colAtView } from './surface-layout.js';

export const ACTION_LEFT: ActionId = `${FIAR_ID}.left`;
export const ACTION_RIGHT: ActionId = `${FIAR_ID}.right`;
export const ACTION_DROP: ActionId = `${FIAR_ID}.drop`;
export const ACTION_COL: ActionId = `${FIAR_ID}.col`;
export const ACTION_CLICK: ActionId = `${FIAR_ID}.click`;
export const ACTION_WHEEL_LEFT: ActionId = `${FIAR_ID}.wheel-left`;
export const ACTION_WHEEL_RIGHT: ActionId = `${FIAR_ID}.wheel-right`;
export const ACTION_QUIT: ActionId = 'game.quit';
/** One action per column for the digit keys (`four-in-a-row.col1` … `col7`). */
export const COL_ACTIONS: readonly ActionId[] = Object.freeze(Array.from({ length: COLS }, (_, i) => `${ACTION_COL}${i + 1}`));

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const FIAR_KEYMAP: Keymap = Object.freeze({
  context: `game:${FIAR_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_LEFT, label: 'Aim', description: 'Move the disc one column left', group: 'nav' as const, priority: 10, chip: Object.freeze({ ascii: 'Left/Right', unicode: '←→' }) }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Move the disc one column right', group: 'nav' as const, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_DROP, label: 'Drop', description: 'Drop your disc in the aimed column, or start the next round', group: 'primary' as const, priority: 10 }),
    ...COL_ACTIONS.map((id, i) =>
      Object.freeze({
        id,
        label: i === 0 ? 'Drop in column' : `Column ${i + 1}`,
        description: `Drop your disc in column ${i + 1}`,
        group: 'primary' as const,
        priority: 20 + i,
        ...(i === 0 ? { chip: Object.freeze({ ascii: '1-7', unicode: '1–7' }) } : { hint: false }),
      }),
    ),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Click a column to drop your disc there', group: 'nav' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_WHEEL_LEFT, label: 'Wheel', description: 'Scroll to move the disc left', group: 'nav' as const, priority: 31, hint: false }),
    Object.freeze({ id: ACTION_WHEEL_RIGHT, label: 'Wheel', description: 'Scroll to move the disc right', group: 'nav' as const, priority: 32, hint: false }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_DROP, chords: Object.freeze([parseChord('enter'), parseChord('space'), parseChord('kpenter'), parseChord('down'), code('s'), parseChord('j')]) }),
    ...COL_ACTIONS.map((action, i) => Object.freeze({ action, chords: keys(String(i + 1), `kp${i + 1}`) })),
    Object.freeze({ action: ACTION_CLICK, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_WHEEL_LEFT, chords: Object.freeze([Object.freeze({ kind: 'wheel' as const, direction: 'up' as const }), Object.freeze({ kind: 'wheel' as const, direction: 'left' as const })]) }),
    Object.freeze({ action: ACTION_WHEEL_RIGHT, chords: Object.freeze([Object.freeze({ kind: 'wheel' as const, direction: 'down' as const }), Object.freeze({ kind: 'wheel' as const, direction: 'right' as const })]) }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

const MOVES: readonly (readonly [ActionId, Dir])[] = Object.freeze([
  [ACTION_LEFT, 'left'],
  [ACTION_RIGHT, 'right'],
  [ACTION_WHEEL_LEFT, 'left'],
  [ACTION_WHEEL_RIGHT, 'right'],
]);

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function fiarInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): FiarInput | null {
  const actions = ctx.actions;
  for (const [action, dir] of MOVES) if (actions.includes(action)) return { kind: 'move', dir };
  if (actions.includes(ACTION_DROP)) return { kind: 'confirm' };
  for (let i = 0; i < COLS; i++) if (actions.includes(COL_ACTIONS[i]!)) return { kind: 'drop', col: i };
  if (ev.type !== 'mouse') return null;
  if (actions.includes(ACTION_CLICK)) {
    const col = colAtView(ctx.view.width, ctx.view.height, ev.x, ev.y);
    // A click off the board still starts the next round (confirm does nothing else mid-round).
    return col === undefined ? { kind: 'next' } : { kind: 'drop', col };
  }
  if (ev.action === 'move' || ev.action === 'drag') {
    const col = colAtView(ctx.view.width, ctx.view.height, ev.x, ev.y);
    return col === undefined ? null : { kind: 'aim', col };
  }
  return null;
}

const DIRS: ReadonlySet<string> = new Set(['left', 'right']);

/** True when `value` is a well-formed FiarInput (replays, saves and LAN relays are untrusted). */
export function isFiarInput(value: unknown): value is FiarInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { kind?: unknown; dir?: unknown; col?: unknown };
  switch (v.kind) {
    case 'drop':
    case 'aim':
      return Number.isInteger(v.col) && (v.col as number) >= 0 && (v.col as number) < COLS;
    case 'move':
      return typeof v.dir === 'string' && DIRS.has(v.dir);
    case 'confirm':
    case 'next':
      return true;
    default:
      return false;
  }
}
