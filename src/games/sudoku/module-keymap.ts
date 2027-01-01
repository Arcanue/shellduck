/**
 * Sudoku's controls. Everything works from the keyboard: arrows (or W/S/A/D, K/J/L) move, 1-9 fill
 * (marks in notes mode), N toggles notes mode, X, 0, Backspace or Delete erase, H hints, U undoes,
 * E shows or hides mistakes, P pauses, R starts a new puzzle, M opens the difficulty menu, Enter or
 * Space start. And with the mouse: click a cell to select it (right click erases it), click a digit
 * on the pad to place it (right click toggles a mark), and every button and menu row is clickable.
 * Q quits (in the hub: its pause menu).
 *
 * Only presses are bound, so the game plays the same without key-release events. H is the hint, so
 * the vi-style keys stop at K/J/L, as in the classic game.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { DIFFICULTIES } from './logic.js';
import { SUDOKU_ID } from './meta.js';
import type { ClickButton, Dir, SudokuInput } from './module-state.js';

export const ACTION_UP: ActionId = `${SUDOKU_ID}.up`;
export const ACTION_DOWN: ActionId = `${SUDOKU_ID}.down`;
export const ACTION_LEFT: ActionId = `${SUDOKU_ID}.left`;
export const ACTION_RIGHT: ActionId = `${SUDOKU_ID}.right`;
/** One action per digit (`sudoku.digit1` …); in the menu 1-4 pick a difficulty. */
export const DIGIT_ACTIONS: readonly ActionId[] = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `${SUDOKU_ID}.digit${d}`));
export const ACTION_CLEAR: ActionId = `${SUDOKU_ID}.clear`;
export const ACTION_NOTES: ActionId = `${SUDOKU_ID}.notes`;
export const ACTION_HINT: ActionId = `${SUDOKU_ID}.hint`;
export const ACTION_UNDO: ActionId = `${SUDOKU_ID}.undo`;
export const ACTION_MISTAKES: ActionId = `${SUDOKU_ID}.mistakes`;
export const ACTION_CONFIRM: ActionId = `${SUDOKU_ID}.confirm`;
export const ACTION_PAUSE: ActionId = `${SUDOKU_ID}.pause`;
export const ACTION_NEW: ActionId = `${SUDOKU_ID}.new`;
export const ACTION_MENU: ActionId = `${SUDOKU_ID}.menu`;
export const ACTION_CLICK: ActionId = `${SUDOKU_ID}.click`;
export const ACTION_RCLICK: ActionId = `${SUDOKU_ID}.right-click`;
export const ACTION_MCLICK: ActionId = `${SUDOKU_ID}.middle-click`;
/** The quit key: the host's own id, resolved by the host before `input()`. */
export const ACTION_QUIT: ActionId = 'game.quit';

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));
const press = (button: ClickButton): Chord => Object.freeze({ kind: 'mouse' as const, button, action: 'down' as const });

