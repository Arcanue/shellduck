/**
 * Chess's bot, on the node-budgeted search (search.ts):
 * - easy: looks two plies ahead and plays loosely: every move gets a seeded bonus of most of a
 *   pawn (now and then of a couple of pawns), so it prefers a decent move without finding the best
 *   one, and sometimes gives material away. It never passes a mate it can see.
 * - normal: four plies under a small node budget, with a little seeded variety.
 * - hard: iterative deepening under a large node budget (seven to nine plies in the middle game).
 *
 * **Off the render path.** The search is advanced one slice of nodes per simulation step while the
 * bot "thinks": on step `t` of its turn it may have used at most `t × SLICE` nodes. It moves on the
 * first step where the search is done and its think pause is over. Both depend only on the position,
 * the match seed and the step count, never on a clock, so the move and the step it lands on replay
 * exactly on every machine. (A worker thread would let it search deeper; that seam is the two
 * functions `searchAt` and `warmRestoredSearches`.)
 *
 * With a chess clock running the bot budgets its time: the node budget is halved until the search
 * fits in a fraction of what its clock showed when the turn began. That too is a pure function of
 * the state.
 *
 * Searches in flight live in a small memo keyed by everything the result depends on (position,
 * history that could repeat, spec). That is a cache of a pure function: a preview and a real match
 * sharing it cannot influence each other, and how far someone else has already run a search never
 * changes when its result is seen (`Search.readyAt`).
 *
 * Nothing here is random: the variety comes from bonuses derived from the match seed, the game and
 * the move number, so the host's RNG is never drawn from and a match replays from its seed alone.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { moveFrom, movePromo, moveTo, type Position } from './logic.js';
import { LEVELS, MAX_THINK, NEXT_DELAY, clockOn, levelFor, positionOf, turnSeat, type ChessGame, type ChessInput } from './module-state.js';
import { Search, searchKey, type SearchResult, type SearchSpec } from './search.js';

/** Nodes a bot may search per simulation step (about half a millisecond on a laptop). */
export const SLICE = 800;
/** The smallest budget a bot short of time searches with. */
export const MIN_BUDGET = 1_600;

/** Search set-ups by level, for play and for attract matches (smaller budgets, same character). */
export const SPECS: Readonly<Record<'play' | 'attract', Readonly<Record<BotLevel, SearchSpec>>>> = Object.freeze({
  play: Object.freeze({
    easy: Object.freeze({ maxDepth: 2, budget: 4_800, noise: 80 }),
    normal: Object.freeze({ maxDepth: 4, budget: 16_000, noise: 16 }),
    hard: Object.freeze({ maxDepth: 32, budget: 96_000, noise: 4 }),
  }),
  attract: Object.freeze({
    easy: Object.freeze({ maxDepth: 2, budget: 4_800, noise: 80 }),
    normal: Object.freeze({ maxDepth: 3, budget: 6_400, noise: 24 }),
    hard: Object.freeze({ maxDepth: 5, budget: 16_000, noise: 24 }),
  }),
});

/** The easy bot's careless moves: how many in a hundred, and the bonus (centipawns) they play with. */
export const EASY_SLIP_PERCENT = 22;
export const EASY_SLIP_NOISE = 260;

/** Base think pause per level, in 30 Hz steps (plus up to 8 steps of jitter); attract plays brisker. */
const THINK: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 14, normal: 16, hard: 18 });
const THINK_ATTRACT: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 9, normal: 10, hard: 12 });
/** Steps an attract match lingers on a finished game before the next. */
export const ATTRACT_NEXT = 90;
/** Steps a bot in seat 0 waits on the setup screen before it starts the game. */
export const SETUP_WAIT = 3;
/** A bot spends at most this fraction of its clock (as it stood when the turn began) on one move. */
export const CLOCK_SHARE = 1 / 30;

type Thinking = Pick<ChessGame, 'seed' | 'game' | 'moves' | 'attract' | 'clockBase' | 'clockInc' | 'remaining' | 'turnFrames' | 'whiteSeat' | 'side'>;

/** Steps the side to move may spend on this move under its clock (Infinity without one). */
export function clockAllowance(state: Thinking): number {
  if (!clockOn(state)) return Infinity;
  // remaining + turnFrames is what the clock showed when the turn began: constant through the turn.
  const atStart = state.remaining[turnSeat(state)]! + state.turnFrames;
  return Math.max(2, Math.floor(atStart * CLOCK_SHARE + state.clockInc * 0.5));
}

