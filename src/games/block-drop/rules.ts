/**
 * Block Drop's engine rules: the pond, the pieces and everything that decides a run, as pure
 * functions that change a `PondRules` in place and report what happened as `RuleEvent`s.
 *
 * These rules are the engine port's own (synthesis §6.1, risk R9, DECISIONS D6). The legacy Ink game
 * keeps logic.ts; nothing here copies its guideline numbers:
 * - **The pond** is 12 cells wide and 18 deep (not the 10×20 well).
 * - **The randomiser** is a drought-weighted draw: every kind's weight is `(since + 1)²`, where
 *   `since` counts the draws since that kind last came. A long-missing piece becomes ever likelier,
 *   a piece that just came is rare, and there are no fixed bags.
 * - **Turning** tries our own short list of nudges (sideways, then up, then down), not a kick table.
 * - **Speed** is a table of whole 60 Hz frames per row (`FALL_FRAMES`); the pond gets deeper (a
 *   level) every 8 lines.
 * - **Scoring** pays `40 × n × (n + 1)` for n rows at once (80, 240, 480, 800) times the level, a
 *   chain bonus for clearing on consecutive pieces, and a clear-water bonus for emptying the pond.
 *
 * Everything counts frames and draws from the run's own sfc32 stream (`Rng`), so the same seed and
 * the same inputs replay the same run on every machine.
 */

import type { Rng } from '../../engine/contracts/index.js';

/** Pond size in cells. */
export const POND_W = 12;
export const POND_H = 18;
/** Number of piece kinds. */
export const KIND_COUNT = 7;
/** Pieces shown ahead of the falling one. */
export const QUEUE_LEN = 3;
/** Frames a grounded piece waits before it settles, and how often moving can restart that wait. */
export const LOCK_FRAMES = 30;
export const MAX_LOCK_RESETS = 12;
/** Frames the cleared rows take to evaporate before the pond closes over them. */
export const CLEAR_FRAMES = 20;
/** Lines per level. */
export const LINES_PER_LEVEL = 8;
/**
 * Frames per row of fall, by level (level 1 first; deeper levels use the last entry). Our own curve:
 * gentle for the first levels, steepening through the teens.
 */
export const FALL_FRAMES: readonly number[] = Object.freeze([50, 44, 39, 34, 30, 26, 23, 20, 17, 14, 12, 10, 8, 7, 6, 5, 4, 3, 2]);
/** Points for 0..4 rows cleared at once, before the level multiplier: 40 × n × (n + 1). */
export const CLEAR_POINTS: readonly number[] = Object.freeze([0, 80, 240, 480, 800]);
/** Chain bonus per consecutive clearing piece (times the chain length and the level). */
export const CHAIN_POINTS = 30;
/** Bonus for leaving the pond empty after a clear (times the level). */
export const CLEAN_POINTS = 500;
/** Starting `since` count of every kind (so the first draws are even). */
export const SINCE_START = 3;

/** A cell position. */
export interface Pt {
  readonly x: number;
  readonly y: number;
}

/** The falling piece: kind 0..6, rotation 0..3 (clockwise quarter turns), box top-left. */
export interface Piece {
  readonly kind: number;
  readonly rot: number;
  readonly x: number;
  readonly y: number;
}

/** The rules state. Plain data: the board is row-major, 0 for water and `kind + 1` for a settled cell. */
export interface PondRules {
  board: number[];
  piece: Piece | null;
  /** Kinds coming next, nearest first (QUEUE_LEN of them). */
  queue: number[];
  /** Draws since each kind last came (the randomiser's memory). */
  since: number[];
  /** The kind kept in the pocket, or -1. */
  pocket: number;
  /** The pocket was used by the falling piece (once per piece). */
  pocketUsed: boolean;
  score: number;
  lines: number;
  level: number;
  /** Consecutive pieces that cleared rows, minus one (-1: the last piece cleared nothing). */
  chain: number;
  /** Frames of fall gathered towards the next row. */
  fallAcc: number;
  /** Frames the piece has rested on something. */
  lockFrames: number;
  lockResets: number;
  /** The deepest row the piece's box has reached (moving lower restores the lock resets). */
  lowestY: number;
  /** Rows evaporating after a clear (sorted), and the frames they have been doing so. */
  clearing: number[];
  clearAge: number;
  /** Pieces dealt this run (the first is 1). */
  dealt: number;
  over: boolean;
}

/** What a rules call reports. */
export type RuleEvent =
  | { readonly type: 'move' }
  | { readonly type: 'rotate'; readonly nudged: boolean }
  | { readonly type: 'drop'; readonly rows: number; readonly hard: boolean }
  | { readonly type: 'lock'; readonly cells: readonly Pt[]; readonly kind: number }
  | { readonly type: 'clear'; readonly rows: readonly number[]; readonly points: number; readonly chain: number; readonly clean: boolean }
  | { readonly type: 'level'; readonly level: number }
  | { readonly type: 'pocket' }
  | { readonly type: 'spawn'; readonly kind: number }
  | { readonly type: 'over'; readonly at: Pt };

