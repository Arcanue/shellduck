/**
 * Chess rules: board representation, legal move generation, make/unmake, FEN, SAN,
 * game-ending conditions. Pure TypeScript, no React, no I/O.
 *
 * Squares are 0..63 with 0 = a8, 7 = h8, 56 = a1, 63 = h1 (FEN order).
 * Pieces are signed ints: positive = white, negative = black.
 * Moves are packed ints: from | to << 6 | promo << 12 | flags << 15.
 */

export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

export const WHITE = 1;
export const BLACK = -1;
export type Side = 1 | -1;

export const FLAG_EP = 1;
export const FLAG_CASTLE = 2;
export const FLAG_DOUBLE = 4;

export type Move = number;

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const moveFrom = (m: Move) => m & 63;
export const moveTo = (m: Move) => (m >> 6) & 63;
export const movePromo = (m: Move) => (m >> 12) & 7;
export const moveFlags = (m: Move) => (m >> 15) & 7;
export const encodeMove = (from: number, to: number, promo = 0, flags = 0): Move => from | (to << 6) | (promo << 12) | (flags << 15);

export const fileOf = (sq: number) => sq & 7;
export const rowOf = (sq: number) => sq >> 3;
export const sqName = (sq: number) => 'abcdefgh'[sq & 7] + String(8 - (sq >> 3));
export function parseSq(s: string): number {
  if (!/^[a-h][1-8]$/.test(s)) return -1;
  return (8 - Number(s[1])) * 8 + (s.charCodeAt(0) - 97);
}

const PIECE_CHARS = ' pnbrqk';
export const PIECE_LETTER = ['', '', 'N', 'B', 'R', 'Q', 'K'];
export const PIECE_NAME = ['', 'pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];

// ---------------------------------------------------------------------------
// Precomputed attack tables
// ---------------------------------------------------------------------------

function onBoard(r: number, f: number) {
  return r >= 0 && r < 8 && f >= 0 && f < 8;
}

function stepTargets(deltas: [number, number][]): number[][] {
  const out: number[][] = [];
  for (let sq = 0; sq < 64; sq++) {
    const r = sq >> 3;
    const f = sq & 7;
    const list: number[] = [];
    for (const [dr, df] of deltas) if (onBoard(r + dr, f + df)) list.push((r + dr) * 8 + f + df);
    out.push(list);
  }
  return out;
}

export const KNIGHT_TARGETS = stepTargets([
  [-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1],
]);
export const KING_TARGETS = stepTargets([
  [-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1],
]);
/** PAWN_ATTACKS[0] = squares a white pawn on sq attacks, [1] = black pawn. */
export const PAWN_ATTACKS = [stepTargets([[-1, -1], [-1, 1]]), stepTargets([[1, -1], [1, 1]])];

const DIRS: [number, number][] = [
  [-1, 0], [1, 0], [0, 1], [0, -1], // rook-like
  [-1, 1], [-1, -1], [1, 1], [1, -1], // bishop-like
];
/** RAYS[dir][sq] = squares from sq outward in that direction. */
export const RAYS: number[][][] = DIRS.map(([dr, df]) => {
  const out: number[][] = [];
  for (let sq = 0; sq < 64; sq++) {
    const list: number[] = [];
    let r = (sq >> 3) + dr;
    let f = (sq & 7) + df;
    while (onBoard(r, f)) {
      list.push(r * 8 + f);
      r += dr;
      f += df;
    }
    out.push(list);
  }
  return out;
});

// Castling rights: 1 = white O-O, 2 = white O-O-O, 4 = black O-O, 8 = black O-O-O.
const CASTLE_MASK = new Array(64).fill(15);
CASTLE_MASK[56] = 15 & ~2; // a1
CASTLE_MASK[60] = 15 & ~3; // e1
CASTLE_MASK[63] = 15 & ~1; // h1
CASTLE_MASK[0] = 15 & ~8; // a8
CASTLE_MASK[4] = 15 & ~12; // e8
CASTLE_MASK[7] = 15 & ~4; // h8

// ---------------------------------------------------------------------------
// Zobrist hashing (two 32-bit halves → 64-bit key)
// ---------------------------------------------------------------------------

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) | 0;
  };
}
const rnd = mulberry32(0xc4e55);
const zTable = (n: number) => Int32Array.from({ length: n }, () => rnd());
// Piece index: (type - 1) + (black ? 6 : 0); 12 × 64 squares.
const Z_PIECE_LO = zTable(12 * 64);
const Z_PIECE_HI = zTable(12 * 64);
const Z_CASTLE_LO = zTable(16);
const Z_CASTLE_HI = zTable(16);
const Z_EP_LO = zTable(8);
const Z_EP_HI = zTable(8);
const Z_SIDE_LO = rnd();
const Z_SIDE_HI = rnd();
const zIdx = (p: number, sq: number) => ((p > 0 ? p - 1 : -p + 5) << 6) | sq;

