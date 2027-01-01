/**
 * Snake's controls: the keymap the host shows as hint chips and lets players remap, and the mapping
 * from resolved actions (and clicks) to the game's input type.
 *
 * The game never looks at raw keys: the host resolves every event against this keymap (after user
 * remaps) and hands `input()` the actions it fired. Clicks are the one exception that needs the
 * event itself: a left press on the garden aims the snake at that cell (see `aimFromClick`).
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import type { Dir } from './logic.js';
import { SNAKE_ID } from './meta.js';
import { WORLD_H, WORLD_W } from './module-state.js';
import { snakeLayout, worldAt } from './surface-layout.js';

/**
 * What a step can be told:
 * - `turn`: steer (queued, at most two ahead, as in logic.ts); also starts a run on the ready screen.
 * - `aim`: a clicked world cell; the step turns towards it across the current heading.
 * - `go`: Enter/Space. Starts a run, or plays again from the game-over card.
 * - `pause`, `restart`: the in-game pause card and a fresh run.
 */
export type SnakeInput =
  | { readonly kind: 'turn'; readonly dir: Dir }
  | { readonly kind: 'aim'; readonly x: number; readonly y: number }
  | { readonly kind: 'go' }
  | { readonly kind: 'pause' }
  | { readonly kind: 'restart' };

export const ACTION_UP: ActionId = `${SNAKE_ID}.up`;
export const ACTION_DOWN: ActionId = `${SNAKE_ID}.down`;
export const ACTION_LEFT: ActionId = `${SNAKE_ID}.left`;
export const ACTION_RIGHT: ActionId = `${SNAKE_ID}.right`;
export const ACTION_GO: ActionId = `${SNAKE_ID}.go`;
export const ACTION_AIM: ActionId = `${SNAKE_ID}.aim`;
export const ACTION_PAUSE: ActionId = `${SNAKE_ID}.pause`;
export const ACTION_RESTART: ActionId = `${SNAKE_ID}.restart`;
/** The quit key: the host's own id, resolved by the host before `input()` (the hub opens its pause menu; see cloud-hopper). */
export const ACTION_QUIT: ActionId = 'game.quit';

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const SNAKE_KEYMAP: Keymap = Object.freeze({
  context: `game:${SNAKE_ID}`,
  actions: Object.freeze([
    // One chip stands for all four directions; the other three stay in help only.
    Object.freeze({ id: ACTION_UP, label: 'Steer', description: 'Turn up', group: 'primary' as const, priority: 10, chip: Object.freeze({ ascii: 'Arrows', unicode: '←↑↓→' }) }),
    Object.freeze({ id: ACTION_DOWN, label: 'Down', description: 'Turn down', group: 'primary' as const, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Left', description: 'Turn left', group: 'primary' as const, priority: 12, hint: false }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Turn right', group: 'primary' as const, priority: 13, hint: false }),
    Object.freeze({ id: ACTION_GO, label: 'Start', description: 'Start a run, or play again after a crash', group: 'primary' as const, priority: 20 }),
    Object.freeze({ id: ACTION_AIM, label: 'Aim', description: 'Click the garden to turn towards that spot', group: 'nav' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume the run', group: 'context' as const, priority: 20 }),
    Object.freeze({ id: ACTION_RESTART, label: 'Restart', description: 'Start a new run', group: 'context' as const, priority: 30 }),
    Object.freeze({ id: ACTION_QUIT, label: 'Quit', description: 'In the hub: the pause menu (save and return, or quit). In sudocade play: quit', group: 'back' as const, priority: 10 }),
  ]),
  bindings: Object.freeze([
    // Arrows, WASD by position (AZERTY and Dvorak keep the shape) and vi keys.
    Object.freeze({ action: ACTION_UP, chords: Object.freeze([parseChord('up'), code('w'), parseChord('k')]) }),
    Object.freeze({ action: ACTION_DOWN, chords: Object.freeze([parseChord('down'), code('s'), parseChord('j')]) }),
    Object.freeze({ action: ACTION_LEFT, chords: Object.freeze([parseChord('left'), code('a'), parseChord('h')]) }),
    Object.freeze({ action: ACTION_RIGHT, chords: Object.freeze([parseChord('right'), code('d'), parseChord('l')]) }),
    Object.freeze({ action: ACTION_GO, chords: keys('enter', 'space', 'kpenter') }),
    // 'down', not 'click': a real-time game should not wait for the button to come back up.
    Object.freeze({ action: ACTION_AIM, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
    Object.freeze({ action: ACTION_PAUSE, chords: keys('p') }),
    Object.freeze({ action: ACTION_RESTART, chords: keys('r') }),
    Object.freeze({ action: ACTION_QUIT, chords: keys('q') }),
  ]),
});

const TURNS: readonly (readonly [ActionId, Dir])[] = Object.freeze([
  [ACTION_UP, 'up'],
  [ACTION_DOWN, 'down'],
  [ACTION_LEFT, 'left'],
  [ACTION_RIGHT, 'right'],
]);

const GO: SnakeInput = Object.freeze({ kind: 'go' });
const PAUSE: SnakeInput = Object.freeze({ kind: 'pause' });
const RESTART: SnakeInput = Object.freeze({ kind: 'restart' });
const TURN: Readonly<Record<Dir, SnakeInput>> = Object.freeze({
  up: Object.freeze({ kind: 'turn', dir: 'up' }),
  down: Object.freeze({ kind: 'turn', dir: 'down' }),
  left: Object.freeze({ kind: 'turn', dir: 'left' }),
  right: Object.freeze({ kind: 'turn', dir: 'right' }),
});

/** The input for a single turn (shared frozen objects: inputs are compared by value anyway). */
export function turnInput(dir: Dir): SnakeInput {
  return TURN[dir];
}

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function snakeInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): SnakeInput | null {
  const actions = ctx.actions;
  for (const [action, dir] of TURNS) if (actions.includes(action)) return TURN[dir];
  if (actions.includes(ACTION_GO)) return GO;
  if (actions.includes(ACTION_AIM) && ev.type === 'mouse') return aimFromClick(ev.x, ev.y, ctx.view.width, ctx.view.height);
  if (actions.includes(ACTION_PAUSE)) return PAUSE;
  if (actions.includes(ACTION_RESTART)) return RESTART;
  return null;
}

/**
 * The world cell under view cell (x, y), as an `aim` input; null outside the garden. Uses the
 * half-block layout (the input side does not know the glyph tier); on ASCII terminals with tiny
 * views the aim can be a cell off, which only shifts the turn it picks.
 */
export function aimFromClick(x: number, y: number, cols: number, rows: number): SnakeInput | null {
  const cell = worldAt(snakeLayout(cols, rows, true), x, y);
  if (cell === undefined) return null;
  return Object.freeze({ kind: 'aim', x: cell.x, y: cell.y });
}

const DIRS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);

/** True when `value` is a well-formed SnakeInput (replays and saves are untrusted). */
export function isSnakeInput(value: unknown): value is SnakeInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { kind?: unknown; dir?: unknown; x?: unknown; y?: unknown };
  switch (v.kind) {
    case 'turn':
      return typeof v.dir === 'string' && DIRS.has(v.dir);
    case 'aim':
      return Number.isInteger(v.x) && Number.isInteger(v.y) && (v.x as number) >= 0 && (v.x as number) < WORLD_W && (v.y as number) >= 0 && (v.y as number) < WORLD_H;
    case 'go':
    case 'pause':
    case 'restart':
      return true;
    default:
      return false;
  }
}
