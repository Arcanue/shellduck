// Every hub-evaluated rule of Splash Arena's achievements can fire from what the game really emits: the bot's own buttons in the hands of the person in seat 0, against three rivals.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { splashArena } from './engine.js';
import { botByte } from './bot.js';

describe('splash-arena achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [2, 6].map((seed) => playTape({ game: splashArena, seed, foe: 'easy', options: { quickStart: true, rivals: 3, level: 'easy' }, input: (state) => botByte(state, 0) }));
    expect(silentRules('splash-arena', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
