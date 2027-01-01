/**
 * Bug Sweeper's controls. Mouse-first: a left click reveals (or chords on a number), a right click
 * flags (or chords on a number), a middle click chords, the wheel scrolls big boards; the panel's
 * buttons and the menu rows are clickable. Everything also works from the keyboard: arrows, WASD or
 * hjkl move, Space or Enter reveal, F flag, C chord, P pause, N new board, M the difficulty menu,
 * 1-4 pick a difficulty in the menu. Q quits (in the hub: its pause menu).
 *
 * Only presses are bound, so the game plays the same without key-release events.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { DIFFICULTIES, MAX_H, MAX_W } from './difficulty.js';
import { SWEEP_ID } from './meta.js';
import type { ClickButton, Dir, SweepInput } from './module-state.js';

export const ACTION_UP: ActionId = `${SWEEP_ID}.up`;
export const ACTION_DOWN: ActionId = `${SWEEP_ID}.down`;
export const ACTION_LEFT: ActionId = `${SWEEP_ID}.left`;
export const ACTION_RIGHT: ActionId = `${SWEEP_ID}.right`;
export const ACTION_REVEAL: ActionId = `${SWEEP_ID}.reveal`;
export const ACTION_FLAG: ActionId = `${SWEEP_ID}.flag`;
export const ACTION_CHORD: ActionId = `${SWEEP_ID}.chord`;
export const ACTION_PAUSE: ActionId = `${SWEEP_ID}.pause`;
export const ACTION_NEW: ActionId = `${SWEEP_ID}.new`;
export const ACTION_MENU: ActionId = `${SWEEP_ID}.menu`;
export const ACTION_CLICK: ActionId = `${SWEEP_ID}.click`;
export const ACTION_RCLICK: ActionId = `${SWEEP_ID}.right-click`;
export const ACTION_MCLICK: ActionId = `${SWEEP_ID}.middle-click`;
export const ACTION_WHEEL_UP: ActionId = `${SWEEP_ID}.wheel-up`;
export const ACTION_WHEEL_DOWN: ActionId = `${SWEEP_ID}.wheel-down`;
export const ACTION_WHEEL_LEFT: ActionId = `${SWEEP_ID}.wheel-left`;
export const ACTION_WHEEL_RIGHT: ActionId = `${SWEEP_ID}.wheel-right`;
/** One action per difficulty for the digit keys (`bug-sweeper.pick1` …). */
export const PICK_ACTIONS: readonly ActionId[] = Object.freeze(DIFFICULTIES.map((_, i) => `${SWEEP_ID}.pick${i + 1}`));
/** The quit key: the host's own id, resolved by the host before `input()`. */
export const ACTION_QUIT: ActionId = 'game.quit';

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));
const press = (button: 'left' | 'right' | 'middle'): Chord => Object.freeze({ kind: 'mouse' as const, button, action: 'down' as const });
const wheel = (direction: 'up' | 'down' | 'left' | 'right'): Chord => Object.freeze({ kind: 'wheel' as const, direction });

