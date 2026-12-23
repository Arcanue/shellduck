/**
 * Continue-shelf saves for Bug Sweeper (contracts/game.ts `serialize`/`deserialize`,
 * `meta.saveVersion` 1).
 *
 * Only a board being played is worth saving: the menu, a board before its first reveal and an ended
 * board restart for free, so `serialize` returns null there. The save holds the bug tiles, every
 * tile's state as one letter (c covered, r revealed, f flagged), the cursor, the camera, the clock and
 * the board's counters; the neighbour counts and the opened count are rebuilt from those, never
 * trusted. The cascade wave (a fraction of a second) is dropped. A resumed board comes back unpaused:
 * the host holds it in its own pause menu.
 *
 * Saves come from disk, so `deserialize` checks every field and throws on anything malformed or
 * impossible (a revealed bug, the wrong bug count, an already cleared board).
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { DIFFICULTIES } from './difficulty.js';
import { COVERED, FLAGGED, REVEALED, neighbors, newBoard } from './logic.js';
import { CASCADE_FRAMES, MAX_FRAMES, initSweep, type SweepGame } from './module-state.js';

type Json = { readonly [key: string]: JsonValue };

const LETTER = ['c', 'r', 'f'] as const;

/** `GameModule.serialize`: a board in play, or null when there is nothing worth resuming. */
export function serializeSweep(state: SweepGame): JsonValue | null {
  if (state.phase !== 'play' || state.board.status !== 'playing') return null;
  const b = state.board;
  const bugs: number[] = [];
  for (let i = 0; i < b.bug.length; i++) if (b.bug[i]) bugs.push(i);
  return {
    seed: state.seed,
    round: state.round,
    diff: state.diff,
    best: state.best,
    cursor: state.cursor,
    cam: [state.camX, state.camY],
    view: [state.viewW, state.viewH],
    frames: state.frames,
    tick: state.tick,
    flags: state.flagsPlaced,
    chords: state.chords,
    actions: state.actions,
    bugs,
    tiles: b.state.map((s) => LETTER[s]!).join(''),
  };
}

/** `GameModule.deserialize`: the saved board (unpaused; the host pauses it). Throws on a bad save. */
export function deserializeSweep(data: JsonValue): SweepGame {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('save: not an object');
  const o = data as Json;
  const seed = int(o, 'seed', 0, 0xffffffff);
  const diff = int(o, 'diff', 0, DIFFICULTIES.length - 1);
  const d = DIFFICULTIES[diff]!;
  const n = d.w * d.h;
  const view = ints(o['view'], 'view', 2, 1, 4096);
  const st = initSweep(seed, { mode: 'solo', viewport: { width: view[0]!, height: view[1]! } });
  const bugs = ints(o['bugs'], 'bugs', d.bugs, 0, n - 1);
  if (new Set(bugs).size !== bugs.length) throw new Error('save: repeated bug tile');
  const tiles = o['tiles'];
  if (typeof tiles !== 'string' || tiles.length !== n || !/^[crf]*$/.test(tiles)) throw new Error('save: bad tiles');
  const board = newBoard(d.w, d.h, d.bugs);
  for (const i of bugs) board.bug[i] = true;
  for (let i = 0; i < n; i++) {
    board.adj[i] = neighbors(board, i).filter((k) => board.bug[k]).length;
    const s = tiles[i] === 'r' ? REVEALED : tiles[i] === 'f' ? FLAGGED : COVERED;
    if (s === REVEALED && board.bug[i]) throw new Error('save: a revealed bug');
    board.state[i] = s;
    if (s === REVEALED) board.opened++;
  }
  if (board.opened === 0) throw new Error('save: nothing revealed');
  if (board.opened >= n - d.bugs) throw new Error('save: board already cleared');
  board.status = 'playing';
  const cam = ints(o['cam'], 'cam', 2, 0, 4096);
  st.round = int(o, 'round', 0, 0x3fffffff);
  st.diff = diff;
  st.menuSel = diff;
  st.phase = 'play';
  st.board = board;
  st.cursor = int(o, 'cursor', 0, n - 1);
  st.camX = Math.min(cam[0]!, d.w - 1);
  st.camY = Math.min(cam[1]!, d.h - 1);
  st.best = int(o, 'best', 0, Number.MAX_SAFE_INTEGER);
  st.frames = int(o, 'frames', 0, MAX_FRAMES);
  st.tick = int(o, 'tick', 0, 0x3fffffff);
  st.freshTick = st.tick - CASCADE_FRAMES - 1;
  st.flagsPlaced = int(o, 'flags', 0, 0xffffff);
  st.chords = int(o, 'chords', 0, 0xffffff);
  st.actions = int(o, 'actions', 1, 0xffffff);
  st.musicOn = false;
  return st;
}

function int(o: Json, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`save: bad ${key}`);
  return v;
}

function ints(v: JsonValue | undefined, what: string, n: number, min: number, max: number): number[] {
  if (!Array.isArray(v) || v.length !== n) throw new Error(`save: bad ${what}`);
  return (v as readonly JsonValue[]).map((x) => {
    if (typeof x !== 'number' || !Number.isInteger(x) || x < min || x > max) throw new Error(`save: bad ${what}`);
    return x;
  });
}
