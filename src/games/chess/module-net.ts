/**
 * Chess with a friend: the game's network seat spec (`NetTurnSpec`, src/net/games/turn-seat.ts).
 *
 * - A move is three bytes: from, to and the promotion piece (0 when there is none), however it was
 *   made (dragged, with the cursor, or typed). Everything else stays on this screen: the piece in
 *   hand, the promotion choice, half a typed move, the turned board, the first press of "resign".
 * - The second "resign" gives the match up. There is no taking back and no setup card, and time is
 *   the table's limit for a move, not the game's clock.
 * - Seat 0 (the host) plays white in round 0 and the colours swap with every rematch.
 * - The snapshot is the game as its moves, little-endian: seed u32 · round u32 · how it ended u8 ·
 *   moves u16 · each move u24. The rules replay it.
 */

import { START_FEN, moveFrom, movePromo, moveTo, parseSq } from './logic.js';
import { CHESS_SAVE_VERSION } from './meta.js';
import { MAX_PLIES, deserializeChess } from './module-save.js';
import { BUTTONS, NEXT_DELAY, REASON_CODE, SETUP_ROWS, setPosition, stepChess, turnSeat, type ChessGame, type ChessInput, type EndReason } from './module-state.js';

const HEAD = 11;
/** Ends a match can reach on the board; resigning and running out of time end it at the table instead. */
const BOARD_ENDS: readonly EndReason[] = ['checkmate', 'stalemate', 'fifty', 'repetition', 'insufficient'];

const ENDINGS: Readonly<Partial<Record<EndReason, string>>> = {
  checkmate: 'Checkmate.',
  stalemate: 'Stalemate.',
  fifty: 'Fifty moves without progress.',
  repetition: 'The same position three times.',
  insufficient: 'Too few pieces left to win.',
};

const whiteSeatOf = (round: number): number => round % 2;

function start(state: ChessGame, setup: { readonly round: number }): void {
  state.setup.clock = 0;
  state.game = setup.round >>> 0;
  setPosition(state, START_FEN, whiteSeatOf(state.game));
}

/** The move `input` would make on this board now, tried on a copy. */
function moveBy(input: ChessInput, state: ChessGame, seat: number): number | undefined {
  if (state.phase !== 'play' || turnSeat(state) !== seat) return undefined;
  // Only these can put a piece down; the rest need no copy.
  if (input.kind === 'pointer' ? input.press === 'drag' : !['play', 'confirm', 'promo', 'type'].includes(input.kind)) return undefined;
  const trial = structuredClone(state);
  stepChess(trial, [{ player: seat, input }]);
  return trial.moves.length > state.moves.length ? trial.moves[state.moves.length] : undefined;
}

function snapshot(s: ChessGame): Uint8Array {
  const out = new Uint8Array(HEAD + s.moves.length * 3);
  const v = new DataView(out.buffer);
  v.setUint32(0, s.seed >>> 0, true);
  v.setUint32(4, s.game >>> 0, true);
  out[8] = s.reason === null ? 0 : REASON_CODE[s.reason];
  v.setUint16(9, s.moves.length, true);
  s.moves.forEach((m, i) => {
    v.setUint16(HEAD + i * 3, m & 0xffff, true);
    out[HEAD + i * 3 + 2] = m >>> 16;
  });
  return out;
}

/** The save format's checks replay every move under the rules. */
function restore(bytes: Uint8Array): ChessGame {
  const count = bytes.length < HEAD ? -1 : bytes[9]! | (bytes[10]! << 8);
  if (count < 0 || count > MAX_PLIES || bytes.length !== HEAD + count * 3) throw new RangeError('chess: not a snapshot');
  const reason = bytes[8] === 0 ? null : BOARD_ENDS.find((r) => REASON_CODE[r] === bytes[8]);
  if (reason === undefined) throw new RangeError('chess: not a snapshot');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const game = v.getUint32(4, true);
  const whiteSeat = whiteSeatOf(game);
  const winner = reason === null ? -2 : reason === 'checkmate' ? (count % 2 === 1 ? whiteSeat : 1 - whiteSeat) : -1;
  const pawns = [parseSq('e2'), parseSq('e7')];
  return deserializeChess({
    v: CHESS_SAVE_VERSION,
    seed: v.getUint32(0, true),
    takeback: false,
    quick: false,
    phase: reason === null ? 'play' : 'over',
    game,
    setup: [0, 0, 0, SETUP_ROWS.length - 1],
    levelChosen: false,
    whiteSeat,
    startFen: START_FEN,
    moves: Array.from({ length: count }, (_, i) => v.getUint16(HEAD + i * 3, true) | (bytes[HEAD + i * 3 + 2]! << 16)),
    cursor: whiteSeat === 0 ? pawns : pawns.reverse(),
    selected: [-1, -1],
    promo: [-1, -1, 0, -1, -1, 0],
    typed: ['', ''],
    flip: [false, false],
    resignArmed: [0, 0],
    bump: [0, 0],
    reason,
    winner,
    tally: [winner === 0 ? 1 : 0, winner === 1 ? 1 : 0, winner === -1 ? 1 : 0],
    clock: [0, 0, 0, 0],
    frames: [0, 0, 255, reason === null ? 0 : NEXT_DELAY - 1],
    best: -1,
    bestBeaten: false,
  });
}

export const CHESS_NET = Object.freeze({
  netAbi: 'chess-net-1',
  maxMoveBytes: 3,
  turnLimitMs: 300_000,
  start,
  toMove: (s: ChessGame) => (s.phase === 'play' ? turnSeat(s) : undefined),
  winner: (s: ChessGame): number | 'draw' | undefined => (s.phase !== 'over' ? undefined : s.winner < 0 ? 'draw' : s.winner),
  move(input: ChessInput, state: ChessGame, seat: number): Uint8Array | undefined {
    const m = moveBy(input, state, seat);
    return m === undefined ? undefined : Uint8Array.of(moveFrom(m), moveTo(m), movePromo(m));
  },
  input: (b: Uint8Array): ChessInput | undefined => (b.length === 3 && b[0]! < 64 && b[1]! < 64 && b[2]! < 6 ? { kind: 'play', from: b[0]!, to: b[1]!, promo: b[2]! } : undefined),
  legal: (input: ChessInput, state: ChessGame) => input.kind === 'play' && state.legal.some((m) => moveFrom(m) === input.from && moveTo(m) === input.to && movePromo(m) === input.promo),
  cosmetic: (input: ChessInput, state: ChessGame, seat: number) => moveBy(input, state, seat) === undefined,
  givesUp: (input: ChessInput, state: ChessGame, seat: number) =>
    state.phase === 'play' && state.resignArmed[seat]! > 0 && (input.kind === 'resign' || (input.kind === 'pointer' && input.press === 'down' && BUTTONS[input.btn] === 'resign')),
  ending: (s: ChessGame) => (s.reason === null ? undefined : ENDINGS[s.reason]),
  shown: (s: ChessGame) => s.overFrames >= NEXT_DELAY - 1,
  snapshot,
  restore,
});