export const SWEEP_KEYMAP: Keymap = Object.freeze({
  context: `game:${SWEEP_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_UP, label: 'Move', description: 'Move the cursor up (in the menu: the previous board)', group: 'nav' as const, repeat: true, priority: 10, chip: Object.freeze({ ascii: 'Arrows', unicode: '←↑↓→' }) }),
    Object.freeze({ id: ACTION_DOWN, label: 'Down', description: 'Move the cursor down (in the menu: the next board)', group: 'nav' as const, repeat: true, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Left', description: 'Move the cursor left', group: 'nav' as const, repeat: true, priority: 12, hint: false }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Move the cursor right', group: 'nav' as const, repeat: true, priority: 13, hint: false }),
    Object.freeze({ id: ACTION_REVEAL, label: 'Reveal', description: 'Reveal the tile (on a number: open its other neighbours); start a board', group: 'primary' as const, priority: 10 }),
    Object.freeze({ id: ACTION_FLAG, label: 'Flag', description: 'Flag or unflag the tile as a bug', group: 'primary' as const, priority: 20 }),
    Object.freeze({ id: ACTION_CHORD, label: 'Chord', description: 'On a number with all its flags: open its other neighbours', group: 'primary' as const, priority: 30, hint: false }),
    ...PICK_ACTIONS.map((id, i) =>
      Object.freeze({
        id,
        label: i === 0 ? 'Pick board' : `Board ${i + 1}`,
        description: `In the menu: start ${DIFFICULTIES[i]!.label}`,
        group: 'nav' as const,
        priority: 40 + i,
        hint: false,
      }),
    ),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Left click: reveal a tile, chord on a number, press a button', group: 'primary' as const, priority: 40, hint: false }),
    Object.freeze({ id: ACTION_RCLICK, label: 'Right click', description: 'Right click: flag a tile, chord on a number', group: 'primary' as const, priority: 41, hint: false }),
    Object.freeze({ id: ACTION_MCLICK, label: 'Middle click', description: 'Middle click: chord on a number', group: 'primary' as const, priority: 42, hint: false }),
    Object.freeze({ id: ACTION_WHEEL_UP, label: 'Scroll', description: 'Scroll a big board up', group: 'nav' as const, priority: 50, hint: false }),
    Object.freeze({ id: ACTION_WHEEL_DOWN, label: 'Scroll down', description: 'Scroll a big board down', group: 'nav' as const, priority: 51, hint: false }),
    Object.freeze({ id: ACTION_WHEEL_LEFT, label: 'Scroll left', description: 'Scroll a big board left', group: 'nav' as const, priority: 52, hint: false }),
    Object.freeze({ id: ACTION_WHEEL_RIGHT, label: 'Scroll right', description: 'Scroll a big board right', group: 'nav' as const, priority: 53, hint: false }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume (the board hides and the clock stops)', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION_NEW, label: 'New', description: 'A new board of the same size', group: 'context' as const, priority: 30 }),
    Object.freeze({ id: ACTION_MENU, label: 'Boards', description: 'Back to the board sizes', group: 'context' as const, priority: 40 }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_UP, chords: Object.freeze([parseChord('up'), code('w'), parseChord('k')]) }),
    Object.freeze({ action: ACTION_DOWN, chords: Object.freeze([parseChord('down'), code('s'), parseChord('j')]) }),
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_REVEAL, chords: keys('space', 'enter', 'kpenter') }),
    Object.freeze({ action: ACTION_FLAG, chords: keys('f') }),
    Object.freeze({ action: ACTION_CHORD, chords: keys('c') }),
    ...PICK_ACTIONS.map((action, i) => Object.freeze({ action, chords: keys(String(i + 1)) })),
    // 'down', not 'click': the press is the action, as on any minesweeper-style board.
    Object.freeze({ action: ACTION_CLICK, chords: Object.freeze([press('left')]) }),
    Object.freeze({ action: ACTION_RCLICK, chords: Object.freeze([press('right')]) }),
    Object.freeze({ action: ACTION_MCLICK, chords: Object.freeze([press('middle')]) }),
    Object.freeze({ action: ACTION_WHEEL_UP, chords: Object.freeze([wheel('up')]) }),
    Object.freeze({ action: ACTION_WHEEL_DOWN, chords: Object.freeze([wheel('down')]) }),
    Object.freeze({ action: ACTION_WHEEL_LEFT, chords: Object.freeze([wheel('left')]) }),
    Object.freeze({ action: ACTION_WHEEL_RIGHT, chords: Object.freeze([wheel('right')]) }),
    Object.freeze({ action: ACTION_PAUSE, chords: keys('p') }),
    Object.freeze({ action: ACTION_NEW, chords: keys('n', 'r') }),
    Object.freeze({ action: ACTION_MENU, chords: keys('m') }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

const MOVES: readonly (readonly [ActionId, Dir])[] = Object.freeze([
  [ACTION_UP, 'up'],
  [ACTION_DOWN, 'down'],
  [ACTION_LEFT, 'left'],
  [ACTION_RIGHT, 'right'],
]);

const SIMPLE: readonly (readonly [ActionId, SweepInput])[] = Object.freeze([
  [ACTION_REVEAL, Object.freeze({ kind: 'reveal' as const })],
  [ACTION_FLAG, Object.freeze({ kind: 'flag' as const })],
  [ACTION_CHORD, Object.freeze({ kind: 'chord' as const })],
  [ACTION_PAUSE, Object.freeze({ kind: 'pause' as const })],
  [ACTION_NEW, Object.freeze({ kind: 'new' as const })],
  [ACTION_MENU, Object.freeze({ kind: 'menu' as const })],
]);

const CLICKS: readonly (readonly [ActionId, ClickButton])[] = Object.freeze([
  [ACTION_CLICK, 'left'],
  [ACTION_RCLICK, 'right'],
  [ACTION_MCLICK, 'middle'],
]);

const WHEELS: readonly (readonly [ActionId, number, number])[] = Object.freeze([
  [ACTION_WHEEL_UP, 0, -1],
  [ACTION_WHEEL_DOWN, 0, 1],
  [ACTION_WHEEL_LEFT, -1, 0],
  [ACTION_WHEEL_RIGHT, 1, 0],
]);

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function sweepInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): SweepInput | null {
  const actions = ctx.actions;
  if (actions.length === 0) return null;
  for (const [action, dir] of MOVES) if (actions.includes(action)) return { kind: 'move', dir };
  for (const [action, input] of SIMPLE) if (actions.includes(action)) return input;
  for (let i = 0; i < PICK_ACTIONS.length; i++) if (actions.includes(PICK_ACTIONS[i]!)) return { kind: 'pick', diff: i };
  if (ev.type !== 'mouse') return null;
  const vw = ctx.view.width;
  const vh = ctx.view.height;
  for (const [action, button] of CLICKS) if (actions.includes(action)) return { kind: 'click', x: ev.x, y: ev.y, vw, vh, button };
  const notches = Math.max(1, Math.min(10, Math.round(ev.notches ?? 1)));
  for (const [action, dx, dy] of WHEELS) if (actions.includes(action)) return { kind: 'scroll', dx: dx * notches, dy: dy * notches, vw, vh };
  return null;
}

const DIRS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);
const BUTTONS: ReadonlySet<string> = new Set(['left', 'right', 'middle']);
const OPS: ReadonlySet<string> = new Set(['reveal', 'flag', 'chord']);
const isInt = (v: unknown, min: number, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** True when `value` is a well-formed SweepInput (replays, saves and relays are untrusted). */
export function isSweepInput(value: unknown): value is SweepInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  switch (v['kind']) {
    case 'move':
      return typeof v['dir'] === 'string' && DIRS.has(v['dir']);
    case 'click':
      return isInt(v['x'], -4096, 4096) && isInt(v['y'], -4096, 4096) && isInt(v['vw'], 1, 4096) && isInt(v['vh'], 1, 4096) && typeof v['button'] === 'string' && BUTTONS.has(v['button']);
    case 'scroll':
      return isInt(v['dx'], -50, 50) && isInt(v['dy'], -50, 50) && isInt(v['vw'], 1, 4096) && isInt(v['vh'], 1, 4096);
    case 'pick':
      return isInt(v['diff'], 0, DIFFICULTIES.length - 1);
    case 'cell':
      return isInt(v['cell'], 0, MAX_W * MAX_H - 1) && typeof v['op'] === 'string' && OPS.has(v['op']);
    case 'reveal':
    case 'flag':
    case 'chord':
    case 'pause':
    case 'new':
    case 'menu':
      return true;
    default:
      return false;
  }
}
