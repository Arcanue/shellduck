import { describe, expect, it } from 'vitest';
import { summarize } from './scores.js';

describe('summarize', () => {
  it('is all zeros for a fresh install', () => {
    expect(summarize({})).toEqual({ plays: 0, wins: 0, losses: 0, draws: 0, bests: 0, gamesTried: 0 });
  });

  it('adds up solo bests and results vs Claude', () => {
    const sum = summarize({
      snake: { plays: 4, wins: 0, losses: 0, draws: 0, best: 120 },
      sudoku: { plays: 1, wins: 0, losses: 0, draws: 0, best: 300 },
      chess: { plays: 3, wins: 1, losses: 1, draws: 1 },
      rps: { plays: 2, wins: 2, losses: 0, draws: 0 },
      hangman: { plays: 0, wins: 0, losses: 0, draws: 0 },
    });
    expect(sum).toEqual({ plays: 10, wins: 3, losses: 1, draws: 1, bests: 2, gamesTried: 4 });
  });

  it('skips sub-records when given the game ids', () => {
    const db = { 'bug-sweeper': { plays: 2, best: 90 }, 'bug-sweeper-easy': { plays: 2, best: 90 } };
    expect(summarize(db, ['bug-sweeper', 'snake'])).toMatchObject({ plays: 2, bests: 1, gamesTried: 1 });
  });

  it('tolerates partial records from older versions', () => {
    expect(summarize({ snake: { plays: 2 } }).plays).toBe(2);
  });
});