/** The search the bot runs in this position at `level`: the level's spec, seeded, cut to its clock. */
export function specFor(state: Thinking, level: BotLevel): SearchSpec {
  const base = SPECS[state.attract ? 'attract' : 'play'][level];
  const allowance = clockAllowance(state);
  let budget = base.budget;
  while (budget > MIN_BUDGET && Math.ceil(budget / SLICE) > allowance) budget >>= 1;
  budget = Math.max(MIN_BUDGET, budget);
  const noiseSeed = hash32(`chess/noise/${state.seed}/${state.game}/${state.moves.length}`);
  const slip = level === 'easy' && hash32(`chess/slip/${state.seed}/${state.game}/${state.moves.length}`) % 100 < EASY_SLIP_PERCENT;
  return { ...base, budget, noiseSeed, ...(slip ? { noise: EASY_SLIP_NOISE } : {}) };
}

/** Steps the bot pauses before moving (the search may take longer; a short clock cuts the pause). */
export function thinkFrames(state: Thinking, level: BotLevel): number {
  const jitter = hash32(`chess/think/${state.seed}/${state.game}/${state.moves.length}`) % (state.attract ? 6 : 9);
  const pause = (state.attract ? THINK_ATTRACT : THINK)[level] + jitter;
  return Math.min(MAX_THINK, pause, Math.max(2, clockAllowance(state)));
}

/** Every budget fits in the think window: the bot never needs more steps than MAX_THINK. */
export function stepsForBudget(spec: SearchSpec): number {
  return Math.ceil(spec.budget / SLICE);
}

// ─── The search memo ─────────────────────────────────────────────────────────────────────────────

const MEMO_SIZE = 12;
const memo = new Map<string, Search>();

const memoKey = (pos: Position, spec: SearchSpec): string => `${spec.maxDepth}/${spec.budget}/${spec.noise ?? 0}/${spec.noiseSeed ?? 0}|${searchKey(pos)}`;

function searchFor(pos: Position, spec: SearchSpec): Search {
  const key = memoKey(pos, spec);
  let s = memo.get(key);
  if (s === undefined) {
    s = new Search(pos, spec);
    memo.set(key, s);
    if (memo.size > MEMO_SIZE) memo.delete(memo.keys().next().value!);
  }
  return s;
}

/** Drops every search in flight (tests; never needed for correctness). */
export function clearSearchMemo(): void {
  memo.clear();
}

/**
 * The search for the side to move in `state`, advanced as far as step `turnFrames` of the turn
 * allows; its result once it is done, else undefined. Pure in (position and history, seed, game,
 * level, clock at the start of the turn, turnFrames).
 */
export function searchAt(state: ChessGame, level: BotLevel, turnFrames: number): SearchResult | undefined {
  const s = searchFor(positionOf(state), specFor(state, level));
  return s.readyAt(turnFrames * SLICE) ?? undefined;
}

/** Nodes already searched at `level` in this position (0 when no search is in the memo). */
export function searchProgress(state: ChessGame, level: BotLevel): number {
  return memo.get(memoKey(positionOf(state), specFor(state, level)))?.nodes ?? 0;
}

/**
 * Brings the search of a match restored mid-turn up to where its next step expects it, at load time
 * and off the frame path. Without it the first step after Continue would run every slice the saved
 * turn had already used (up to the whole hard budget, some 60 ms) inside one 1 ms step. The memo is
 * a cache of a pure function, so warming changes no move and no step: only where the work happens.
 * The save does not say which seat is a bot, so this warms the side to move: at the strength chosen
 * on the setup screen, or at every level when the host's seat decides it.
 */
export function warmRestoredSearches(state: ChessGame): void {
  if (state.phase !== 'play' || state.turnFrames === 0) return;
  const levels = state.levelChosen ? [levelFor(state, 'normal')] : LEVELS;
  for (const level of levels) searchAt(state, level, state.turnFrames);
}

// ─── Moving ──────────────────────────────────────────────────────────────────────────────────────

/** `GameModule.bot`: moves after its think pause once its search is done. */
export function chessBot(state: ChessGame, player: number, hostLevel: BotLevel, _rng?: Rng): ChessInput | null {
  if (state.phase === 'setup') {
    // A bot in seat 0 (a match with no person in it) starts the game itself.
    return player === 0 && state.setupFrames >= SETUP_WAIT ? { kind: 'start' } : null;
  }
  if (state.phase === 'over') {
    // Only attract matches go on by themselves; against a person, the person starts the next game.
    return state.attract && player === 0 && state.overFrames >= Math.max(ATTRACT_NEXT, NEXT_DELAY) ? { kind: 'next' } : null;
  }
  if (turnSeat(state) !== player) return null;
  const level = levelFor(state, hostLevel);
  const result = searchAt(state, level, state.turnFrames);
  if (result === undefined || state.turnFrames < thinkFrames(state, level)) return null;
  const m = result.move;
  return { kind: 'play', from: moveFrom(m), to: moveTo(m), promo: movePromo(m) };
}
