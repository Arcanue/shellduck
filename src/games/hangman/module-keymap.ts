/**
 * Hangman's controls. Every letter key guesses that letter, so no letter can be a command: there is
 * no Q to quit and no P to pause here. Esc (or F1) opens the host's pause menu, which also quits.
 *
 * - A–Z: guess a letter (with or without Shift or Caps Lock).
 * - ? or /: the hint (one a round, costs a balloon).
 * - 1–6: pick that word offer; 0: draw new offers; arrows and Enter (or Space): pick with the cursor.
 * - Enter or Space: the next round, once one has ended.
 * - Tab: swap the roles (between rounds, or before the first guess).
 * - Mouse: click a key of the on-screen keyboard, a word offer or a button; moving the pointer
 *   lights up what a click would do.
 *
 * Only presses are bound, so the game plays the same without key-release events. The prompts the
 * renderer shows take their key names from this table (`legend`), so they cannot drift from it.
 */

import type { ActionId, Chord, InputCtx, InputEvent, Keymap } from '../../engine/contracts/index.js';
import { formatChord, parseChord } from '../../engine/contracts/index.js';
import { ALPHABET } from './lexicon.js';
import { HM_ID } from './meta.js';
import { OFFER_COUNT, type Dir, type HmInput } from './module-state.js';

export const ACTION_LETTER: ActionId = `${HM_ID}.letter`;
export const ACTION_HINT: ActionId = `${HM_ID}.hint`;
export const ACTION_OFFER: ActionId = `${HM_ID}.offer`;
export const ACTION_SHUFFLE: ActionId = `${HM_ID}.shuffle`;
export const ACTION_UP: ActionId = `${HM_ID}.up`;
export const ACTION_DOWN: ActionId = `${HM_ID}.down`;
export const ACTION_LEFT: ActionId = `${HM_ID}.left`;
export const ACTION_RIGHT: ActionId = `${HM_ID}.right`;
export const ACTION_CONFIRM: ActionId = `${HM_ID}.confirm`;
export const ACTION_SWAP: ActionId = `${HM_ID}.swap`;
export const ACTION_CLICK: ActionId = `${HM_ID}.click`;

/** One action per letter (`hangman.letter-a` … `-z`) and per word offer (`hangman.offer1` … `6`). */
export const LETTER_ACTIONS: readonly ActionId[] = Object.freeze(ALPHABET.map((l) => `${ACTION_LETTER}-${l}`));
export const OFFER_ACTIONS: readonly ActionId[] = Object.freeze(Array.from({ length: OFFER_COUNT }, (_, i) => `${ACTION_OFFER}${i + 1}`));

const keys = (...specs: string[]): readonly Chord[] => Object.freeze(specs.map((s) => parseChord(s)));

export const HM_KEYMAP: Keymap = Object.freeze({
  context: `game:${HM_ID}`,
  actions: Object.freeze([
    ...LETTER_ACTIONS.map((id, i) =>
      Object.freeze({
        id,
        label: i === 0 ? 'Guess' : `Guess ${ALPHABET[i]!.toUpperCase()}`,
        description: `Guess the letter ${ALPHABET[i]!.toUpperCase()}`,
        group: 'primary' as const,
        priority: 10 + i,
        ...(i === 0 ? { chip: 'A-Z' } : { hint: false }),
      }),
    ),
    Object.freeze({ id: ACTION_HINT, label: 'Hint', description: 'Show one letter of the word, for a balloon (once a round)', group: 'primary' as const, priority: 40 }),
    Object.freeze({ id: ACTION_CONFIRM, label: 'Pick / Next', description: 'Pick the word under the cursor, or start the next round', group: 'primary' as const, priority: 50 }),
    ...OFFER_ACTIONS.map((id, i) =>
      Object.freeze({
        id,
        label: i === 0 ? 'Pick word' : `Word ${i + 1}`,
        description: `Pick word ${i + 1} as the secret`,
        group: 'primary' as const,
        priority: 60 + i,
        ...(i === 0 ? { chip: `1-${OFFER_COUNT}` } : { hint: false }),
      }),
    ),
    Object.freeze({ id: ACTION_SHUFFLE, label: 'New words', description: 'Draw six new words to choose from', group: 'primary' as const, priority: 70, hint: false }),
    Object.freeze({ id: ACTION_SWAP, label: 'Swap roles', description: 'Swap who sets the word and who guesses (between rounds, or before the first guess)', group: 'context' as const, priority: 10 }),
    Object.freeze({ id: ACTION_UP, label: 'Move', description: 'Move the cursor up the word list', group: 'nav' as const, priority: 10, hint: false }),
    Object.freeze({ id: ACTION_DOWN, label: 'Down', description: 'Move the cursor down the word list', group: 'nav' as const, priority: 11, hint: false }),
    Object.freeze({ id: ACTION_LEFT, label: 'Left', description: 'Move the cursor to the other column of words', group: 'nav' as const, priority: 12, hint: false }),
    Object.freeze({ id: ACTION_RIGHT, label: 'Right', description: 'Move the cursor to the other column of words', group: 'nav' as const, priority: 13, hint: false }),
    Object.freeze({ id: ACTION_CLICK, label: 'Click', description: 'Click a letter, a word or a button', group: 'nav' as const, priority: 30, hint: false }),
  ]),
  bindings: Object.freeze([
    // Lower case, and Shift + letter for typists with Caps Lock habits (lock keys alone never matter).
    ...LETTER_ACTIONS.map((action, i) => Object.freeze({ action, chords: keys(ALPHABET[i]!, ALPHABET[i]!.toUpperCase()) })),
    Object.freeze({ action: ACTION_HINT, chords: keys('?') }),
    Object.freeze({ action: ACTION_CONFIRM, chords: keys('enter', 'space', 'kpenter') }),
    ...OFFER_ACTIONS.map((action, i) => Object.freeze({ action, chords: keys(String(i + 1), `kp${i + 1}`) })),
    Object.freeze({ action: ACTION_SHUFFLE, chords: keys('0', 'kp0') }),
    Object.freeze({ action: ACTION_SWAP, chords: keys('tab') }),
    Object.freeze({ action: ACTION_UP, chords: keys('up') }),
    Object.freeze({ action: ACTION_DOWN, chords: keys('down') }),
    Object.freeze({ action: ACTION_LEFT, chords: keys('left') }),
    Object.freeze({ action: ACTION_RIGHT, chords: keys('right') }),
    Object.freeze({ action: ACTION_CLICK, chords: Object.freeze([Object.freeze({ kind: 'mouse' as const, button: 'left' as const, action: 'down' as const })]) }),
  ]),
});

