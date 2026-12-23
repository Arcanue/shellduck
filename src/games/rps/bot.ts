/**
 * Rock Paper Scissors' bot: the classic game's pattern reader (logic.ts `localMove`), seeded.
 * - easy: throws at random.
 * - normal: counters the opponent's most frequent throw.
 * - hard: an order-2 Markov chain (falling back to order 1) predicts the opponent's next throw from
 *   their revealed throws and counters it, with a 20% random throw so it cannot be farmed.
 *
 * The bot reads only what its seat may know: the opponent's **revealed** throws (`history`), never
 * the opponent's hidden throw of the round. Its randomness comes only from the host's per-seat RNG,
 * which replays deterministically, and it locks after a short "thinking" pause (a per-round jitter
 * from the seed), so the lock-in reads like a decision, not a flash.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { MOVES, counter, localMove, markovPredict, type Move } from './logic.js';
import { MAX_THINK, NEXT_DELAY, type RpsGame, type RpsInput } from './module-state.js';

/** Base think time per level, in 30 Hz steps (plus up to 12 steps of jitter; MAX_THINK caps it). */
const THINK: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 10, normal: 14, hard: 18 });
/** Think time in attract previews: brisk, so a round reveals inside the first seconds. */
const ATTRACT_THINK = 4;
/** Steps an attract match lingers on a finished match before the next. */
export const ATTRACT_NEXT = 50;

/** Throw names by index (logic.ts order: 0 rock, 1 paper, 2 scissors). */
export function moveName(m: number): Move {
  return MOVES[m]!;
}

function moveIndex(m: Move): number {
  return MOVES.indexOf(m);
}

/** Steps the bot waits after a round starts before it locks. */
export function thinkFrames(state: Pick<RpsGame, 'seed' | 'match' | 'round' | 'attract'>, level: BotLevel): number {
  const jitter = hash32(`rps/think/${state.seed}/${state.match}/${state.round}`) % 13;
  if (state.attract) return ATTRACT_THINK + (jitter % 5);
  return Math.min(MAX_THINK, THINK[level] + jitter);
}

/** The throw the bot picks against `opponentHistory` (revealed throws, oldest first) at `level`. */
export function chooseThrow(opponentHistory: readonly number[], level: BotLevel, rng: Rng): number {
  const history = opponentHistory.map(moveName);
  return moveIndex(localMove(history, level, () => rng.next()));
}

/** The throw that the opponent's habits predict, countered; undefined before a pattern shows. */
export function predictedCounter(opponentHistory: readonly number[]): number | undefined {
  const p = markovPredict(opponentHistory.map(moveName));
  return p === null ? undefined : moveIndex(counter(p));
}

/** `GameModule.bot`: locks after its think time; in attract matches, also starts the next match. */
export function rpsBot(state: RpsGame, player: number, level: BotLevel, rng: Rng): RpsInput | null {
  if (player !== 0 && player !== 1) return null;
  if (state.phase === 'over') {
    // Only attract matches go on by themselves; against a person, the person starts the next match.
    return state.attract && player === 0 && state.phaseFrames >= Math.max(ATTRACT_NEXT, NEXT_DELAY) ? { kind: 'next' } : null;
  }
  if (state.phase !== 'choose' || state.locked[player] || state.phaseFrames < thinkFrames(state, level)) return null;
  return { kind: 'throw', move: chooseThrow(state.history[1 - player]!, level, rng) };
}
