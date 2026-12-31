// Every achievement can be earned from what the game really sends: the bots play a few long runs.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { beamcatcher } from './engine.js';

describe('beamcatcher achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [7, 8, 9].map((seed) => playTape({ game: beamcatcher, seed, frames: 60 * 60 * 14 }));
    expect(silentRules('beamcatcher', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
