// Pure Sudoku rules: solver, unique-solution generator, conflict detection.

export type Grid = number[]; // 81 cells, 0 = empty, row-major
export type Difficulty = 'easy' | 'medium' | 'hard' | 'expert';

export interface DifficultyInfo {
  id: Difficulty;
  label: string;
  clues: number;
  blurb: string;
}

export const DIFFICULTIES: DifficultyInfo[] = [
  { id: 'easy', label: 'Easy', clues: 40, blurb: 'A relaxed warm-up' },
  { id: 'medium', label: 'Medium', clues: 32, blurb: 'Some real thinking' },
  { id: 'hard', label: 'Hard', clues: 27, blurb: 'Pencil marks recommended' },
  { id: 'expert', label: 'Expert', clues: 23, blurb: 'Few clues, no mercy' },
];

export type Rng = () => number;

/** Small deterministic RNG for tests. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const row = (i: number) => Math.floor(i / 9);
export const col = (i: number) => i % 9;
export const box = (i: number) => Math.floor(row(i) / 3) * 3 + Math.floor(col(i) / 3);

/** Indices sharing a row, column or box with `i` (excluding i). */
export const PEERS: number[][] = Array.from({ length: 81 }, (_, i) => {
  const s = new Set<number>();
  for (let j = 0; j < 81; j++) if (j !== i && (row(j) === row(i) || col(j) === col(i) || box(j) === box(i))) s.add(j);
  return [...s];
});

const FULL = 0x3fe; // bits 1..9

function popcount(n: number): number {
  let c = 0;
  while (n) {
    n &= n - 1;
    c++;
  }
  return c;
}

function shuffle<T>(arr: T[], rng: Rng): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

/**
 * Backtracking search with a most-constrained-cell heuristic.
 * Counts solutions up to `limit`; stores the first found in `out`. With `rng`, candidate order is random.
 */
function search(grid: Grid, limit: number, rng?: Rng, out?: Grid): number {
  const g = grid.slice();
  const rows = new Array<number>(9).fill(0);
  const cols = new Array<number>(9).fill(0);
  const boxes = new Array<number>(9).fill(0);
  for (let i = 0; i < 81; i++) {
    const v = g[i]!;
    if (!v) continue;
    const bit = 1 << v;
    if (rows[row(i)]! & bit || cols[col(i)]! & bit || boxes[box(i)]! & bit) return 0; // invalid givens
    rows[row(i)]! |= bit;
    cols[col(i)]! |= bit;
    boxes[box(i)]! |= bit;
  }
  let found = 0;
  const go = (): boolean => {
    let best = -1;
    let bestMask = 0;
    let bestCount = 10;
    for (let i = 0; i < 81; i++) {
      if (g[i]) continue;
      const mask = FULL & ~(rows[row(i)]! | cols[col(i)]! | boxes[box(i)]!);
      const n = popcount(mask);
      if (n < bestCount) {
        best = i;
        bestMask = mask;
        bestCount = n;
        if (n <= 1) break;
      }
    }
    if (best < 0) {
      found++;
      if (found === 1 && out) for (let i = 0; i < 81; i++) out[i] = g[i]!;
      return found >= limit;
    }
    if (bestCount === 0) return false;
    const digits: number[] = [];
    for (let d = 1; d <= 9; d++) if (bestMask & (1 << d)) digits.push(d);
    if (rng) shuffle(digits, rng);
    const r = row(best);
    const c = col(best);
    const b = box(best);
    for (const d of digits) {
      const bit = 1 << d;
      g[best] = d;
      rows[r]! |= bit;
      cols[c]! |= bit;
      boxes[b]! |= bit;
      if (go()) return true;
      rows[r]! &= ~bit;
      cols[c]! &= ~bit;
      boxes[b]! &= ~bit;
      g[best] = 0;
    }
    return false;
  };
  go();
  return found;
}

/** Number of solutions, capped at `limit`. */
export function countSolutions(grid: Grid, limit = 2): number {
  return search(grid, limit);
}

/** First solution found, or null. */
export function solve(grid: Grid): Grid | null {
  const out = new Array<number>(81).fill(0);
  return search(grid, 1, undefined, out) ? out : null;
}

/** A random complete valid grid. */
export function generateSolution(rng: Rng = Math.random): Grid {
  const out = new Array<number>(81).fill(0);
  search(new Array<number>(81).fill(0), 1, rng, out);
  return out;
}

export interface Puzzle {
  puzzle: Grid;
  solution: Grid;
  clues: number;
}

/**
 * Generate a puzzle with a unique solution. Removes clues one at a time in random order, keeping only
 * removals that leave exactly one solution. Capped by time so it always returns quickly.
 */
export function generatePuzzle(difficulty: Difficulty, rng: Rng = Math.random, budgetMs = 500): Puzzle {
  const target = DIFFICULTIES.find((d) => d.id === difficulty)!.clues;
  const start = Date.now();
  const solution = generateSolution(rng);
  let best: Grid = solution.slice();
  let bestClues = 81;
  for (let attempt = 0; attempt < 12; attempt++) {
    const p = solution.slice();
    let clues = 81;
    for (const i of shuffle(Array.from({ length: 81 }, (_, k) => k), rng)) {
      if (clues <= target || Date.now() - start > budgetMs) break;
      const keep = p[i]!;
      p[i] = 0;
      if (countSolutions(p, 2) === 1) clues--;
      else p[i] = keep;
    }
    if (clues < bestClues) {
      best = p;
      bestClues = clues;
    }
    if (bestClues <= target || Date.now() - start > budgetMs) break;
  }
  return { puzzle: best, solution, clues: bestClues };
}

/** Cells whose (non-zero) digit duplicates another in the same row, column or box. */
export function conflicts(grid: Grid): boolean[] {
  const bad = new Array<boolean>(81).fill(false);
  for (let i = 0; i < 81; i++) {
    const v = grid[i]!;
    if (!v) continue;
    for (const j of PEERS[i]!) {
      if (grid[j] === v) {
        bad[i] = true;
        break;
      }
    }
  }
  return bad;
}

export function isComplete(grid: Grid): boolean {
  return grid.every((v) => v > 0) && !conflicts(grid).some(Boolean);
}

/** How many of each digit are still missing (index 1..9). */
export function remaining(grid: Grid): number[] {
  const r = [0, 9, 9, 9, 9, 9, 9, 9, 9, 9];
  for (const v of grid) if (v) r[v]!--;
  return r;
}

export const bitCount = popcount;
