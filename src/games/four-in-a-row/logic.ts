/** Four in a Row: pure rules and a negamax alpha-beta engine. */
export const COLS = 7;
export const ROWS = 6;

/** 0 empty, 1 human, 2 Claude. Index = row * COLS + col, row 0 is the TOP row. */
export type Piece = 0 | 1 | 2;
export type Board = Piece[];
export type Level = 'easy' | 'normal' | 'hard';

export const emptyBoard = (): Board => Array<Piece>(COLS * ROWS).fill(0);
export const other = (p: 1 | 2): 1 | 2 => (p === 1 ? 2 : 1);

/** Lowest free row in a column, or -1 if full. */
export function dropRow(b: Board, col: number): number {
  for (let r = ROWS - 1; r >= 0; r--) if (b[r * COLS + col] === 0) return r;
  return -1;
}

export function legalCols(b: Board): number[] {
  const out: number[] = [];
  for (let c = 0; c < COLS; c++) if (b[c] === 0) out.push(c);
  return out;
}

export function drop(b: Board, col: number, p: 1 | 2): Board {
  const r = dropRow(b, col);
  if (r < 0) throw new Error('column full');
  const nb = b.slice();
  nb[r * COLS + col] = p;
  return nb;
}

export const isFull = (b: Board) => legalCols(b).length === 0;

const DIRS: [number, number][] = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
];

/** The four cells (indices) of a winning line through (r,c), if the piece there completes one. */
function lineThrough(b: Board, r: number, c: number): number[] | null {
  const p = b[r * COLS + c];
  if (!p) return null;
  for (const [dr, dc] of DIRS) {
    const cells = [r * COLS + c];
    for (const s of [1, -1]) {
      let rr = r + dr * s;
      let cc = c + dc * s;
      while (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS && b[rr * COLS + cc] === p) {
        cells.push(rr * COLS + cc);
        rr += dr * s;
        cc += dc * s;
      }
    }
    if (cells.length >= 4) return cells.sort((x, y) => x - y).slice(0, cells.length);
  }
  return null;
}

/** Find any winning line on the board. `line` has 4+ cells. */
export function findWin(b: Board): { player: 1 | 2; line: number[] } | null {
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++) {
      const line = lineThrough(b, r, c);
      if (line) return { player: b[r * COLS + c] as 1 | 2, line };
    }
  return null;
}

/** Text drawing for real Claude: column numbers on top, X = human, O = Claude. */
export function boardToText(b: Board): string {
  const rows: string[] = ['1 2 3 4 5 6 7'];
  for (let r = 0; r < ROWS; r++) {
    const row: string[] = [];
    for (let c = 0; c < COLS; c++) row.push(['.', 'X', 'O'][b[r * COLS + c]!]!);
    rows.push(row.join(' '));
  }
  return rows.join('\n');
}

// ---- engine -------------------------------------------------------------

const ORDER = [3, 2, 4, 1, 5, 0, 6];
const WIN = 100000;

const WINDOWS: number[][] = (() => {
  const w: number[][] = [];
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++)
      for (const [dr, dc] of DIRS) {
        const er = r + dr * 3;
        const ec = c + dc * 3;
        if (er < 0 || er >= ROWS || ec < 0 || ec >= COLS) continue;
        w.push([0, 1, 2, 3].map((k) => (r + dr * k) * COLS + c + dc * k));
      }
  return w;
})();

/** Static evaluation from `me`'s point of view: window scoring plus a center bonus. */
export function evaluate(b: Board, me: 1 | 2): number {
  const opp = other(me);
  let s = 0;
  for (let r = 0; r < ROWS; r++) {
    const v = b[r * COLS + 3];
    if (v === me) s += 4;
    else if (v === opp) s -= 4;
  }
  for (const w of WINDOWS) {
    let m = 0;
    let o = 0;
    for (const i of w) {
      const v = b[i];
      if (v === me) m++;
      else if (v === opp) o++;
    }
    if (m && o) continue;
    if (m === 3) s += 6;
    else if (m === 2) s += 2;
    else if (o === 3) s -= 7;
    else if (o === 2) s -= 2;
  }
  return s;
}

