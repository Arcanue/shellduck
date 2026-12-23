/**
 * The chess engine of the engine port: negamax alpha-beta with a transposition table, quiescence
 * search, MVV-LVA / killer / history move ordering, null-move pruning, late-move reductions and
 * iterative deepening, over a tapered piece-square evaluation.
 *
 * **Deterministic and resumable.** A search has no clock and no random source: it is cut by a fixed
 * budget of nodes, and any variety comes from a per-root-move bonus derived from a seed in its spec.
 * The same position, history and spec therefore always give the same move, the same scores and the
 * same node count, on every machine.
 *
 * It is also built to be run a slice at a time: `advance(limit)` runs until the search has visited
 * `limit` nodes and then stops exactly there, mid-tree, ready to continue. The recursion is written
 * as generators so that a pause keeps the whole call stack; nothing is re-searched after a pause, so
 * the result does not depend on how the work was sliced. The bot (bot.ts) advances one slice per
 * simulation step, which keeps the search off the render path without a worker thread.
 *
 * The rules (move generation, make/unmake, repetition) are the classic game's own (logic.ts).
 */

import { BISHOP, KING, PAWN, QUEEN, WHITE, generateMoves, legalMoves, moveFlags, moveFrom, movePromo, moveTo, type Move, type Position, type Side } from './logic.js';

/** The score of a mate delivered at the root; a mate `n` plies away scores `MATE - n`. */
export const MATE = 100_000;
/** Scores above this (in absolute value) are forced mates. */
export const MATE_BOUND = MATE - 1000;
const INF = 1_000_000;
/** Deepest line the search follows (plies from the root, quiescence included). */
export const MAX_PLY = 64;

/** Piece values in centipawns, by piece type. */
export const VALUE: readonly number[] = Object.freeze([0, 100, 320, 330, 500, 900, 0]);

// Piece-square tables from White's point of view, a8 first (the order of logic.ts squares).
// prettier-ignore
const PST_PAWN = [
   0,  0,  0,  0,  0,  0,  0,  0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
   5,  5, 10, 25, 25, 10,  5,  5,
   0,  0,  0, 20, 20,  0,  0,  0,
   5, -5,-10,  0,  0,-10, -5,  5,
   5, 10, 10,-20,-20, 10, 10,  5,
   0,  0,  0,  0,  0,  0,  0,  0,
];
// prettier-ignore
const PST_PAWN_EG = [
   0,  0,  0,  0,  0,  0,  0,  0,
  90, 90, 90, 90, 90, 90, 90, 90,
  55, 55, 55, 55, 55, 55, 55, 55,
  30, 30, 30, 30, 30, 30, 30, 30,
  15, 15, 15, 15, 15, 15, 15, 15,
   5,  5,  5,  5,  5,  5,  5,  5,
   0,  0,  0,  0,  0,  0,  0,  0,
   0,  0,  0,  0,  0,  0,  0,  0,
];
// prettier-ignore
const PST_KNIGHT = [
  -50,-40,-30,-30,-30,-30,-40,-50,
  -40,-20,  0,  0,  0,  0,-20,-40,
  -30,  0, 10, 15, 15, 10,  0,-30,
  -30,  5, 15, 20, 20, 15,  5,-30,
  -30,  0, 15, 20, 20, 15,  0,-30,
  -30,  5, 10, 15, 15, 10,  5,-30,
  -40,-20,  0,  5,  5,  0,-20,-40,
  -50,-40,-30,-30,-30,-30,-40,-50,
];
// prettier-ignore
const PST_BISHOP = [
  -20,-10,-10,-10,-10,-10,-10,-20,
  -10,  0,  0,  0,  0,  0,  0,-10,
  -10,  0,  5, 10, 10,  5,  0,-10,
  -10,  5,  5, 10, 10,  5,  5,-10,
  -10,  0, 10, 10, 10, 10,  0,-10,
  -10, 10, 10, 10, 10, 10, 10,-10,
  -10,  5,  0,  0,  0,  0,  5,-10,
  -20,-10,-10,-10,-10,-10,-10,-20,
];
// prettier-ignore
const PST_ROOK = [
   0,  0,  0,  0,  0,  0,  0,  0,
   5, 10, 10, 10, 10, 10, 10,  5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
  -5,  0,  0,  0,  0,  0,  0, -5,
   0,  0,  0,  5,  5,  0,  0,  0,
];
// prettier-ignore
const PST_QUEEN = [
  -20,-10,-10, -5, -5,-10,-10,-20,
  -10,  0,  0,  0,  0,  0,  0,-10,
  -10,  0,  5,  5,  5,  5,  0,-10,
   -5,  0,  5,  5,  5,  5,  0, -5,
    0,  0,  5,  5,  5,  5,  0, -5,
  -10,  5,  5,  5,  5,  5,  0,-10,
  -10,  0,  5,  0,  0,  0,  0,-10,
  -20,-10,-10, -5, -5,-10,-10,-20,
];
// prettier-ignore
const PST_KING_MG = [
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -30,-40,-40,-50,-50,-40,-40,-30,
  -20,-30,-30,-40,-40,-30,-30,-20,
  -10,-20,-20,-20,-20,-20,-20,-10,
   20, 20,  0,  0,  0,  0, 20, 20,
   20, 30, 10,  0,  0, 10, 30, 20,
];
// prettier-ignore
const PST_KING_EG = [
  -50,-40,-30,-20,-20,-30,-40,-50,
  -30,-20,-10,  0,  0,-10,-20,-30,
  -30,-10, 20, 30, 30, 20,-10,-30,
  -30,-10, 30, 40, 40, 30,-10,-30,
  -30,-10, 30, 40, 40, 30,-10,-30,
  -30,-10, 20, 30, 30, 20,-10,-30,
  -30,-30,  0,  0,  0,  0,-30,-30,
  -50,-30,-30,-30,-30,-30,-30,-50,
];

