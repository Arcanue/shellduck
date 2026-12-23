import { describe, expect, it } from 'vitest';
import { COLS, aiMove, boardToText, drop, dropRow, emptyBoard, findWin, isFull, legalCols, type Board } from './logic.js';

const at = (r: number, c: number) => r * COLS + c;
function put(cells: [number, number, 1 | 2][]): Board {
  const b = emptyBoard();
  for (const [r, c, p] of cells) b[at(r, c)] = p;
  return b;
}

describe('four in a row rules', () => {
  it('drops to the lowest row and fills columns', () => {
    let b = emptyBoard();
    expect(dropRow(b, 2)).toBe(5);
    for (let i = 0; i < 6; i++) b = drop(b, 2, 1);
    expect(dropRow(b, 2)).toBe(-1);
    expect(legalCols(b)).not.toContain(2);
    expect(isFull(b)).toBe(false);
  });
  it('detects horizontal, vertical and both diagonals', () => {
    expect(findWin(put([[5, 0, 1], [5, 1, 1], [5, 2, 1], [5, 3, 1]]))?.line).toEqual([35, 36, 37, 38]);
    expect(findWin(put([[2, 4, 2], [3, 4, 2], [4, 4, 2], [5, 4, 2]]))?.player).toBe(2);
    expect(findWin(put([[2, 0, 1], [3, 1, 1], [4, 2, 1], [5, 3, 1]]))?.player).toBe(1);
    expect(findWin(put([[2, 6, 2], [3, 5, 2], [4, 4, 2], [5, 3, 2]]))?.player).toBe(2);
  });
  it('no false positives', () => {
    expect(findWin(put([[5, 0, 1], [5, 1, 1], [5, 2, 1], [5, 3, 2]]))).toBeNull();
    expect(findWin(emptyBoard())).toBeNull();
  });
  it('renders text', () => {
    expect(boardToText(emptyBoard()).split('\n')).toHaveLength(7);
  });
});

describe('four in a row engine', () => {
  const noRand = () => 0.99;
  it('takes a win', () => {
    const b = put([[5, 0, 2], [5, 1, 2], [5, 2, 2], [5, 5, 1], [4, 5, 1], [3, 5, 1]]);
    for (const lvl of ['easy', 'normal', 'hard'] as const) expect(aiMove(b, 2, lvl, noRand)).toBe(3);
  });
  it('blocks a loss', () => {
    const b = put([[5, 0, 1], [5, 1, 1], [5, 2, 1], [5, 6, 2], [4, 6, 2]]);
    for (const lvl of ['normal', 'hard'] as const) expect(aiMove(b, 2, lvl, noRand)).toBe(3);
  });
  it('hard stays quick', () => {
    const t = Date.now();
    const col = aiMove(emptyBoard(), 2, 'hard');
    expect(Date.now() - t).toBeLessThan(1500);
    expect(col).toBeGreaterThanOrEqual(0);
  });
});
