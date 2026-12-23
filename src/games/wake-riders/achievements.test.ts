// Every hub-evaluated rule of Wake Riders's achievements can fire from what the game really emits: its bot rides against three rivals.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { wakeRiders } from './engine.js';

describe('wake-riders achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [1, 12].map((seed) => playTape({ game: wakeRiders, seed, foe: 'easy', options: { setup: false, riders: 4 } }));
    expect(silentRules('wake-riders', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
