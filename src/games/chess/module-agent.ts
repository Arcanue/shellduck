/**
 * What an agent seat (a provider such as Claude or Codex playing through the hub) sees and may do:
 * `candidates` offers a shortlist of legal moves with an engine score each, `publicState` describes
 * the game in plain text. Both are pure and reveal nothing the other seat could not see (chess has
 * no hidden information).
 *
 * The shortlist is not every legal move: a position has thirty or forty, and most are not worth an
 * agent's attention. Three node-budgeted searches (search.ts) build it:
 * 1. every move, one ply and its captures: a first ranking;
 * 2. the engine's own choice at the bot's normal depth, so its best move is always on the list;
 * 3. the best `SHORTLIST` of the first ranking (plus that choice) three plies deep, each scored
 *    exactly: these are the scores the agent sees.
 * The agent answers with a candidate id (the move in coordinates, "e2e4"), so it can never play an
 * illegal move, and the top score is a sound fallback.
 *
 * Candidates are asked for outside the simulation step (the provider layer); the same position and
 * history always give the same list, and the last few are kept in a small cache.
 */

import type { Candidate } from '../../engine/contracts/index.js';
import { FLAG_CASTLE, FLAG_EP, PIECE_NAME, WHITE, asciiBoard, moveFlags, moveFrom, movePromo, moveTo, sqName, type Move, type Position } from './logic.js';
import { CLOCKS, NEXT_DELAY, SIM_HZ, clockOn, positionOf, seatOf, sideOf, turnSeat, type ChessGame, type ChessInput, type EndReason } from './module-state.js';
import { MATE, MATE_BOUND, isMateScore, mateIn, searchKey, searchNow, type RootScore, type SearchSpec } from './search.js';

/** Moves on the shortlist. */
export const SHORTLIST = 8;
/** The three searches behind it (see the file comment). */
export const AGENT_FIRST: SearchSpec = Object.freeze({ maxDepth: 1, budget: 12_000, exact: true });
export const AGENT_CHOICE: SearchSpec = Object.freeze({ maxDepth: 4, budget: 16_000 });
export const AGENT_SCORE: SearchSpec = Object.freeze({ maxDepth: 3, budget: 40_000, exact: true });

/** A search score as -1..1: forced mates near the ends (sooner is stronger), the rest inside ±0.9. */
export function scaleScore(score: number): number {
  if (score > MATE_BOUND) return 1 - Math.min(9, MATE - score) / 100;
  if (score < -MATE_BOUND) return -1 + Math.min(9, MATE + score) / 100;
  return Math.max(-0.9, Math.min(0.9, score / 1000)) || 0;
}

/** A move in coordinates: "e2e4", "e7e8q". */
export function moveId(m: Move): string {
  const promo = movePromo(m);
  return sqName(moveFrom(m)) + sqName(moveTo(m)) + (promo !== 0 ? ' pnbrqk'[promo]! : '');
}

/** A move in words, for a reader who does not know the notation. */
export function describeMove(pos: Position, m: Move, san: string): string {
  const from = moveFrom(m);
  const to = moveTo(m);
  const flags = moveFlags(m);
  if (flags & FLAG_CASTLE) return `${san}: castle ${(to & 7) === 6 ? 'kingside' : 'queenside'}`;
  const piece = PIECE_NAME[Math.abs(pos.b[from]!)]!;
  const victim = flags & FLAG_EP ? 'pawn (en passant)' : pos.b[to] !== 0 ? PIECE_NAME[Math.abs(pos.b[to]!)]! : '';
  const promo = movePromo(m);
  let text = victim === '' ? `${piece} ${sqName(from)} to ${sqName(to)}` : `${piece} ${sqName(from)} takes ${victim} on ${sqName(to)}`;
  if (promo !== 0) text += `, promoting to a ${PIECE_NAME[promo]!}`;
  if (san.endsWith('#')) text += ', checkmate';
  else if (san.endsWith('+')) text += ', check';
  return `${san}: ${text}`;
}

// ─── The shortlist ───────────────────────────────────────────────────────────────────────────────

const CACHE_SIZE = 6;
const cache = new Map<string, readonly RootScore[]>();

/** Drops the cached shortlists (tests; never needed for correctness). */
export function clearCandidateCache(): void {
  cache.clear();
}

/** The shortlist for the side to move, best first, with exact scores (pure in position and history). */
export function shortlist(pos: Position): readonly RootScore[] {
  const key = searchKey(pos);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let out: readonly RootScore[] = [];
  const first = searchNow(pos, AGENT_FIRST);
  if (first !== null) {
    const picked = first.moves.slice(0, SHORTLIST).map((m) => m.move);
    const choice = searchNow(pos, AGENT_CHOICE);
    if (choice !== null && !picked.includes(choice.move)) picked[picked.length < SHORTLIST ? picked.length : SHORTLIST - 1] = choice.move;
    const scored = searchNow(pos, { ...AGENT_SCORE, only: picked });
    // A search cut before its first depth has no scores: keep the first ranking's.
    out = scored !== null && scored.depth > 0 ? scored.moves : first.moves.filter((m) => picked.includes(m.move));
  }
  cache.set(key, out);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return out;
}

