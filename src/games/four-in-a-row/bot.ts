/**
 * Four in a Row's bot, on the node-budgeted search (solver.ts):
 * - easy: a shallow search (2 plies) that still slips: it misses some wins and blocks and plays a
 *   random column now and then.
 * - normal: 6 plies with exact scores; always takes a win and blocks a loss, and now and then
 *   picks its second-best column when that one is not losing.
 * - hard: iterative deepening (up to 16 plies) under a fixed node budget; no slips, and ties go
 *   to the centre-most column, so the same position always gets the same move.
 *
 * **Off the render path.** The search is advanced a slice of nodes per simulation step while the
 * bot "thinks": on step `t` of its turn it may have used at most `(t + 1) × slice` nodes. It moves
 * on the first step where the search is done and its think pause is over. Both depend only on the
 * position and the step count, never on a clock, so the move and the step it lands on replay
 * exactly. A search cut by its node budget keeps its last finished depth.
 *
 * Searches in flight live in a small memo keyed by position, seat and level. That is a cache of a
 * pure function (the result does not depend on how the work was sliced or which match asked
 * first), so a preview and a real match sharing it cannot influence each other.
 *
 * Randomness (the weaker levels' slips) comes only from the host's per-seat RNG, drawn only on the
 * step the bot moves, which replays deterministically.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { COLS } from './logic.js';
import { MAX_THINK, NEXT_DELAY, type FiarGame, type FiarInput } from './module-state.js';
import { Position, Search, WIN_SURE, boardKey, type SearchResult, type SearchSpec } from './solver.js';

/** Nodes a bot may search per simulation step (about half a millisecond on a laptop). */
export const SLICE = 8000;
/** The same in attract previews, whose frames run three steps inside a 2 ms budget. */
export const ATTRACT_SLICE = 2000;

/** Search set-ups by level, for play and for attract previews (smaller budgets, same character). */
export const SPECS: Readonly<Record<'play' | 'attract', Readonly<Record<BotLevel, SearchSpec>>>> = Object.freeze({
  play: Object.freeze({
    easy: Object.freeze({ maxDepth: 2, budget: 2_000, exact: true }),
    normal: Object.freeze({ maxDepth: 6, budget: 48_000, exact: true }),
    hard: Object.freeze({ maxDepth: 16, budget: 320_000, exact: false }),
  }),
  attract: Object.freeze({
    easy: Object.freeze({ maxDepth: 2, budget: 2_000, exact: true }),
    normal: Object.freeze({ maxDepth: 5, budget: 16_000, exact: true }),
    hard: Object.freeze({ maxDepth: 8, budget: 48_000, exact: false }),
  }),
});

/** Base think pause per level, in 30 Hz steps (plus up to 8 steps of jitter); previews play brisker. */
const THINK: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 12, normal: 15, hard: 18 });
const THINK_ATTRACT: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 5, normal: 6, hard: 8 });
/** Steps an attract match lingers on a finished round before the next. */
export const ATTRACT_NEXT = 50;

/** Steps the bot pauses before moving in this position (the search may take longer). */
export function thinkFrames(state: Pick<FiarGame, 'seed' | 'board' | 'round' | 'attract'>, level: BotLevel): number {
  const jitter = hash32(`fiar/think/${state.seed}/${state.round}/${boardKey(state.board)}`) % (state.attract ? 5 : 9);
  return Math.min(MAX_THINK, (state.attract ? THINK_ATTRACT : THINK)[level] + jitter);
}

/** Every budget fits in the think window: the bot never needs more steps than MAX_THINK. */
export function stepsForBudget(spec: SearchSpec, slice: number): number {
  return Math.ceil(spec.budget / slice);
}

// ─── The search memo ─────────────────────────────────────────────────────────────────────────────

const MEMO_SIZE = 16;
const memo = new Map<string, Search>();