/** The key name the prompts show for `action`: its first key chord in the default keymap ('Enter', 'Tab', '?'). */
export function legend(action: ActionId): string {
  const chord = HM_KEYMAP.bindings.find((b) => b.action === action)?.chords.find((c) => c.kind !== 'mouse' && c.kind !== 'wheel');
  return chord === undefined ? '' : formatChord(chord, 0);
}

const MOVES: readonly (readonly [ActionId, Dir])[] = Object.freeze([
  [ACTION_UP, 'up'],
  [ACTION_DOWN, 'down'],
  [ACTION_LEFT, 'left'],
  [ACTION_RIGHT, 'right'],
]);

/** `GameModule.input`: the input an event's resolved actions stand for, or null. */
export function hmInput(ev: InputEvent, ctx: Pick<InputCtx, 'actions' | 'view'>): HmInput | null {
  const actions = ctx.actions;
  if (ev.type === 'mouse') {
    // Clamped to what the step accepts: a pointer far outside the view is simply off every target.
    const cell = (v: number): number => Math.max(-1, Math.min(4096, Math.floor(v) || 0));
    const at = { x: cell(ev.x), y: cell(ev.y), w: Math.max(1, Math.min(4096, Math.floor(ctx.view.width) || 1)), h: Math.max(1, Math.min(4096, Math.floor(ctx.view.height) || 1)) };
    if (actions.includes(ACTION_CLICK)) return { kind: 'point', ...at, press: true };
    if (ev.action === 'move' || ev.action === 'drag') return { kind: 'point', ...at, press: false };
    return null;
  }
  if (actions.length === 0) return null;
  for (let i = 0; i < LETTER_ACTIONS.length; i++) if (actions.includes(LETTER_ACTIONS[i]!)) return { kind: 'guess', letter: ALPHABET[i]! };
  if (actions.includes(ACTION_HINT)) return { kind: 'hint' };
  if (actions.includes(ACTION_CONFIRM)) return { kind: 'confirm' };
  for (let i = 0; i < OFFER_ACTIONS.length; i++) if (actions.includes(OFFER_ACTIONS[i]!)) return { kind: 'pick', index: i };
  if (actions.includes(ACTION_SHUFFLE)) return { kind: 'shuffle' };
  if (actions.includes(ACTION_SWAP)) return { kind: 'swap' };
  for (const [action, dir] of MOVES) if (actions.includes(action)) return { kind: 'move', dir };
  return null;
}

const DIRS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);

/** True when `value` is a well-formed HmInput (replays, saves and LAN relays are untrusted). */
export function isHmInput(value: unknown): value is HmInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { kind?: unknown; letter?: unknown; index?: unknown; dir?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown; press?: unknown };
  const int = (n: unknown, min: number, max: number): boolean => Number.isInteger(n) && (n as number) >= min && (n as number) <= max;
  switch (v.kind) {
    case 'guess':
      return typeof v.letter === 'string' && /^[a-z]$/.test(v.letter);
    case 'pick':
      return int(v.index, 0, OFFER_COUNT - 1);
    case 'move':
      return typeof v.dir === 'string' && DIRS.has(v.dir);
    case 'point':
      return int(v.x, -1, 4096) && int(v.y, -1, 4096) && int(v.w, 1, 4096) && int(v.h, 1, 4096) && typeof v.press === 'boolean';
    case 'hint':
    case 'shuffle':
    case 'confirm':
    case 'next':
    case 'swap':
      return true;
    default:
      return false;
  }
}
