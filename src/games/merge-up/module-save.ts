/**
 * Continue-shelf saves for Merge Up (contracts/game.ts `serialize`/`deserialize`, `meta.saveVersion`).
 *
 * A run in play, or waiting on the goal card, is worth saving; after the end there is nothing to
 * resume, so `serialize` returns null there. The save keeps the board, the spawn stream, the undo
 * point (with its stream) and the run's counters, and drops the juice (animation, callouts, popups),
 * which lasts under two seconds. A resumed run comes back unpaused with its board settled.
 *
 * Saves come from disk, so `deserialize` checks every field and throws on anything malformed: it never
 * builds a state that `step` could choke on (tiles are 0 or powers of two up to 2^17, the most a 4×4
 * board can hold).
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { SIZE, type Board } from './logic.js';
import { ACHIEVEMENT, ANIM_STEPS, initMerge, type MergeGame, type UndoPoint } from './module-state.js';

/** The format version written into every save (meta.saveVersion). */
export const SAVE_FORMAT = 1;
/** The largest tile a 4×4 board can make. */
export const MAX_TILE = 2 ** 17;

type Json = { readonly [key: string]: JsonValue };

/** `GameModule.serialize`: a save of a run in play or on the goal card, or null after the end. */
export function serializeMerge(state: MergeGame): JsonValue | null {
  if (state.phase === 'over') return null;
  const u = state.undo;
  return {
    format: SAVE_FORMAT,
    seed: state.seed,
    run: state.run,
    phase: state.phase,
    board: state.board.map((row) => [...row]),
    rng: [...state.rng],
    score: state.score,
    moves: state.moves,
    merges: state.merges,
    bestCombo: state.bestCombo,
    undos: state.undos,
    undo: u === null ? null : { board: u.board.map((row) => [...row]), score: u.score, moves: u.moves, merges: u.merges, rng: [...u.rng] },
    reachedGoal: state.reachedGoal,
    continued: state.continued,
    best: state.best,
    newBest: state.newBest,
    bestCalled: state.bestCalled,
    awarded: [...state.awarded],
  };
}

/** `GameModule.deserialize`: the saved run (unpaused, settled). Throws on a malformed save. */
export function deserializeMerge(data: JsonValue): MergeGame {
  const o = obj(data, 'save');
  if (o['format'] !== SAVE_FORMAT) throw new Error('save: unknown format');
  const seed = int(o, 'seed', 0, 0xffffffff);
  const st = initMerge(seed, { mode: 'solo' });
  st.events = [];
  const phase = o['phase'];
  if (phase !== 'play' && phase !== 'won') throw new Error('save: bad phase');
  const board = boardOf(o['board'], 'board');
  if (board.every((row) => row.every((v) => v === 0))) throw new Error('save: empty board');
  const undoData = o['undo'];
  let undo: UndoPoint | null = null;
  if (undoData !== null) {
    const u = obj(undoData, 'undo');
    undo = { board: boardOf(u['board'], 'undo.board'), score: int(u, 'score', 0), moves: int(u, 'moves', 0), merges: int(u, 'merges', 0), rng: rngState(u['rng'], 'undo.rng') };
  }
  const awardedData = o['awarded'];
  const known = new Set<string>(Object.values(ACHIEVEMENT));
  if (!Array.isArray(awardedData) || !awardedData.every((a) => typeof a === 'string' && known.has(a))) throw new Error('save: bad awarded');
  st.run = int(o, 'run', 0);
  st.phase = phase;
  st.board = board;
  st.rng.set(rngState(o['rng'], 'rng'));
  st.score = int(o, 'score', 0);
  st.moves = int(o, 'moves', 0);
  st.merges = int(o, 'merges', 0);
  st.bestCombo = int(o, 'bestCombo', 0, SIZE * SIZE);
  st.undos = int(o, 'undos', 0);
  st.undo = undo;
  st.reachedGoal = bool(o, 'reachedGoal');
  st.continued = bool(o, 'continued');
  if (phase === 'won' && (!st.reachedGoal || st.continued)) throw new Error('save: goal card without the goal');
  st.best = int(o, 'best', 0);
  st.newBest = bool(o, 'newBest');
  st.bestCalled = bool(o, 'bestCalled');
  st.awarded = [...(awardedData as string[])];
  st.paused = false;
  st.musicOn = false;
  st.anim = { tracks: [], merged: [], spawned: [], age: ANIM_STEPS };
  return st;
}

// ─── Validation helpers ──────────────────────────────────────────────────────────────────────────

function obj(v: JsonValue | undefined, what: string): Json {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error(`save: ${what} is not an object`);
  return v as Json;
}

function int(o: Json, key: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`save: bad ${key}`);
  return v;
}

function bool(o: Json, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') throw new Error(`save: bad ${key}`);
  return v;
}

const isTile = (v: unknown): v is number => typeof v === 'number' && (v === 0 || (Number.isInteger(v) && v >= 2 && v <= MAX_TILE && (v & (v - 1)) === 0));

function boardOf(v: JsonValue | undefined, what: string): Board {
  if (!Array.isArray(v) || v.length !== SIZE) throw new Error(`save: bad ${what}`);
  return (v as readonly JsonValue[]).map((row) => {
    if (!Array.isArray(row) || row.length !== SIZE || !row.every(isTile)) throw new Error(`save: bad ${what}`);
    return [...(row as number[])];
  });
}

function rngState(v: JsonValue | undefined, what: string): Uint32Array {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xffffffff)) throw new Error(`save: bad ${what}`);
  return Uint32Array.from(v as number[]);
}