/** `GameModule.candidates`: what `player` may do now, best first (empty when it is not their turn). */
export function chessCandidates(state: ChessGame, player: number): readonly Candidate<ChessInput>[] {
  if (player !== 0 && player !== 1) return [];
  if (state.phase === 'setup') {
    return player === 0 ? [{ id: 'start', label: 'Start the game', score: 0, input: { kind: 'start' } }] : [];
  }
  if (state.phase === 'over') {
    return state.overFrames >= NEXT_DELAY ? [{ id: 'next', label: 'Go on to the next game', score: 0, input: { kind: 'next' } }] : [];
  }
  if (turnSeat(state) !== player) return [];
  const pos = positionOf(state);
  return shortlist(pos).map(({ move, score }) => {
    const san = state.legalSan[state.legal.indexOf(move)] ?? moveId(move);
    const mate = isMateScore(score) ? ` (${score > 0 ? 'mates' : 'is mated'} in ${mateIn(score)})` : '';
    return {
      id: moveId(move),
      label: describeMove(pos, move, san) + mate,
      score: scaleScore(score),
      input: { kind: 'play', from: moveFrom(move), to: moveTo(move), promo: movePromo(move) },
    };
  });
}

// ─── The game in words ───────────────────────────────────────────────────────────────────────────

const REASON_TEXT: Readonly<Record<EndReason, string>> = Object.freeze({
  checkmate: 'by checkmate',
  stalemate: 'by stalemate (the side to move has no legal move and is not in check)',
  fifty: 'by the fifty-move rule',
  repetition: 'by threefold repetition',
  insufficient: 'because neither side has enough material to mate',
  resign: 'by resignation',
  time: 'on time',
});

/** A clock reading: "4:07", or "0:09.4" under ten seconds. */
export function clockText(steps: number): string {
  const tenths = Math.ceil((Math.max(0, steps) * 10) / SIM_HZ);
  if (tenths < 100) return `0:0${Math.floor(tenths / 10)}.${tenths % 10}`;
  const seconds = Math.ceil(Math.max(0, steps) / SIM_HZ);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The moves so far as a numbered score: "1. e4 e5 2. Nf3 Nc6". */
export function scoreSheet(sans: readonly string[], blackFirst = false): string {
  const parts: string[] = [];
  let n = 1;
  for (let i = 0; i < sans.length; i++) {
    const white = (i % 2 === 0) !== blackFirst;
    if (white) parts.push(`${n}. ${sans[i]!}`);
    else {
      if (i === 0) parts.push(`${n}... ${sans[i]!}`);
      else parts.push(sans[i]!);
      n++;
    }
  }
  return parts.join(' ');
}

/** `GameModule.publicState`: the game as text, from `player`'s side. */
export function chessPublicState(state: ChessGame, player: number): string {
  const me: number = player === 0 || player === 1 ? player : -1;
  const name = (seat: number): string => (sideOf(state, seat) === WHITE ? 'White' : 'Black');
  const lines: string[] = [];
  if (state.phase === 'setup') {
    lines.push('Chess. A new game is being set up; no move has been made.');
    lines.push(`Games won: seat 1 ${state.tally[0]}, seat 2 ${state.tally[1]}, draws ${state.tally[2]}.`);
    return lines.join('\n');
  }
  const pos = positionOf(state);
  lines.push(`Chess, game ${state.game + 1}, standard rules. Moves are written in algebraic notation; candidate ids are coordinates (from-square, to-square, and a piece letter when a pawn promotes).`);
  lines.push(me >= 0 ? `You play ${name(me)} (${sideOf(state, me) === WHITE ? 'UPPERCASE' : 'lowercase'} letters below); your opponent plays ${name(1 - me)}.` : 'White is UPPERCASE, Black is lowercase.');
  lines.push(asciiBoard(pos));
  lines.push(`FEN: ${state.fen}`);
  const blackFirst = state.startFen.split(' ')[1] === 'b';
  lines.push(state.sans.length > 0 ? `Moves so far: ${scoreSheet(state.sans, blackFirst)}` : 'No move has been made yet.');
  if (clockOn(state)) {
    const control = CLOCKS.find((c) => c.base === state.clockBase && c.inc === state.clockInc);
    lines.push(`Clock (${control?.label ?? 'timed'}): White ${clockText(state.remaining[seatOf(state, WHITE)]!)}, Black ${clockText(state.remaining[1 - seatOf(state, WHITE)]!)}.`);
  }
  if (state.phase === 'over') {
    const how = REASON_TEXT[state.reason ?? 'stalemate'];
    lines.push(state.winner < 0 ? `The game is a draw ${how}.` : `${name(state.winner)} won ${how}${state.winner === me ? ' (you)' : ''}.`);
  } else {
    const mover = turnSeat(state);
    const check = state.check ? ' and is in check' : '';
    lines.push(mover === me ? `It is your move (${name(me)})${state.check ? '; you are in check' : ''}.` : `${name(mover)} is to move${check}.`);
  }
  lines.push(`Games won: White's seat now ${state.tally[seatOf(state, WHITE)]}, Black's seat now ${state.tally[1 - seatOf(state, WHITE)]}, draws ${state.tally[2]}.`);
  return lines.join('\n');
}
