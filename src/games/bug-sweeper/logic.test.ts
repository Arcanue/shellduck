import { describe, expect, it } from 'vitest';
import {
  COVERED,
  FLAGGED,
  REVEALED,
  activate,
  chord,
  flagCount,
  neighbors,
  newBoard,
  reveal,
  toggleFlag,
  type Board,
} from './logic.js';
import { mulberry32 } from '../sudoku/logic.js';

/** Build a 5x5 board with bugs at the given indices, already in play. */
function fixture(bugs: number[], w = 5, h = 5): Board {
  const b = newBoard(w, h, bugs.length);
  for (const i of bugs) b.bug[i] = true;
  for (let i = 0; i < w * h; i++) b.adj[i] = neighbors(b, i).filter((n) => b.bug[n]).length;
  b.status = 'playing';
  return b;
}

describe('bug sweeper logic', () => {
  it('first reveal is safe and opens an area, for many seeds', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const b0 = newBoard(9, 9, 10);
      const start = (seed * 7) % 81;
      const b = reveal(b0, start, mulberry32(seed));
      expect(b.status).not.toBe('lost');
      expect(b.bug[start]).toBe(false);
      for (const n of neighbors(b, start)) expect(b.bug[n]).toBe(false);
      expect(b.bug.filter(Boolean).length).toBe(10);
      expect(b.adj[start]).toBe(0);
      expect(b.opened).toBeGreaterThan(1);
    }
  });

  it('flood fills zeros and stops at numbers', () => {
    const b = reveal(fixture([24]), 0); // single bug in the far corner
    expect(b.status).toBe('won'); // everything but the bug opens
    const c = reveal(fixture([1, 5, 6]), 24); // tile 0 is walled in by bugs
    expect(c.state[24]).toBe(REVEALED);
    expect(c.state[7]).toBe(REVEALED); // number next to a bug
    expect(c.adj[7]).toBe(2);
    expect(c.state[0]).toBe(COVERED);
    expect(c.status).toBe('playing');
  });

  it('revealing a bug loses', () => {
    const b = reveal(fixture([12]), 12);
    expect(b.status).toBe('lost');
    expect(b.hit).toBe(12);
  });

  it('toggles flags and counts them', () => {
    let b = fixture([12]);
    b = toggleFlag(b, 3);
    expect(flagCount(b)).toBe(1);
    expect(reveal(b, 3).state[3]).toBe(FLAGGED);
    b = toggleFlag(b, 3);
    expect(flagCount(b)).toBe(0);
  });

  it('chords when flags match the number', () => {
    let b = fixture([0, 24]);
    b = reveal(b, 1); // adj 1 (bug at 0)
    expect(b.adj[1]).toBe(1);
    // wrong count: no effect
    expect(chord(b, 1)).toBe(b);
    b = toggleFlag(b, 0);
    const c = chord(b, 1);
    expect(c.state[5]).toBe(REVEALED);
    expect(c.state[6]).toBe(REVEALED);
    expect(c.state[2]).toBe(REVEALED);
    expect(c.status).not.toBe('lost');
    expect(activate(b, 1).opened).toBeGreaterThan(b.opened);
  });

  it('chording with a misplaced flag hits a bug', () => {
    let b = fixture([0, 5, 24]);
    b = reveal(b, 6); // adj 2
    expect(b.adj[6]).toBe(2);
    b = toggleFlag(b, 0);
    b = toggleFlag(b, 7); // wrong flag
    const c = chord(b, 6);
    expect(c.status).toBe('lost');
    expect(c.hit).toBe(5);
  });

  it('detects a win and auto-flags remaining bugs', () => {
    let b = fixture([0]);
    for (let i = 1; i < 25; i++) b = reveal(b, i);
    expect(b.status).toBe('won');
    expect(b.state[0]).toBe(FLAGGED);
  });
});
