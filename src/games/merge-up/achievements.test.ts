// Every hub-evaluated rule of Merge Up's achievements can fire from what the game really emits: its bot reaches the goal.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { mergeUp } from './engine.js';

describe('merge-up achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [playTape({ game: mergeUp, seed: 1 })];
    expect(silentRules('merge-up', ACHIEVEMENTS, tapes)).toEqual([]);
  }, 30_000);
});
