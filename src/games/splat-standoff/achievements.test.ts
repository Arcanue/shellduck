// Every hub-evaluated rule of Splat Standoff's achievements can fire from what the game really emits: its bot plays whole matches, confirming between the sets.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { splatStandoff } from './engine.js';

describe('splat-standoff achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [1, 2, 3, 4, 5, 6, 7, 8].map((seed) =>
      playTape({ game: splatStandoff, seed, options: { howto: 'off' }, input: (state, _frame, _rng, bot) => (state.phase === 'set-over' ? { kind: 'next' as const } : bot()) }),
    );
    expect(silentRules('splat-standoff', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