// ─── Shapes ──────────────────────────────────────────────────────────────────────────────────────

/** Rotation-0 cells of each kind inside its square box of side `n`. */
const BASE: readonly { readonly n: number; readonly cells: readonly (readonly [number, number])[] }[] = [
  { n: 4, cells: [[0, 1], [1, 1], [2, 1], [3, 1]] }, // the long one
  { n: 2, cells: [[0, 0], [1, 0], [0, 1], [1, 1]] }, // the square
  { n: 3, cells: [[1, 0], [0, 1], [1, 1], [2, 1]] }, // the tee
  { n: 3, cells: [[1, 0], [2, 0], [0, 1], [1, 1]] }, // the right-leaning step
  { n: 3, cells: [[0, 0], [1, 0], [1, 1], [2, 1]] }, // the left-leaning step
  { n: 3, cells: [[0, 0], [0, 1], [1, 1], [2, 1]] }, // the left hook
  { n: 3, cells: [[2, 0], [0, 1], [1, 1], [2, 1]] }, // the right hook
];

/** Box side of a kind. */
export function boxSize(kind: number): number {
  return BASE[kind]!.n;
}

const SHAPES: readonly (readonly (readonly Pt[])[])[] = BASE.map(({ n, cells }) => {
  const rots: Pt[][] = [];
  let pts: Pt[] = cells.map(([x, y]) => ({ x, y }));
  for (let r = 0; r < 4; r++) {
    rots.push(pts);
    pts = pts.map((p) => ({ x: n - 1 - p.y, y: p.x }));
  }
  return rots;
});

/** The cells of `kind` at rotation `rot`, relative to its box. */
export function shape(kind: number, rot: number): readonly Pt[] {
  return SHAPES[kind]![((rot % 4) + 4) % 4]!;
}

/** The piece's cells on the board. */
export function cellsOf(p: Piece): Pt[] {
  return shape(p.kind, p.rot).map((c) => ({ x: p.x + c.x, y: p.y + c.y }));
}

/** True when `p` overlaps a wall, the floor or a settled cell (rows above the pond are open). */
export function collides(board: readonly number[], p: Piece): boolean {
  for (const c of shape(p.kind, p.rot)) {
    const x = p.x + c.x;
    const y = p.y + c.y;
    if (x < 0 || x >= POND_W || y >= POND_H) return true;
    if (y >= 0 && board[y * POND_W + x] !== 0) return true;
  }
  return false;
}

/** Where a fresh piece of `kind` appears: centred, its top row on the pond's top row. */
export function spawnPiece(kind: number): Piece {
  const n = boxSize(kind);
  const top = Math.min(...shape(kind, 0).map((c) => c.y));
  return { kind, rot: 0, x: Math.floor((POND_W - n) / 2), y: -top };
}

/** The row the piece's box would land at if dropped now. */
export function landingY(board: readonly number[], p: Piece): number {
  let y = p.y;
  while (!collides(board, { ...p, y: y + 1 })) y++;
  return y;
}

/** Frames per row at `level`. */
export function fallFrames(level: number): number {
  const i = Math.max(1, Math.floor(level)) - 1;
  return FALL_FRAMES[Math.min(i, FALL_FRAMES.length - 1)]!;
}

/** Points for clearing `rows` rows at once at `level` (no chain or clean bonus). */
export function clearPoints(rows: number, level: number): number {
  return CLEAR_POINTS[Math.max(0, Math.min(4, rows))]! * level;
}

/**
 * Nudges tried, in order, when a turn does not fit where the piece is (dx right, dy down). A
 * counter-clockwise turn mirrors the sideways ones. The long piece may move two columns.
 */
export const NUDGES: readonly Pt[] = Object.freeze([
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: -1 },
  { x: 1, y: -1 },
  { x: -1, y: -1 },
  { x: 0, y: 1 },
]);
export const LONG_NUDGES: readonly Pt[] = Object.freeze([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: -1, y: 0 }, { x: 2, y: 0 }, { x: -2, y: 0 }, { x: 0, y: -1 }, { x: 0, y: 1 }]);

// ─── The randomiser ──────────────────────────────────────────────────────────────────────────────

/**
 * Draws the next kind: weight `(since + 1)²` each, so a kind missing for a while is ever likelier
 * and one that just came is rare. Updates `since`.
 */