interface Undo {
  move: Move;
  captured: number;
  castling: number;
  ep: number;
  half: number;
  hlo: number;
  hhi: number;
}

// ---------------------------------------------------------------------------
// Position
// ---------------------------------------------------------------------------

export class Position {
  b = new Int8Array(64);
  turn: Side = WHITE;
  castling = 0;
  /** En passant target square or -1. */
  ep = -1;
  half = 0;
  full = 1;
  /** King squares: [white, black]. */
  kings = [60, 4];
  hlo = 0;
  hhi = 0;
  stack: Undo[] = [];

  static fromFen(fen: string): Position {
    const p = new Position();
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 2) throw new Error(`Bad FEN: ${fen}`);
    const rows = parts[0]!.split('/');
    if (rows.length !== 8) throw new Error(`Bad FEN board: ${fen}`);
    rows.forEach((row, r) => {
      let f = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) f += Number(ch);
        else {
          const t = PIECE_CHARS.indexOf(ch.toLowerCase());
          if (t <= 0 || f > 7) throw new Error(`Bad FEN piece: ${ch}`);
          const piece = ch === ch.toUpperCase() ? t : -t;
          p.b[r * 8 + f] = piece;
          if (t === KING) p.kings[piece > 0 ? 0 : 1] = r * 8 + f;
          f++;
        }
      }
      if (f !== 8) throw new Error(`Bad FEN row: ${row}`);
    });
    p.turn = parts[1] === 'b' ? BLACK : WHITE;
    const c = parts[2] ?? '-';
    p.castling = (c.includes('K') ? 1 : 0) | (c.includes('Q') ? 2 : 0) | (c.includes('k') ? 4 : 0) | (c.includes('q') ? 8 : 0);
    p.ep = parts[3] && parts[3] !== '-' ? parseSq(parts[3]) : -1;
    p.half = Number(parts[4] ?? 0) || 0;
    p.full = Number(parts[5] ?? 1) || 1;
    p.rehash();
    return p;
  }

  static start(): Position {
    return Position.fromFen(START_FEN);
  }

  clone(): Position {
    const p = new Position();
    p.b = this.b.slice();
    p.turn = this.turn;
    p.castling = this.castling;
    p.ep = this.ep;
    p.half = this.half;
    p.full = this.full;
    p.kings = [...this.kings];
    p.hlo = this.hlo;
    p.hhi = this.hhi;
    p.stack = this.stack.slice();
    return p;
  }

  fen(): string {
    const rows: string[] = [];
    for (let r = 0; r < 8; r++) {
      let s = '';
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        const p = this.b[r * 8 + f]!;
        if (!p) {
          empty++;
          continue;
        }
        if (empty) s += empty;
        empty = 0;
        const ch = PIECE_CHARS[Math.abs(p)]!;
        s += p > 0 ? ch.toUpperCase() : ch;
      }
      if (empty) s += empty;
      rows.push(s);
    }
    const c = (this.castling & 1 ? 'K' : '') + (this.castling & 2 ? 'Q' : '') + (this.castling & 4 ? 'k' : '') + (this.castling & 8 ? 'q' : '');
    return `${rows.join('/')} ${this.turn === WHITE ? 'w' : 'b'} ${c || '-'} ${this.ep >= 0 ? sqName(this.ep) : '-'} ${this.half} ${this.full}`;
  }

  /** The ep square only counts for the hash when a pawn can actually capture there. */
  private epHashable(): boolean {
    if (this.ep < 0) return false;
    const pawn = PAWN * this.turn;
    // Squares from which a pawn of the side to move could capture onto ep.
    for (const s of PAWN_ATTACKS[this.turn === WHITE ? 1 : 0]![this.ep]!) if (this.b[s] === pawn) return true;
    return false;
  }

  rehash(): void {
    let lo = 0;
    let hi = 0;
    for (let sq = 0; sq < 64; sq++) {
      const p = this.b[sq]!;
      if (p) {
        lo ^= Z_PIECE_LO[zIdx(p, sq)]!;
        hi ^= Z_PIECE_HI[zIdx(p, sq)]!;
      }
    }
    lo ^= Z_CASTLE_LO[this.castling]!;
    hi ^= Z_CASTLE_HI[this.castling]!;
    if (this.epHashable()) {
      lo ^= Z_EP_LO[this.ep & 7]!;
      hi ^= Z_EP_HI[this.ep & 7]!;
    }
    if (this.turn === BLACK) {
      lo ^= Z_SIDE_LO;
      hi ^= Z_SIDE_HI;
    }
    this.hlo = lo;
    this.hhi = hi;
  }

  private toggle(p: number, sq: number) {
    const i = zIdx(p, sq);
    this.hlo ^= Z_PIECE_LO[i]!;
    this.hhi ^= Z_PIECE_HI[i]!;
  }

  /** Make a (pseudo-legal) move. Use `legalMoves` to get legal ones. */
  make(m: Move): void {
    const from = m & 63;
    const to = (m >> 6) & 63;
    const promo = (m >> 12) & 7;
    const flags = (m >> 15) & 7;
    const b = this.b;
    const piece = b[from]!;
    const turn = this.turn;
    let captured = b[to]!;
    this.stack.push({ move: m, captured: 0, castling: this.castling, ep: this.ep, half: this.half, hlo: this.hlo, hhi: this.hhi });

    if (this.epHashable()) {
      this.hlo ^= Z_EP_LO[this.ep & 7]!;
      this.hhi ^= Z_EP_HI[this.ep & 7]!;
    }
    this.hlo ^= Z_CASTLE_LO[this.castling]!;
    this.hhi ^= Z_CASTLE_HI[this.castling]!;

    if (flags & FLAG_EP) {
      const capSq = to + (turn === WHITE ? 8 : -8);
      captured = b[capSq]!;
      b[capSq] = 0;
      this.toggle(captured, capSq);
    } else if (captured) {
      this.toggle(captured, to);
    }
    this.stack[this.stack.length - 1]!.captured = captured;

    b[from] = 0;
    this.toggle(piece, from);
    const placed = promo ? promo * turn : piece;
    b[to] = placed;
    this.toggle(placed, to);

    if (flags & FLAG_CASTLE) {
      const kingSide = (to & 7) === 6;
      const rFrom = kingSide ? to + 1 : to - 2;
      const rTo = kingSide ? to - 1 : to + 1;
      const rook = b[rFrom]!;
      b[rFrom] = 0;
      b[rTo] = rook;
      this.toggle(rook, rFrom);
      this.toggle(rook, rTo);
    }
    if (piece === KING * turn) this.kings[turn === WHITE ? 0 : 1] = to;

    this.castling &= CASTLE_MASK[from] & CASTLE_MASK[to];
    this.ep = flags & FLAG_DOUBLE ? (from + to) >> 1 : -1;
    this.half = piece === PAWN * turn || captured ? 0 : this.half + 1;
    if (turn === BLACK) this.full++;
    this.turn = -turn as Side;

    this.hlo ^= Z_SIDE_LO ^ Z_CASTLE_LO[this.castling]!;
    this.hhi ^= Z_SIDE_HI ^ Z_CASTLE_HI[this.castling]!;
    if (this.epHashable()) {
      this.hlo ^= Z_EP_LO[this.ep & 7]!;
      this.hhi ^= Z_EP_HI[this.ep & 7]!;
    }
  }

  /** Take back the last move (made with `make`). */
  unmake(): void {
    const u = this.stack.pop();
    if (!u) return;
    const m = u.move;
    const turn = -this.turn as Side; // side that made the move
    this.turn = turn;
    this.castling = u.castling;
    this.ep = u.ep;
    this.half = u.half;
    this.hlo = u.hlo;
    this.hhi = u.hhi;
    if (turn === BLACK) this.full--;
    if (m === 0) return; // null move

    const from = m & 63;
    const to = (m >> 6) & 63;
    const promo = (m >> 12) & 7;
    const flags = (m >> 15) & 7;
    const b = this.b;
    const moved = promo ? PAWN * turn : b[to]!;
    b[from] = moved;
    if (flags & FLAG_EP) {
      b[to] = 0;
      b[to + (turn === WHITE ? 8 : -8)] = u.captured;
    } else {
      b[to] = u.captured;
    }
    if (flags & FLAG_CASTLE) {
      const kingSide = (to & 7) === 6;
      const rFrom = kingSide ? to + 1 : to - 2;
      const rTo = kingSide ? to - 1 : to + 1;
      b[rFrom] = b[rTo]!;
      b[rTo] = 0;
    }
    if (moved === KING * turn) this.kings[turn === WHITE ? 0 : 1] = from;
  }

  /** Pass the turn (for null-move pruning in the engine). */
  makeNull(): void {
    this.stack.push({ move: 0, captured: 0, castling: this.castling, ep: this.ep, half: this.half, hlo: this.hlo, hhi: this.hhi });
    if (this.epHashable()) {
      this.hlo ^= Z_EP_LO[this.ep & 7]!;
      this.hhi ^= Z_EP_HI[this.ep & 7]!;
    }
    this.ep = -1;
    this.half++;
    if (this.turn === BLACK) this.full++;
    this.turn = -this.turn as Side;
    this.hlo ^= Z_SIDE_LO;
    this.hhi ^= Z_SIDE_HI;
  }

  /** Is `sq` attacked by any piece of side `by`? */
  attacked(sq: number, by: Side): boolean {
    const b = this.b;
    // Pawns: look from sq the way an enemy pawn would capture "backwards".
    const pawn = PAWN * by;
    for (const s of PAWN_ATTACKS[by === WHITE ? 1 : 0]![sq]!) if (b[s] === pawn) return true;
    const knight = KNIGHT * by;
    for (const s of KNIGHT_TARGETS[sq]!) if (b[s] === knight) return true;
    const king = KING * by;
    for (const s of KING_TARGETS[sq]!) if (b[s] === king) return true;
    const queen = QUEEN * by;
    const rook = ROOK * by;
    const bishop = BISHOP * by;
    for (let d = 0; d < 8; d++) {
      const slider = d < 4 ? rook : bishop;
      const ray = RAYS[d]![sq]!;
      for (let i = 0; i < ray.length; i++) {
        const p = b[ray[i]!]!;
        if (!p) continue;
        if (p === slider || p === queen) return true;
        break;
      }
    }
    return false;
  }

  inCheck(side: Side = this.turn): boolean {
    return this.attacked(this.kings[side === WHITE ? 0 : 1]!, -side as Side);
  }

  /** Number of earlier occurrences of the current position (same side to move). */
  repetitions(): number {
    let n = 0;
    const st = this.stack;
    const limit = Math.max(0, st.length - this.half);
    for (let i = st.length - 2; i >= limit; i -= 2) {
      const u = st[i]!;
      if (u.hlo === this.hlo && u.hhi === this.hhi) n++;
    }
    return n;
  }

  lastMove(): Move | null {
    const u = this.stack[this.stack.length - 1];
    return u && u.move ? u.move : null;
  }

  /** Pieces captured so far, as signed piece codes (in capture order). */
  capturedPieces(): number[] {
    return this.stack.filter((u) => u.captured).map((u) => u.captured);
  }
}

