/**
 * Continue-shelf saves for Four in a Row: the board, whose turn, the round and the tally, tagged
 * with the save format version (`v`, = meta.saveVersion; the hub also discards saves whose
 * saveVersion differs), and the step counters too, so a restored match is the saved one exactly
 * (a bot mid-think resumes its pause where it was). Only the music flag restarts, so the music
 * starts again on Continue. Worth saving once anything has happened (a disc on the board or a
 * finished round).
 *
 * `deserialize` checks every field (saves come from disk) and that the board is a position the game
 * could reach: no floating discs, disc counts consistent with the round's opener, and no finished
 * line on a board in play.
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { COLS, ROWS, findWin, legalCols, type Piece } from './logic.js';
import { FIAR_SAVE_VERSION } from './meta.js';
import { initFiar, pieceOf, starterOf, type FiarGame } from './module-state.js';

type Json = { readonly [key: string]: JsonValue };

/** `GameModule.serialize`: the match, or null when nothing has happened yet. */
export function serializeFiar(state: FiarGame): JsonValue | null {
  const fresh = state.round === 0 && state.moves === 0 && state.phase === 'play';
  if (fresh) return null;
  return {
    v: FIAR_SAVE_VERSION,
    seed: state.seed,
    board: [...state.board],
    turn: state.turn,
    round: state.round,
    phase: state.phase,
    tally: [...state.tally],
    cursor: [...state.cursor],
    best: state.best,
    bestBeaten: state.bestBeaten,
    turnFrames: state.turnFrames,
    overFrames: state.overFrames,
    lastCell: state.lastCell,
    lastFrames: state.lastFrames,
  };
}

/** `GameModule.deserialize`. Throws on a malformed, impossible or other-version save. */
export function deserializeFiar(data: JsonValue): FiarGame {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('save: not an object');
  const o = data as Json;
  if (o['v'] !== FIAR_SAVE_VERSION) throw new Error('save: unknown format version');
  const best = int(o, 'best', -1, 1_000_000);
  const st = initFiar(int(o, 'seed', 0, 0xffffffff), { mode: 'vs-ai', ...(best >= 0 ? { best } : {}) });
  const board = ints(o['board'], 'board', COLS * ROWS, 0, 2) as Piece[];
  const tally = ints(o['tally'], 'tally', 3, 0, 1_000_000);
  const cursor = ints(o['cursor'], 'cursor', 2, 0, COLS - 1);
  const round = int(o, 'round', 0, 1_000_000);
  const turn = int(o, 'turn', 0, 1);
  const phase = o['phase'];
  if (phase !== 'play' && phase !== 'over') throw new Error('save: bad phase');
  if (typeof o['bestBeaten'] !== 'boolean') throw new Error('save: bad bestBeaten');
  // Gravity: under every disc, a disc (or the floor).
  for (let r = 0; r < ROWS - 1; r++) {
    for (let c = 0; c < COLS; c++) if (board[r * COLS + c] !== 0 && board[(r + 1) * COLS + c] === 0) throw new Error('save: floating disc');
  }
  const starter = starterOf(round);
  const mine = board.filter((v) => v === pieceOf(starter)).length;
  const theirs = board.filter((v) => v === pieceOf(1 - starter)).length;
  if (mine !== theirs && mine !== theirs + 1) throw new Error('save: impossible disc counts');
  const won = findWin(board);
  const full = legalCols(board).length === 0;
  if (phase === 'play') {
    if (won !== null || full) throw new Error('save: finished board saved as in play');
    if (turn !== (mine === theirs ? starter : 1 - starter)) throw new Error('save: wrong turn');
  } else if (won === null && !full) throw new Error('save: unfinished board saved as over');
  st.board = board;
  st.turn = turn;
  st.round = round;
  st.phase = phase;
  st.tally = [tally[0]!, tally[1]!, tally[2]!];
  st.cursor = [cursor[0]!, cursor[1]!];
  st.moves = mine + theirs;
  st.bestBeaten = o['bestBeaten'];
  st.turnFrames = int(o, 'turnFrames', 0, 0x7fff);
  st.overFrames = int(o, 'overFrames', 0, 0x7fff);
  st.lastCell = int(o, 'lastCell', -1, COLS * ROWS - 1);
  st.lastFrames = int(o, 'lastFrames', 0, 255);
  if (st.lastCell >= 0 && board[st.lastCell] === 0) throw new Error('save: bad lastCell');
  if (phase === 'over') {
    st.winner = won === null ? -1 : won.player === 1 ? 0 : 1;
    st.line = won === null ? null : [...won.line];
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
