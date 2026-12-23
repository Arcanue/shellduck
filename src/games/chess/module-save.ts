/**
 * Continue-shelf saves for chess: the game as its start position and the moves played, the setup
 * choices, the clocks, the tally and each seat's hand (cursor, picked-up piece, promotion choice,
 * typed move), tagged with the save format version (`v`, = meta.saveVersion; the hub also discards
 * saves whose saveVersion differs). The step counters are saved too, so a restored match is the
 * saved one exactly: a bot mid-think resumes where it was and a clock shows what it showed. Only a
 * mouse drag in progress and the music flag are not kept (the button is no longer held; the music
 * starts again on Continue). Worth saving once a move has been made or a game finished.
 *
 * `deserialize` checks every field (saves come from disk) and replays the moves under the rules, so
 * a save can only hold a position the game could reach; it also checks that the phase agrees with
 * the board (no finished position saved as in play, no result the position does not show).
 */

import type { JsonValue } from '../../engine/contracts/index.js';
import { BLACK, KING, PAWN, Position, ROOK, WHITE, gameStatus, moveFrom, movePromo, moveTo } from './logic.js';
import { CHESS_SAVE_VERSION } from './meta.js';
import {
  CLOCKS,
  LEVELS,
  PROMO_PIECES,
  REASON_CODE,
  SETUP_ROWS,
  SIDES,
  TYPED_MAX,
  canEverMate,
  initChess,
  isMoveChar,
  loadPosition,
  positionOf,
  seatOf,
  sideOf,
  turnSeat,
  type ChessGame,
  type EndReason,
} from './module-state.js';

type Json = { readonly [key: string]: JsonValue };
type Writable<T> = { -readonly [K in keyof T]: T[K] };

/** Longest game a save may hold, in plies (the fifty-move rule ends any game well before this). */
export const MAX_PLIES = 6000;
const MAX_FRAMES = 0x7fffff;
const MAX_CLOCK = 0x7fffffff;

/** `GameModule.serialize`: the match, or null when nothing has happened yet (or it is a preview). */
export function serializeChess(state: ChessGame): JsonValue | null {
  if (state.attract) return null;
  const fresh = state.game === 0 && state.moves.length === 0 && state.phase !== 'over';
  if (fresh) return null;
  return {
    v: CHESS_SAVE_VERSION,
    seed: state.seed,
    takeback: state.takeback,
    quick: state.quick,
    phase: state.phase,
    game: state.game,
    setup: [state.setup.side, state.setup.level, state.setup.clock, state.setup.row],
    levelChosen: state.levelChosen,
    whiteSeat: state.whiteSeat,
    startFen: state.startFen,
    moves: [...state.moves],
    cursor: [...state.cursor],
    selected: [...state.selected],
    promo: [state.promoFrom[0], state.promoTo[0], state.promoPick[0], state.promoFrom[1], state.promoTo[1], state.promoPick[1]],
    typed: [...state.typed],
    flip: [...state.flip],
    resignArmed: [...state.resignArmed],
    bump: [...state.bump],
    reason: state.reason,
    winner: state.winner,
    tally: [...state.tally],
    clock: [state.clockBase, state.clockInc, state.remaining[0], state.remaining[1]],
    frames: [state.setupFrames, state.turnFrames, state.moveFrames, state.overFrames],
    best: state.best,
    bestBeaten: state.bestBeaten,
  };
}

/**
 * Checks a start position: well-formed and canonical FEN, one king each, no pawn on a last rank,
 * castling rights only with king and rook at home, an en passant square only behind a pawn that
 * could just have moved two, and the side that is not to move not in check. Returns the position.
 */
