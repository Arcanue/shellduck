/**
 * Claude's local chess engine: negamax alpha-beta with a transposition table, quiescence
 * search, MVV-LVA / killer / history move ordering, null-move pruning, late-move reductions
 * and iterative deepening under a time budget. Tapered piece-square-table evaluation.
 *
 * The search runs on the main thread, so `thinkAsync` slices it into short chunks and
 * yields between them: the UI keeps animating while Claude thinks.
 */
import {
  BISHOP,
  KING,
  PAWN,
  QUEEN,
  WHITE,
  generateMoves,
  legalMoves,
  moveFlags,
  moveFrom,
  movePromo,
  moveTo,
  type Move,
  type Position,
  type Side,
} from './logic.js';

export type Level = 'easy' | 'normal' | 'hard';

export const MATE = 100000;
const INF = 1_000_000;
const MAX_PLY = 96;

const VALUE = [0, 100, 320, 330, 500, 900, 0];

// Piece-square tables from white's point of view, a8 first (same order as our squares).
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

const PST_MG = [[], PST_PAWN, PST_KNIGHT, PST_BISHOP, PST_ROOK, PST_QUEEN, PST_KING_MG];
const PST_EG = [[], PST_PAWN_EG, PST_KNIGHT, PST_BISHOP, PST_ROOK, PST_QUEEN, PST_KING_EG];
const PHASE = [0, 0, 1, 1, 2, 4, 0];

const centerDist = (sq: number) => Math.max(3 - (sq >> 3), (sq >> 3) - 4) + Math.max(3 - (sq & 7), (sq & 7) - 4);
const kingDist = (a: number, b: number) => Math.max(Math.abs((a >> 3) - (b >> 3)), Math.abs((a & 7) - (b & 7)));

/** Static evaluation in centipawns from the side to move's point of view. */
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
    if (!p) continue;
    if (p > 0) {
      const i = sq;
      mg += VALUE[p]! + PST_MG[p]![i]!;
      eg += VALUE[p]! + PST_EG[p]![i]!;
      phase += PHASE[p]!;
      if (p === BISHOP) wBishops++;
      if (p === PAWN) wPawns++;
      else if (p !== KING) wMat += VALUE[p]!;
    } else {
      const t = -p;
      const i = sq ^ 56; // mirror ranks
      mg -= VALUE[t]! + PST_MG[t]![i]!;
      eg -= VALUE[t]! + PST_EG[t]![i]!;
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
    const loserKing = pos.kings[1 - winner]!;
    const bonus = 12 * centerDist(loserKing) + 5 * (14 - 2 * kingDist(pos.kings[0]!, pos.kings[1]!));
    score += winner === 0 ? bonus : -bonus;
  }
  // A side without pawns and at most a minor piece cannot win.
  if (score > 0 && wPawns === 0 && wMat <= 330) score = 0;
  if (score < 0 && bPawns === 0 && bMat <= 330) score = 0;

  return (pos.turn === WHITE ? score : -score) + 10; // small tempo bonus
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const TT_BITS = 20;
const TT_SIZE = 1 << TT_BITS;
const TT_MASK = TT_SIZE - 1;
const EXACT = 1;
const LOWER = 2;
const UPPER = 3;

/** Shared transposition table (allocated lazily, reused across searches). */
let tt: { key: Int32Array; move: Int32Array; score: Int32Array; depth: Int8Array; flag: Uint8Array } | null = null;
function table() {
  tt ??= {
    key: new Int32Array(TT_SIZE),
    move: new Int32Array(TT_SIZE),
    score: new Int32Array(TT_SIZE),
    depth: new Int8Array(TT_SIZE),
    flag: new Uint8Array(TT_SIZE),
  };
  return tt;
}

class Stop extends Error {}

export interface SearchResult {
  move: Move;
  /** Centipawns from the mover's point of view (±MATE-ish for forced mates). */
  score: number;
  depth: number;
  nodes: number;
}

export interface SearchOptions {
  timeMs: number;
  maxDepth?: number;
  /** Random bonus (0..noise cp) per root move, for variety and weaker play. */
  noise?: number;
}

class Searcher {
  nodes = 0;
  deadline = 0;
  killers: Move[][] = Array.from({ length: MAX_PLY + 1 }, () => [0, 0]);
  history = new Int32Array(64 * 64);
  rootMoves: Move[];
  rootNoise = new Map<Move, number>();
  t = table();

  constructor(
    public pos: Position,
    noise: number,
  ) {
    this.rootMoves = legalMoves(pos);
    for (const m of this.rootMoves) this.rootNoise.set(m, noise ? Math.floor(Math.random() * (noise + 1)) : 0);
  }

  private checkTime() {
    if ((++this.nodes & 1023) === 0 && Date.now() > this.deadline) throw new Stop();
  }