/** Value plus square bonus per piece type and square, middlegame and endgame, as flat tables. */
function scoreTable(tables: readonly (readonly number[])[]): Int16Array {
  const out = new Int16Array(7 * 64);
  for (let t = 1; t <= 6; t++) for (let sq = 0; sq < 64; sq++) out[t * 64 + sq] = VALUE[t]! + tables[t]![sq]!;
  return out;
}
const MG = scoreTable([[], PST_PAWN, PST_KNIGHT, PST_BISHOP, PST_ROOK, PST_QUEEN, PST_KING_MG]);
const EG = scoreTable([[], PST_PAWN_EG, PST_KNIGHT, PST_BISHOP, PST_ROOK, PST_QUEEN, PST_KING_EG]);
const PHASE: readonly number[] = [0, 0, 1, 1, 2, 4, 0];

const centreDist = (sq: number): number => Math.max(3 - (sq >> 3), (sq >> 3) - 4) + Math.max(3 - (sq & 7), (sq & 7) - 4);
const kingDist = (a: number, b: number): number => Math.max(Math.abs((a >> 3) - (b >> 3)), Math.abs((a & 7) - (b & 7)));

/** Static evaluation in centipawns from the side to move's point of view. Integer arithmetic only. */
export function evaluate(pos: Position): number {
  const b = pos.b;
  let mg = 0;
  let eg = 0;
  let phase = 0;
  let wBishops = 0;
  let bBishops = 0;
  let wPawns = 0;
  let bPawns = 0;
  let wMat = 0;
  let bMat = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = b[sq]!;
    if (p === 0) continue;
    if (p > 0) {
      const i = p * 64 + sq;
      mg += MG[i]!;
      eg += EG[i]!;
      phase += PHASE[p]!;
      if (p === BISHOP) wBishops++;
      if (p === PAWN) wPawns++;
      else if (p !== KING) wMat += VALUE[p]!;
    } else {
      const t = -p;
      const i = t * 64 + (sq ^ 56); // mirror the ranks
      mg -= MG[i]!;
      eg -= EG[i]!;
      phase += PHASE[t]!;
      if (t === BISHOP) bBishops++;
      if (t === PAWN) bPawns++;
      else if (t !== KING) bMat += VALUE[t]!;
    }
  }
  if (wBishops >= 2) {
    mg += 30;
    eg += 50;
  }
  if (bBishops >= 2) {
    mg -= 30;
    eg -= 50;
  }
  const ph = Math.min(24, phase);
  let score = Math.round((mg * ph + eg * (24 - ph)) / 24);

  // Mop-up: when clearly winning an endgame, drive the enemy king to the edge and walk ours closer.
  if (ph <= 8 && Math.abs(score) > 250) {
    const winner = score > 0 ? 0 : 1;
    const bonus = 12 * centreDist(pos.kings[1 - winner]!) + 5 * (14 - 2 * kingDist(pos.kings[0]!, pos.kings[1]!));
    score += winner === 0 ? bonus : -bonus;
  }
  // A side without pawns and with at most a minor piece cannot win.
  if (score > 0 && wPawns === 0 && wMat <= 330) score = 0;
  if (score < 0 && bPawns === 0 && bMat <= 330) score = 0;

  return (pos.turn === WHITE ? score : -score) + 10; // a small bonus for the move
}

