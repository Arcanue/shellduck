// Every hub-evaluated rule of Token Muncher's achievements can fire from what the game really emits: its bot plays a strong run, and one from the fourth board on.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { tokenMuncher } from './engine.js';

describe('token-muncher achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [
      playTape({ game: tokenMuncher, seed: 24 }),
      playTape({ game: tokenMuncher, seed: 24, prepare: (state) => void (state.core.level = 4) }),
    ];
    expect(tapes[1]!.events).toContainEqual(expect.objectContaining({ type: 'result' }));
    expect(silentRules('token-muncher', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
