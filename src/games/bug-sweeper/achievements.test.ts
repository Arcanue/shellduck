// Every hub-evaluated rule of Bug Sweeper's achievements can fire from what the game really emits: its bot clears a small and a middle board.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { bugSweeper } from './engine.js';

describe('bug-sweeper achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [playTape({ game: bugSweeper }), playTape({ game: bugSweeper, seed: 2, options: { difficulty: 1 } })];
    expect(silentRules('bug-sweeper', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
