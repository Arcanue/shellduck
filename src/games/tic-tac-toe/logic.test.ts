import { describe, expect, it } from 'vitest';
import { aiMove, emptyBoard, rankMoves, winner, type Board } from './logic.js';

describe('tic-tac-toe', () => {
  it('detects a winner', () => {
    const b: Board = ['X', 'X', 'X', null, 'O', 'O', null, null, null];
    expect(winner(b)?.mark).toBe('X');
  });
  it('hard AI takes the win', () => {
    const b: Board = ['O', 'O', null, 'X', 'X', null, 'X', null, null];
    expect(aiMove(b, 'O', 'hard')).toBe(2);
  });
  it('hard AI blocks', () => {
    const b: Board = ['X', 'X', null, null, 'O', null, null, null, null];
    expect(aiMove(b, 'O', 'hard')).toBe(2);
  });
  it('perfect play from empty is a draw', () => {
    expect(rankMoves(emptyBoard(), 'X')[0]!.score).toBe(0);
  });
});