// ─── Search ──────────────────────────────────────────────────────────────────────────────────────

/** What a search is asked to do. Everything that can change its result is in here. */
export interface SearchSpec {
  /** Deepest iteration (plies). */
  readonly maxDepth: number;
  /** Nodes the whole search may visit; it keeps the last finished depth when the budget runs out. */
  readonly budget: number;
  /**
   * Score every root move exactly (each with a full window) instead of only proving the best one.
   * Costs more nodes per depth; the weaker bot levels and the agent shortlist need the scores.
   */
  readonly exact?: boolean;
  /**
   * With `exact`: only moves within this many centipawns of the best one are scored exactly; a
   * worse move gets an upper bound at or below `best - window` (it is that bad or worse). Far
   * cheaper in sharp positions, and a shortlist never needs the exact size of a blunder.
   */
  readonly window?: number;
  /** Search only these root moves (the legal ones among them), e.g. to score a shortlist deeper. */
  readonly only?: readonly Move[];
  /** Largest bonus (centipawns) a root move may get from the seed, for variety between games. */
  readonly noise?: number;
  /** Seed of the root bonuses (the match seed and move number, say). */
  readonly noiseSeed?: number;
}

/** A root move and its score for the side to move. */
export interface RootScore {
  readonly move: Move;
  /** Centipawns (±MATE-ish for forced mates), noise included. */
  readonly score: number;
}

/** What a finished search found. */
export interface SearchResult {
  /** The move to play. */
  readonly move: Move;
  /** Its score in centipawns from the mover's point of view (±MATE-ish for forced mates). */
  readonly score: number;
  /** The last depth searched to the end (0 when not even depth 1 fitted the budget). */
  readonly depth: number;
  /** Nodes visited in all. */
  readonly nodes: number;
  /**
   * The root moves, best first, with the scores of the last finished depth. Exact for every move
   * when the spec asked for it (within its `window` of the best, if it set one); otherwise only the
   * first is exact and the rest are upper bounds.
   */
  readonly moves: readonly RootScore[];
}

const EXACT = 1;
const LOWER = 2;
const UPPER = 3;

/** Thrown inside the tree when the node budget is spent; caught at the top of the search. */
const OUT_OF_BUDGET = Symbol('out of budget');