function searchFor(board: readonly number[], seat: number, spec: SearchSpec, tag: string): Search {
  const key = `${tag}|${seat}|${boardKey(board)}`;
  let s = memo.get(key);
  if (s === undefined) {
    s = new Search(board, seat, spec);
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
 * The search for `seat` in `state` advanced as far as step `turnFrames` of the turn allows, or its
 * result when done. Pure in (board, seat, level, attract, turnFrames).
 */
export function searchAt(state: Pick<FiarGame, 'board' | 'attract'>, seat: number, level: BotLevel, turnFrames: number): SearchResult | undefined {
  const mode = state.attract ? 'attract' : 'play';
  const spec = SPECS[mode][level];
  const slice = state.attract ? ATTRACT_SLICE : SLICE;
  const s = searchFor(state.board, seat, spec, `${mode}/${level}`);
  return s.readyAt((turnFrames + 1) * slice);
}

/** Nodes already searched for `seat` at `level` in this position (0 when no search is in the memo). */
export function searchProgress(state: Pick<FiarGame, 'board' | 'attract'>, seat: number, level: BotLevel): number {
  const mode = state.attract ? 'attract' : 'play';
  return memo.get(`${mode}/${level}|${seat}|${boardKey(state.board)}`)?.nodes ?? 0;
}

/** Bot levels a restored match may seat (the save does not say which, so all of them). */
const LEVELS: readonly BotLevel[] = Object.freeze(['easy', 'normal', 'hard']);

/**
 * Brings the search of a match restored mid-turn up to where its next step expects it, at load time
 * and off the frame path. Without it the first step after Continue would run every slice the saved
 * turn had already used (up to the whole hard budget, ~20 ms) inside one 1 ms step. The memo is a
 * cache of a pure function, so warming changes no move and no step: only where the work happens.
 * The save does not say which seat is a bot or at what level, so this warms the side to move at
 * every level (a few hundred thousand nodes at most, once, while the match loads).
 */
export function warmRestoredSearches(state: FiarGame): void {
  if (state.phase !== 'play' || state.turnFrames === 0) return;
  for (const level of LEVELS) searchAt(state, state.turn, level, state.turnFrames);
}

/** A complete search at once (agent candidates, tests). */
export function searchNow(board: readonly number[], seat: number, spec: SearchSpec): SearchResult {
  return new Search(board, seat, spec).finish();
}

// ─── Choosing ────────────────────────────────────────────────────────────────────────────────────

/** The column that wins at once for `seat`, if any (centre-most first). */
export function winningCol(board: readonly number[], seat: number): number | undefined {
  const pos = new Position(board);
  for (const c of [3, 2, 4, 1, 5, 0, 6]) {
    if (!pos.canPlay(c)) continue;
    const won = pos.play(c, seat);
    pos.undo(c);
    if (won) return c;
  }
  return undefined;
}

/** The column the bot picks from a finished search, with its level's slips. */
export function chooseCol(board: readonly number[], seat: number, level: BotLevel, result: SearchResult, rng: Rng): number {
  const legal: number[] = [];
  for (let c = 0; c < COLS; c++) if (board[c] === 0) legal.push(c);
  if (legal.length === 0) return -1;
  if (level === 'easy') {
    const win = winningCol(board, seat);
    if (win !== undefined && rng.chance(0.85)) return win;
    const block = winningCol(board, 1 - seat);
    if (block !== undefined && rng.chance(0.55)) return block;
    if (rng.chance(0.3)) return rng.pick(legal);
    return result.col;
  }
  if (level === 'normal' && result.moves.length > 1 && result.moves.find((m) => m.col === result.col)!.score < WIN_SURE) {
    // A slip to the second-best column, but never into a forced loss or past a win or a block.
    const ranked = [...result.moves].sort((a, b) => b.score - a.score);
    const second = ranked[1]!;
    const blockNeeded = winningCol(board, 1 - seat) !== undefined;
    if (!blockNeeded && second.score > -WIN_SURE && rng.chance(0.15)) return second.col;
  }
  return result.col;
}

/** `GameModule.bot`: drops after its think pause once its search is done; in attract matches, starts the next round. */
export function fiarBot(state: FiarGame, player: number, level: BotLevel, rng: Rng): FiarInput | null {
  if (state.phase === 'over') {
    // Only attract matches advance on their own; against a person, the person starts the next round.
    return state.attract && player === 0 && state.overFrames >= Math.max(ATTRACT_NEXT, NEXT_DELAY) ? { kind: 'next' } : null;
  }
  if (state.turn !== player) return null;
  const result = searchAt(state, player, level, state.turnFrames);
  if (result === undefined || state.turnFrames < thinkFrames(state, level)) return null;
  const col = chooseCol(state.board, player, level, result, rng);
  return col < 0 ? null : { kind: 'drop', col };
}
