/**
 * Chess's controls. Three ways to make a move, all of them complete on their own:
 * - **Mouse**: press one of your pieces and the squares it can go to light up; press one of them, or
 *   drag the piece there and let go. The setup choices, the promotion pieces and the buttons beside
 *   the board (take back, turn the board, resign) are clickable too; right-click lets go.
 * - **Cursor**: the arrow keys move a cursor, Enter or Space picks up the piece under it and puts it
 *   down again; Backspace lets go.
 * - **Typing**: write the move the way a score sheet does ("Nf3", "exd5", "O-O", "e8=Q", or "e2e4")
 *   and press Enter. The board previews what the letters so far could mean.
 *
 * Letters that can start a move (a to h, and the piece letters) are never commands, which is why
 * there is no Q to quit here: P (or the host's Esc) opens the menu (resume, restart, quit). U takes
 * a move back, T turns the board, Ctrl+R twice resigns. Nothing needs a key release.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { keyText, parseChord } from '../../engine/contracts/index.js';
import { CHESS_ID } from './meta.js';
import { BUTTONS, OPT_START, SETUP_COUNTS, SETUP_ROWS, TYPED_MAX, isMoveChar, type ChessInput, type Dir, type Press } from './module-state.js';
import { hitAt } from './surface-layout.js';

export const ACTION_UP: ActionId = `${CHESS_ID}.up`;
export const ACTION_DOWN: ActionId = `${CHESS_ID}.down`;
export const ACTION_LEFT: ActionId = `${CHESS_ID}.left`;
export const ACTION_RIGHT: ActionId = `${CHESS_ID}.right`;
export const ACTION_SELECT: ActionId = `${CHESS_ID}.select`;
export const ACTION_CANCEL: ActionId = `${CHESS_ID}.cancel`;
export const ACTION_TYPE: ActionId = `${CHESS_ID}.type`;
export const ACTION_UNDO: ActionId = `${CHESS_ID}.undo`;
export const ACTION_FLIP: ActionId = `${CHESS_ID}.flip`;
export const ACTION_RESIGN: ActionId = `${CHESS_ID}.resign`;
export const ACTION_PRESS: ActionId = `${CHESS_ID}.press`;
export const ACTION_RELEASE: ActionId = `${CHESS_ID}.release`;
export const ACTION_LET_GO: ActionId = `${CHESS_ID}.let-go`;
/** The host's pause menu, on a key of the game's own (P; Esc stays the host's). */
export const ACTION_MENU: ActionId = 'game.pause';

/** Every character a typed move may contain, as the keys produce them. */
export const MOVE_CHARS = 'abcdefgh12345678NBRQKOnrqkoxX=+#-0';

const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));
const text = (t: string): Chord => Object.freeze({ kind: 'text' as const, text: t });
const mouse = (button: 'left' | 'right', action: 'down' | 'up'): Chord => Object.freeze({ kind: 'mouse' as const, button, action });

