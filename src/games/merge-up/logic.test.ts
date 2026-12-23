import { describe, expect, it } from 'vitest';
import { emptyBoard, hasMoves, isWon, move, slideLine, spawn, type Board } from './logic.js';

describe('merge up slide rules', () => {
  it('merges four equal tiles into two pairs', () => {
    expect(slideLine([2, 2, 2, 2]).line).toEqual([4, 4, 0, 0]);
    expect(slideLine([2, 2, 2, 2]).gained).toBe(8);
  });

  it('does not double merge', () => {
    const r = slideLine([2, 2, 4, 0]);
    expect(r.line).toEqual([4, 4, 0, 0]);
    expect(r.gained).toBe(4);
  });

  it('merges a 4 into a fresh pair without chaining', () => {
    expect(slideLine([4, 4, 4, 0]).line).toEqual([8, 4, 0, 0]);
  });

  it('slides without merging', () => {
    expect(slideLine([0, 2, 0, 4]).line).toEqual([2, 4, 0, 0]);
    expect(slideLine([0, 0, 0, 0]).line).toEqual([0, 0, 0, 0]);
  });

  it('move right merges toward the right edge', () => {
    const b: Board = [
      [2, 2, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    const r = move(b, 'right');
    expect(r.board[0]).toEqual([0, 0, 0, 4]);
    expect(r.changed).toBe(true);
    expect(r.gained).toBe(4);
  });

  it('move reports no change when nothing can slide', () => {
    const b: Board = [
      [2, 4, 8, 16],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    expect(move(b, 'left').changed).toBe(false);
  });

  it('move up works on columns', () => {
    const b: Board = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [2, 0, 0, 0],
      [2, 0, 0, 0],
    ];
    expect(move(b, 'up').board.map((row) => row[0])).toEqual([4, 0, 0, 0]);
  });
});

describe('merge up board state', () => {
  it('spawns a 2 or 4 on an empty cell', () => {
    const s = spawn(emptyBoard(), () => 0.5)!;
    expect(s.value).toBe(2);
    expect(s.board.flat().filter((v) => v !== 0)).toEqual([2]);
    expect(spawn(emptyBoard(), () => 0.95)!.value).toBe(4);
  });

  it('spawn returns null on a full board', () => {
    const full = Array.from({ length: 4 }, (_, r) => Array.from({ length: 4 }, (_, c) => (r + c) % 2 ? 2 : 4));
    expect(spawn(full)).toBeNull();
  });

  it('detects game over on a full board with no pairs', () => {
    const b: Board = [
      [2, 4, 2, 4],
      [4, 2, 4, 2],
      [2, 4, 2, 4],
      [4, 2, 4, 2],
    ];
    expect(hasMoves(b)).toBe(false);
  });

  it('a full board with one equal pair still has moves', () => {
    const b: Board = [
      [2, 4, 2, 4],
      [4, 2, 4, 2],
      [2, 4, 2, 4],
      [4, 2, 4, 4],
    ];
    expect(hasMoves(b)).toBe(true);
  });

  it('detects the win tile', () => {
    const b = emptyBoard();
    expect(isWon(b)).toBe(false);
    b[2]![3] = 2048;
    expect(isWon(b)).toBe(true);
  });
});
