/** Pure Merge Up rules. No React here, so it is easy to test. 0 is an empty cell. */
export const SIZE = 4;
export const WIN_TILE = 2048;

export type Board = number[][]; // SIZE x SIZE, row-major
export type Dir = 'left' | 'right' | 'up' | 'down';
export type Cell = [row: number, col: number];

export const emptyBoard = (): Board => Array.from({ length: SIZE }, () => Array<number>(SIZE).fill(0));

/**
 * Slide one line toward index 0 and merge equal neighbours, each tile merging at most once per move.
 * `merged` lists the output indexes that hold a freshly merged tile.
 */
export function slideLine(input: number[]): { line: number[]; gained: number; merged: number[] } {
  const tiles = input.filter((v) => v !== 0);
  const line: number[] = [];
  const merged: number[] = [];
  let gained = 0;
  for (let i = 0; i < tiles.length; i++) {
    if (i + 1 < tiles.length && tiles[i] === tiles[i + 1]) {
      const v = tiles[i]! * 2;
      line.push(v);
      merged.push(line.length - 1);
      gained += v;
      i++;
    } else {
      line.push(tiles[i]!);
    }
  }
  while (line.length < input.length) line.push(0);
  return { line, gained, merged };
}

/** The cells of line `k`, ordered from the edge the tiles slide toward. */
function lineCells(k: number, dir: Dir): Cell[] {
  const idx = Array.from({ length: SIZE }, (_, i) => i);
  switch (dir) {
    case 'left':
      return idx.map((i) => [k, i]);
    case 'right':
      return idx.map((i) => [k, SIZE - 1 - i]);
    case 'up':
      return idx.map((i) => [i, k]);
    case 'down':
      return idx.map((i) => [SIZE - 1 - i, k]);
  }
}

export interface MoveResult {
  board: Board;
  gained: number;
  changed: boolean;
  merged: Cell[];
}

/** Slide the whole board. `changed` is false when nothing moved or merged. */
export function move(board: Board, dir: Dir): MoveResult {
  const next = emptyBoard();
  const merged: Cell[] = [];
  let gained = 0;
  for (let k = 0; k < SIZE; k++) {
    const cells = lineCells(k, dir);
    const res = slideLine(cells.map(([r, c]) => board[r]![c]!));
    gained += res.gained;
    res.line.forEach((v, i) => {
      const [r, c] = cells[i]!;
      next[r]![c] = v;
    });
    for (const i of res.merged) merged.push(cells[i]!);
  }
  const changed = next.some((row, r) => row.some((v, c) => v !== board[r]![c]));
  return { board: next, gained, changed, merged };
}

/** Add a 2 (90%) or 4 (10%) on a random empty cell. Null when the board is full. */
export function spawn(board: Board, rand: () => number = Math.random): { board: Board; cell: Cell; value: number } | null {
  const empty: Cell[] = [];
  board.forEach((row, r) => row.forEach((v, c) => v === 0 && empty.push([r, c])));
  if (empty.length === 0) return null;
  const [r, c] = empty[Math.floor(rand() * empty.length)]!;
  const value = rand() < 0.9 ? 2 : 4;
  const next = board.map((row) => [...row]);
  next[r]![c] = value;
  return { board: next, cell: [r, c], value };
}

/** True if any slide would change the board (an empty cell, or two equal neighbours). */
export function hasMoves(board: Board): boolean {
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const v = board[r]![c]!;
      if (v === 0) return true;
      if (c + 1 < SIZE && board[r]![c + 1] === v) return true;
      if (r + 1 < SIZE && board[r + 1]![c] === v) return true;
    }
  }
  return false;
}

export const isWon = (board: Board) => board.some((row) => row.some((v) => v >= WIN_TILE));
export const maxTile = (board: Board) => Math.max(...board.flat());
