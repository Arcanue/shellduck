/**
 * Continue-shelf saves for Tic-Tac-Toe: the board, whose turn, the round and the tally. Worth saving
 * once anything has happened (a mark on the board or a finished round). The cosmetic counters
 * restart; a round that had ended comes back ready for "next round".
 *
 * `deserialize` checks every field (saves come from disk) and that the board is a position the game
 * could reach: mark counts consistent with the starter, and no finished line on a board in play.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { NEXT_DELAY, initTtt, starterOf, type TttGame } from './module-state.js';
import { emptyCells, lineWinner } from './solver.js';

type Json = { readonly [key: string]: JsonValue };

/** `GameModule.serialize`: the match, or null when nothing has happened yet. */
export function serializeTtt(state: TttGame): JsonValue | null {
  const fresh = state.round === 0 && state.moves === 0 && state.phase === 'play';
  if (fresh) return null;
  return {
    seed: state.seed,
    board: [...state.board],
    turn: state.turn,
    round: state.round,
    phase: state.phase,
    tally: [...state.tally],
    cursor: [...state.cursor],
  };
}

/** `GameModule.deserialize`. Throws on a malformed or impossible save. */
export function deserializeTtt(data: JsonValue): TttGame {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('save: not an object');
  const o = data as Json;
  const st = initTtt(int(o, 'seed', 0, 0xffffffff), { mode: 'vs-ai' });
  const board = ints(o['board'], 'board', 9, -1, 1);
  const tally = ints(o['tally'], 'tally', 3, 0, 1_000_000);
  const cursor = ints(o['cursor'], 'cursor', 2, 0, 8);
  const round = int(o, 'round', 0, 1_000_000);
  const turn = int(o, 'turn', 0, 1);
  const phase = o['phase'];
  if (phase !== 'play' && phase !== 'over') throw new Error('save: bad phase');
  const starter = starterOf(round);
  const mine = board.filter((v) => v === starter).length;
  const theirs = board.filter((v) => v === 1 - starter).length;
  if (mine !== theirs && mine !== theirs + 1) throw new Error('save: impossible mark counts');
  const won = lineWinner(board);
  if (phase === 'play') {
    if (won !== undefined || emptyCells(board).length === 0) throw new Error('save: finished board saved as in play');
    if (turn !== (mine === theirs ? starter : 1 - starter)) throw new Error('save: wrong turn');
  } else if (won === undefined && emptyCells(board).length > 0) throw new Error('save: unfinished board saved as over');
  st.board = board;
  st.turn = turn;
  st.round = round;
  st.phase = phase;
  st.tally = [tally[0]!, tally[1]!, tally[2]!];
  st.cursor = [cursor[0]!, cursor[1]!];
  st.moves = mine + theirs;
  if (phase === 'over') {
    st.winner = won === undefined ? -1 : won.seat;
    st.line = won === undefined ? null : [...won.line];
    st.overFrames = NEXT_DELAY;
  }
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
