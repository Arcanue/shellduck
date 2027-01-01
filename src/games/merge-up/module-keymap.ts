/**
 * Merge Up's controls: the keymap the host shows as hint chips and lets players remap, and the
 * mapping from resolved actions (and clicks) to the game's input type.
 *
 * The game never looks at raw keys: the host resolves every event against this keymap (after user
 * remaps) and hands `input()` the actions it fired. Clicks need the event itself: a left click on a
 * button presses it, and a click on the board slides towards the edge nearest the click (or presses
 * the card button under it while a card covers the board); see `pointAt` in surface-layout.ts.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import type { Dir } from './logic.js';
import { MERGE_UP_ID } from './meta.js';
import { mergeLayout, pointAt } from './surface-layout.js';

/**
 * What a step can be told:
 * - `slide`: slide every tile one way (a new tile drops in when anything moved).
 * - `tap`: a click on the board: a slide while playing; with `card`, the card button under it.
 * - `undo`: take the last move back (one step).
 * - `go`: Enter/Space/C. Keep going from the goal card, or a new game from the end card.
 * - `restart`: a new game (mid-run it asks first: press it again within two seconds).
 * - `pause`: the in-game pause card.
 */
export type MergeInput =
  | { readonly kind: 'slide'; readonly dir: Dir }
  | { readonly kind: 'tap'; readonly dir: Dir; readonly card?: 'go' | 'new' }
  | { readonly kind: 'undo' }
  | { readonly kind: 'go' }
  | { readonly kind: 'restart' }
  | { readonly kind: 'pause' };

export const ACTION_UP: ActionId = `${MERGE_UP_ID}.up`;
export const ACTION_DOWN: ActionId = `${MERGE_UP_ID}.down`;
export const ACTION_LEFT: ActionId = `${MERGE_UP_ID}.left`;
export const ACTION_RIGHT: ActionId = `${MERGE_UP_ID}.right`;
export const ACTION_UNDO: ActionId = `${MERGE_UP_ID}.undo`;
export const ACTION_GO: ActionId = `${MERGE_UP_ID}.go`;
export const ACTION_POINT: ActionId = `${MERGE_UP_ID}.point`;
export const ACTION_PAUSE: ActionId = `${MERGE_UP_ID}.pause`;
export const ACTION_RESTART: ActionId = `${MERGE_UP_ID}.restart`;
/** The quit key: the host's own id, resolved by the host before `input()` (the hub opens its pause menu). */
export const ACTION_QUIT: ActionId = 'game.quit';

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const MERGE_UP_KEYMAP: Keymap = Object.freeze({
  context: `game:${MERGE_UP_ID}`,
  actions: Object.freeze([
    // One chip stands for all four directions; the other three stay in help only.
    Object.freeze({ id: ACTION_UP, label: 'Slide', description: 'Slide every tile up', group: 'primary' as const, priority: 10, chip: Object.freeze({ ascii: 'Arrows', unicode: '←↑↓→' }) }),
    Object.freeze({ id: ACTION_DOWN, label: 'Down', description: 'Slide every tile down', group: 'primary' as const, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Left', description: 'Slide every tile left', group: 'primary' as const, priority: 12, hint: false }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Slide every tile right', group: 'primary' as const, priority: 13, hint: false }),
    Object.freeze({ id: ACTION_UNDO, label: 'Undo', description: 'Take the last move back (one step)', group: 'primary' as const, priority: 20 }),
    Object.freeze({ id: ACTION_GO, label: 'Keep going', description: 'Keep going after reaching 2048, or start a new game when no move is left', group: 'primary' as const, priority: 30, hint: false }),
    Object.freeze({
      id: ACTION_POINT,
      label: 'Click',
      description: 'Click the board near an edge to slide that way; click a button to press it',
      group: 'nav' as const,
      priority: 30,
      hint: false,
    }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION_RESTART, label: 'New game', description: 'Start a new game (press twice mid-game)', group: 'context' as const, priority: 30 }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    // Arrows, WASD by position (AZERTY and Dvorak keep the shape) and vi keys.
    Object.freeze({ action: ACTION_UP, chords: Object.freeze([parseChord('up'), code('w'), parseChord('k')]) }),
    Object.freeze({ action: ACTION_DOWN, chords: Object.freeze([parseChord('down'), code('s'), parseChord('j')]) }),
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_UNDO, chords: keys('u', 'z', 'backspace') }),
    Object.freeze({ action: ACTION_GO, chords: keys('enter', 'space', 'kpenter', 'c') }),
    Object.freeze({ action: ACTION_POINT, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'click' as const })]) }),
    Object.freeze({ action: ACTION_PAUSE, chords: keys('p') }),
    Object.freeze({ action: ACTION_RESTART, chords: keys('r', 'n') }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

const SLIDES: readonly (readonly [ActionId, Dir])[] = Object.freeze([
  [ACTION_UP, 'up'],
  [ACTION_DOWN, 'down'],
  [ACTION_LEFT, 'left'],
  [ACTION_RIGHT, 'right'],
]);

const UNDO: MergeInput = Object.freeze({ kind: 'undo' });
const GO: MergeInput = Object.freeze({ kind: 'go' });
const PAUSE: MergeInput = Object.freeze({ kind: 'pause' });
const RESTART: MergeInput = Object.freeze({ kind: 'restart' });
const SLIDE: Readonly<Record<Dir, MergeInput>> = Object.freeze({
  up: Object.freeze({ kind: 'slide', dir: 'up' }),
  down: Object.freeze({ kind: 'slide', dir: 'down' }),
  left: Object.freeze({ kind: 'slide', dir: 'left' }),
  right: Object.freeze({ kind: 'slide', dir: 'right' }),
});

/** The input for one slide (shared frozen objects). */
export function slideInput(dir: Dir): MergeInput {
  return SLIDE[dir];
}

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function mergeInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): MergeInput | null {
  const actions = ctx.actions;
  for (const [action, dir] of SLIDES) if (actions.includes(action)) return SLIDE[dir];
  if (actions.includes(ACTION_POINT) && ev.type === 'mouse') return inputFromClick(ev.x, ev.y, ctx.view.width, ctx.view.height);
  if (actions.includes(ACTION_UNDO)) return UNDO;
  if (actions.includes(ACTION_GO)) return GO;
  if (actions.includes(ACTION_PAUSE)) return PAUSE;
  if (actions.includes(ACTION_RESTART)) return RESTART;
  return null;
}

/** The input a click at view cell (x, y) stands for, or null where nothing clickable is drawn. */
export function inputFromClick(x: number, y: number, cols: number, rows: number): MergeInput | null {
  const t = pointAt(mergeLayout(cols, rows), x, y);
  if (t === undefined) return null;
  if (t.kind === 'button') return t.id === 'undo' ? UNDO : RESTART;
  return t.card === undefined ? Object.freeze({ kind: 'tap', dir: t.dir }) : Object.freeze({ kind: 'tap', dir: t.dir, card: t.card });
}

const DIRS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);

/** True when `value` is a well-formed MergeInput (replays and saves are untrusted). */
export function isMergeInput(value: unknown): value is MergeInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { kind?: unknown; dir?: unknown; card?: unknown };
  switch (v.kind) {
    case 'slide':
      return typeof v.dir === 'string' && DIRS.has(v.dir);
    case 'tap':
      return typeof v.dir === 'string' && DIRS.has(v.dir) && (v.card === undefined || v.card === 'go' || v.card === 'new');
    case 'undo':
    case 'go':
    case 'restart':
    case 'pause':
      return true;
    default:
      return false;
  }
}
