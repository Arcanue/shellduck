// Every hub-evaluated rule of Tic-Tac-Toe's achievements can fire from what the game really emits: its bot against the Easy and the Hard one.
import { describe, expect, it } from 'vitest';
import { playTape, silentRules } from '../../hub/achievements/testing/prove.js';
import { ACHIEVEMENTS } from './achievements.js';
import { ticTacToe } from './engine.js';

describe('tic-tac-toe achievements', () => {
  it('every rule fires from the events of real play', () => {
    const tapes = [playTape({ game: ticTacToe, seed: 1, foe: 'easy' }), playTape({ game: ticTacToe, seed: 1, foe: 'hard' })];
    expect(tapes[1]!.events).toContainEqual(expect.objectContaining({ type: 'result', outcome: 'draw' }));
    expect(silentRules('tic-tac-toe', ACHIEVEMENTS, tapes)).toEqual([]);
  });
});
