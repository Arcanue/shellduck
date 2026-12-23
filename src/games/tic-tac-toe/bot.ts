/**
 * Tic-Tac-Toe's bot, from the perfect-play solver:
 * - easy: a random move 55% of the time, else the best (so it misses wins and blocks).
 * - normal: always takes a win and blocks an immediate loss; otherwise a random move 25% of the
 *   time, else the best. Beatable with a fork.
 * - hard: a uniformly random choice among the best moves. Never loses.
 *
 * Moves wait for a short "thinking" pause (longer on harder levels, with a per-position jitter from
 * the seed) so the board reads like a game, not a flash. Randomness comes only from the host's
 * per-seat RNG, which replays deterministically.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { MAX_THINK, NEXT_DELAY, type TttGame, type TttInput } from './module-state.js';
import { emptyCells, rankMoves, winningCell } from './solver.js';

/** Base think time per level, in 30 Hz steps (plus up to 10 steps of jitter; MAX_THINK caps it). */
const THINK: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 12, normal: 16, hard: 20 });
/** Steps an attract match lingers on a finished round before the next. */
export const ATTRACT_NEXT = 45;

/** Steps the bot waits before moving in this position. */
export function thinkFrames(state: Pick<TttGame, 'seed' | 'board' | 'round'>, level: BotLevel): number {
  const jitter = hash32(`ttt/think/${state.seed}/${state.round}/${state.board.join(',')}`) % 11;
  return Math.min(MAX_THINK, THINK[level] + jitter);
}

/** The cell the bot picks for `seat` on `board` at `level`. */
export function chooseCell(board: readonly number[], seat: number, level: BotLevel, rng: Rng): number | undefined {
  const free = emptyCells(board);
  if (free.length === 0) return undefined;
  if (level === 'normal') {
    const win = winningCell(board, seat);
    if (win !== undefined) return win;
    const block = winningCell(board, 1 - seat);
    if (block !== undefined) return block;
  }
  const mistake = level === 'easy' ? 0.55 : level === 'normal' ? 0.25 : 0;
  if (mistake > 0 && rng.chance(mistake)) return rng.pick(free);
  const ranked = rankMoves(board, seat);
  const best = ranked.filter((m) => m.score === ranked[0]!.score);
  return rng.pick(best).cell;
}

/** `GameModule.bot`: places after its think time on its turn; in attract matches, starts the next round. */
export function tttBot(state: TttGame, player: number, level: BotLevel, rng: Rng): TttInput | null {
  if (state.phase === 'over') {
    // Only attract matches advance on their own; against a person, the person starts the next round.
    return state.attract && player === 0 && state.overFrames >= Math.max(ATTRACT_NEXT, NEXT_DELAY) ? { kind: 'next' } : null;
  }
  if (state.turn !== player || state.turnFrames < thinkFrames(state, level)) return null;
  const cell = chooseCell(state.board, player, level, rng);
  return cell === undefined ? null : { kind: 'place', cell };
}