// ---------------------------------------------------------------------------
// Move generation
// ---------------------------------------------------------------------------

/** Pseudo-legal moves (may leave own king in check). `capturesOnly` also keeps promotions. */
export function generateMoves(pos: Position, out: Move[] = [], capturesOnly = false): Move[] {
  const b = pos.b;
  const turn = pos.turn;
  const fwd = turn === WHITE ? -8 : 8;
  const startRow = turn === WHITE ? 6 : 1;
  const promoRow = turn === WHITE ? 0 : 7;
  const pawnAttacks = PAWN_ATTACKS[turn === WHITE ? 0 : 1]!;

  for (let from = 0; from < 64; from++) {
    const p = b[from]! * turn;
    if (p <= 0) continue;
    switch (p) {
      case PAWN: {
        const one = from + fwd;
        if (b[one] === 0) {
          if (one >> 3 === promoRow) {
            out.push(encodeMove(from, one, QUEEN));
            if (!capturesOnly) {
              out.push(encodeMove(from, one, ROOK));
              out.push(encodeMove(from, one, BISHOP));
              out.push(encodeMove(from, one, KNIGHT));
            }
          } else if (!capturesOnly) {
            out.push(encodeMove(from, one));
            if (from >> 3 === startRow && b[one + fwd] === 0) out.push(encodeMove(from, one + fwd, 0, FLAG_DOUBLE));
          }
        }
        for (const to of pawnAttacks[from]!) {
          if (b[to]! * turn < 0) {
            if (to >> 3 === promoRow) {
              out.push(encodeMove(from, to, QUEEN));
              out.push(encodeMove(from, to, ROOK));
              out.push(encodeMove(from, to, BISHOP));
              out.push(encodeMove(from, to, KNIGHT));
            } else out.push(encodeMove(from, to));
          } else if (to === pos.ep) out.push(encodeMove(from, to, 0, FLAG_EP));
        }
        break;
      }
      case KNIGHT:
      case KING: {
        const targets = (p === KNIGHT ? KNIGHT_TARGETS : KING_TARGETS)[from]!;
        for (const to of targets) {
          const t = b[to]! * turn;
          if (t > 0) continue;
          if (capturesOnly && t === 0) continue;
          out.push(encodeMove(from, to));
        }
        break;
      }
      default: {
        const d0 = p === BISHOP ? 4 : 0;
        const d1 = p === ROOK ? 4 : 8;
        for (let d = d0; d < d1; d++) {
          const ray = RAYS[d]![from]!;
          for (let i = 0; i < ray.length; i++) {
            const to = ray[i]!;
            const t = b[to]! * turn;
            if (t > 0) break;
            if (t < 0) {
              out.push(encodeMove(from, to));
              break;
            }
            if (!capturesOnly) out.push(encodeMove(from, to));
          }
        }
      }
    }
  }

  if (!capturesOnly && pos.castling) {
    const them = -turn as Side;
    if (turn === WHITE && pos.kings[0] === 60 && b[60] === KING) {
      if (pos.castling & 1 && !b[61] && !b[62] && b[63] === ROOK && !pos.attacked(60, them) && !pos.attacked(61, them) && !pos.attacked(62, them))
        out.push(encodeMove(60, 62, 0, FLAG_CASTLE));
      if (pos.castling & 2 && !b[59] && !b[58] && !b[57] && b[56] === ROOK && !pos.attacked(60, them) && !pos.attacked(59, them) && !pos.attacked(58, them))
        out.push(encodeMove(60, 58, 0, FLAG_CASTLE));
    } else if (turn === BLACK && pos.kings[1] === 4 && b[4] === -KING) {
      if (pos.castling & 4 && !b[5] && !b[6] && b[7] === -ROOK && !pos.attacked(4, them) && !pos.attacked(5, them) && !pos.attacked(6, them))
        out.push(encodeMove(4, 6, 0, FLAG_CASTLE));
      if (pos.castling & 8 && !b[3] && !b[2] && !b[1] && b[0] === -ROOK && !pos.attacked(4, them) && !pos.attacked(3, them) && !pos.attacked(2, them))
        out.push(encodeMove(4, 2, 0, FLAG_CASTLE));
    }
  }
  return out;
}

