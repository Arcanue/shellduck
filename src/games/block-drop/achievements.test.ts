// Every hub-evaluated rule of Block Drop's achievements can fire from what the game really emits: its bot plays two runs.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { blockDrop } from './engine.js';

describe('block-drop achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [playTape({ game: blockDrop, seed: 1, level: 'normal' }), playTape({ game: blockDrop, seed: 15, level: 'normal' })];
    expect(silentRules('block-drop', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
