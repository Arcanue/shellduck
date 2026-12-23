/**
 * Perfect-play solver for Tic-Tac-Toe boards in the engine's encoding (one number per cell: -1 empty,
 * 0 or 1 the seat whose mark is there). Negamax with a memo over every reachable position, so after
 * the first call (about 5 500 positions, a few milliseconds) every lookup is an array read.
 *
 * Scores are from the point of view of the side to move: a win is 10 plus the empty cells left when
 * it happens (so faster wins score higher), a loss the negative of that, a draw 0.
 */

import { LINES } from './logic.js';

/** A board: nine cells, row-major, -1 empty or the seat (0 or 1) whose mark is there. */
export type Cells = readonly number[];

/** The seat that owns a full line, with the line; undefined when nobody has three in a row. */
export function lineWinner(board: Cells): { readonly seat: number; readonly line: readonly number[] } | undefined {
  for (const line of LINES) {
    const v = board[line[0]]!;
    if (v >= 0 && v === board[line[1]] && v === board[line[2]]) return { seat: v, line };
  }
  return undefined;
}

/** Empty cells, in order. */
export function emptyCells(board: Cells): number[] {
  const out: number[] = [];
  for (let i = 0; i < 9; i++) if (board[i] === -1) out.push(i);
  return out;
}

/** Memo: key = base-3 board index × 2 + side to move; value = score + 64 (0 = not computed). */
const memo = new Int8Array(19683 * 2);

function key(board: Cells, turn: number): number {
  let k = 0;
  for (let i = 8; i >= 0; i--) k = k * 3 + (board[i]! + 1);
  return k * 2 + turn;
}

/** The value of `board` for `turn` (the side to move), assuming perfect play from here. */
export function solve(board: Cells, turn: number): number {
  const k = key(board, turn);
  const hit = memo[k]!;
  if (hit !== 0) return hit - 64;
  const empties = emptyCells(board);
  let value: number;
  if (lineWinner(board) !== undefined) value = -(10 + empties.length);
  else if (empties.length === 0) value = 0;
  else {
    value = -100;
    const b = [...board];
    for (const c of empties) {
      b[c] = turn;
      value = Math.max(value, -solve(b, 1 - turn));
      b[c] = -1;
    }
  }
  value = value || 0; // no -0: scores are compared and serialized
  memo[k] = value + 64;
  return value;
}

/** Every legal move for `turn` with its perfect-play score, best first (ties in cell order). */
export function rankMoves(board: Cells, turn: number): { readonly cell: number; readonly score: number }[] {
  if (lineWinner(board) !== undefined) return [];
  const b = [...board];
  const out = emptyCells(board).map((cell) => {
    b[cell] = turn;
    const score = -solve(b, 1 - turn) || 0;
    b[cell] = -1;
    return { cell, score };
  });
  return out.sort((x, y) => y.score - x.score || x.cell - y.cell);
}

/** The cell that wins at once for `seat`, if any. */
export function winningCell(board: Cells, seat: number): number | undefined {
  const b = [...board];
  for (const c of emptyCells(board)) {
    b[c] = seat;
    const w = lineWinner(b);
    b[c] = -1;
    if (w !== undefined) return c;
  }
  return undefined;
}