/** Fully legal moves for the side to move. */
export function legalMoves(pos: Position): Move[] {
  const mover = pos.turn;
  const out: Move[] = [];
  for (const m of generateMoves(pos)) {
    pos.make(m);
    if (!pos.inCheck(mover)) out.push(m);
    pos.unmake();
  }
  return out;
}

export function perft(pos: Position, depth: number): number {
  if (depth === 0) return 1;
  const moves = legalMoves(pos);
  if (depth === 1) return moves.length;
  let n = 0;
  for (const m of moves) {
    pos.make(m);
    n += perft(pos, depth - 1);
    pos.unmake();
  }
  return n;
}

export function isCapture(pos: Position, m: Move): boolean {
  return pos.b[moveTo(m)] !== 0 || (moveFlags(m) & FLAG_EP) !== 0;
}

/** Piece that a move captures (signed), or 0. */
export function capturedBy(pos: Position, m: Move): number {
  if (moveFlags(m) & FLAG_EP) return -PAWN * pos.turn;
  return pos.b[moveTo(m)]!;
}

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------

export type EndReason = 'checkmate' | 'stalemate' | 'fifty' | 'repetition' | 'insufficient';
export interface Status {
  over: boolean;
  reason?: EndReason;
  /** Winning side, or 0 for a draw. */
  winner?: Side | 0;
  check: boolean;
}

