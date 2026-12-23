/** Pure Block Drop rules: 7-bag, SRS-style rotation with kicks, lock delay, scoring. */

export type Kind = 'I' | 'O' | 'T' | 'S' | 'Z' | 'J' | 'L';
export const KINDS: Kind[] = ['I', 'O', 'T', 'S', 'Z', 'J', 'L'];
export const W = 10;
export const H = 20;
export const LOCK_DELAY_MS = 500;
export const MAX_LOCK_RESETS = 15;
export const NEXT_COUNT = 3;
export type Rng = () => number;
export type Cell = Kind | null;
export type Board = Cell[][];

export interface Pt {
  x: number;
  y: number;
}
export interface Piece {
  kind: Kind;
  rot: number; // 0..3
  x: number; // top-left of the piece box
  y: number;
}

// Rotation-0 cells inside the SRS bounding box.
const BASE: Record<Kind, { n: number; cells: [number, number][] }> = {
  I: { n: 4, cells: [[0, 1], [1, 1], [2, 1], [3, 1]] },
  O: { n: 4, cells: [[1, 0], [2, 0], [1, 1], [2, 1]] },
  T: { n: 3, cells: [[1, 0], [0, 1], [1, 1], [2, 1]] },
  S: { n: 3, cells: [[1, 0], [2, 0], [0, 1], [1, 1]] },
  Z: { n: 3, cells: [[0, 0], [1, 0], [1, 1], [2, 1]] },
  J: { n: 3, cells: [[0, 0], [0, 1], [1, 1], [2, 1]] },
  L: { n: 3, cells: [[2, 0], [0, 1], [1, 1], [2, 1]] },
};

const shapeCache = new Map<string, Pt[]>();
/** Cells of a piece in its box for a rotation (clockwise steps). */
export function shape(kind: Kind, rot: number): Pt[] {
  const r = ((rot % 4) + 4) % 4;
  const key = kind + r;
  const hit = shapeCache.get(key);
  if (hit) return hit;
  const { n, cells } = BASE[kind];
  let pts: Pt[] = cells.map(([x, y]) => ({ x, y }));
  if (kind !== 'O') {
    for (let i = 0; i < r; i++) pts = pts.map((p) => ({ x: n - 1 - p.y, y: p.x }));
  }
  shapeCache.set(key, pts);
  return pts;
}

// SRS kick data (x right, y UP in the tables; flipped when applied).
type Kicks = [number, number][];
const JLSTZ: Record<string, Kicks> = {
  '01': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '10': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '12': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '21': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '23': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  '32': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '30': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '03': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
};
const IKICKS: Record<string, Kicks> = {
  '01': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '10': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '12': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
  '21': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '23': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '32': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '30': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '03': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
};

export interface BDState {
  board: Board;
  queue: Kind[];
  piece: Piece | null;
  hold: Kind | null;
  canHold: boolean;
  score: number;
  lines: number;
  level: number;
  combo: number;
  b2b: boolean;
  over: boolean;
  /** Full rows waiting to be collapsed (line-clear animation). */
  clearing: number[] | null;
  gravAcc: number;
  lockMs: number;
  lockResets: number;
  lowestY: number;
  /** Info about the most recent lock, for pop-ups. `id` increments each time. */
  last: { id: number; lines: number; points: number; b2b: boolean; combo: number; label: string } | null;
}

export const emptyBoard = (): Board => Array.from({ length: H }, () => Array<Cell>(W).fill(null));

