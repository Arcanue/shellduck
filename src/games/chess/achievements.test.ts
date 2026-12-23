// Every hub-evaluated rule of Chess's achievements can fire from what the game really emits: its bot mates the Easy one, repeats a position with the Normal one, and finds a mate in one early in a game.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { chess } from './engine.js';
import { setPosition } from './module-state.js';

describe('chess achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [
      playTape({ game: chess, foe: 'easy', level: 'normal' }),
      playTape({ game: chess, foe: 'normal', level: 'normal' }),
      playTape({ game: chess, prepare: (state) => setPosition(state, '6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1') }),
    ];
    expect(silentRules('chess', ACHIEVEMENTS, tapes)).toEqual([]);
  }, 60_000);
});
