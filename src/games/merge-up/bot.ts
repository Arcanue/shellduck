/**
 * Merge Up's bot: the demo autopilot and the golden-replay player.
 *
 * - easy: a fixed corner habit (down, left, right, up) with a seeded chance of a random legal move.
 * - normal: the move whose result scores best on a board heuristic, one move ahead.
 * - hard: expectimax two moves deep, averaging over every spawn (a 2 at 90%, a 4 at 10%).
 *
 * The heuristic rewards free cells, rows and columns that rise steadily towards a corner, equal
 * neighbours (merges waiting to happen) and the biggest tile sitting in a corner.
 *
 * It paces itself like a person: one move per settled animation, so the preview reads, and it keeps
 * going from the goal card and starts a new game a second after the end card comes up. It never
 * changes the state; its randomness comes from the host-owned `rng`.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { SIZE, move, type Board, type Dir } from './logic.js';
import type { MergeInput } from './module-keymap.js';
import { slideInput } from './module-keymap.js';
import { ANIM_STEPS, CARD_DELAY, SIM_HZ, type MergeGame } from './module-state.js';

export const DIRS: readonly Dir[] = Object.freeze(['down', 'left', 'right', 'up']);
/** Steps the bot waits on the end card before it starts a new game. */
export const BOT_RETRY_STEPS = CARD_DELAY + SIM_HZ;

const GO: MergeInput = Object.freeze({ kind: 'go' });

/** `GameModule.bot`. */
export function mergeBot(state: MergeGame, _player: number, level: BotLevel, rng: Rng): MergeInput | null {
  if (state.paused) return null;
  if (state.phase === 'won') return GO;
  if (state.phase === 'over') return state.overFrames >= BOT_RETRY_STEPS ? GO : null;
  if (state.anim.age < ANIM_STEPS) return null;
  const dir = chooseMove(state.board, level, rng);
  return dir === null ? null : slideInput(dir);
}

/** The move the bot would make on `board`, or null when none changes it. */
export function chooseMove(board: Board, level: BotLevel, rng: Rng): Dir | null {
  const legal = DIRS.filter((d) => move(board, d).changed);
  if (legal.length === 0) return null;
  if (level === 'easy') {
    if (rng.chance(0.25)) return rng.pick(legal);
    return legal[0]!;
  }
  let best: Dir | null = null;
  let bestScore = -Infinity;
  for (const d of legal) {
    const after = move(board, d);
    const s = level === 'hard' ? expectSpawn(after.board) : evaluate(after.board) + after.gained * 0.1;
    if (s > bestScore) {
      bestScore = s;
      best = d;
    }
  }
  return best;
}

/** The expected value of the best next move, over every spawn on `board`. */
function expectSpawn(board: Board): number {
  let total = 0;
  let weight = 0;
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (board[r]![c] !== 0) continue;
      for (const [v, p] of [
        [2, 0.9],
        [4, 0.1],
      ] as const) {
        const next = board.map((row) => [...row]);
        next[r]![c] = v;
        let best = -1e9;
        for (const d of DIRS) {
          const m = move(next, d);
          if (m.changed) best = Math.max(best, evaluate(m.board) + m.gained * 0.1);
        }
        total += p * (best === -1e9 ? -1e6 : best);
        weight += p;
      }
    }
  }
  return weight === 0 ? evaluate(board) : total / weight;
}

const LOG: Map<number, number> = new Map([[0, 0]]);
const lg = (v: number): number => {
  let l = LOG.get(v);
  if (l === undefined) {
    l = Math.log2(v);
    LOG.set(v, l);
  }
  return l;
};

/** Board heuristic: higher is better. Exported for tests. */
export function evaluate(board: Board): number {
  let empty = 0;
  let smooth = 0;
  let maxV = 0;
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const v = board[r]![c]!;
      if (v === 0) {
        empty++;
        continue;
      }
      maxV = Math.max(maxV, v);
      const right = c + 1 < SIZE ? board[r]![c + 1]! : 0;
      const down = r + 1 < SIZE ? board[r + 1]![c]! : 0;
      if (right !== 0) smooth -= Math.abs(lg(v) - lg(right));
      if (down !== 0) smooth -= Math.abs(lg(v) - lg(down));
    }
  }
  // Monotonicity: for each row and column, the smaller of its rising and falling penalties.
  let mono = 0;
  for (let k = 0; k < SIZE; k++) {
    let incR = 0;
    let decR = 0;
    let incC = 0;
    let decC = 0;
    for (let i = 0; i + 1 < SIZE; i++) {
      const a = lg(board[k]![i]!);
      const b = lg(board[k]![i + 1]!);
      if (a > b) decR += a - b;
      else incR += b - a;
      const c = lg(board[i]![k]!);
      const d = lg(board[i + 1]![k]!);
      if (c > d) decC += c - d;
      else incC += d - c;
    }
    mono -= Math.min(incR, decR) + Math.min(incC, decC);
  }
  const corners = [board[0]![0]!, board[0]![SIZE - 1]!, board[SIZE - 1]![0]!, board[SIZE - 1]![SIZE - 1]!];
  const corner = corners.includes(maxV) ? lg(maxV) : 0;
  return empty * 2.7 + smooth * 0.1 + mono * 1.0 + corner * 1.0;
}