export function shuffled(rng: Rng): Kind[] {
  const a = [...KINDS];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Keep the queue topped up with whole bags. */
export function refill(queue: Kind[], rng: Rng, min = 8): Kind[] {
  const q = [...queue];
  while (q.length < min) q.push(...shuffled(rng));
  return q;
}

export function spawnPiece(kind: Kind): Piece {
  return { kind, rot: 0, x: 3, y: kind === 'I' ? -1 : 0 };
}

export function cellsOf(p: Piece): Pt[] {
  return shape(p.kind, p.rot).map((c) => ({ x: p.x + c.x, y: p.y + c.y }));
}

export function collides(board: Board, p: Piece): boolean {
  for (const c of cellsOf(p)) {
    if (c.x < 0 || c.x >= W || c.y >= H) return true;
    if (c.y >= 0 && board[c.y]![c.x]) return true;
  }
  return false;
}

export function newGame(rng: Rng = Math.random, startLevel = 1): BDState {
  const queue = refill([], rng);
  const first = queue.shift()!;
  return {
    board: emptyBoard(),
    queue,
    piece: spawnPiece(first),
    hold: null,
    canHold: true,
    score: 0,
    lines: 0,
    level: startLevel,
    combo: -1,
    b2b: false,
    over: false,
    clearing: null,
    gravAcc: 0,
    lockMs: 0,
    lockResets: 0,
    lowestY: 0,
    last: null,
  };
}

/** Milliseconds per row of gravity. */
export function gravityMs(level: number): number {
  const l = Math.min(Math.max(level, 1), 20);
  return Math.max(1, 1000 * Math.pow(0.8 - (l - 1) * 0.007, l - 1));
}

export function ghostY(board: Board, p: Piece): number {
  let q = p;
  while (!collides(board, { ...q, y: q.y + 1 })) q = { ...q, y: q.y + 1 };
  return q.y;
}

const grounded = (s: BDState) => !!s.piece && collides(s.board, { ...s.piece, y: s.piece.y + 1 });

/** After a successful move/rotation: manage the lock-delay timer. */
function afterMove(s: BDState): BDState {
  const p = s.piece!;
  let { lockMs, lockResets, lowestY } = s;
  if (p.y > lowestY) {
    lowestY = p.y;
    lockResets = 0;
  }
  if (grounded({ ...s, piece: p })) {
    if (lockResets < MAX_LOCK_RESETS) {
      lockMs = 0;
      lockResets++;
    }
  } else {
    lockMs = 0;
  }
  return { ...s, lockMs, lockResets, lowestY };
}

export function canAct(s: BDState): boolean {
  return !s.over && !s.clearing && !!s.piece;
}

export function move(s: BDState, dx: number): BDState {
  if (!canAct(s)) return s;
  const np = { ...s.piece!, x: s.piece!.x + dx };
  if (collides(s.board, np)) return s;
  return afterMove({ ...s, piece: np });
}

/** Rotate with SRS wall kicks. dir: 1 = clockwise, -1 = counter-clockwise. */
export function rotate(s: BDState, dir: 1 | -1): BDState {
  if (!canAct(s)) return s;
  const p = s.piece!;
  if (p.kind === 'O') return s;
  const to = (p.rot + dir + 4) % 4;
  const table = p.kind === 'I' ? IKICKS : JLSTZ;
  for (const [kx, ky] of table[`${p.rot}${to}`]!) {
    const np = { ...p, rot: to, x: p.x + kx, y: p.y - ky };
    if (!collides(s.board, np)) return afterMove({ ...s, piece: np });
  }
  return s;
}

export function softDrop(s: BDState): BDState {
  if (!canAct(s)) return s;
  const np = { ...s.piece!, y: s.piece!.y + 1 };
  if (collides(s.board, np)) return s;
  return afterMove({ ...s, piece: np, score: s.score + 1, gravAcc: 0 });
}

export function hardDrop(s: BDState, rng: Rng = Math.random): BDState {
  if (!canAct(s)) return s;
  const p = s.piece!;
  const gy = ghostY(s.board, p);
  return lock({ ...s, piece: { ...p, y: gy }, score: s.score + 2 * (gy - p.y) }, rng);
}

export function holdPiece(s: BDState, rng: Rng = Math.random): BDState {
  if (!canAct(s) || !s.canHold) return s;
  const kind = s.piece!.kind;
  if (s.hold === null) {
    const next = spawn({ ...s, hold: kind, piece: null }, rng);
    return { ...next, canHold: false };
  }
  const swapped = spawnKind({ ...s, hold: kind }, s.hold);
  return { ...swapped, canHold: false };
}

function spawnKind(s: BDState, kind: Kind): BDState {
  const piece = spawnPiece(kind);
  const over = collides(s.board, piece);
  return { ...s, piece, over, canHold: true, gravAcc: 0, lockMs: 0, lockResets: 0, lowestY: piece.y };
}

/** Take the next piece from the queue. Sets `over` if it overlaps (block out). */
export function spawn(s: BDState, rng: Rng = Math.random): BDState {
  const queue = refill(s.queue, rng);
  const kind = queue.shift()!;
  return spawnKind({ ...s, queue }, kind);
}

const LINE_POINTS = [0, 100, 300, 500, 800];
const LABELS = ['', 'SINGLE', 'DOUBLE', 'TRIPLE', 'QUAD!'];

export function fullRows(board: Board): number[] {
  const rows: number[] = [];
  board.forEach((r, y) => {
    if (r.every(Boolean)) rows.push(y);
  });
  return rows;
}

/** Merge the active piece into the board, score it, and either start a clear or spawn the next piece. */
export function lock(s: BDState, rng: Rng = Math.random): BDState {
  if (!s.piece) return s;
  const board = s.board.map((r) => [...r]);
  const cells = cellsOf(s.piece);
  for (const c of cells) if (c.y >= 0) board[c.y]![c.x] = s.piece.kind;
  if (cells.every((c) => c.y < 0)) return { ...s, board, piece: null, over: true };
  const rows = fullRows(board);
  const n = rows.length;
  const base: BDState = { ...s, board, piece: null, gravAcc: 0, lockMs: 0 };
  if (n === 0) {
    return spawn({ ...base, combo: -1 }, rng);
  }
  const combo = s.combo + 1;
  const hard = n === 4;
  const b2b = hard && s.b2b;
  let points = LINE_POINTS[n]! * s.level;
  if (b2b) points = Math.floor(points * 1.5);
  points += combo > 0 ? 50 * combo * s.level : 0;
  const lines = s.lines + n;
  const startLevel = s.level - Math.floor(s.lines / 10);
  const level = startLevel + Math.floor(lines / 10);
  return {
    ...base,
    clearing: rows,
    combo,
    b2b: hard,
    score: s.score + points,
    lines,
    level,
    last: { id: (s.last?.id ?? 0) + 1, lines: n, points, b2b, combo, label: LABELS[n]! },
  };
}

/** Collapse the cleared rows and spawn the next piece. */
export function finishClear(s: BDState, rng: Rng = Math.random): BDState {
  if (!s.clearing) return s;
  const set = new Set(s.clearing);
  const kept = s.board.filter((_, y) => !set.has(y));
  const board = [...Array.from({ length: s.clearing.length }, () => Array<Cell>(W).fill(null)), ...kept];
  return spawn({ ...s, board, clearing: null }, rng);
}

/** Advance gravity and the lock delay by dtMs. */
export function update(s: BDState, dtMs: number, rng: Rng = Math.random): BDState {
  if (!canAct(s)) return s;
  let st = s;
  if (grounded(st)) {
    const lockMs = st.lockMs + dtMs;
    if (lockMs >= LOCK_DELAY_MS) return lock(st, rng);
    return { ...st, lockMs };
  }
  const g = gravityMs(st.level);
  let acc = st.gravAcc + dtMs;
  let guard = 0;
  while (acc >= g && guard++ < 25) {
    acc -= g;
    st = afterMove({ ...st, piece: { ...st.piece!, y: st.piece!.y + 1 } });
    if (grounded(st)) {
      acc = 0;
      break;
    }
  }
  return { ...st, gravAcc: acc };
}