export function drawKind(since: number[], rng: Rng): number {
  let total = 0;
  for (let k = 0; k < KIND_COUNT; k++) total += (since[k]! + 1) * (since[k]! + 1);
  let r = rng.int(total);
  let pick = KIND_COUNT - 1;
  for (let k = 0; k < KIND_COUNT; k++) {
    const w = (since[k]! + 1) * (since[k]! + 1);
    if (r < w) {
      pick = k;
      break;
    }
    r -= w;
  }
  for (let k = 0; k < KIND_COUNT; k++) since[k] = k === pick ? 0 : Math.min(since[k]! + 1, 99);
  return pick;
}

// ─── A run ───────────────────────────────────────────────────────────────────────────────────────

/** A fresh run at `level`, its first piece already falling. */
export function newPond(rng: Rng, level = 1): PondRules {
  const since = Array.from({ length: KIND_COUNT }, () => SINCE_START);
  const queue: number[] = [];
  for (let i = 0; i < QUEUE_LEN + 1; i++) queue.push(drawKind(since, rng));
  const first = queue.shift()!;
  const r: PondRules = {
    board: Array.from({ length: POND_W * POND_H }, () => 0),
    piece: null,
    queue,
    since,
    pocket: -1,
    pocketUsed: false,
    score: 0,
    lines: 0,
    level: Math.max(1, Math.floor(level)),
    chain: -1,
    fallAcc: 0,
    lockFrames: 0,
    lockResets: 0,
    lowestY: 0,
    clearing: [],
    clearAge: 0,
    dealt: 0,
    over: false,
  };
  place(r, first, []);
  return r;
}

/** True when the falling piece takes moves (not during a clear, not after the end). */
export function canAct(r: PondRules): boolean {
  return !r.over && r.piece !== null && r.clearing.length === 0;
}

function grounded(r: PondRules): boolean {
  return r.piece !== null && collides(r.board, { ...r.piece, y: r.piece.y + 1 });
}

/** After a successful move or turn: the lock wait restarts while resets last. */
function moved(r: PondRules): void {
  const p = r.piece!;
  if (p.y > r.lowestY) {
    r.lowestY = p.y;
    r.lockResets = 0;
  }
  if (grounded(r)) {
    if (r.lockResets < MAX_LOCK_RESETS) {
      r.lockFrames = 0;
      r.lockResets++;
    }
  } else {
    r.lockFrames = 0;
  }
}

/** Shifts the piece `dx` columns (one at a time, stopping at the first wall). Returns columns moved. */
export function shift(r: PondRules, dx: number, out: RuleEvent[]): number {
  if (!canAct(r) || dx === 0) return 0;
  const step = dx > 0 ? 1 : -1;
  let movedBy = 0;
  for (let i = 0; i < Math.abs(dx); i++) {
    const p = r.piece!;
    const np = { ...p, x: p.x + step };
    if (collides(r.board, np)) break;
    r.piece = np;
    movedBy += step;
    moved(r);
  }
  if (movedBy !== 0) out.push({ type: 'move' });
  return movedBy;
}

/** Turns the piece a quarter (1 clockwise, -1 counter-clockwise), nudging it if needed. */
export function turn(r: PondRules, dir: 1 | -1, out: RuleEvent[]): boolean {
  if (!canAct(r)) return false;
  const p = r.piece!;
  if (p.kind === 1) return false;
  const rot = (p.rot + dir + 4) % 4;
  const list = p.kind === 0 ? LONG_NUDGES : NUDGES;
  for (const n of list) {
    const np = { ...p, rot, x: p.x + n.x * dir, y: p.y + n.y };
    if (!collides(r.board, np)) {
      r.piece = np;
      moved(r);
      out.push({ type: 'rotate', nudged: n.x !== 0 || n.y !== 0 });
      return true;
    }
  }
  return false;
}

/** One row down by the player (one point). False when the piece already rests. */
export function softDrop(r: PondRules, out: RuleEvent[]): boolean {
  if (!canAct(r)) return false;
  const p = r.piece!;
  const np = { ...p, y: p.y + 1 };
  if (collides(r.board, np)) return false;
  r.piece = np;
  r.score += 1;
  r.fallAcc = 0;
  moved(r);
  out.push({ type: 'drop', rows: 1, hard: false });
  return true;
}

/** Drops the piece to its landing row (two points a row) and settles it at once. */
export function hardDrop(r: PondRules, rng: Rng, out: RuleEvent[]): void {
  if (!canAct(r)) return;
  const p = r.piece!;
  const y = landingY(r.board, p);
  r.piece = { ...p, y };
  r.score += 2 * (y - p.y);
  out.push({ type: 'drop', rows: y - p.y, hard: true });
  settle(r, rng, out);
}

/** Swaps the falling piece with the pocket (the next piece comes when the pocket was empty). */
export function usePocket(r: PondRules, rng: Rng, out: RuleEvent[]): boolean {
  if (!canAct(r) || r.pocketUsed) return false;
  const kind = r.piece!.kind;
  const from = r.pocket;
  r.pocket = kind;
  r.piece = null;
  out.push({ type: 'pocket' });
  if (from < 0) deal(r, rng, out);
  else place(r, from, out);
  r.pocketUsed = true;
  return true;
}

