// Every hub-evaluated rule of Hangman's achievements can fire from what the game really emits: its bot solves a short word, and sets one the Easy bot cannot solve.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { hangman } from './engine.js';

describe('hangman achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [playTape({ game: hangman, seed: 4, foe: 'easy' }), playTape({ game: hangman, seed: 1, foe: 'easy', options: { role: 'set' } })];
    expect(silentRules('hangman', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