export const CHESS_KEYMAP: Keymap = Object.freeze({
  context: `game:${CHESS_ID}`,
  actions: Object.freeze([
    Object.freeze({ id: ACTION_SELECT, label: 'Pick/place', description: 'Pick up the piece under the cursor, put it down on the square under the cursor, play the typed move, or start the game', group: 'primary' as const, priority: 10 }),
    Object.freeze({ id: ACTION_TYPE, label: 'Type move', description: 'Type a move as on a score sheet (Nf3, exd5, O-O, e8=Q) or as two squares (e2e4), then press Enter', group: 'primary' as const, priority: 12, chip: 'Nf3' }),
    Object.freeze({ id: ACTION_MENU, label: 'Menu', description: 'Pause and open the menu: resume, restart or quit (Esc does the same)', group: 'back' as const, priority: 16 }),
    Object.freeze({ id: ACTION_CANCEL, label: 'Let go', description: 'Erase the last typed character, or let go of the piece you picked up', group: 'back' as const, priority: 40 }),
    Object.freeze({ id: ACTION_LEFT, label: 'Cursor', description: 'Move the cursor left (on the setup screen: the previous choice)', group: 'nav' as const, priority: 14, repeat: true, chip: Object.freeze({ ascii: 'Arrows', unicode: '←↑↓→' }) }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Move the cursor right (on the setup screen: the next choice)', group: 'nav' as const, priority: 15, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_UP, label: 'Up', description: 'Move the cursor up', group: 'nav' as const, priority: 15, repeat: true, hint: false }),
    Object.freeze({ id: ACTION_DOWN, label: 'Down', description: 'Move the cursor down', group: 'nav' as const, priority: 15, repeat: true, hint: false }),
    // Shown as buttons beside the board (with their keys) while they do something; not in the hint bar.
    Object.freeze({ id: ACTION_UNDO, label: 'Undo', description: 'Take back your last move (against the bot, when no clock is running)', group: 'context' as const, priority: 30, hint: false }),
    Object.freeze({ id: ACTION_FLIP, label: 'Flip', description: 'Turn the board around', group: 'context' as const, priority: 50, hint: false }),
    Object.freeze({ id: ACTION_RESIGN, label: 'Resign', description: 'Resign the game: press it twice', group: 'context' as const, priority: 60, hint: false }),
    Object.freeze({ id: ACTION_PRESS, label: 'Press', description: 'Press a piece to pick it up, a lit square to move there, or a button or a setup choice', group: 'nav' as const, priority: 70, hint: false }),
    Object.freeze({ id: ACTION_RELEASE, label: 'Drop', description: 'Let go of the mouse button over a square to drop the piece you are dragging there', group: 'nav' as const, priority: 71, hint: false }),
    Object.freeze({ id: ACTION_LET_GO, label: 'Let go', description: 'Right-click to let go of the piece you picked up', group: 'nav' as const, priority: 72, hint: false }),
  ]),
  bindings: Object.freeze([
    Object.freeze({ action: ACTION_SELECT, chords: keys('enter', 'space', 'kpenter') }),
    Object.freeze({ action: ACTION_TYPE, chords: Object.freeze([...MOVE_CHARS].map(text)) }),
    Object.freeze({ action: ACTION_MENU, chords: keys('p') }),
    Object.freeze({ action: ACTION_CANCEL, chords: keys('backspace', 'delete') }),
    Object.freeze({ action: ACTION_LEFT, chords: keys('left') }),
    Object.freeze({ action: ACTION_RIGHT, chords: keys('right') }),
    Object.freeze({ action: ACTION_UP, chords: keys('up') }),
    Object.freeze({ action: ACTION_DOWN, chords: keys('down') }),
    Object.freeze({ action: ACTION_UNDO, chords: keys('u') }),
    Object.freeze({ action: ACTION_FLIP, chords: keys('t') }),
    Object.freeze({ action: ACTION_RESIGN, chords: keys('ctrl+r') }),
    Object.freeze({ action: ACTION_PRESS, chords: Object.freeze([mouse('left', 'down')]) }),
    Object.freeze({ action: ACTION_RELEASE, chords: Object.freeze([mouse('left', 'up')]) }),
    Object.freeze({ action: ACTION_LET_GO, chords: Object.freeze([mouse('right', 'down')]) }),
  ]),
});

const MOVES: readonly (readonly [ActionId, Dir])[] = Object.freeze([
  [ACTION_UP, 'up'],
  [ACTION_DOWN, 'down'],
  [ACTION_LEFT, 'left'],
  [ACTION_RIGHT, 'right'],
]);

/** The move characters of a typed or pasted text, at most as many as a move can have. */
export function moveText(raw: string): string {
  let out = '';
  for (const ch of raw) {
    if (isMoveChar(ch)) out += ch;
    if (out.length >= TYPED_MAX) break;
  }
  return out;
}

function pointer(press: Press, ev: { readonly x: number; readonly y: number }, view: InputCtx['view']): ChessInput {
  return { kind: 'pointer', press, ...hitAt(view.width, view.height, ev.x, ev.y) };
}

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function chessInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): ChessInput | null {
  const actions = ctx.actions;
  if (ev.type === 'paste') {
    const pasted = moveText(ev.text);
    return pasted === '' ? null : { kind: 'type', text: pasted };
  }
  if (ev.type === 'key') {
    for (const [action, dir] of MOVES) if (actions.includes(action)) return { kind: 'move', dir };
    if (actions.includes(ACTION_SELECT)) return { kind: 'confirm' };
    if (actions.includes(ACTION_CANCEL)) return { kind: 'erase' };
    if (actions.includes(ACTION_UNDO)) return { kind: 'undo' };
    if (actions.includes(ACTION_FLIP)) return { kind: 'flip' };
    if (actions.includes(ACTION_RESIGN)) return { kind: 'resign' };
    if (actions.includes(ACTION_TYPE)) {
      const typed = moveText(keyText(ev) ?? '');
      return typed === '' ? null : { kind: 'type', text: typed };
    }
    return null;
  }
  if (ev.type !== 'mouse') return null;
  if (actions.includes(ACTION_LET_GO)) return { kind: 'cancel' };
  if (actions.includes(ACTION_PRESS)) return pointer('down', ev, ctx.view);
  if (actions.includes(ACTION_RELEASE)) return pointer('up', ev, ctx.view);
  if (ev.action === 'drag' && ev.button === 'left') return pointer('drag', ev, ctx.view);
  return null;
}

const DIRS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);
const PRESSES: ReadonlySet<string> = new Set(['down', 'up', 'drag']);
const int = (v: unknown, min: number, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** True when `value` is a well-formed ChessInput (replays, saves and LAN relays are untrusted). */
export function isChessInput(value: unknown): value is ChessInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  switch (v['kind']) {
    case 'play':
      return int(v['from'], 0, 63) && int(v['to'], 0, 63) && (v['promo'] === 0 || int(v['promo'], 2, 5));
    case 'move':
      return typeof v['dir'] === 'string' && DIRS.has(v['dir']);
    case 'type':
      return typeof v['text'] === 'string' && v['text'].length >= 1 && v['text'].length <= TYPED_MAX && [...v['text']].every(isMoveChar);
    case 'pointer':
      return typeof v['press'] === 'string' && PRESSES.has(v['press']) && int(v['cell'], -1, 63) && int(v['opt'], -1, OPT_START) && int(v['btn'], -1, BUTTONS.length - 1);
    case 'promo':
      return int(v['piece'], 2, 5);
    case 'set': {
      const field = v['field'];
      if (field !== 'side' && field !== 'level' && field !== 'clock') return false;
      return SETUP_ROWS.includes(field) && int(v['value'], 0, SETUP_COUNTS[field] - 1);
    }
    case 'confirm':
    case 'cancel':
    case 'erase':
    case 'start':
    case 'undo':
    case 'flip':
    case 'resign':
    case 'next':
      return true;
    default:
      return false;
  }
}
