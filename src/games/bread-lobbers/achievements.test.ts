// Every hub-evaluated rule of Bread Lobbers's achievements can fire from what the game really emits: its bot plays a duel and a round of four.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { breadLobbers } from './engine.js';

describe('bread-lobbers achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [
      { seed: 1, ducks: 2 },
      { seed: 2, ducks: 4 },
      { seed: 1, ducks: 4 },
    ].map(({ seed, ducks }) =>
      playTape({ game: breadLobbers, seed, foe: 'easy', options: { ducks }, input: (_state, frame, _rng, bot) => (frame < 2 ? { kind: 'next' as const } : bot()) }),
    );
    expect(silentRules('bread-lobbers', ACHIEVEMENTS, tapes)).toEqual([]);
  }, 30_000);
});