/** A deterministic 32-bit mix of two integers (for the root bonuses; no state, no clock). */
function mix32(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

/** True for a forced-mate score. */
export const isMateScore = (score: number): boolean => Math.abs(score) > MATE_BOUND;
/** Moves (not plies) until the mate a mate score stands for. */
export const mateIn = (score: number): number => Math.ceil((MATE - Math.abs(score)) / 2);

/**
 * What the search depends on besides the spec: the position (board, side, castling, en passant, the
 * fifty-move counter) and the earlier positions it could still repeat. Two games that reach the same
 * key get the same search.
 */
export function searchKey(pos: Position): string {
  const st = pos.stack;
  const from = Math.max(0, st.length - pos.half);
  let key = `${pos.hlo >>> 0}.${pos.hhi >>> 0}.${pos.castling}.${pos.ep}.${pos.half}.${pos.turn}`;
  for (let i = from; i < st.length; i++) key += `,${st[i]!.hlo >>> 0}.${st[i]!.hhi >>> 0}`;
  return key;
}

/** One search of one position: create it, then `advance` it (or `finish` it) and read `result`. */
export class Search {
  /** Nodes visited so far. */
  nodes = 0;
  /** True once the search has ended (depth reached, mate found, or budget spent). */
  done = false;
  /** The result, once `done` (null when the side to move has no legal move). */
  result: SearchResult | null = null;

  private readonly pos: Position;
  private readonly spec: SearchSpec;
  private readonly rootMoves: Move[];
  private readonly noise: Map<Move, number> | null;
  private readonly killers: Int32Array;
  private readonly history = new Int32Array(64 * 64);
  private readonly ttMask: number;
  private readonly ttKey: Int32Array;
  private readonly ttMove: Int32Array;
  private readonly ttScore: Int32Array;
  private readonly ttDepth: Int8Array;
  private readonly ttFlag: Uint8Array;
  private pauseAt = 0;
  private gen: Generator<void, void, void> | null;

  constructor(pos: Position, spec: SearchSpec) {
    this.pos = pos.clone();
    this.spec = spec;
    const legal = legalMoves(this.pos);
    this.rootMoves = spec.only === undefined ? legal : legal.filter((m) => spec.only!.includes(m));
    const noise = Math.max(0, Math.floor(spec.noise ?? 0));
    if (noise > 0) {
      const seed = (spec.noiseSeed ?? 0) >>> 0;
      this.noise = new Map(this.rootMoves.map((m) => [m, mix32(seed, m) % (noise + 1)]));
    } else this.noise = null;
    this.killers = new Int32Array((MAX_PLY + 2) * 2);
    // A table a little larger than the budget: every node the search may store fits.
    const bits = Math.max(10, Math.min(17, Math.ceil(Math.log2(Math.max(2, spec.budget))) + 1));
    const size = 1 << bits;
    this.ttMask = size - 1;
    this.ttKey = new Int32Array(size);
    this.ttMove = new Int32Array(size);
    this.ttScore = new Int32Array(size);
    this.ttDepth = new Int8Array(size);
    this.ttFlag = new Uint8Array(size);
    this.gen = this.run();
  }

  /**
   * Runs until the search has visited `limit` nodes in all, or has ended. Returns `done`. Calling it
   * again with a larger limit continues exactly where it stopped.
   */
  advance(limit: number): boolean {
    if (this.done || this.gen === null) return true;
    if (limit <= this.nodes) return false;
    this.pauseAt = limit;
    try {
      const step = this.gen.next();
      if (step.done === true) this.finishRun();
    } catch (error) {
      if (error !== OUT_OF_BUDGET) throw error;
      this.finishRun();
    }
    return this.done;
  }

  /**
   * The result if the search ends within `limit` nodes, else undefined (after advancing that far).
   * A finished search that took more than `limit` nodes still answers undefined: whoever asks with
   * a limit sees the same answer no matter how far someone else already ran this search.
   */
  readyAt(limit: number): SearchResult | null | undefined {
    this.advance(limit);
    return this.done && this.nodes <= limit ? this.result : undefined;
  }

  /** Runs the search to its end and returns the result. */
  finish(): SearchResult | null {
    while (!this.done) this.advance(Number.MAX_SAFE_INTEGER);
    return this.result;
  }

  // The best line of thought so far, kept as plain fields so that a budget stop can read them.
  private bestDepth = 0;
  private bestMoves: RootScore[] = [];
  /** The iteration in progress: its depth and the root moves it has scored. */
  private iterDepth = 0;
  private iterMoves: RootScore[] = [];

  private finishRun(): void {
    this.done = true;
    this.gen = null;
    if (this.rootMoves.length === 0) {
      this.result = null;
      return;
    }
    let moves = this.bestMoves;
    let depth = this.bestDepth;
    // A cut iteration that has finished its first move (the previous best) and found something
    // better is worth more than the last finished depth. Exact scores are never mixed across depths.
    if (this.spec.exact !== true && this.iterDepth > this.bestDepth && this.iterMoves.length > 0) {
      const top = this.iterMoves.reduce((a, c) => (c.score > a.score ? c : a));
      if (moves.length === 0 || top.move !== moves[0]!.move) {
        moves = [top, ...moves.filter((m) => m.move !== top.move)];
      }
    }
    if (moves.length === 0) {
      moves = this.rootMoves.map((move) => ({ move, score: 0 }));
      depth = 0;
    }
    this.result = { move: moves[0]!.move, score: moves[0]!.score, depth, nodes: this.nodes, moves };
  }

  private *run(): Generator<void, void, void> {
    if (this.rootMoves.length === 0) return;
    if (this.rootMoves.length === 1 && this.spec.exact !== true) {
      // A forced move needs no search.
      this.bestMoves = [{ move: this.rootMoves[0]!, score: evaluate(this.pos) }];
      return;
    }
    const maxDepth = Math.max(1, Math.min(MAX_PLY - 2, Math.floor(this.spec.maxDepth)));
    for (let depth = 1; depth <= maxDepth; depth++) {
      this.iterDepth = depth;
      this.iterMoves = [];
      yield* this.root(depth);
      // Best first; equal scores keep the order they were searched in (the previous best first).
      const sorted = this.iterMoves.map((m, i) => ({ m, i })).sort((a, b) => b.m.score - a.m.score || a.i - b.i);
      this.bestMoves = sorted.map((x) => x.m);
      this.bestDepth = depth;
      if (isMateScore(this.bestMoves[0]!.score) && depth > 2) return;
    }
  }

  /** One iteration at the root: every root move, the previous iteration's best first. */
  private *root(depth: number): Generator<void, void, void> {
    const pos = this.pos;
    const exact = this.spec.exact === true;
    const window = Math.max(0, Math.floor(this.spec.window ?? 0));
    const order = this.bestMoves.length > 0 ? this.bestMoves.map((m) => m.move) : this.orderedRoot();
    let alpha = -INF;
    for (let i = 0; i < order.length; i++) {
      const m = order[i]!;
      const noise = this.noise?.get(m) ?? 0;
      pos.make(m);
      let score: number;
      if (exact || i === 0) {
        // In a windowed exact search, a move already `window` below the best is cut off there.
        const floor = exact && window > 0 && alpha > -INF ? alpha - window : -INF;
        score = -(yield* this.negamax(depth - 1, -INF, floor === -INF ? INF : -floor, 1, true));
      } else {
        const a = alpha - noise;
        score = -(yield* this.negamax(depth - 1, -a - 1, -a, 1, true));
        if (score > a) score = -(yield* this.negamax(depth - 1, -INF, -a, 1, true));
      }
      pos.unmake();
      if (!isMateScore(score)) score += noise;
      this.iterMoves.push({ move: m, score });
      if (score > alpha) alpha = score;
    }
  }

  /** The root moves in a first, static order: captures by value, then the rest as generated. */
  private orderedRoot(): Move[] {
    const scores = this.orderScores(this.rootMoves, 0, 0);
    return this.rootMoves.map((m, i) => ({ m, s: scores[i]!, i })).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.m);
  }

  private orderScores(moves: readonly Move[], ttMove: Move, ply: number): Int32Array {
    const b = this.pos.b;
    const scores = new Int32Array(moves.length);
    const k0 = this.killers[ply * 2]!;
    const k1 = this.killers[ply * 2 + 1]!;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i]!;
      if (m === ttMove) {
        scores[i] = 10_000_000;
        continue;
      }
      const to = moveTo(m);
      const victim = Math.abs(b[to]!);
      const promo = movePromo(m);
      if (victim !== 0 || promo !== 0 || (moveFlags(m) & 1) !== 0) {
        const attacker = Math.abs(b[moveFrom(m)]!);
        scores[i] = 1_000_000 + (victim !== 0 ? VALUE[victim]! : 100) * 10 - VALUE[attacker]! / 10 + (promo === QUEEN ? 800_000 : promo !== 0 ? -2_000_000 : 0);
      } else if (m === k0) scores[i] = 900_000;
      else if (m === k1) scores[i] = 800_000;
      else scores[i] = this.history[(moveFrom(m) << 6) | to]!;
    }
    return scores;
  }

  /** Selection sort step: brings the best remaining move to index `i`. */
  private pick(moves: Move[], scores: Int32Array, i: number): Move {
    let best = i;
    for (let j = i + 1; j < moves.length; j++) if (scores[j]! > scores[best]!) best = j;
    if (best !== i) {
      const m = moves[i]!;
      moves[i] = moves[best]!;
      moves[best] = m;
      const s = scores[i]!;
      scores[i] = scores[best]!;
      scores[best] = s;
    }
    return moves[i]!;
  }

  private hasPieces(side: Side): boolean {
    const b = this.pos.b;
    for (let sq = 0; sq < 64; sq++) {
      const p = b[sq]! * side;
      if (p > PAWN && p < KING) return true;
    }
    return false;
  }

  private *qsearch(alpha: number, beta: number, ply: number): Generator<void, number, void> {
    // Before visiting a node: stop for good at the budget, pause at the slice limit. A slice
    // therefore never runs past its limit, and a search of N nodes is finished by `advance(N)`.
    if (this.nodes >= this.spec.budget) throw OUT_OF_BUDGET;
    if (this.nodes >= this.pauseAt) yield;
    this.nodes++;
    const pos = this.pos;
    const stand = evaluate(pos);
    if (ply >= MAX_PLY) return stand;
    if (stand >= beta) return stand;
    if (stand > alpha) alpha = stand;
    const moves = generateMoves(pos, [], true);
    const scores = this.orderScores(moves, 0, ply);
    const mover = pos.turn;
    for (let i = 0; i < moves.length; i++) {
      const m = this.pick(moves, scores, i);
      // Delta pruning: even winning this piece cannot lift the score to alpha.
      const victim = Math.abs(pos.b[moveTo(m)]!);
      if (movePromo(m) === 0 && stand + VALUE[victim !== 0 ? victim : PAWN]! + 200 < alpha) continue;
      pos.make(m);
      if (pos.inCheck(mover)) {
        pos.unmake();
        continue;
      }
      const score = -(yield* this.qsearch(-beta, -alpha, ply + 1));
      pos.unmake();
      if (score >= beta) return score;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  private *negamax(depth: number, alpha: number, beta: number, ply: number, allowNull: boolean): Generator<void, number, void> {
    const pos = this.pos;
    if (pos.half >= 100 || pos.repetitions() > 0) return 0;
    // Mate distance pruning.
    alpha = Math.max(alpha, -MATE + ply);
    beta = Math.min(beta, MATE - ply - 1);
    if (alpha >= beta) return alpha;
    const inCheck = pos.inCheck();
    if (inCheck) depth++;
    if (depth <= 0 || ply >= MAX_PLY) return yield* this.qsearch(alpha, beta, ply);
    if (this.nodes >= this.spec.budget) throw OUT_OF_BUDGET;
    if (this.nodes >= this.pauseAt) yield;
    this.nodes++;

    const idx = pos.hlo & this.ttMask;
    let ttMove = 0;
    if (this.ttKey[idx] === pos.hhi && this.ttFlag[idx] !== 0) {
      ttMove = this.ttMove[idx]!;
      if (this.ttDepth[idx]! >= depth) {
        let s = this.ttScore[idx]!;
        if (s > MATE_BOUND) s -= ply;
        else if (s < -MATE_BOUND) s += ply;
        const f = this.ttFlag[idx];
        if (f === EXACT || (f === LOWER && s >= beta) || (f === UPPER && s <= alpha)) return s;
      }
    }

    // Null move: if passing still beats beta, the position is good enough to cut.
    if (allowNull && !inCheck && depth >= 3 && beta < MATE_BOUND && this.hasPieces(pos.turn) && evaluate(pos) >= beta) {
      pos.makeNull();
      const s = -(yield* this.negamax(depth - 3, -beta, -beta + 1, ply + 1, false));
      pos.unmake();
      if (s >= beta) return beta;
    }

    const moves = generateMoves(pos);
    const scores = this.orderScores(moves, ttMove, ply);
    const mover = pos.turn;
    const alpha0 = alpha;
    let best = -INF;
    let bestMove = 0;
    let legal = 0;

    for (let i = 0; i < moves.length; i++) {
      const m = this.pick(moves, scores, i);
      const quiet = pos.b[moveTo(m)] === 0 && movePromo(m) === 0 && (moveFlags(m) & 1) === 0;
      pos.make(m);
      if (pos.inCheck(mover)) {
        pos.unmake();
        continue;
      }
      legal++;
      let score: number;
      if (legal === 1) {
        score = -(yield* this.negamax(depth - 1, -beta, -alpha, ply + 1, true));
      } else {
        // Late quiet moves are searched shallower first, then with a null window, then in full.
        let r = 0;
        if (quiet && depth >= 3 && legal > 4 && !inCheck && !pos.inCheck()) r = legal > 10 ? 2 : 1;
        score = -(yield* this.negamax(depth - 1 - r, -alpha - 1, -alpha, ply + 1, true));
        if (score > alpha && r !== 0) score = -(yield* this.negamax(depth - 1, -alpha - 1, -alpha, ply + 1, true));
        if (score > alpha && score < beta) score = -(yield* this.negamax(depth - 1, -beta, -alpha, ply + 1, true));
      }
      pos.unmake();

      if (score > best) {
        best = score;
        bestMove = m;
        if (score > alpha) {
          alpha = score;
          if (score >= beta) {
            if (quiet) {
              const k = ply * 2;
              if (this.killers[k] !== m) {
                this.killers[k + 1] = this.killers[k]!;
                this.killers[k] = m;
              }
              this.history[(moveFrom(m) << 6) | moveTo(m)] += depth * depth;
            }
            break;
          }
        }
      }
    }

    if (legal === 0) return inCheck ? -MATE + ply : 0;

    let stored = best;
    if (stored > MATE_BOUND) stored += ply;
    else if (stored < -MATE_BOUND) stored -= ply;
    this.ttKey[idx] = pos.hhi;
    this.ttMove[idx] = bestMove;
    this.ttScore[idx] = stored;
    this.ttDepth[idx] = Math.min(127, depth);
    this.ttFlag[idx] = best >= beta ? LOWER : best > alpha0 ? EXACT : UPPER;
    return best;
  }
}

/** A complete search at once (tests, the agent shortlist). */
export function searchNow(pos: Position, spec: SearchSpec): SearchResult | null {
  return new Search(pos, spec).finish();
}