export function checkStartFen(fen: unknown): Position {
  if (typeof fen !== 'string' || fen.length > 96) throw new Error('save: bad startFen');
  if (!/^([pnbrqkPNBRQK1-8]{1,8}\/){7}[pnbrqkPNBRQK1-8]{1,8} [wb] (-|K?Q?k?q?) (-|[a-h][36]) \d{1,3} \d{1,4}$/.test(fen)) throw new Error('save: bad startFen');
  let pos: Position;
  try {
    pos = Position.fromFen(fen);
  } catch {
    throw new Error('save: bad startFen');
  }
  if (pos.fen() !== fen) throw new Error('save: startFen is not canonical');
  let whiteKings = 0;
  let blackKings = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = pos.b[sq]!;
    if (p === KING) whiteKings++;
    if (p === -KING) blackKings++;
    if (Math.abs(p) === PAWN && (sq < 8 || sq >= 56)) throw new Error('save: pawn on a last rank');
  }
  if (whiteKings !== 1 || blackKings !== 1) throw new Error('save: bad kings');
  const at = (sq: number, piece: number): boolean => pos.b[sq] === piece;
  const c = pos.castling;
  if ((c & 1 && !(at(60, KING) && at(63, ROOK))) || (c & 2 && !(at(60, KING) && at(56, ROOK))) || (c & 4 && !(at(4, -KING) && at(7, -ROOK))) || (c & 8 && !(at(4, -KING) && at(0, -ROOK)))) {
    throw new Error('save: impossible castling rights');
  }
  if (pos.ep >= 0) {
    // White to move: Black's pawn just went from rank 7 to rank 5, passing the square on rank 6.
    const row = pos.ep >> 3;
    const ok = pos.turn === WHITE ? row === 2 && at(pos.ep + 8, -PAWN) && at(pos.ep, 0) && at(pos.ep - 8, 0) : row === 5 && at(pos.ep - 8, PAWN) && at(pos.ep, 0) && at(pos.ep + 8, 0);
    if (!ok) throw new Error('save: impossible en passant square');
  }
  if (pos.half > 100) throw new Error('save: bad half-move clock');
  if (pos.inCheck(pos.turn === WHITE ? BLACK : WHITE)) throw new Error('save: the side that just moved is in check');
  return pos;
}

const BOARD_REASONS: ReadonlySet<string> = new Set(['checkmate', 'stalemate', 'fifty', 'repetition', 'insufficient']);

