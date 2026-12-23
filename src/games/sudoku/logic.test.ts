import { describe, expect, it } from 'vitest';
import { DIFFICULTIES, PEERS, conflicts, countSolutions, generatePuzzle, generateSolution, isComplete, mulberry32, solve } from './logic.js';

describe('sudoku logic', () => {
  it('generates a valid full solution', () => {
    const s = generateSolution(mulberry32(1));
    expect(s.every((v) => v >= 1 && v <= 9)).toBe(true);
    expect(conflicts(s).some(Boolean)).toBe(false);
    expect(isComplete(s)).toBe(true);
  });

  it('solves a classic puzzle', () => {
    const p = '530070000600195000098000060800060003400803001700020006060000280000419005000080079'.split('').map(Number);
    const s = solve(p)!;
    expect(s).not.toBeNull();
    expect(isComplete(s)).toBe(true);
    expect(s.slice(0, 9)).toEqual([5, 3, 4, 6, 7, 8, 9, 1, 2]);
    expect(countSolutions(p)).toBe(1);
  });

  it('counts multiple solutions up to the limit', () => {
    expect(countSolutions(new Array(81).fill(0), 2)).toBe(2);
    expect(solve(new Array(81).fill(0))).not.toBeNull();
  });

  it('returns no solution for contradictory puzzles', () => {
    const p = new Array(81).fill(0);
    p[0] = 5;
    p[1] = 5;
    expect(solve(p)).toBeNull();
  });

  it.each(DIFFICULTIES)('generates unique $id puzzles quickly', ({ id, clues }) => {
    for (let seed = 1; seed <= 3; seed++) {
      const t = Date.now();
      const g = generatePuzzle(id, mulberry32(seed * 7));
      expect(Date.now() - t).toBeLessThan(1000);
      expect(countSolutions(g.puzzle, 2)).toBe(1);
      expect(g.puzzle.filter(Boolean).length).toBe(g.clues);
      expect(g.clues).toBeLessThanOrEqual(clues + 4);
      expect(solve(g.puzzle)).toEqual(g.solution);
      g.puzzle.forEach((v, i) => v && expect(v).toBe(g.solution[i]));
    }
  });

  it('detects conflicts', () => {
    const g = new Array(81).fill(0);
    g[0] = 5;
    g[8] = 5; // same row
    g[40] = 5; // unrelated
    g[72] = 5; // same column as 0
    const bad = conflicts(g);
    expect(bad[0] && bad[8] && bad[72]).toBe(true);
    expect(bad[40]).toBe(false);
    expect(conflicts(new Array(81).fill(0)).some(Boolean)).toBe(false);
  });

  it('has 20 peers per cell', () => {
    expect(PEERS.every((p) => p.length === 20)).toBe(true);
  });
});