class Timeout extends Error {}

interface Ctx {
  deadline: number;
  nodes: number;
}

function negamax(b: Board, me: 1 | 2, depth: number, alpha: number, beta: number, ctx: Ctx, ply: number): number {
  if ((++ctx.nodes & 1023) === 0 && Date.now() > ctx.deadline) throw new Timeout();
  if (depth === 0) return evaluate(b, me);
  let any = false;
  let best = -Infinity;
  for (const c of ORDER) {
    const r = dropRow(b, c);
    if (r < 0) continue;
    any = true;
    b[r * COLS + c] = me;
    let score: number;
    if (lineThrough(b, r, c)) score = WIN - ply;
    else score = -negamax(b, other(me), depth - 1, -beta, -alpha, ctx, ply + 1);
    b[r * COLS + c] = 0;
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return any ? best : 0;
}

/** Score every legal column for `me` at a fixed depth (higher is better). */
export function scoreMoves(b: Board, me: 1 | 2, depth: number, ctx?: Ctx, first?: number): { col: number; score: number }[] {
  const work = b.slice();
  const c0: Ctx = ctx ?? { deadline: Infinity, nodes: 0 };
  const cols = ORDER.filter((c) => work[c] === 0);
  if (first !== undefined && cols.includes(first)) cols.splice(cols.indexOf(first), 1), cols.unshift(first);
  const out: { col: number; score: number }[] = [];
  let alpha = -Infinity;
  for (const c of cols) {
    const r = dropRow(work, c);
    work[r * COLS + c] = me;
    let score: number;
    if (lineThrough(work, r, c)) score = WIN;
    else score = depth <= 1 ? evaluate(work, me) : -negamax(work, other(me), depth - 1, -Infinity, -alpha + 1, c0, 1);
    work[r * COLS + c] = 0;
    out.push({ col: c, score });
    if (score > alpha) alpha = score;
  }
  return out;
}

/**
 * Pick a column for `me`. easy ~ depth 2 with random slips, normal = depth 5,
 * hard = iterative deepening to depth 12 within `timeMs`.
 */
export function aiMove(b: Board, me: 1 | 2, level: Level, rng: () => number = Math.random, timeMs = 700): number {
  const legal = legalCols(b);
  if (legal.length === 0) return -1;
  const opp = other(me);
  // Always take an immediate win; harder levels also always block.
  const winsAt = (p: 1 | 2) => legal.find((c) => !!lineThrough(drop(b, c, p), dropRow(b, c), c));
  const win = winsAt(me);
  if (win !== undefined && (level !== 'easy' || rng() < 0.85)) return win;
  const block = winsAt(opp);
  if (block !== undefined && (level !== 'easy' || rng() < 0.55)) return block;
  if (level === 'easy' && rng() < 0.3) return legal[Math.floor(rng() * legal.length)]!;

  const pick = (res: { col: number; score: number }[]) => {
    const top = Math.max(...res.map((r) => r.score));
    const bests = res.filter((r) => r.score === top);
    return bests.sort((x, y) => ORDER.indexOf(x.col) - ORDER.indexOf(y.col))[0]!.col;
  };

  if (level === 'easy') return pick(scoreMoves(b, me, 2));
  if (level === 'normal') return pick(scoreMoves(b, me, 5));

  const ctx: Ctx = { deadline: Date.now() + timeMs, nodes: 0 };
  let best = pick(scoreMoves(b, me, 2));
  for (let d = 4; d <= 12; d++) {
    try {
      const res = scoreMoves(b, me, d, ctx, best);
      best = pick(res);
      if (Math.max(...res.map((r) => r.score)) >= WIN - 20 || res.every((r) => r.score <= -WIN + 20)) break;
    } catch (e) {
      if (e instanceof Timeout) break;
      throw e;
    }
  }
  return best;
}
