/**
 * Block Drop's controls: the keymap the host shows as hint chips and lets players remap, and the
 * mapping from resolved actions (and clicks) to the game's input type.
 *
 * Every control is a tap: moving and sinking repeat on the key's own auto-repeat (`repeat: true`),
 * so the game plays the same without key-release events (Tier B, decision D4).
 *
 * The mouse plays the whole game:
 * - a left press on the pond steers the piece to that column; on the piece itself it turns it; at or
 *   below where the piece would land it drops it there;
 * - the wheel turns (up) and sinks (down);
 * - the panel's pocket box swaps the pocket;
 * - on the ready, pause and game-over cards any press starts, resumes or plays again.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import { BLOCK_DROP_ID } from './meta.js';
import { POND_H, POND_W } from './rules.js';
import { drawnMode, inRect, pondAt, pondLayout } from './surface-layout.js';

/**
 * What a step can be told:
 * - `shift`: one column left or right; `turn`: a quarter turn (1 clockwise, -1 counter-clockwise).
 * - `sink`: one row down by hand; `drop`: straight down, settling at once.
 * - `pocket`: swap the falling piece with the pocket.
 * - `aim`: a press on pond cell (col, row) (row -1: above the pond). The step decides: turn when it is
 *   on the piece, steer and drop when it is at or below the landing spot, else steer. With `win` the
 *   view showed only a `win`-row window that follows the piece (a cropped pond), and `row` counts
 *   from the window's top: the step, which knows where the piece is, finds the pond row.
 * - `go`: start a run, play again, or resume (a press on a card).
 * - `pause`, `restart`.
 */
export type BlockDropInput =
  | { readonly kind: 'shift'; readonly dx: -1 | 1 }
  | { readonly kind: 'turn'; readonly dir: -1 | 1 }
  | { readonly kind: 'sink' }
  | { readonly kind: 'drop' }
  | { readonly kind: 'pocket' }
  | { readonly kind: 'aim'; readonly col: number; readonly row: number; readonly win?: number }
  | { readonly kind: 'go' }
  | { readonly kind: 'pause' }
  | { readonly kind: 'restart' };

