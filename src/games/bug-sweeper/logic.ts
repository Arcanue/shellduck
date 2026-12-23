// Pure Bug Sweeper rules (a grid of hidden bugs, numbered neighbours, flags).

export type Difficulty = 'beginner' | 'intermediate' | 'expert';

export interface DifficultyInfo {
  id: Difficulty;
  label: string;
  w: number;
  h: number;
  bugs: number;
  blurb: string;
}

export const DIFFICULTIES: DifficultyInfo[] = [
  { id: 'beginner', label: 'Beginner', w: 9, h: 9, bugs: 10, blurb: 'A tidy little script' },
  { id: 'intermediate', label: 'Intermediate', w: 16, h: 16, bugs: 40, blurb: 'A growing codebase' },
  { id: 'expert', label: 'Expert', w: 30, h: 16, bugs: 99, blurb: 'Legacy monolith' },
];

export const COVERED = 0;
export const REVEALED = 1;
export const FLAGGED = 2;

export type Status = 'ready' | 'playing' | 'won' | 'lost';
export type Rng = () => number;

export interface Board {
  w: number;
  h: number;
  bugCount: number;
  bug: boolean[];
  adj: number[];
  state: number[]; // COVERED | REVEALED | FLAGGED
  status: Status;
  hit: number; // index of the bug that was revealed, or -1
  opened: number; // number of revealed safe tiles
}

export function newBoard(w: number, h: number, bugCount: number): Board {
  return {
    w,
    h,
    bugCount,
    bug: new Array<boolean>(w * h).fill(false),
    adj: new Array<number>(w * h).fill(0),
    state: new Array<number>(w * h).fill(COVERED),
    status: 'ready',
    hit: -1,
    opened: 0,
  };
}

export function neighbors(b: { w: number; h: number }, i: number): number[] {
  const x = i % b.w;
  const y = Math.floor(i / b.w);
  const out: number[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < b.w && ny < b.h) out.push(ny * b.w + nx);
    }
  }
  return out;
}

function clone(b: Board): Board {
  return { ...b, bug: b.bug.slice(), adj: b.adj.slice(), state: b.state.slice() };
}

/** Place bugs avoiding `safe` and all its neighbours (the opening). */
function placeBugs(b: Board, safe: number, rng: Rng): void {
  const banned = new Set([safe, ...neighbors(b, safe)]);
  let pool = Array.from({ length: b.w * b.h }, (_, i) => i).filter((i) => !banned.has(i));
  // If the board is too crowded for a full opening, only protect the first cell itself.
  if (pool.length < b.bugCount) pool = Array.from({ length: b.w * b.h }, (_, i) => i).filter((i) => i !== safe);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  for (const i of pool.slice(0, b.bugCount)) b.bug[i] = true;
  for (let i = 0; i < b.bug.length; i++) b.adj[i] = neighbors(b, i).filter((n) => b.bug[n]).length;
}

function lose(b: Board, hit: number): void {
  b.status = 'lost';
  b.hit = hit;
  b.state[hit] = REVEALED;
}

function openFrom(b: Board, start: number): void {
  const stack = [start];
  while (stack.length) {
    const i = stack.pop()!;
    if (b.state[i] !== COVERED) continue;
    if (b.bug[i]) {
      lose(b, i);
      continue;
    }
    b.state[i] = REVEALED;
    b.opened++;
    if (b.adj[i] === 0) for (const n of neighbors(b, i)) if (b.state[n] === COVERED) stack.push(n);
  }
}

function checkWin(b: Board): void {
  if (b.status === 'playing' && b.opened === b.w * b.h - b.bugCount) {
    b.status = 'won';
    for (let i = 0; i < b.bug.length; i++) if (b.bug[i]) b.state[i] = FLAGGED;
  }
}

/** Reveal a covered tile. The very first reveal places the bugs, never in or next to that tile. */
export function reveal(board: Board, i: number, rng: Rng = Math.random): Board {
  if (board.status === 'won' || board.status === 'lost') return board;
  if (board.state[i] !== COVERED) return board;
  const b = clone(board);
  if (b.status === 'ready') {
    placeBugs(b, i, rng);
    b.status = 'playing';
  }
  openFrom(b, i);
  checkWin(b);
  return b;
}

export function toggleFlag(board: Board, i: number): Board {
  if (board.status === 'won' || board.status === 'lost') return board;
  if (board.state[i] === REVEALED) return board;
  const b = clone(board);
  b.state[i] = b.state[i] === FLAGGED ? COVERED : FLAGGED;
  return b;
}

export function flagCount(b: Board): number {
  return b.state.filter((s) => s === FLAGGED).length;
}

/** Chord on a revealed number: if its flags match the number, reveal all other neighbours. */
export function chord(board: Board, i: number): Board {
  if (board.status !== 'playing') return board;
  if (board.state[i] !== REVEALED || board.adj[i] === 0) return board;
  const ns = neighbors(board, i);
  if (ns.filter((n) => board.state[n] === FLAGGED).length !== board.adj[i]) return board;
  const b = clone(board);
  for (const n of ns) if (b.state[n] === COVERED) openFrom(b, n);
  if (b.status === 'playing') checkWin(b);
  return b;
}

/** Space/enter action: reveal a covered tile, chord on a revealed number. */
export function activate(board: Board, i: number, rng: Rng = Math.random): Board {
  if (board.state[i] === REVEALED) return chord(board, i);
  if (board.state[i] === FLAGGED) return board;
  return reveal(board, i, rng);
}

/** Bugs in the order they should be shown on a loss (the hit bug first, then by distance from it). */
export function lossOrder(b: Board): number[] {
  const hx = b.hit % b.w;
  const hy = Math.floor(b.hit / b.w);
  return b.bug
    .map((v, i) => (v && i !== b.hit ? i : -1))
    .filter((i) => i >= 0)
    .sort((p, q) => {
      const d = (i: number) => Math.hypot((i % b.w) - hx, Math.floor(i / b.w) - hy);
      return d(p) - d(q);
    });
}

export const hasWrongFlag = (b: Board, i: number) => b.state[i] === FLAGGED && !b.bug[i];
