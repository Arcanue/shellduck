// Every hub-evaluated rule of Sudoku's achievements can fire from what the game really emits: its bot solves a page of each difficulty.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { sudoku } from './engine.js';

describe('sudoku achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [0, 1, 2].map((difficulty) => playTape({ game: sudoku, options: { difficulty } }));
    expect(silentRules('sudoku', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