  private orderScores(moves: Move[], ttMove: Move, ply: number): Int32Array {
    const b = this.pos.b;
    const scores = new Int32Array(moves.length);
    const k = this.killers[ply]!;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i]!;
      if (m === ttMove) scores[i] = 10_000_000;
      else {
        const to = moveTo(m);
        const victim = Math.abs(b[to]!);
        const promo = movePromo(m);
        if (victim || promo || moveFlags(m) & 1) {
          const attacker = Math.abs(b[moveFrom(m)]!);
          scores[i] = 1_000_000 + (victim ? VALUE[victim]! : 100) * 10 - VALUE[attacker]! / 10 + (promo === QUEEN ? 800_000 : promo ? -2_000_000 : 0);
        } else if (m === k[0]) scores[i] = 900_000;
        else if (m === k[1]) scores[i] = 800_000;
        else scores[i] = this.history[(moveFrom(m) << 6) | to]!;
      }
    }
    return scores;
  }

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

  qsearch(alpha: number, beta: number, ply: number): number {
    this.checkTime();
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
      // Delta pruning: even winning this piece can't lift us to alpha.
      const victim = Math.abs(pos.b[moveTo(m)]!);
      if (!movePromo(m) && stand + VALUE[victim || PAWN]! + 200 < alpha) continue;
      pos.make(m);
      if (pos.inCheck(mover)) {
        pos.unmake();
        continue;
      }
      const score = -this.qsearch(-beta, -alpha, ply + 1);
      pos.unmake();
      if (score >= beta) return score;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  negamax(depth: number, alpha: number, beta: number, ply: number, allowNull: boolean): number {
    const pos = this.pos;
    if (ply > 0) {
      if (pos.half >= 100 || pos.repetitions() > 0) return 0;
      // Mate distance pruning.
      alpha = Math.max(alpha, -MATE + ply);
      beta = Math.min(beta, MATE - ply - 1);
      if (alpha >= beta) return alpha;
    }
    const inCheck = pos.inCheck();
    if (inCheck) depth++;
    if (depth <= 0 || ply >= MAX_PLY) return this.qsearch(alpha, beta, ply);
    this.checkTime();

    const t = this.t;
    const idx = pos.hlo & TT_MASK;
    let ttMove = 0;
    if (t.key[idx] === pos.hhi) {
      ttMove = t.move[idx]!;
      if (ply > 0 && t.depth[idx]! >= depth) {
        let s = t.score[idx]!;
        if (s > MATE - 1000) s -= ply;
        else if (s < -MATE + 1000) s += ply;
        const f = t.flag[idx];
        if (f === EXACT || (f === LOWER && s >= beta) || (f === UPPER && s <= alpha)) return s;
      }
    }

    // Null move pruning.
    if (allowNull && !inCheck && ply > 0 && depth >= 3 && beta < MATE - 1000 && this.hasPieces(pos.turn) && evaluate(pos) >= beta) {
      pos.makeNull();
      const s = -this.negamax(depth - 3, -beta, -beta + 1, ply + 1, false);
      pos.unmake();
      if (s >= beta) return beta;
    }

    const moves = ply === 0 ? this.rootMoves.slice() : generateMoves(pos);
    const scores = this.orderScores(moves, ttMove, ply);
    const mover = pos.turn;
    const alpha0 = alpha;
    let best = -INF;
    let bestMove = 0;
    let legal = 0;

    for (let i = 0; i < moves.length; i++) {
      const m = this.pick(moves, scores, i);
      const quiet = !pos.b[moveTo(m)] && !movePromo(m) && !(moveFlags(m) & 1);
      pos.make(m);
      if (pos.inCheck(mover)) {
        pos.unmake();
        continue;
      }
      legal++;
      const noise = ply === 0 ? this.rootNoise.get(m) ?? 0 : 0;
      const a = alpha - noise;
      let score: number;
      if (legal === 1) {
        score = -this.negamax(depth - 1, -beta, -a, ply + 1, true);
      } else {
        // Late move reduction for quiet moves, then a null-window probe, re-searching if needed.
        let r = 0;
        if (quiet && depth >= 3 && legal > 4 && !inCheck && !pos.inCheck()) r = legal > 10 ? 2 : 1;
        score = -this.negamax(depth - 1 - r, -a - 1, -a, ply + 1, true);
        if (score > a && r) score = -this.negamax(depth - 1, -a - 1, -a, ply + 1, true);
        if (score > a && score < beta) score = -this.negamax(depth - 1, -beta, -a, ply + 1, true);
      }
      pos.unmake();
      if (Math.abs(score) < MATE - 1000) score += noise;

      if (score > best) {
        best = score;
        bestMove = m;
        if (score > alpha) {
          alpha = score;
          if (score >= beta) {
            if (quiet) {
              const k = this.killers[ply]!;
              if (k[0] !== m) {
                k[1] = k[0]!;
                k[0] = m;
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
    if (stored > MATE - 1000) stored += ply;
    else if (stored < -MATE + 1000) stored -= ply;
    t.key[idx] = pos.hhi;
    t.move[idx] = bestMove;
    t.score[idx] = stored;
    t.depth[idx] = depth;
    t.flag[idx] = best >= beta ? LOWER : best > alpha0 ? EXACT : UPPER;
    if (ply === 0) this.rootBest = { move: bestMove, score: best };
    return best;
  }

  rootBest: { move: Move; score: number } | null = null;

  /** Search the root to `depth`. Returns null if the deadline hit first. */
  searchDepth(depth: number, deadline: number): { move: Move; score: number } | null {
    this.deadline = deadline;
    this.rootBest = null;
    try {
      this.negamax(depth, -INF, INF, 0, false);
    } catch (e) {
      if (e instanceof Stop) {
        // Unwind the board to the root position.
        while (this.pos.stack.length > this.rootStack) this.pos.unmake();
        return null;
      }
      throw e;
    }
    return this.rootBest;
  }

  rootStack = 0;
}

function setup(pos: Position, noise: number) {
  const s = new Searcher(pos.clone(), noise);
  s.rootStack = s.pos.stack.length;
  return s;
}

/** Synchronous iterative deepening search. */
export function search(pos: Position, opts: SearchOptions): SearchResult | null {
  const s = setup(pos, opts.noise ?? 0);
  if (s.rootMoves.length === 0) return null;
  const start = Date.now();
  const end = start + opts.timeMs;
  let best: SearchResult = { move: s.rootMoves[0]!, score: 0, depth: 0, nodes: 0 };
  if (s.rootMoves.length === 1) return { ...best, score: evaluate(pos) };
  for (let d = 1; d <= (opts.maxDepth ?? 64); d++) {
    const r = s.searchDepth(d, end);
    if (!r) break;
    best = { move: r.move, score: r.score, depth: d, nodes: s.nodes };
    if (Math.abs(r.score) > MATE - 1000 && d > 2) break;
    if (Date.now() - start > opts.timeMs * 0.55) break;
  }
  return best;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Same as `search`, but sliced into short chunks with a yield between them so the UI
 * can render. An interrupted iteration is simply re-run: completed subtrees are in the
 * transposition table, so it resumes quickly. Returns null if cancelled.
 */
export async function searchAsync(pos: Position, opts: SearchOptions, cancelled: () => boolean, sliceMs = 45): Promise<SearchResult | null> {
  const s = setup(pos, opts.noise ?? 0);
  if (s.rootMoves.length === 0) return null;
  const start = Date.now();
  const end = start + opts.timeMs;
  let best: SearchResult = { move: s.rootMoves[0]!, score: 0, depth: 0, nodes: 0 };
  if (s.rootMoves.length === 1) return { ...best, score: evaluate(pos) };
  for (let d = 1; d <= (opts.maxDepth ?? 64); d++) {
    let r: { move: Move; score: number } | null = null;
    while (!r) {
      r = s.searchDepth(d, Math.min(end, Date.now() + sliceMs));
      if (cancelled()) return null;
      if (!r) {
        if (Date.now() >= end) return best;
        await sleep(1);
        if (cancelled()) return null;
      }
    }
    best = { move: r.move, score: r.score, depth: d, nodes: s.nodes };
    if (Math.abs(r.score) > MATE - 1000 && d > 2) break;
    if (Date.now() - start > opts.timeMs * 0.55) break;
    await sleep(1);
    if (cancelled()) return null;
  }
  return best;
}

export const LEVELS: Record<Level, SearchOptions & { blunder: number }> = {
  easy: { timeMs: 120, maxDepth: 2, noise: 140, blunder: 0.18 },
  normal: { timeMs: 420, noise: 14, blunder: 0 },
  hard: { timeMs: 1800, noise: 4, blunder: 0 },
};

/** Pick a move for Claude at a difficulty level (async, UI-friendly). */
export async function chooseMove(pos: Position, level: Level, cancelled: () => boolean = () => false): Promise<SearchResult | null> {
  const cfg = LEVELS[level];
  if (cfg.blunder && Math.random() < cfg.blunder) {
    const legal = legalMoves(pos).filter((m) => !movePromo(m) || movePromo(m) === QUEEN);
    if (legal.length) {
      // Easy-mode blunder: a random move, but never pass up a mate in one.
      const r = await searchAsync(pos, { timeMs: 60, maxDepth: 1 }, cancelled);
      if (r && r.score > MATE - 1000) return r;
      return { move: legal[Math.floor(Math.random() * legal.length)]!, score: r?.score ?? 0, depth: 0, nodes: 0 };
    }
  }
  return searchAsync(pos, cfg, cancelled);
}

/** Synchronous variant (tests, tooling). */
export function chooseMoveSync(pos: Position, level: Level): SearchResult | null {
  return search(pos, LEVELS[level]);
}

/** Bonus helpers for the UI. */
export const isMateScore = (s: number) => Math.abs(s) > MATE - 1000;
export const mateIn = (s: number) => Math.ceil((MATE - Math.abs(s)) / 2);