/** `GameModule.deserialize`. Throws on a malformed, impossible or other-version save. */
export function deserializeChess(data: JsonValue): ChessGame {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('save: not an object');
  const o = data as Json;
  if (o['v'] !== CHESS_SAVE_VERSION) throw new Error('save: unknown format version');
  const best = int(o, 'best', -1, 1_000_000);
  const takeback = bool(o, 'takeback');
  const st = initChess(int(o, 'seed', 0, 0xffffffff), { mode: takeback ? 'vs-ai' : 'lan' }) as Writable<ChessGame>;
  st.best = best;
  st.quick = bool(o, 'quick');
  const phase = o['phase'];
  if (phase !== 'setup' && phase !== 'play' && phase !== 'over') throw new Error('save: bad phase');
  st.game = int(o, 'game', 0, 1_000_000);
  const setup = ints(o['setup'], 'setup', 4, 0, 7);
  if (setup[0]! >= SIDES.length || setup[1]! >= LEVELS.length || setup[2]! >= CLOCKS.length || setup[3]! >= SETUP_ROWS.length) throw new Error('save: bad setup');
  st.setup = { side: setup[0]!, level: setup[1]!, clock: setup[2]!, row: setup[3]! };
  st.levelChosen = bool(o, 'levelChosen');
  st.whiteSeat = int(o, 'whiteSeat', 0, 1);

  // The position: a sound start, then every move replayed under the rules.
  checkStartFen(o['startFen']);
  const moves = o['moves'];
  if (!Array.isArray(moves) || moves.length > MAX_PLIES) throw new Error('save: bad moves');
  const played = (moves as readonly JsonValue[]).map((m) => {
    if (typeof m !== 'number' || !Number.isInteger(m) || m < 0 || m > 0x3ffff) throw new Error('save: bad moves');
    return m;
  });
  try {
    loadPosition(st, o['startFen'] as string, played);
  } catch {
    throw new Error('save: illegal move');
  }
  const pos = positionOf(st);
  const status = gameStatus(pos);

  const cursor = ints(o['cursor'], 'cursor', 2, 0, 63);
  const selected = ints(o['selected'], 'selected', 2, -1, 63);
  const promo = ints(o['promo'], 'promo', 6, -1, 63);
  const typed = o['typed'];
  if (!Array.isArray(typed) || typed.length !== 2) throw new Error('save: bad typed');
  const typedOut = (typed as readonly JsonValue[]).map((t) => {
    if (typeof t !== 'string' || t.length > TYPED_MAX || ![...t].every(isMoveChar)) throw new Error('save: bad typed');
    return t;
  });
  const flip = o['flip'];
  if (!Array.isArray(flip) || flip.length !== 2 || typeof flip[0] !== 'boolean' || typeof flip[1] !== 'boolean') throw new Error('save: bad flip');
  const resignArmed = ints(o['resignArmed'], 'resignArmed', 2, 0, 255);
  const bump = ints(o['bump'], 'bump', 2, 0, 255);
  const tally = ints(o['tally'], 'tally', 3, 0, 1_000_000);
  const clock = ints(o['clock'], 'clock', 4, 0, MAX_CLOCK);
  const frames = ints(o['frames'], 'frames', 4, 0, MAX_FRAMES);
  if (frames[0]! > 0x7fff || frames[2]! > 255 || frames[3]! > 0x7fff) throw new Error('save: bad frames');
  if (!CLOCKS.some((c) => c.base === clock[0] && c.inc === clock[1])) throw new Error('save: unknown time control');
  if (clock[0] === 0 && (clock[2] !== 0 || clock[3] !== 0)) throw new Error('save: time on a game without a clock');

  st.phase = phase;
  st.cursor = [cursor[0]!, cursor[1]!];
  st.typed = [typedOut[0]!, typedOut[1]!];
  st.flip = [flip[0], flip[1]];
  st.resignArmed = [resignArmed[0]!, resignArmed[1]!];
  st.bump = [bump[0]!, bump[1]!];
  st.tally = [tally[0]!, tally[1]!, tally[2]!];
  st.clockBase = clock[0]!;
  st.clockInc = clock[1]!;
  st.remaining = [clock[2]!, clock[3]!];
  st.setupFrames = frames[0]!;
  st.turnFrames = frames[1]!;
  st.moveFrames = frames[2]!;
  st.overFrames = frames[3]!;
  st.bestBeaten = bool(o, 'bestBeaten');

  // The hands: a picked-up piece must be the seat's own; a promotion choice must be a legal one.
  for (const seat of [0, 1] as const) {
    const held = selected[seat]!;
    const from = promo[seat * 3]!;
    const to = promo[seat * 3 + 1]!;
    const pick = promo[seat * 3 + 2]!;
    if (pick < 0 || pick >= PROMO_PIECES.length) throw new Error('save: bad promotion choice');
    if (phase !== 'play') {
      if (held !== -1 || from !== -1 || to !== -1) throw new Error('save: a piece in hand outside a game');
      continue;
    }
    if (held >= 0 && st.board[held]! * sideOf(st, seat) <= 0) throw new Error('save: a hand holds a piece that is not its own');
    if ((from < 0) !== (to < 0)) throw new Error('save: bad promotion choice');
    if (from >= 0) {
      const legal = turnSeat(st) === seat && held === from && st.legal.some((m) => moveFrom(m) === from && moveTo(m) === to && movePromo(m) !== 0);
      if (!legal) throw new Error('save: bad promotion choice');
    }
    st.selected[seat] = held;
    st.promoFrom[seat] = from;
    st.promoTo[seat] = to;
    st.promoPick[seat] = pick;
  }

  // The phase must agree with the board.
  const reason = o['reason'];
  const winner = int(o, 'winner', -2, 1);
  if (phase === 'over') {
    if (typeof reason !== 'string' || !(reason in REASON_CODE)) throw new Error('save: bad reason');
    if (winner === -2) throw new Error('save: a finished game without a result');
    if (BOARD_REASONS.has(reason)) {
      const expected = status.winner === undefined || status.winner === 0 ? -1 : seatOf(st, status.winner);
      if (!status.over || status.reason !== reason || winner !== expected) throw new Error('save: the result does not match the position');
    } else {
      if (status.over) throw new Error('save: the result does not match the position');
      if (reason === 'resign' && winner < 0) throw new Error('save: a resignation without a winner');
      if (reason === 'time') {
        // The seat to move ran out; the other wins unless it could never mate.
        const loser = turnSeat(st);
        if (st.clockBase === 0 || st.remaining[loser] !== 0) throw new Error('save: a flag fell with time left');
        const expected = canEverMate(pos, sideOf(st, 1 - loser)) ? 1 - loser : -1;
        if (winner !== expected) throw new Error('save: the result does not match the position');
      }
    }
    st.reason = reason as EndReason;
    st.winner = winner;
  } else {
    if (reason !== null || winner !== -2) throw new Error('save: a result on an unfinished game');
    if (phase === 'play') {
      if (status.over) throw new Error('save: finished position saved as in play');
      if (st.clockBase > 0 && (st.remaining[0] <= 0 || st.remaining[1] <= 0)) throw new Error('save: a clock at zero in a game in play');
    }
  }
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

function ints(v: JsonValue | undefined, what: string, n: number, min: number, max: number): number[] {
  if (!Array.isArray(v) || v.length !== n) throw new Error(`save: bad ${what}`);
  return (v as readonly JsonValue[]).map((x) => {
    if (typeof x !== 'number' || !Number.isInteger(x) || x < min || x > max) throw new Error(`save: bad ${what}`);
    return x;
  });
}
