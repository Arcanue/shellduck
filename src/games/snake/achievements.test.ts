// Every hub-evaluated rule of Snake's achievements can fire from what the game really emits: its bot plays until the garden is full of snake, then nobody steers.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { snake } from './engine.js';

describe('snake achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [playTape({ game: snake, input: (_state, frame, _rng, bot) => (frame < 12_000 ? bot() : undefined) })];
    expect(silentRules('snake', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