export const SUDOKU_KEYMAP: Keymap = Object.freeze({
  context: `game:${SUDOKU_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_UP, label: 'Move', description: 'Move the cursor up (in the menu: the previous difficulty)', group: 'nav' as const, repeat: true, priority: 10, chip: Object.freeze({ ascii: 'Arrows', unicode: '←↑↓→' }) }),
    Object.freeze({ id: ACTION_DOWN, label: 'Down', description: 'Move the cursor down (in the menu: the next difficulty)', group: 'nav' as const, repeat: true, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Left', description: 'Move the cursor left', group: 'nav' as const, repeat: true, priority: 12, hint: false }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Move the cursor right', group: 'nav' as const, repeat: true, priority: 13, hint: false }),
    ...DIGIT_ACTIONS.map((id, i) =>
      Object.freeze({
        id,
        label: i === 0 ? 'Fill' : `Digit ${i + 1}`,
        description: i === 0 ? 'Fill the cell with 1-9 (a pencil mark in notes mode; in the menu: pick a difficulty)' : `Fill the cell with ${i + 1}`,
        group: 'primary' as const,
        priority: 10 + i,
        ...(i === 0 ? { chip: Object.freeze({ ascii: '1-9', unicode: '1-9' }) } : { hint: false }),
      }),
    ),
    Object.freeze({ id: ACTION_NOTES, label: 'Notes', description: 'Notes mode on or off: digits become pencil marks', group: 'primary' as const, priority: 20 }),
    Object.freeze({ id: ACTION_CLEAR, label: 'Erase', description: 'Erase the cell (its digit and its marks)', group: 'primary' as const, priority: 21 }),
    Object.freeze({ id: ACTION_HINT, label: 'Hint', description: 'Use a hint: the right digit goes into the cell (or the next open one)', group: 'primary' as const, priority: 22 }),
    Object.freeze({ id: ACTION_UNDO, label: 'Undo', description: 'Undo the last entry, erase or mark', group: 'primary' as const, priority: 23 }),
    Object.freeze({ id: ACTION_MISTAKES, label: 'Mistakes', description: 'Show or hide mistakes', group: 'context' as const, priority: 25, hint: false }),
    Object.freeze({ id: ACTION_CONFIRM, label: 'Start', description: 'Start the highlighted difficulty; the next puzzle once one is solved', group: 'primary' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Left click: select a cell, place a pad digit, press a button', group: 'primary' as const, priority: 40, hint: false }),
    Object.freeze({ id: ACTION_RCLICK, label: 'Right click', description: 'Right click: erase a cell, or toggle a pad digit as a mark', group: 'primary' as const, priority: 41, hint: false }),
    Object.freeze({ id: ACTION_MCLICK, label: 'Middle click', description: 'Middle click: toggle a pad digit as a mark', group: 'primary' as const, priority: 42, hint: false }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume (the grid hides and the clock stops)', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION_NEW, label: 'New', description: 'A new puzzle of the same difficulty', group: 'context' as const, priority: 30 }),
    Object.freeze({ id: ACTION_MENU, label: 'Levels', description: 'Back to the difficulties', group: 'context' as const, priority: 40 }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_UP, chords: Object.freeze([parseChord('up'), code('w'), parseChord('k')]) }),
    Object.freeze({ action: ACTION_DOWN, chords: Object.freeze([parseChord('down'), code('s'), parseChord('j')]) }),
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    ...DIGIT_ACTIONS.map((action, i) => Object.freeze({ action, chords: keys(String(i + 1)) })),
    Object.freeze({ action: ACTION_NOTES, chords: keys('n') }),
    Object.freeze({ action: ACTION_CLEAR, chords: keys('x', '0', 'backspace', 'delete') }),
    Object.freeze({ action: ACTION_HINT, chords: keys('h') }),
    Object.freeze({ action: ACTION_UNDO, chords: keys('u') }),
    Object.freeze({ action: ACTION_MISTAKES, chords: keys('e') }),
    Object.freeze({ action: ACTION_CONFIRM, chords: keys('enter', 'kpenter', 'space') }),
    // 'down', not 'click': the press is the action.
    Object.freeze({ action: ACTION_CLICK, chords: Object.freeze([press('left')]) }),
    Object.freeze({ action: ACTION_RCLICK, chords: Object.freeze([press('right')]) }),
    Object.freeze({ action: ACTION_MCLICK, chords: Object.freeze([press('middle')]) }),
    Object.freeze({ action: ACTION_PAUSE, chords: keys('p') }),
    Object.freeze({ action: ACTION_NEW, chords: keys('r') }),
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

const SIMPLE: readonly (readonly [ActionId, SudokuInput])[] = Object.freeze([
  [ACTION_CLEAR, Object.freeze({ kind: 'clear' as const })],
  [ACTION_NOTES, Object.freeze({ kind: 'notes' as const })],
  [ACTION_HINT, Object.freeze({ kind: 'hint' as const })],
  [ACTION_UNDO, Object.freeze({ kind: 'undo' as const })],
  [ACTION_MISTAKES, Object.freeze({ kind: 'mistakes' as const })],
  [ACTION_CONFIRM, Object.freeze({ kind: 'confirm' as const })],
  [ACTION_PAUSE, Object.freeze({ kind: 'pause' as const })],
  [ACTION_NEW, Object.freeze({ kind: 'new' as const })],
  [ACTION_MENU, Object.freeze({ kind: 'menu' as const })],
]);

const CLICKS: readonly (readonly [ActionId, ClickButton])[] = Object.freeze([
  [ACTION_CLICK, 'left'],
  [ACTION_RCLICK, 'right'],
  [ACTION_MCLICK, 'middle'],
]);

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function sudokuInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): SudokuInput | null {
  const actions = ctx.actions;
  if (actions.length === 0) return null;
  for (const [action, dir] of MOVES) if (actions.includes(action)) return { kind: 'move', dir };
  for (let i = 0; i < DIGIT_ACTIONS.length; i++) if (actions.includes(DIGIT_ACTIONS[i]!)) return { kind: 'digit', d: i + 1 };
  for (const [action, input] of SIMPLE) if (actions.includes(action)) return input;
  if (ev.type !== 'mouse') return null;
  for (const [action, button] of CLICKS) if (actions.includes(action)) return { kind: 'click', x: ev.x, y: ev.y, vw: ctx.view.width, vh: ctx.view.height, button };
  return null;
}

const DIRS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);
const BUTTONS: ReadonlySet<string> = new Set(['left', 'right', 'middle']);
const isInt = (v: unknown, min: number, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** True when `value` is a well-formed SudokuInput (replays, saves and relays are untrusted). */
export function isSudokuInput(value: unknown): value is SudokuInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  switch (v['kind']) {
    case 'move':
      return typeof v['dir'] === 'string' && DIRS.has(v['dir']);
    case 'select':
      return isInt(v['cell'], 0, 80);
    case 'digit':
    case 'note':
      return isInt(v['d'], 1, 9);
    case 'click':
      return isInt(v['x'], -4096, 4096) && isInt(v['y'], -4096, 4096) && isInt(v['vw'], 1, 4096) && isInt(v['vh'], 1, 4096) && typeof v['button'] === 'string' && BUTTONS.has(v['button']);
    case 'pick':
      return isInt(v['diff'], 0, DIFFICULTIES.length - 1);
    case 'clear':
    case 'hint':
    case 'undo':
    case 'notes':
    case 'mistakes':
    case 'confirm':
    case 'pause':
    case 'new':
    case 'menu':
      return true;
    default:
      return false;
  }
}
