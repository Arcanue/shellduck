/**
 * Continue-shelf saves for Sudoku (contracts/game.ts `serialize`/`deserialize`, `meta.saveVersion` 1).
 *
 * Only a puzzle being played is worth saving: the menu and a solved puzzle restart for free, so
 * `serialize` returns null there. The save holds the puzzle (givens and solution as 81-digit
 * strings), the player's digits, the pencil marks, the hinted cells, the cursor, both modes, the
 * counters, the clock and the undo history. The flashes and the status line (a second or two of
 * decoration) are dropped. A resumed puzzle comes back unpaused: the host holds it in its own pause
 * menu.
 *
 * Saves come from disk, so `deserialize` checks every field and throws on anything malformed or
 * impossible: a solution that is not a valid grid, givens that disagree with it, a given or hinted
 * cell whose digit changed, an already solved puzzle.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { DIFFICULTIES, PEERS } from './logic.js';
import { MAX_FRAMES, MAX_HINTS, UNDO_LIMIT, initSudoku, type SudokuGame } from './module-state.js';

type Json = { readonly [key: string]: JsonValue };

const digits = (g: readonly number[]): string => g.join('');

/** `GameModule.serialize`: a puzzle in play, or null when there is nothing worth resuming. */
export function serializeSudoku(state: SudokuGame): JsonValue | null {
  if (state.phase !== 'play') return null;
  return {
    seed: state.seed,
    round: state.round,
    diff: state.diff,
    best: state.best,
    given: digits(state.given),
    solution: digits(state.solution),
    values: digits(state.values),
    notes: state.notes.slice(),
    hinted: state.hinted.map((h) => (h ? '1' : '0')).join(''),
    clues: state.clues,
    cursor: state.cursor,
    notesMode: state.notesMode,
    showMistakes: state.showMistakes,
    mistakes: state.mistakes,
    hintsLeft: state.hintsLeft,
    hintsUsed: state.hintsUsed,
    hintOption: state.hintOption,
    undo: state.undo.map((e) => e.slice()),
    frames: state.frames,
    tick: state.tick,
    actions: state.actions,
    view: [state.viewW, state.viewH],
  };
}

/** `GameModule.deserialize`: the saved puzzle (unpaused; the host pauses it). Throws on a bad save. */
export function deserializeSudoku(data: JsonValue): SudokuGame {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('save: not an object');
  const o = data as Json;
  const seed = int(o, 'seed', 0, 0xffffffff);
  const diff = int(o, 'diff', 0, DIFFICULTIES.length - 1);
  const view = ints(o['view'], 'view', 2, 1, 4096);
  const hintOption = int(o, 'hintOption', -1, MAX_HINTS);
  const st = initSudoku(seed, { mode: 'solo', viewport: { width: view[0]!, height: view[1]! }, options: hintOption >= 0 ? { hints: hintOption } : {} });
  const solution = grid(o['solution'], 'solution', 1);
  for (let i = 0; i < 81; i++) for (const p of PEERS[i]!) if (solution[p] === solution[i]) throw new Error('save: solution is not a valid grid');
  const given = grid(o['given'], 'given', 0);
  const values = grid(o['values'], 'values', 0);
  const hintedStr = o['hinted'];
  if (typeof hintedStr !== 'string' || !/^[01]{81}$/.test(hintedStr)) throw new Error('save: bad hinted');
  const hinted = [...hintedStr].map((c) => c === '1');
  let clues = 0;
  for (let i = 0; i < 81; i++) {
    if (given[i]! > 0) {
      clues++;
      if (given[i] !== solution[i]) throw new Error('save: a given disagrees with the solution');
      if (values[i] !== given[i]) throw new Error('save: a given changed');
      if (hinted[i]) throw new Error('save: a hinted given');
    }
    if (hinted[i] && values[i] !== solution[i]) throw new Error('save: a hint changed');
  }
  if (int(o, 'clues', 17, 81) !== clues) throw new Error('save: bad clues');
  if (values.every((v, i) => v === solution[i])) throw new Error('save: puzzle already solved');
  const notes = ints(o['notes'], 'notes', 81, 0, 0x3fe);
  if (notes.some((n) => (n & 1) !== 0)) throw new Error('save: bad notes');
  const undoRaw = o['undo'];
  if (!Array.isArray(undoRaw) || undoRaw.length > UNDO_LIMIT) throw new Error('save: bad undo');
  const undo = (undoRaw as readonly JsonValue[]).map((e) => {
    if (!Array.isArray(e) || e.length === 0 || e.length % 3 !== 0 || e.length > 21 * 3) throw new Error('save: bad undo entry');
    return (e as readonly JsonValue[]).map((x, k) => {
      const max = k % 3 === 0 ? 80 : k % 3 === 1 ? 9 : 0x3fe;
      if (typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x > max) throw new Error('save: bad undo entry');
      return x;
    });
  });
  const hintsLeft = int(o, 'hintsLeft', 0, MAX_HINTS);
  const hintsUsed = int(o, 'hintsUsed', 0, 81);
  if (hinted.filter(Boolean).length !== hintsUsed) throw new Error('save: hints do not add up');
  st.round = int(o, 'round', 0, 0x3fffffff);
  st.diff = diff;
  st.menuSel = diff;
  st.phase = 'play';
  st.given = given;
  st.solution = solution;
  st.values = values;
  st.notes = notes;
  st.hinted = hinted;
  st.clues = clues;
  st.cursor = int(o, 'cursor', 0, 80);
  st.notesMode = bool(o, 'notesMode');
  st.showMistakes = bool(o, 'showMistakes');
  st.mistakes = int(o, 'mistakes', 0, 0xffffff);
  st.hintsLeft = hintsLeft;
  st.hintsUsed = hintsUsed;
  st.undo = undo;
  st.best = int(o, 'best', 0, Number.MAX_SAFE_INTEGER);
  st.frames = int(o, 'frames', 0, MAX_FRAMES);
  st.tick = int(o, 'tick', 0, 0x3fffffff);
  st.actions = int(o, 'actions', 0, 0xffffff);
  st.musicOn = false;
  return st;
}

function int(o: Json, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`save: bad ${key}`);
  return v;
}

function bool(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw new Error(`save: bad ${key}`);
  return v;
}

function grid(v: JsonValue | undefined, what: string, min: 0 | 1): number[] {
  const re = min === 1 ? /^[1-9]{81}$/ : /^[0-9]{81}$/;
  if (typeof v !== 'string' || !re.test(v)) throw new Error(`save: bad ${what}`);
  return [...v].map(Number);
}

function ints(v: JsonValue | undefined, what: string, n: number, min: number, max: number): number[] {
  if (!Array.isArray(v) || v.length !== n) throw new Error(`save: bad ${what}`);
  return (v as readonly JsonValue[]).map((x) => {
    if (typeof x !== 'number' || !Number.isInteger(x) || x < min || x > max) throw new Error(`save: bad ${what}`);
    return x;
  });
}