export function insufficientMaterial(pos: Position): boolean {
  const minors: { type: number; sq: number }[] = [];
  for (let sq = 0; sq < 64; sq++) {
    const t = Math.abs(pos.b[sq]!);
    if (!t || t === KING) continue;
    if (t === PAWN || t === ROOK || t === QUEEN) return false;
    minors.push({ type: t, sq });
    if (minors.length > 2 && minors.some((x) => x.type === KNIGHT)) return false;
  }
  if (minors.length <= 1) return true;
  // Only bishops, all on the same square color: no mate possible.
  if (minors.every((x) => x.type === BISHOP)) {
    const shade = (sq: number) => ((sq >> 3) + (sq & 7)) & 1;
    return minors.every((x) => shade(x.sq) === shade(minors[0]!.sq));
  }
  return false;
}

export function gameStatus(pos: Position): Status {
  const check = pos.inCheck();
  if (legalMoves(pos).length === 0) {
    return check ? { over: true, reason: 'checkmate', winner: -pos.turn as Side, check } : { over: true, reason: 'stalemate', winner: 0, check };
  }
  if (insufficientMaterial(pos)) return { over: true, reason: 'insufficient', winner: 0, check };
  if (pos.half >= 100) return { over: true, reason: 'fifty', winner: 0, check };
  if (pos.repetitions() >= 2) return { over: true, reason: 'repetition', winner: 0, check };
  return { over: false, check };
}

