/**
 * Four in a Row's search for the engine module: a negamax alpha-beta that runs under a **node
 * budget**, never a wall clock, and that can be advanced a slice at a time.
 *
 * Why: the classic game (logic.ts `aiMove`) deepened until 700 ms had passed, so a slower or busier
 * machine played a different move, and the search ran in one block on the UI path. Here the same
 * position, side and level always give the same move on every machine: the search stops after a
 * fixed number of nodes, and the bot (bot.ts) spreads those nodes over its think frames, a bounded
 * slice per simulation step, so no single step pays for the whole search.
 *
 * Boards use the classic encoding (logic.ts): 42 cells, row 0 at the top, 0 empty, 1 the first seat
 * and 2 the second. The search keeps per-window disc counts and the static evaluation up to date on
 * every move and undo, so a leaf costs nothing extra and a win is spotted as the fourth disc lands.
 *
 * The recursion is an explicit stack (typed arrays by ply), which is what lets `advance` stop after
 * any node and pick up where it left off. Results do not depend on how the work was sliced.
 */

import { COLS, ROWS, type Piece } from './logic.js';

/** Cells on the board. */
export const CELLS = COLS * ROWS;
/** Score of a win at ply 0; a win `p` plies away scores `WIN - p`, so faster wins rank higher. */
export const WIN = 100_000;
/** Scores at least this large (or small) are forced wins (losses). */
export const WIN_SURE = WIN - 100;
/** Centre-first column order: the classic move ordering, also the tie-break. */
export const ORDER: readonly number[] = Object.freeze([3, 2, 4, 1, 5, 0, 6]);

const INF = 1e9;
/** Window weights: three of one colour with the fourth open, two with two open, centre discs. */
const W3 = 6;
const W2 = 2;
const CENTRE = 4;

/** Every line of four cells on the board (69 of them). */
export const WINDOWS: readonly (readonly number[])[] = (() => {
  const out: number[][] = [];
  const dirs = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ] as const;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      for (const [dr, dc] of dirs) {
        const er = r + dr * 3;
        const ec = c + dc * 3;
        if (er < 0 || er >= ROWS || ec < 0 || ec >= COLS) continue;
        out.push([0, 1, 2, 3].map((k) => (r + dr * k) * COLS + c + dc * k));
      }
    }
  }
  return Object.freeze(out.map((w) => Object.freeze(w)));
})();

/** For each cell, the windows that contain it. */
const CELL_WINDOWS: readonly Int32Array[] = Array.from({ length: CELLS }, (_, i) => Int32Array.from(WINDOWS.flatMap((w, k) => (w.includes(i) ? [k] : []))));

/** Value of one window for the first seat, from its disc counts. */
function windowValue(a: number, b: number): number {
  if (a > 0 && b > 0) return 0;
  if (a === 3) return W3;
  if (a === 2) return W2;
  if (b === 3) return -W3;
  if (b === 2) return -W2;
  return 0;
}

/** A board being searched: cells, column heights, window counts and the running evaluation. */
export class Position {
  readonly cells = new Int8Array(CELLS);
  readonly heights = new Int8Array(COLS);
  /** Discs per window: [first seat, second seat] interleaved. */
  private readonly counts = new Int8Array(WINDOWS.length * 2);
  /** Static evaluation for the first seat (piece 1). */
  score = 0;
  discs = 0;

  constructor(board: readonly number[]) {
    if (board.length !== CELLS) throw new RangeError(`board must have ${CELLS} cells`);
    // Rebuild bottom-up so heights and counts come out of the same `play` path the search uses.
    for (let c = 0; c < COLS; c++) {
      for (let r = ROWS - 1; r >= 0; r--) {
        const v = board[r * COLS + c]!;
        if (v === 0) break;
        this.play(c, v === 1 ? 0 : 1);
      }
    }
  }

  canPlay(col: number): boolean {
    return this.heights[col]! < ROWS;
  }

  /** Drops a disc of `seat` (0 or 1) into `col`; true when it completes a line. */
  play(col: number, seat: number): boolean {
    const row = ROWS - 1 - this.heights[col]!;
    const cell = row * COLS + col;
    this.cells[cell] = seat + 1;
    this.heights[col]!++;
    this.discs++;
    if (col === 3) this.score += seat === 0 ? CENTRE : -CENTRE;
    let won = false;
    const ws = CELL_WINDOWS[cell]!;
    for (let k = 0; k < ws.length; k++) {
      const w = ws[k]! * 2;
      const a = this.counts[w]!;
      const b = this.counts[w + 1]!;
      const before = windowValue(a, b);
      if (seat === 0) this.counts[w] = a + 1;
      else this.counts[w + 1] = b + 1;
      this.score += windowValue(this.counts[w]!, this.counts[w + 1]!) - before;
      if (this.counts[w + seat] === 4) won = true;
    }
    return won;
  }

