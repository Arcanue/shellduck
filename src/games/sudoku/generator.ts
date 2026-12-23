/**
 * Sudoku puzzles from a seed, with a step budget instead of a clock.
 *
 * The legacy generator (logic.ts `generatePuzzle`) stops after 500 wall-clock milliseconds, so a
 * slow machine gets an easier puzzle than a fast one and a seed means nothing. Here every unit of
 * work is a solver node (one `visit` of the backtracking search), and generation stops after
 * `NODE_BUDGET` nodes: the same seed and difficulty give the same puzzle on every machine, however
 * busy, which is what a same-seed race and a golden replay need.
 *
 * The solution grid is a shuffled base pattern (digits, rows inside bands, bands, columns inside
 * stacks, stacks, and an optional transpose), so it costs no search at all. Clues are then removed in
 * a seeded order, keeping each removal only while the puzzle still has exactly one solution. When a
 * uniqueness check runs out of budget the clue stays, so the puzzle is always unique; it may then
 * hold a few more clues than the difficulty's target.
 *
 * Pure integer work and the engine's seeded RNG only (contracts/rng.ts): no Math.random, no Date.
 */

import type { Rng } from '../../engine/contracts/index.js';
import { createRng, hash32 } from '../../engine/contracts/index.js';
import { DIFFICULTIES, type Difficulty, type Grid } from './logic.js';

/** Solver nodes one puzzle may spend (about 20-80 ms on a laptop; the result never depends on speed). */
export const NODE_BUDGET = 600_000;
/** Removal passes tried before the best one so far is kept. */
export const MAX_PASSES = 12;

const FULL = 0x3fe; // bits 1..9

const ROW = new Uint8Array(81);
const COL = new Uint8Array(81);
const BOX = new Uint8Array(81);
for (let i = 0; i < 81; i++) {
  ROW[i] = Math.floor(i / 9);
  COL[i] = i % 9;
  BOX[i] = Math.floor(ROW[i]! / 3) * 3 + Math.floor(COL[i]! / 3);
}

const POP = new Uint8Array(1024);
for (let m = 1; m < 1024; m++) POP[m] = POP[m >> 1]! + (m & 1);

/** Budget shared by every search of one generation. */
export interface NodeBudget {
  left: number;
}

/**
 * Counts solutions of `grid` up to `limit`, spending one node of `budget` per search node. Returns
 * -1 when the budget ran out first (the answer is unknown).
 */
export function countSolutionsBudgeted(grid: readonly number[], limit: number, budget: NodeBudget): number {
  const g = new Uint8Array(81);
  const rows = new Uint16Array(9);
  const cols = new Uint16Array(9);
  const boxes = new Uint16Array(9);
  for (let i = 0; i < 81; i++) {
    const v = grid[i]!;
    if (v === 0) continue;
    const bit = 1 << v;
    if ((rows[ROW[i]!]! | cols[COL[i]!]! | boxes[BOX[i]!]!) & bit) return 0;
    g[i] = v;
    rows[ROW[i]!]! |= bit;
    cols[COL[i]!]! |= bit;
    boxes[BOX[i]!]! |= bit;
  }
  let found = 0;
  let out = false;
  const go = (): boolean => {
    if (budget.left <= 0) {
      out = true;
      return true;
    }
    budget.left--;
    let best = -1;
    let bestMask = 0;
    let bestCount = 10;
    for (let i = 0; i < 81; i++) {
      if (g[i] !== 0) continue;
      const mask = FULL & ~(rows[ROW[i]!]! | cols[COL[i]!]! | boxes[BOX[i]!]!);
      const n = POP[mask]!;
      if (n < bestCount) {
        best = i;
        bestMask = mask;
        bestCount = n;
        if (n <= 1) break;
      }
    }
    if (best < 0) {
      found++;
      return found >= limit;
    }
    if (bestCount === 0) return false;
    const r = ROW[best]!;
    const c = COL[best]!;
    const b = BOX[best]!;
    for (let d = 1; d <= 9; d++) {
      const bit = 1 << d;
      if (!(bestMask & bit)) continue;
      g[best] = d;
      rows[r]! |= bit;
      cols[c]! |= bit;
      boxes[b]! |= bit;
      const stop = go();
      rows[r]! &= ~bit;
      cols[c]! &= ~bit;
      boxes[b]! &= ~bit;
      g[best] = 0;
      if (stop) return true;
    }
    return false;
  };
  go();
  return out ? -1 : found;
}

/** A random complete grid: the base pattern under seeded symmetry-preserving shuffles. */
export function shuffledSolution(rng: Rng): Grid {
  const digits = rng.shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const lines = (): number[] => {
    const bands = rng.shuffle([0, 1, 2]);
    const out: number[] = [];
    for (const b of bands) for (const k of rng.shuffle([0, 1, 2])) out.push(b * 3 + k);
    return out;
  };
  const rows = lines();
  const cols = lines();
  const flip = rng.chance(0.5);
  const grid: number[] = new Array<number>(81).fill(0);
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      const pr = rows[r]!;
      const pc = cols[c]!;
      const base = (pr * 3 + Math.floor(pr / 3) + pc) % 9;
      grid[flip ? c * 9 + r : r * 9 + c] = digits[base]!;
    }
  }
  return grid;
}

/** One generated puzzle. */
export interface SeededPuzzle {
  readonly puzzle: Grid;
  readonly solution: Grid;
  readonly clues: number;
  /** Solver nodes spent (≤ NODE_BUDGET). */
  readonly nodes: number;
}

/** Seed of the puzzle stream for board `round` of a match. Frozen: changing it changes every replay. */
export function puzzleSeed(seed: number, round: number, difficulty: Difficulty): number {
  return hash32(`sudoku/puzzle/${seed >>> 0}/${round}/${difficulty}`);
}

/**
 * The puzzle for `(seed, difficulty)` under a node budget: a pure function of its arguments, on any
 * machine. The puzzle always has exactly one solution.
 */
export function generateSeeded(difficulty: Difficulty, seed: number, nodeBudget = NODE_BUDGET): SeededPuzzle {
  const info = DIFFICULTIES.find((d) => d.id === difficulty) ?? DIFFICULTIES[0]!;
  const rng = createRng(seed >>> 0);
  const solution = shuffledSolution(rng);
  const budget: NodeBudget = { left: Math.max(0, Math.floor(nodeBudget)) };
  let best: Grid = solution.slice();
  let bestClues = 81;
  for (let pass = 0; pass < MAX_PASSES && budget.left > 0 && bestClues > info.clues; pass++) {
    const p = solution.slice();
    let clues = 81;
    const order = rng.shuffle(Array.from({ length: 81 }, (_, k) => k));
    for (const i of order) {
      if (clues <= info.clues || budget.left <= 0) break;
      const keep = p[i]!;
      p[i] = 0;
      if (countSolutionsBudgeted(p, 2, budget) === 1) clues--;
      else p[i] = keep;
    }
    if (clues < bestClues) {
      best = p;
      bestClues = clues;
    }
  }
  return { puzzle: best, solution, clues: bestClues, nodes: Math.max(0, Math.floor(nodeBudget)) - budget.left };
}

/** The puzzle of board `round` in a match with seed `seed`. */
export function puzzleFor(seed: number, round: number, difficulty: Difficulty): SeededPuzzle {
  return generateSeeded(difficulty, puzzleSeed(seed, round, difficulty));
}