// ---------------------------------------------------------------------------
// SAN
// ---------------------------------------------------------------------------

/** SAN without the check suffix, given the full legal move list. */
function sanBase(pos: Position, m: Move, legal: Move[]): string {
  const from = moveFrom(m);
  const to = moveTo(m);
  const flags = moveFlags(m);
  if (flags & FLAG_CASTLE) return (to & 7) === 6 ? 'O-O' : 'O-O-O';
  const type = Math.abs(pos.b[from]!);
  const cap = isCapture(pos, m);
  const promo = movePromo(m);
  if (type === PAWN) {
    return (cap ? 'abcdefgh'[from & 7] + 'x' : '') + sqName(to) + (promo ? '=' + PIECE_LETTER[promo] : '');
  }
  let dis = '';
  const rivals = legal.filter((o) => o !== m && moveTo(o) === to && moveFrom(o) !== from && Math.abs(pos.b[moveFrom(o)]!) === type);
  if (rivals.length) {
    const sameFile = rivals.some((o) => (moveFrom(o) & 7) === (from & 7));
    const sameRank = rivals.some((o) => moveFrom(o) >> 3 === from >> 3);
    if (!sameFile) dis = 'abcdefgh'[from & 7]!;
    else if (!sameRank) dis = String(8 - (from >> 3));
    else dis = sqName(from);
  }
  return PIECE_LETTER[type] + dis + (cap ? 'x' : '') + sqName(to);
}

