// The seeded generator: a step (solver-node) budget instead of the legacy 500 ms wall clock, so the
// same seed is the same puzzle on every machine; every puzzle has exactly one solution.
import { describe, expect, it } from 'vitest';
import { MAX_PASSES, NODE_BUDGET, countSolutionsBudgeted, generateSeeded, puzzleFor, puzzleSeed, shuffledSolution } from './generator.js';
import { DIFFICULTIES, PEERS, countSolutions, type Difficulty } from './logic.js';
import { createRng } from '../../engine/contracts/index.js';

const valid = (g: readonly number[]): boolean => g.every((v, i) => v >= 1 && v <= 9 && PEERS[i]!.every((p) => g[p] !== v));

describe('sudoku seeded generator', () => {
  it('shuffles the base pattern into a valid full grid', () => {
    for (let seed = 1; seed <= 50; seed++) expect(valid(shuffledSolution(createRng(seed)))).toBe(true);
    expect(shuffledSolution(createRng(1))).not.toEqual(shuffledSolution(createRng(2)));
  });

  it('gives the same puzzle for the same seed and difficulty, and others for others', () => {
    for (const d of DIFFICULTIES) {
      const a = generateSeeded(d.id, 1234);
      const b = generateSeeded(d.id, 1234);
      expect(b).toEqual(a);
      expect(generateSeeded(d.id, 1235).puzzle).not.toEqual(a.puzzle);
    }
    expect(puzzleFor(7, 0, 'easy')).toEqual(puzzleFor(7, 0, 'easy'));
    expect(puzzleFor(7, 1, 'easy').puzzle).not.toEqual(puzzleFor(7, 0, 'easy').puzzle);
    expect(puzzleSeed(7, 0, 'easy')).not.toBe(puzzleSeed(7, 0, 'medium'));
  });

  it('pins a puzzle (a change to the seeding, the shuffles or the removal order shows here)', () => {
    const p = puzzleFor(0x5eed, 0, 'easy');
    expect(p.clues).toBe(40);
    expect(p.puzzle.filter((v) => v > 0)).toHaveLength(40);
    // Pinned: the givens and the solution of the first Easy board of seed 0x5eed.
    expect(p.puzzle.join('')).toBe('062310089100049020400076005024760500000150002580002003209630800840027000306504007');
    expect(p.solution.join('')).toBe('762315489153849726498276135924763518637158942581492673279631854845927361316584297');
  });

  it('makes puzzles with exactly one solution, matching their solution, near the target clue count', () => {
    for (const d of DIFFICULTIES) {
      for (let seed = 1; seed <= (d.id === 'expert' ? 4 : 8); seed++) {
        const p = puzzleFor(seed, 0, d.id);
        expect(valid(p.solution), `${d.id} ${seed}`).toBe(true);
        expect(countSolutions(p.puzzle.slice(), 2), `${d.id} ${seed}`).toBe(1);
        for (let i = 0; i < 81; i++) if (p.puzzle[i]! > 0) expect(p.puzzle[i]).toBe(p.solution[i]);
        expect(p.clues).toBe(p.puzzle.filter((v) => v > 0).length);
        expect(p.clues).toBeGreaterThanOrEqual(d.clues);
        // Easy and Medium always reach their target; Hard and Expert stay within a few clues.
        if (d.id === 'easy' || d.id === 'medium') expect(p.clues).toBe(d.clues);
        else expect(p.clues).toBeLessThanOrEqual(d.clues + 8);
        expect(p.nodes).toBeLessThanOrEqual(NODE_BUDGET);
      }
    }
  });

  it('stops on its node budget, not a clock: a tiny budget gives a unique puzzle with more clues', () => {
    const full = generateSeeded('expert', 99);
    const tiny = generateSeeded('expert', 99, 500);
    expect(tiny.nodes).toBeLessThanOrEqual(500);
    expect(tiny.clues).toBeGreaterThanOrEqual(full.clues);
    expect(countSolutions(tiny.puzzle.slice(), 2)).toBe(1);
    expect(tiny.solution).toEqual(full.solution);
    // No budget at all: the full solution as the "puzzle".
    const none = generateSeeded('easy', 5, 0);
    expect(none.clues).toBe(81);
    expect(none.nodes).toBe(0);
    expect(MAX_PASSES).toBeGreaterThan(0);
  });

  it('counts solutions under a budget, and says when it ran out', () => {
    const empty = new Array<number>(81).fill(0);
    expect(countSolutionsBudgeted(empty, 2, { left: 1_000_000 })).toBe(2);
    expect(countSolutionsBudgeted(empty, 2, { left: 3 })).toBe(-1);
    const bad = empty.slice();
    bad[0] = 5;
    bad[1] = 5;
    expect(countSolutionsBudgeted(bad, 2, { left: 100 })).toBe(0);
    const p = puzzleFor(3, 0, 'medium');
    expect(countSolutionsBudgeted(p.puzzle, 2, { left: 1_000_000 })).toBe(1);
  });

  it('has no clock or Math.random in its source', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    for (const f of ['generator.ts', 'module-state.ts', 'bot.ts', 'demo.ts', 'surface-layout.ts', 'module-save.ts']) {
      const src = readFileSync(fileURLToPath(new URL(`./${f}`, import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(src, f).not.toMatch(/Date\.now|Math\.random|performance\.now|new Date\(/);
    }
  });

  it('generates a medium puzzle quickly enough for a preview (well under the legacy 500 ms)', () => {
    const ids: Difficulty[] = ['easy', 'medium'];
    for (const id of ids) {
      const p = generateSeeded(id, 42);
      // Node count is the budget that matters; Easy and Medium spend a small share of it.
      expect(p.nodes).toBeLessThan(NODE_BUDGET / 4);
    }
  });
});
