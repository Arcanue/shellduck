// Every hub-evaluated rule of Rock Paper Scissors's achievements can fire from what the game really emits: its bot wins narrowly, without a loss, and against the Hard one.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { rps } from './engine.js';

describe('rps achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [playTape({ game: rps, seed: 1, foe: 'easy' }), playTape({ game: rps, seed: 3, foe: 'easy' }), playTape({ game: rps, seed: 1, foe: 'hard' })];
    expect(silentRules('rps', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
