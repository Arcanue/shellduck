/**
 * Token Muncher's controls: the keymap the host shows as hint chips and lets players remap, and the
 * mapping from resolved actions (and clicks) to the game's input type.
 *
 * Turns are latched, as in the original: a direction key is remembered and taken at the next tile
 * where that way is open, so the game needs no key holds and no release events (Tier B and C
 * terminals play it the same). The mouse plays the whole game: a click on the maze walks the spark
 * there by the shortest path, and a click anywhere starts,
 * resumes or plays again on the title screen and the cards.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { parseChord } from '../../engine/contracts/index.js';
import type { Dir } from './logic.js';
import { TOKEN_MUNCHER_ID } from './meta.js';
import { MAZE_H, MAZE_W, tileUnder, tmLayout } from './surface-layout.js';

/**
 * What a step can be told:
 * - `dir`: latch a turn (also starts from the title screen, and plays again from the game-over card).
 * - `goto`: a clicked maze tile; the spark walks there. Also starts, resumes and plays again.
 * - `go`: Enter/Space or a click off the board: start, resume, or play again.
 * - `pause`, `restart`.
 */
export type TmInput =
  | { readonly kind: 'dir'; readonly dir: Dir }
  | { readonly kind: 'goto'; readonly x: number; readonly y: number }
  | { readonly kind: 'go' }
  | { readonly kind: 'pause' }
  | { readonly kind: 'restart' };

export const ACTION_UP: ActionId = `${TOKEN_MUNCHER_ID}.up`;
export const ACTION_DOWN: ActionId = `${TOKEN_MUNCHER_ID}.down`;
export const ACTION_LEFT: ActionId = `${TOKEN_MUNCHER_ID}.left`;
export const ACTION_RIGHT: ActionId = `${TOKEN_MUNCHER_ID}.right`;
export const ACTION_GO: ActionId = `${TOKEN_MUNCHER_ID}.go`;
export const ACTION_CLICK: ActionId = `${TOKEN_MUNCHER_ID}.click`;
export const ACTION_PAUSE: ActionId = `${TOKEN_MUNCHER_ID}.pause`;
export const ACTION_RESTART: ActionId = `${TOKEN_MUNCHER_ID}.restart`;
/** The quit key: the host's own id, resolved by the host before `input()`. */
export const ACTION_QUIT: ActionId = 'game.quit';

const code = (c: string): Chord => Object.freeze({ kind: 'code' as const, code: c });
const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const TOKEN_MUNCHER_KEYMAP: Keymap = Object.freeze({
  context: `game:${TOKEN_MUNCHER_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_UP, label: 'Steer', description: 'Turn up at the next opening', group: 'primary' as const, priority: 10, chip: Object.freeze({ ascii: 'Arrows', unicode: '←↑↓→' }) }),
    Object.freeze({ id: ACTION_DOWN, label: 'Down', description: 'Turn down at the next opening', group: 'primary' as const, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Left', description: 'Turn left at the next opening', group: 'primary' as const, priority: 12, hint: false }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Turn right at the next opening', group: 'primary' as const, priority: 13, hint: false }),
    // No hint chip: the hint bar is the same in every phase, and Enter does nothing mid-run; the title
    // screen and the pause and game-over cards say where it works (CR-13).
    Object.freeze({ id: ACTION_GO, label: 'Start', description: 'Start, resume, or play again after game over', group: 'primary' as const, priority: 20, hint: false }),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Click the maze to walk there; click a card to start, resume or play again', group: 'nav' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_PAUSE, label: 'Pause', description: 'Pause or resume', group: 'context' as const, priority: 20 }),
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
    Object.freeze({ action: ACTION_CLICK, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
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

const GO: TmInput = Object.freeze({ kind: 'go' });
const PAUSE: TmInput = Object.freeze({ kind: 'pause' });
const RESTART: TmInput = Object.freeze({ kind: 'restart' });
const TURN: Readonly<Record<Dir, TmInput>> = Object.freeze({
  up: Object.freeze({ kind: 'dir', dir: 'up' }),
  down: Object.freeze({ kind: 'dir', dir: 'down' }),
  left: Object.freeze({ kind: 'dir', dir: 'left' }),
  right: Object.freeze({ kind: 'dir', dir: 'right' }),
});

/** The input for a single turn (shared frozen objects). */
export function turnInput(dir: Dir): TmInput {
  return TURN[dir];
}

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function tokenMuncherInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): TmInput | null {
  const actions = ctx.actions;
  for (const [action, dir] of TURNS) if (actions.includes(action)) return TURN[dir];
  if (actions.includes(ACTION_GO)) return GO;
  if (actions.includes(ACTION_CLICK) && ev.type === 'mouse') return clickInput(ev.x, ev.y, ctx.view.width, ctx.view.height);
  if (actions.includes(ACTION_PAUSE)) return PAUSE;
  if (actions.includes(ACTION_RESTART)) return RESTART;
  return null;
}

/**
 * A left press at view cell (x, y): a maze tile is a `goto`, and anywhere else is `go` (start, resume, play again).
 */
export function clickInput(x: number, y: number, cols: number, rows: number): TmInput {
  const lay = tmLayout(cols, rows);
  const t = tileUnder(lay, x, y);
  if (t === undefined) return GO;
  return Object.freeze({ kind: 'goto', x: t.x, y: t.y });
}

const DIR_NAMES: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);

/** True when `value` is a well-formed TmInput (replays and saves are untrusted). */
export function isTmInput(value: unknown): value is TmInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { kind?: unknown; dir?: unknown; x?: unknown; y?: unknown };
  switch (v.kind) {
    case 'dir':
      return typeof v.dir === 'string' && DIR_NAMES.has(v.dir);
    case 'goto':
      return Number.isInteger(v.x) && Number.isInteger(v.y) && (v.x as number) >= 0 && (v.x as number) < MAZE_W && (v.y as number) >= 0 && (v.y as number) < MAZE_H;
    case 'go':
    case 'pause':
    case 'restart':
      return true;
    default:
      return false;
  }
}