export const ACTION_LEFT: ActionId = `${BLOCK_DROP_ID}.left`;
export const ACTION_RIGHT: ActionId = `${BLOCK_DROP_ID}.right`;
export const ACTION_TURN: ActionId = `${BLOCK_DROP_ID}.turn`;
export const ACTION_TURN_BACK: ActionId = `${BLOCK_DROP_ID}.turn-back`;
export const ACTION_SINK: ActionId = `${BLOCK_DROP_ID}.sink`;
export const ACTION_DROP: ActionId = `${BLOCK_DROP_ID}.drop`;
export const ACTION_POCKET: ActionId = `${BLOCK_DROP_ID}.pocket`;
export const ACTION_GO: ActionId = `${BLOCK_DROP_ID}.go`;
export const ACTION_POINT: ActionId = `${BLOCK_DROP_ID}.point`;
export const ACTION_WHEEL_TURN: ActionId = `${BLOCK_DROP_ID}.wheel-turn`;
export const ACTION_WHEEL_SINK: ActionId = `${BLOCK_DROP_ID}.wheel-sink`;
export const ACTION_PAUSE: ActionId = `${BLOCK_DROP_ID}.pause`;
export const ACTION_RESTART: ActionId = `${BLOCK_DROP_ID}.restart`;
/** The quit key: the host's own id, resolved by the host before `input()` (see snake). */
export const ACTION_QUIT: ActionId = 'game.quit';

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const BLOCK_DROP_KEYMAP: Keymap = Object.freeze({
  context: `game:${BLOCK_DROP_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_LEFT, label: 'Steer', description: 'Move the piece one column left', group: 'primary' as const, priority: 10, repeat: true, chip: Object.freeze({ ascii: 'Left/Right', unicode: '←→' }) }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Move the piece one column right', group: 'primary' as const, priority: 11, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_TURN, label: 'Turn', description: 'Turn the piece clockwise', group: 'primary' as const, priority: 12, chip: Object.freeze({ ascii: 'Up', unicode: '↑' }) }),
    Object.freeze({ id: ACTION_TURN_BACK, label: 'Turn back', description: 'Turn the piece counter-clockwise', group: 'primary' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_SINK, label: 'Sink', description: 'Move the piece down one row (1 point a row)', group: 'primary' as const, priority: 14, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_DROP, label: 'Drop', description: 'Drop the piece straight down (2 points a row)', group: 'primary' as const, priority: 13 }),
    Object.freeze({ id: ACTION_POCKET, label: 'Pocket', description: 'Swap the piece with the one in the pocket (once per piece)', group: 'primary' as const, priority: 15 }),
    Object.freeze({ id: ACTION_GO, label: 'Start', description: 'Start a run, or play again after the pond fills', group: 'primary' as const, priority: 20, hint: false }),
    Object.freeze({
      id: ACTION_POINT,
      label: 'Point',
      description: 'Click the pond to steer there, the piece to turn it, its landing spot (or below) to drop it there; the pocket swaps, the panel buttons turn, drop and pause',
      group: 'nav' as const,
      priority: 30,
      hint: false,
    }),
    Object.freeze({ id: ACTION_WHEEL_TURN, label: 'Wheel up', description: 'Turn the piece clockwise', group: 'nav' as const, priority: 31, hint: false }),
    Object.freeze({ id: ACTION_WHEEL_SINK, label: 'Wheel down', description: 'Move the piece down one row', group: 'nav' as const, priority: 32, hint: false }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume the run', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION_RESTART, label: 'Restart', description: 'Start a new run', group: 'context' as const, priority: 30 }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    // Arrows, WASD by position (AZERTY and Dvorak keep the shape) and vi keys.
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_TURN, chords: Object.freeze([parseChord('up'), code('w'), parseChord('k'), parseChord('x')]) }),
    Object.freeze({ action: ACTION_TURN_BACK, chords: keys('z') }),
    Object.freeze({ action: ACTION_SINK, chords: Object.freeze([parseChord('down'), code('s'), parseChord('j')]) }),
    Object.freeze({ action: ACTION_DROP, chords: keys('space') }),
    Object.freeze({ action: ACTION_POCKET, chords: keys('c') }),
    Object.freeze({ action: ACTION_GO, chords: keys('enter', 'kpenter') }),
    // 'down', not 'click': a real-time game should not wait for the button to come back up.
    Object.freeze({ action: ACTION_POINT, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_WHEEL_TURN, chords: Object.freeze([Object.freeze({ kind: 'wheel' as const, direction: 'up' as const })]) }),
    Object.freeze({ action: ACTION_WHEEL_SINK, chords: Object.freeze([Object.freeze({ kind: 'wheel' as const, direction: 'down' as const })]) }),
    Object.freeze({ action: ACTION_PAUSE, chords: keys('p') }),
    Object.freeze({ action: ACTION_RESTART, chords: keys('r') }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

const f = <T extends BlockDropInput>(v: T): T => Object.freeze(v);
export const INPUT = Object.freeze({
  left: f({ kind: 'shift', dx: -1 }),
  right: f({ kind: 'shift', dx: 1 }),
  turn: f({ kind: 'turn', dir: 1 }),
  turnBack: f({ kind: 'turn', dir: -1 }),
  sink: f({ kind: 'sink' }),
  drop: f({ kind: 'drop' }),
  pocket: f({ kind: 'pocket' }),
  go: f({ kind: 'go' }),
  pause: f({ kind: 'pause' }),
  restart: f({ kind: 'restart' }),
} as const satisfies Record<string, BlockDropInput>);

const BY_ACTION: readonly (readonly [ActionId, BlockDropInput])[] = Object.freeze([
  [ACTION_LEFT, INPUT.left],
  [ACTION_RIGHT, INPUT.right],
  [ACTION_TURN, INPUT.turn],
  [ACTION_TURN_BACK, INPUT.turnBack],
  [ACTION_SINK, INPUT.sink],
  [ACTION_DROP, INPUT.drop],
  [ACTION_POCKET, INPUT.pocket],
  [ACTION_GO, INPUT.go],
  [ACTION_WHEEL_TURN, INPUT.turn],
  [ACTION_WHEEL_SINK, INPUT.sink],
  [ACTION_PAUSE, INPUT.pause],
  [ACTION_RESTART, INPUT.restart],
]);

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function blockDropInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): BlockDropInput | null {
  const actions = ctx.actions;
  if (actions.includes(ACTION_POINT) && ev.type === 'mouse') return pointAt(ev.x, ev.y, ctx.view.width, ctx.view.height);
  for (const [action, input] of BY_ACTION) if (actions.includes(action)) return input;
  return null;
}

/**
 * The input for a left press at view cell (x, y): a pond cell as `aim`, the pocket as its
 * own input, and anywhere else `go` (which starts, resumes or plays again on the cards and
 * does nothing mid-run). `halfBlocks` picks the layout; by default the one the last frame was drawn
 * with, since glyph and half-block ponds differ in views under 20 rows (see surface-layout.ts).
 */
export function pointAt(x: number, y: number, cols: number, rows: number, halfBlocks: boolean = drawnMode()): BlockDropInput {
  const lay = pondLayout(cols, rows, halfBlocks);
  const cell = pondAt(lay, x, y);
  if (cell !== undefined) {
    // A cropped pond shows a window that follows the piece, which `input` cannot see: the row is
    // sent relative to the window and the step places it.
    return Object.freeze(lay.crop ? { kind: 'aim', col: cell.x, row: cell.y, win: lay.visH } : { kind: 'aim', col: cell.x, row: cell.y });
  }
  return inRect(lay.panel?.pocket, x, y) ? INPUT.pocket : INPUT.go;
}

/** True when `value` is a well-formed BlockDropInput (replays and saves are untrusted). */
export function isBlockDropInput(value: unknown): value is BlockDropInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { kind?: unknown; dx?: unknown; dir?: unknown; col?: unknown; row?: unknown; win?: unknown };
  switch (v.kind) {
    case 'shift':
      return v.dx === -1 || v.dx === 1;
    case 'turn':
      return v.dir === -1 || v.dir === 1;
    case 'aim': {
      const rows = v.win === undefined ? POND_H : v.win;
      if (!Number.isInteger(rows) || (rows as number) < 1 || (rows as number) > POND_H) return false;
      return Number.isInteger(v.col) && Number.isInteger(v.row) && (v.col as number) >= 0 && (v.col as number) < POND_W && (v.row as number) >= -1 && (v.row as number) < (rows as number);
    }
    case 'sink':
    case 'drop':
    case 'pocket':
    case 'go':
    case 'pause':
    case 'restart':
      return true;
    default:
      return false;
  }
}