/** One 60 Hz frame of fall, lock wait and clearing. */
export function tick(r: PondRules, rng: Rng, out: RuleEvent[]): void {
  if (r.over) return;
  if (r.clearing.length > 0) {
    r.clearAge++;
    if (r.clearAge >= CLEAR_FRAMES) closeRows(r, rng, out);
    return;
  }
  if (r.piece === null) return;
  if (grounded(r)) {
    r.lockFrames++;
    if (r.lockFrames >= LOCK_FRAMES) settle(r, rng, out);
    return;
  }
  r.fallAcc++;
  if (r.fallAcc >= fallFrames(r.level)) {
    r.fallAcc = 0;
    r.piece = { ...r.piece, y: r.piece.y + 1 };
    moved(r);
  }
}

/** Full rows of the board, top to bottom. */
export function fullRows(board: readonly number[]): number[] {
  const rows: number[] = [];
  for (let y = 0; y < POND_H; y++) {
    let full = true;
    for (let x = 0; x < POND_W; x++) {
      if (board[y * POND_W + x] === 0) {
        full = false;
        break;
      }
    }
    if (full) rows.push(y);
  }
  return rows;
}

/** Settles the falling piece where it is, scores any rows it fills, and deals the next. */
function settle(r: PondRules, rng: Rng, out: RuleEvent[]): void {
  const p = r.piece;
  if (p === null) return;
  const cells = cellsOf(p);
  r.piece = null;
  r.fallAcc = 0;
  r.lockFrames = 0;
  let above = true;
  for (const c of cells) {
    if (c.y >= 0) {
      r.board[c.y * POND_W + c.x] = p.kind + 1;
      above = false;
    }
  }
  out.push({ type: 'lock', cells, kind: p.kind });
  if (above || cells.some((c) => c.y < 0)) {
    // Settled (partly) above the surface: the pond is full.
    const top = cells.reduce((a, c) => (c.y < a.y ? c : a), cells[0]!);
    r.over = true;
    out.push({ type: 'over', at: { x: top.x, y: Math.max(0, top.y) } });
    return;
  }
  const rows = fullRows(r.board);
  if (rows.length === 0) {
    r.chain = -1;
    deal(r, rng, out);
    return;
  }
  r.chain++;
  const before = r.level;
  let points = clearPoints(rows.length, r.level) + (r.chain > 0 ? CHAIN_POINTS * r.chain * r.level : 0);
  const clean = r.board.every((v, i) => v === 0 || rows.includes(Math.floor(i / POND_W)));
  if (clean) points += CLEAN_POINTS * r.level;
  r.score += points;
  r.lines += rows.length;
  r.clearing = rows;
  r.clearAge = 0;
  out.push({ type: 'clear', rows, points, chain: r.chain, clean });
  r.level = Math.max(r.level, 1 + Math.floor(r.lines / LINES_PER_LEVEL));
  if (r.level > before) out.push({ type: 'level', level: r.level });
}

/** Removes the evaporated rows (the rows above sink into their place) and deals the next piece. */
function closeRows(r: PondRules, rng: Rng, out: RuleEvent[]): void {
  const gone = new Set(r.clearing);
  const kept: number[] = [];
  for (let y = 0; y < POND_H; y++) if (!gone.has(y)) kept.push(...r.board.slice(y * POND_W, (y + 1) * POND_W));
  r.board = [...Array.from({ length: gone.size * POND_W }, () => 0), ...kept];
  r.clearing = [];
  r.clearAge = 0;
  deal(r, rng, out);
}

/** Takes the next kind from the queue (topping it up) and places it. */
function deal(r: PondRules, rng: Rng, out: RuleEvent[]): void {
  r.queue.push(drawKind(r.since, rng));
  const kind = r.queue.shift()!;
  place(r, kind, out);
}

/** Puts a fresh piece of `kind` at the top; the run ends when it cannot fit. */
function place(r: PondRules, kind: number, out: RuleEvent[]): void {
  const piece = spawnPiece(kind);
  r.piece = piece;
  r.pocketUsed = false;
  r.fallAcc = 0;
  r.lockFrames = 0;
  r.lockResets = 0;
  r.lowestY = piece.y;
  r.dealt++;
  out.push({ type: 'spawn', kind });
  if (collides(r.board, piece)) {
    r.over = true;
    const c = cellsOf(piece)[0]!;
    out.push({ type: 'over', at: { x: c.x, y: Math.max(0, c.y) } });
  }
}

/** Settled cells in the pond (for the bot and the stats). */
export function filledCount(board: readonly number[]): number {
  let n = 0;
  for (const v of board) if (v !== 0) n++;
  return n;
}
