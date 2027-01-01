/**
 * Tic-Tac-Toe's controls: arrows/WASD/hjkl move a cursor, Enter or Space places, digits 1–9 place
 * directly (row-major, like the numbers drawn in empty cells; the numeric keypad uses its own
 * layout, 7-8-9 on top), and a click places on the clicked cell. Q quits to the hub.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { TTT_ID } from './meta.js';
import type { Dir, TttInput } from './module-state.js';
import { cellAtView } from './surface-layout.js';

export const ACTION_UP: ActionId = `${TTT_ID}.up`;
export const ACTION_DOWN: ActionId = `${TTT_ID}.down`;
export const ACTION_LEFT: ActionId = `${TTT_ID}.left`;
export const ACTION_RIGHT: ActionId = `${TTT_ID}.right`;
export const ACTION_PLACE: ActionId = `${TTT_ID}.place`;
export const ACTION_CELL: ActionId = `${TTT_ID}.cell`;
export const ACTION_CLICK: ActionId = `${TTT_ID}.click`;
export const ACTION_QUIT: ActionId = 'game.quit';
/** One action per cell for the digit keys (`tic-tac-toe.cell1` … `cell9`). */
export const CELL_ACTIONS: readonly ActionId[] = Object.freeze(Array.from({ length: 9 }, (_, i) => `${ACTION_CELL}${i + 1}`));

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

/** Keypad digit for each cell: the keypad's own grid (7 8 9 / 4 5 6 / 1 2 3). */
const KEYPAD: readonly string[] = Object.freeze(['kp7', 'kp8', 'kp9', 'kp4', 'kp5', 'kp6', 'kp1', 'kp2', 'kp3']);

export const TTT_KEYMAP: Keymap = Object.freeze({
  context: `game:${TTT_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_UP, label: 'Move', description: 'Move the cursor up', group: 'nav' as const, priority: 10, chip: Object.freeze({ ascii: 'Arrows', unicode: '←↑↓→' }) }),
    Object.freeze({ id: ACTION_DOWN, label: 'Down', description: 'Move the cursor down', group: 'nav' as const, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Left', description: 'Move the cursor left', group: 'nav' as const, priority: 12, hint: false }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Move the cursor right', group: 'nav' as const, priority: 13, hint: false }),
    Object.freeze({ id: ACTION_PLACE, label: 'Place', description: 'Place your mark at the cursor, or start the next round', group: 'primary' as const, priority: 10 }),
    ...CELL_ACTIONS.map((id, i) =>
      Object.freeze({
        id,
        label: i === 0 ? 'Quick place' : `Cell ${i + 1}`,
        description: `Place your mark in cell ${i + 1}`,
        group: 'primary' as const,
        priority: 20 + i,
        ...(i === 0 ? { chip: Object.freeze({ ascii: '1-9', unicode: '1–9' }) } : { hint: false }),
      }),
    ),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Click a cell to place your mark', group: 'nav' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_UP, chords: Object.freeze([parseChord('up'), code('w'), parseChord('k')]) }),
    Object.freeze({ action: ACTION_DOWN, chords: Object.freeze([parseChord('down'), code('s'), parseChord('j')]) }),
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_PLACE, chords: keys('enter', 'space', 'kpenter') }),
    ...CELL_ACTIONS.map((action, i) => Object.freeze({ action, chords: keys(String(i + 1), KEYPAD[i]!) })),
    Object.freeze({ action: ACTION_CLICK, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

const MOVES: readonly (readonly [ActionId, Dir])[] = Object.freeze([
  [ACTION_UP, 'up'],
  [ACTION_DOWN, 'down'],
  [ACTION_LEFT, 'left'],
  [ACTION_RIGHT, 'right'],
]);

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function tttInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): TttInput | null {
  const actions = ctx.actions;
  for (const [action, dir] of MOVES) if (actions.includes(action)) return { kind: 'move', dir };
  if (actions.includes(ACTION_PLACE)) return { kind: 'confirm' };
  for (let i = 0; i < 9; i++) if (actions.includes(CELL_ACTIONS[i]!)) return { kind: 'place', cell: i };
  if (actions.includes(ACTION_CLICK) && ev.type === 'mouse') {
    const cell = cellAtView(ctx.view.width, ctx.view.height, ev.x, ev.y);
    return cell === undefined ? null : { kind: 'place', cell };
  }
  return null;
}

const DIRS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);

/** True when `value` is a well-formed TttInput (replays, saves and LAN relays are untrusted). */
export function isTttInput(value: unknown): value is TttInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { kind?: unknown; dir?: unknown; cell?: unknown };
  switch (v.kind) {
    case 'place':
      return Number.isInteger(v.cell) && (v.cell as number) >= 0 && (v.cell as number) <= 8;
    case 'move':
      return typeof v.dir === 'string' && DIRS.has(v.dir);
    case 'confirm':
    case 'next':
      return true;
    default:
      return false;
  }
}
