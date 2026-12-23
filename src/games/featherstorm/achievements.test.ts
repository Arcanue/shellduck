// Every hub-evaluated rule of Featherstorm's achievements can fire from what the game really emits: its bot clears the level.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { featherstorm } from './engine.js';

describe('featherstorm achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [playTape({ game: featherstorm })];
    expect(silentRules('featherstorm', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