function checkSuffix(pos: Position, m: Move): string {
  pos.make(m);
  let s = '';
  if (pos.inCheck()) s = legalMoves(pos).length === 0 ? '#' : '+';
  pos.unmake();
  return s;
}

export function moveToSan(pos: Position, m: Move, legal: Move[] = legalMoves(pos)): string {
  return sanBase(pos, m, legal) + checkSuffix(pos, m);
}

/** All legal moves with their SAN, in generation order. */
export function sanMoves(pos: Position): { move: Move; san: string }[] {
  const legal = legalMoves(pos);
  return legal.map((m) => ({ move: m, san: moveToSan(pos, m, legal) }));
}

const normSan = (s: string) =>
  s
    .trim()
    .replace(/[+#!?]+$/g, '')
    .replace(/0/g, 'O')
    .replace(/e\.p\.?$/i, '')
    .replace(/=/g, '')
    .trim();

/** Parse SAN (lenient: optional +/#, 0-0, missing '=', UCI like e7e8q). Null if illegal or ambiguous. */
export function sanToMove(pos: Position, input: string): Move | null {
  const legal = legalMoves(pos);
  const want = normSan(input);
  if (!want) return null;
  const withSan = legal.map((m) => ({ m, s: normSan(sanBase(pos, m, legal)) }));
  const exact = withSan.filter((x) => x.s === want);
  if (exact.length === 1) return exact[0]!.m;
  // UCI fallback: e2e4, e7e8q
  const uci = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(input.trim());
  if (uci) {
    const from = parseSq(uci[1]!.toLowerCase());
    const to = parseSq(uci[2]!.toLowerCase());
    const promo = uci[3] ? ' pnbrqk'.indexOf(uci[3].toLowerCase()) : 0;
    const hit = legal.filter((m) => moveFrom(m) === from && moveTo(m) === to && movePromo(m) === (promo || (movePromo(m) ? QUEEN : 0)));
    if (hit.length >= 1) return hit[0]!;
  }
  const loose = withSan.filter((x) => x.s.toLowerCase() === want.toLowerCase());
  if (loose.length === 1) return loose[0]!.m;
  return null;
}

/** Plain-text board with coordinates (white at the bottom). Uppercase = white. */
export function asciiBoard(pos: Position): string {
  const lines: string[] = [];
  for (let r = 0; r < 8; r++) {
    let s = `${8 - r} `;
    for (let f = 0; f < 8; f++) {
      const p = pos.b[r * 8 + f]!;
      const ch = p ? PIECE_CHARS[Math.abs(p)]! : '.';
      s += ' ' + (p > 0 ? ch.toUpperCase() : ch);
    }
    lines.push(s);
  }
  lines.push('   a b c d e f g h');
  return lines.join('\n');
}

/** Material in pawns (P1 N3 B3 R5 Q9), white minus black. */
export function materialBalance(pos: Position): number {
  const v = [0, 1, 3, 3, 5, 9, 0];
  let s = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = pos.b[sq]!;
    if (p) s += Math.sign(p) * v[Math.abs(p)]!;
  }
  return s;
}
