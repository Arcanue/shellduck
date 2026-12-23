// Every hub-evaluated rule of Beak Brawl's achievements can fire from what the game really emits: its bot fights the computer.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { beakBrawl } from './engine.js';

describe('beak-brawl achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [18, 15, 24].map((seed) => playTape({ game: beakBrawl, seed, foe: seed === 24 ? 'hard' : 'easy', options: { start: 'fight' } }));
    tapes.push(playTape({ game: beakBrawl, seed: 2, foe: 'easy', options: { start: 'fight' } }));
    expect(silentRules('beak-brawl', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
