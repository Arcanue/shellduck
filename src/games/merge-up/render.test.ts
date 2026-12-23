// The classic Merge Up board renderer: only what the audit pinned down (CL-09).
import { describe, expect, it } from 'vitest';

import { BORROWED_NAME_PATTERN } from '../../hub/contracts/catalog.js';
import { emptyBoard } from './logic.js';
import { drawBoard, geometry } from './render.js';

/** The intro screen (before the first move) as text, one string per row. */
function introText(cols: number, rows: number): string[] {
  const board = emptyBoard();
  board[0]![0] = 2;
  board[1]![2] = 2;
  const cells = drawBoard({ board, geo: geometry(cols, rows), anim: { at: -10_000, tracks: [], merged: [], spawns: [], big: -1 }, now: 0, intro: true });
  return cells.map((row) => row.map((c) => c.ch).join(''));
}

describe('Merge Up intro', () => {
  // Regression (CL-09): the hint named the goal 'reach 2048', which is another game's name.
  it('names the goal by the gold tile, not by another game', () => {
    for (const [cols, rows] of [
      [80, 24],
      [120, 36],
    ] as const) {
      const text = introText(cols, rows).join('\n');
      expect(text, `${cols}×${rows}`).toContain('equal tiles merge · reach the gold tile');
      expect(BORROWED_NAME_PATTERN.exec(text)?.[0], `${cols}×${rows}`).toBeUndefined();
    }
  });
});