  /** Takes back the top disc of `col`. */
  undo(col: number): void {
    const row = ROWS - this.heights[col]!;
    const cell = row * COLS + col;
    const seat = this.cells[cell]! - 1;
    this.cells[cell] = 0;
    this.heights[col]!--;
    this.discs--;
    if (col === 3) this.score -= seat === 0 ? CENTRE : -CENTRE;
    const ws = CELL_WINDOWS[cell]!;
    for (let k = 0; k < ws.length; k++) {
      const w = ws[k]! * 2;
      const before = windowValue(this.counts[w]!, this.counts[w + 1]!);
      this.counts[w + seat]!--;
      this.score += windowValue(this.counts[w]!, this.counts[w + 1]!) - before;
    }
  }

  /** The evaluation for `seat`. */
  evalFor(seat: number): number {
    return seat === 0 ? this.score : -this.score;
  }
}

/** How a search is set up. */
export interface SearchSpec {
  /** Deepest iteration (plies). */
  readonly maxDepth: number;
  /** Nodes after which the search stops and keeps its last finished iteration. */
  readonly budget: number;
  /**
   * Search every root move with a full window, so every score is exact (for candidates and the
   * weaker levels' slips). Otherwise moves that cannot beat the best only get an upper bound.
   */
  readonly exact: boolean;
}

/** One root move and its score at the last finished depth. */
export interface MoveScore {
  readonly col: number;
  readonly score: number;
}

/** What a search found. */
export interface SearchResult {
  /** Best column (ties go to the centre-most, ORDER). */
  readonly col: number;
  /** Root moves in ORDER with their scores (exact for the best; see SearchSpec.exact). */
  readonly moves: readonly MoveScore[];
  /** Deepest finished iteration. */
  readonly depth: number;
  readonly nodes: number;
}

/**
 * An iterative-deepening negamax for `seat` (0 or 1) on `board`, resumable after any node.
 * `advance(limit)` runs until `nodes` reaches `limit` or the search is done.
 */
export class Search {
  private readonly pos: Position;
  private readonly seat: number;
  private readonly spec: SearchSpec;
  nodes = 0;
  done = false;
  private result: SearchResult | undefined;

  // Frames by ply (1 = the root's children).
  private readonly fAlpha = new Float64Array(CELLS + 2);
  private readonly fBeta = new Float64Array(CELLS + 2);
  private readonly fBest = new Float64Array(CELLS + 2);
  private readonly fDepth = new Int8Array(CELLS + 2);
  private readonly fIdx = new Int8Array(CELLS + 2);
  private readonly fAny = new Uint8Array(CELLS + 2);
  /** Column played from ply p to reach ply p + 1 (fCol[0] is the root move). */
  private readonly fCol = new Int8Array(CELLS + 2);
  private sp = 0;

  // Root.
  private depth = 1;
  private rootOrder: number[];
  private rootIdx = 0;
  private rootScores: number[] = [];
  private rootBest = -INF;

  constructor(board: readonly number[], seat: number, spec: SearchSpec) {
    this.pos = new Position(board);
    this.seat = seat;
    this.spec = spec;
    this.rootOrder = ORDER.filter((c) => this.pos.canPlay(c));
    if (this.rootOrder.length === 0 || spec.maxDepth < 1) {
      this.done = true;
      this.result = { col: this.rootOrder[0] ?? -1, moves: this.rootOrder.map((col) => ({ col, score: 0 })), depth: 0, nodes: 0 };
    }
  }

  /** The result once `done` (else undefined). */
  get value(): SearchResult | undefined {
    return this.done ? this.result : undefined;
  }

  /**
   * The result as a search that started from scratch would have it after `advance(limit)`: done
   * and within `limit` nodes. A search that a cache had already run further answers the same.
   */
  readyAt(limit: number): SearchResult | undefined {
    this.advance(limit);
    return this.done && this.nodes <= Math.min(limit, this.spec.budget) ? this.result : undefined;
  }

  /** Runs to completion (or the budget) at once. */
  finish(): SearchResult {
    this.advance(Infinity);
    return this.result!;
  }

  /**
   * Advances until the next node would pass `limit` (capped at the budget) or the search ends.
   * Returns `done`. A search of N nodes in total is done after `advance(limit)` exactly when
   * N <= limit, however it was sliced before: `readyAt` relies on that.
   */
  advance(limit: number): boolean {
    const cap = Math.min(limit, this.spec.budget);
    const pos = this.pos;
    while (!this.done) {
      if (this.nodes >= this.spec.budget) {
        this.stop();
        break;
      }
      const p = this.sp;
      if (p === 0) {
        if (!this.rootStep(cap)) break;
        continue;
      }
      // An inner frame at ply p: the side to move is the root seat on even plies.
      const side = (this.seat + p) & 1;
      if (this.fIdx[p]! >= COLS || this.fAlpha[p]! >= this.fBeta[p]!) {
        this.pop(p, this.fAny[p] ? this.fBest[p]! : 0);
        continue;
      }
      const c = ORDER[this.fIdx[p]!]!;
      if (!pos.canPlay(c)) {
        this.fIdx[p]!++;
        continue;
      }
      // Stop only before work that costs a node, so a search that has paid for its last node
      // always finishes in the same call (see `readyAt`).
      if (this.nodes >= cap) break;
      this.fIdx[p]!++;
      this.fAny[p] = 1;
      this.nodes++;
      const won = pos.play(c, side);
      if (won) {
        pos.undo(c);
        this.update(p, WIN - (p + 1));
        continue;
      }
      if (pos.discs === CELLS) {
        pos.undo(c);
        this.update(p, 0);
        continue;
      }
      if (this.fDepth[p]! <= 1) {
        const s = pos.evalFor(side);
        pos.undo(c);
        this.update(p, s);
        continue;
      }
      this.fCol[p] = c;
      this.push(p + 1, -this.fBeta[p]!, -this.fAlpha[p]!, this.fDepth[p]! - 1);
    }
    return this.done;
  }

