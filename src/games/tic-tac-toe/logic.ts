/** Pure Tic-Tac-Toe rules + AI. No React here, so it is easy to test. */
export type Mark = 'X' | 'O';
export type Board = (Mark | null)[]; // 9 cells, row-major

export const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
] as const;

export const emptyBoard = (): Board => Array(9).fill(null);

export function winner(b: Board): { mark: Mark; line: readonly number[] } | null {
  for (const line of LINES) {
    const [a, c, d] = line;
    if (b[a] && b[a] === b[c] && b[a] === b[d]) return { mark: b[a]!, line };
  }
  return null;
}

export const isFull = (b: Board) => b.every((c) => c !== null);
export const freeCells = (b: Board) => b.flatMap((c, i) => (c === null ? [i] : []));
const other = (m: Mark): Mark => (m === 'X' ? 'O' : 'X');

/** Negamax score from `turn`'s point of view: +10 win, -10 loss, 0 draw (faster wins score higher). */
function negamax(b: Board, turn: Mark, depth: number): number {
  const w = winner(b);
  if (w) return w.mark === turn ? 10 - depth : depth - 10;
  if (isFull(b)) return 0;
  let best = -Infinity;
  for (const i of freeCells(b)) {
    b[i] = turn;
    best = Math.max(best, -negamax(b, other(turn), depth + 1));
    b[i] = null;
  }
  return best;
}

/** All moves with the perfect-play score, best first. */
export function rankMoves(b: Board, turn: Mark): { cell: number; score: number }[] {
  return freeCells(b)
    .map((cell) => {
      const nb = [...b];
      nb[cell] = turn;
      return { cell, score: 0 - negamax(nb, other(turn), 1) };
    })
    .sort((x, y) => y.score - x.score);
}

/** Local Claude: easy blunders a lot, normal sometimes, hard is perfect. */
export function aiMove(b: Board, turn: Mark, level: 'easy' | 'normal' | 'hard'): number {
  const ranked = rankMoves(b, turn);
  const mistake = level === 'easy' ? 0.6 : level === 'normal' ? 0.25 : 0;
  if (Math.random() < mistake) return ranked[Math.floor(Math.random() * ranked.length)]!.cell;
  const top = ranked.filter((m) => m.score === ranked[0]!.score);
  return top[Math.floor(Math.random() * top.length)]!.cell;
}

/** Text drawing of the board for real-Claude prompts. Cells are numbered 1-9. */
export function boardToText(b: Board): string {
  const c = (i: number) => b[i] ?? String(i + 1);
  return [0, 3, 6].map((r) => ` ${c(r)} | ${c(r + 1)} | ${c(r + 2)}`).join('\n---+---+---\n');
}
