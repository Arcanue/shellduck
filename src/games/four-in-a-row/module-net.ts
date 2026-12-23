/**
 * Four in a Row with a friend: the game's network seat spec (`NetTurnSpec`, src/net/games/turn-seat.ts).
 *
 * - A move is one byte, the column 0-6 (a click, a digit, or Enter at the cursor all become that);
 *   moving and pointing the cursor stays on this screen.
 * - Seat 0 (the host) plays cream, seat 1 plum, and the round decides who opens, as in a local match.
 * - The snapshot is the rules' state only, 58 bytes, little-endian:
 *   seed u32 · round u32 · turn · phase · 42 cells · tally 3 × u16.
 */

import { COLS, ROWS, dropRow } from './logic.js';
import { FIAR_SAVE_VERSION } from './meta.js';
import { deserializeFiar } from './module-save.js';
import { MAX_FALL, NEXT_DELAY, starterOf, type FiarGame, type FiarInput } from './module-state.js';

const CELLS = COLS * ROWS;
/** Bytes of a snapshot. */
export const FIAR_NET_SNAPSHOT_BYTES = 10 + CELLS + 6;

function snapshot(s: FiarGame): Uint8Array {
  const out = new Uint8Array(FIAR_NET_SNAPSHOT_BYTES);
  const v = new DataView(out.buffer);
  v.setUint32(0, s.seed >>> 0, true);
  v.setUint32(4, s.round >>> 0, true);
  out[8] = s.turn;
  out[9] = s.phase === 'over' ? 1 : 0;
  out.set(s.board, 10);
  s.tally.forEach((n, i) => v.setUint16(10 + CELLS + i * 2, Math.min(0xffff, n), true));
  return out;
}

/** The save format's checks decide what a reachable position is. */
function restore(bytes: Uint8Array): FiarGame {
  if (bytes.length !== FIAR_NET_SNAPSHOT_BYTES || bytes[9]! > 1) throw new RangeError('four-in-a-row: not a snapshot');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return deserializeFiar({
    v: FIAR_SAVE_VERSION,
    seed: v.getUint32(0, true),
    round: v.getUint32(4, true),
    turn: bytes[8]!,
    phase: bytes[9] === 1 ? 'over' : 'play',
    board: [...bytes.subarray(10, 10 + CELLS)],
    tally: [0, 1, 2].map((i) => v.getUint16(10 + CELLS + i * 2, true)),
    cursor: [3, 3],
    best: -1,
    bestBeaten: false,
    turnFrames: 0,
    overFrames: bytes[9] === 1 ? NEXT_DELAY - 1 : 0,
    lastCell: -1,
    lastFrames: MAX_FALL + 1,
  });
}

const isCol = (col: number | undefined): col is number => col !== undefined && Number.isInteger(col) && col >= 0 && col < COLS;

export const FIAR_NET = Object.freeze({
  netAbi: 'fiar-net-1',
  maxMoveBytes: 1,
  turnLimitMs: 90_000,
  start(state: FiarGame, setup: { readonly round: number }): void {
    state.round = setup.round >>> 0;
    state.turn = starterOf(state.round);
  },
  toMove: (s: FiarGame) => (s.phase === 'play' ? s.turn : undefined),
  winner: (s: FiarGame): number | 'draw' | undefined => (s.phase !== 'over' ? undefined : s.winner < 0 ? 'draw' : s.winner),
  move(input: FiarInput, state: FiarGame, seat: number): Uint8Array | undefined {
    const col = input.kind === 'drop' ? input.col : input.kind === 'confirm' ? state.cursor[seat] : undefined;
    return isCol(col) ? Uint8Array.of(col) : undefined;
  },
  input: (move: Uint8Array): FiarInput | undefined => (move.length === 1 && isCol(move[0]) ? { kind: 'drop', col: move[0] } : undefined),
  legal: (input: FiarInput, state: FiarGame) => input.kind === 'drop' && isCol(input.col) && dropRow(state.board, input.col) >= 0,
  cosmetic: (input: FiarInput) => input.kind === 'move' || input.kind === 'aim',
  shown: (s: FiarGame) => s.overFrames >= NEXT_DELAY - 1,
  snapshot,
  restore,
});