  private push(p: number, alpha: number, beta: number, depth: number): void {
    this.fAlpha[p] = alpha;
    this.fBeta[p] = beta;
    this.fBest[p] = -INF;
    this.fDepth[p] = depth;
    this.fIdx[p] = 0;
    this.fAny[p] = 0;
    this.sp = p;
  }

  /** Frame p returns `v` (for its side to move) to its parent. */
  private pop(p: number, v: number): void {
    const parent = p - 1;
    this.sp = parent;
    this.pos.undo(this.fCol[parent]!);
    if (parent === 0) this.rootRecord(-v);
    else this.update(parent, -v);
  }

  private update(p: number, s: number): void {
    if (s > this.fBest[p]!) this.fBest[p] = s;
    if (s > this.fAlpha[p]!) this.fAlpha[p] = s;
  }

  /**
   * At the root: search the next root move at the current depth, or finish the iteration. False
   * when the next move would cost a node past `cap` (the caller stops there).
   */
  private rootStep(cap: number): boolean {
    if (this.rootIdx >= this.rootOrder.length) {
      this.finishIteration();
      return true;
    }
    if (this.nodes >= cap) return false;
    const c = this.rootOrder[this.rootIdx]!;
    const pos = this.pos;
    this.nodes++;
    const won = pos.play(c, this.seat);
    if (won || pos.discs === CELLS || this.depth <= 1) {
      const s = won ? WIN - 1 : pos.discs === CELLS ? 0 : pos.evalFor(this.seat);
      pos.undo(c);
      this.rootRecordDirect(s);
      return true;
    }
    this.fCol[0] = c;
    // Exact mode: a full window per root move. Otherwise only "can it beat the best so far".
    const alpha = this.spec.exact || this.rootBest <= -INF ? -INF : this.rootBest - 1;
    this.push(1, -INF, -alpha, this.depth - 1);
    return true;
  }

  private rootRecordDirect(s: number): void {
    this.rootScores.push(s);
    if (s > this.rootBest) this.rootBest = s;
    this.rootIdx++;
  }

  private rootRecord(s: number): void {
    this.rootRecordDirect(s);
  }

  private finishIteration(): void {
    const moves = this.rootOrder.map((col, i) => ({ col, score: this.rootScores[i]! }));
    // Best: highest score; ties go to the centre-most column (ORDER), never to search order.
    let best = moves[0]!;
    for (const m of moves) if (m.score > best.score || (m.score === best.score && ORDER.indexOf(m.col) < ORDER.indexOf(best.col))) best = m;
    const inOrder = [...moves].sort((x, y) => ORDER.indexOf(x.col) - ORDER.indexOf(y.col));
    this.result = { col: best.col, moves: inOrder, depth: this.depth, nodes: this.nodes };
    const forced = best.score >= WIN_SURE || moves.every((m) => m.score <= -WIN_SURE);
    const empties = CELLS - this.pos.discs;
    if (forced || this.depth >= this.spec.maxDepth || this.depth >= empties) {
      this.stop();
      return;
    }
    // Next depth: the best move first (better cut-offs), the rest in ORDER.
    this.depth++;
    this.rootOrder = [best.col, ...ORDER.filter((c) => c !== best.col && this.pos.canPlay(c))];
    this.rootIdx = 0;
    this.rootScores = [];
    this.rootBest = -INF;
  }

  /** Ends the search with the last finished iteration (the board is restored to the root). */
  private stop(): void {
    while (this.sp > 0) {
      this.sp--;
      this.pos.undo(this.fCol[this.sp]!);
    }
    this.done = true;
    if (this.result === undefined) {
      // Not even depth 1 finished (a budget below the root's width): centre-most legal column.
      this.result = { col: this.rootOrder[0]!, moves: this.rootOrder.map((col) => ({ col, score: 0 })), depth: 0, nodes: this.nodes };
    } else {
      this.result = { ...this.result, nodes: this.nodes };
    }
  }
}

/** A compact string key for a board (memo keys, think jitter): one digit per cell. */
export function boardKey(board: readonly (Piece | number)[]): string {
  let s = '';
  for (let i = 0; i < board.length; i++) s += String(board[i]);
  return s;
}
