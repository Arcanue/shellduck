/**
 * Tic-Tac-Toe with a friend: the game's network seat spec (`NetTurnSpec`, src/net/games/turn-seat.ts).
 *
 * Both computers run this game's own `init`, `step` and `candidates`; this file only says what the
 * network needs on top:
 * - a move is one byte, the cell 0-8 (a click, a digit, or Enter at the cursor all become that);
 * - cursor steps are cosmetic: this screen only, never sent;
 * - seat 0 (the host) plays X, seat 1 plays O, and the round decides who starts, as in a local
 *   match: the table's first match is round 0 (X starts), each rematch the next round, so the
 *   start alternates;
 * - the canonical snapshot is the rules' state only (no animation counters), 26 bytes:
 *   seed u32 · 9 cells (0 empty, 1 X, 2 O) · turn · round u32 · phase · winner (255 none,
 *   254 draw) · tally 3 × u16, little-endian. `restore` accepts only a position the game can reach.
 */

import { TTT_SIM_ABI } from './meta.js';
import { NEXT_DELAY, initTtt, starterOf, type TttGame, type TttInput } from './module-state.js';
import { emptyCells, lineWinner } from './solver.js';

/** How long a player has for a move over LAN, ms. */
export const TTT_TURN_LIMIT_MS = 90_000;

/** Bytes of a snapshot. */
export const TTT_NET_SNAPSHOT_BYTES = 26;
const NONE = 255;
const DRAW = 254;

function snapshot(s: TttGame): Uint8Array {
  const out = new Uint8Array(TTT_NET_SNAPSHOT_BYTES);
  const v = new DataView(out.buffer);
  v.setUint32(0, s.seed >>> 0, true);
  for (let i = 0; i < 9; i++) out[4 + i] = s.board[i]! + 1;
  out[13] = s.turn;
  v.setUint32(14, s.round >>> 0, true);
  out[18] = s.phase === 'over' ? 1 : 0;
  out[19] = s.phase !== 'over' ? NONE : s.winner < 0 ? DRAW : s.winner;
  for (let i = 0; i < 3; i++) v.setUint16(20 + i * 2, Math.min(0xffff, s.tally[i]!), true);
  return out;
}

function restore(bytes: Uint8Array): TttGame {
  if (bytes.length !== TTT_NET_SNAPSHOT_BYTES) throw new RangeError('tic-tac-toe: a LAN snapshot is 26 bytes');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seed = v.getUint32(0, true);
  const board: number[] = [];
  for (let i = 0; i < 9; i++) {
    const c = bytes[4 + i]!;
    if (c > 2) throw new RangeError('tic-tac-toe: not a cell');
    board.push(c - 1);
  }
  const turn = bytes[13]!;
  const round = v.getUint32(14, true);
  const phaseByte = bytes[18]!;
  const winnerByte = bytes[19]!;
  if (turn > 1 || phaseByte > 1) throw new RangeError('tic-tac-toe: not a state');
  const starter = starterOf(round);
  const mine = board.filter((c) => c === starter).length;
  const theirs = board.filter((c) => c === 1 - starter).length;
  if (mine !== theirs && mine !== theirs + 1) throw new RangeError('tic-tac-toe: impossible mark counts');
  const won = lineWinner(board);
  const full = emptyCells(board).length === 0;
  const state = initTtt(seed, { mode: 'lan' });
  state.board = board;
  state.round = round;
  state.moves = mine + theirs;
  state.tally = [v.getUint16(20, true), v.getUint16(22, true), v.getUint16(24, true)];
  if (phaseByte === 0) {
    // In play: no line, a free cell, and the turn is whoever the counts say.
    if (won !== undefined || full || winnerByte !== NONE) throw new RangeError('tic-tac-toe: a finished board in play');
    if (turn !== (mine === theirs ? starter : 1 - starter)) throw new RangeError('tic-tac-toe: the wrong turn');
    state.turn = turn;
    return state;
  }
  // Over: the winner must be what the board says.
  const expected = won !== undefined ? won.seat : full ? DRAW : undefined;
  if (expected === undefined || winnerByte !== expected) throw new RangeError('tic-tac-toe: the result does not match the board');
  state.turn = turn;
  state.phase = 'over';
  state.winner = won === undefined ? -1 : won.seat;
  state.line = won === undefined ? null : [...won.line];
  state.overFrames = NEXT_DELAY;
  return state;
}

const cellOk = (cell: number): boolean => Number.isInteger(cell) && cell >= 0 && cell <= 8;

/** Tic-Tac-Toe's network seat spec. */
export const TTT_NET = Object.freeze({
  netAbi: 'ttt-net-1',
  maxMoveBytes: 1,
  // A minute and a half a move (the clock stops while the match is paused): a player who walks away
  // loses on time instead of holding the table forever.
  turnLimitMs: TTT_TURN_LIMIT_MS,
  start(state: TttGame, setup: { readonly round: number }): void {
    state.round = setup.round >>> 0;
    state.turn = starterOf(state.round);
  },
  toMove: (s: TttGame) => (s.phase === 'play' ? s.turn : undefined),
  winner: (s: TttGame) => (s.phase !== 'over' ? undefined : s.winner < 0 ? 'draw' : s.winner),
  move(input: TttInput, state: TttGame, seat: number): Uint8Array | undefined {
    if (input.kind === 'place') return cellOk(input.cell) ? Uint8Array.of(input.cell) : undefined;
    if (input.kind === 'confirm' && state.phase === 'play' && (seat === 0 || seat === 1)) {
      const cell = state.cursor[seat]!;
      return cellOk(cell) ? Uint8Array.of(cell) : undefined;
    }
    return undefined;
  },
  input: (move: Uint8Array): TttInput | undefined => (move.length === 1 && move[0]! <= 8 ? { kind: 'place', cell: move[0]! } : undefined),
  cosmetic: (input: TttInput) => input.kind === 'move',
  snapshot,
  restore,
});

/** The LAN rules' version together with the simulation's, as the lobby compares it. */
export const TTT_NET_SIM_ABI = `${TTT_SIM_ABI}+${TTT_NET.netAbi}`;
