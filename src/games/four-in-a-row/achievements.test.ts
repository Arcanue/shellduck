// Every hub-evaluated rule of Four in a Row's achievements can fire from what the game really emits: its bot wins quickly, beats the Hard one and fills a board.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { fourInARow } from './engine.js';

describe('four-in-a-row achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [
      playTape({ game: fourInARow, seed: 5, foe: 'easy', level: 'normal' }),
      playTape({ game: fourInARow, seed: 3, foe: 'hard', level: 'normal' }),
      playTape({ game: fourInARow, seed: 4, foe: 'easy', level: 'normal' }),
    ];
    expect(silentRules('four-in-a-row', ACHIEVEMENTS, tapes)).toEqual([]);
  }, 30_000);
});
