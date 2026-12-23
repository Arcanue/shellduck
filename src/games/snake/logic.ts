/** Pure Snake rules. No React, no I/O. */

export type Dir = 'up' | 'down' | 'left' | 'right';
export interface Pt {
  x: number;
  y: number;
}
export type Rng = () => number;

export interface Golden {
  pos: Pt;
  ttl: number; // ticks left
  max: number;
}

export interface SnakeState {
  w: number;
  h: number;
  /** Head first. */
  snake: Pt[];
  dir: Dir;
  queue: Dir[];
  apple: Pt | null;
  golden: Golden | null;
  obstacles: Pt[];
  score: number;
  applesEaten: number;
  level: number;
  grow: number;
  alive: boolean;
  won: boolean;
}

export type SnakeEvent =
  | { type: 'apple'; pos: Pt; points: number }
  | { type: 'golden'; pos: Pt; points: number }
  | { type: 'goldenGone' }
  | { type: 'level'; level: number }
  | { type: 'dead'; reason: 'wall' | 'self' | 'block' | 'full' };

export const DELTA: Record<Dir, Pt> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};
export const OPPOSITE: Record<Dir, Dir> = { up: 'down', down: 'up', left: 'right', right: 'left' };

export const APPLES_PER_LEVEL = 5;
export const MAX_QUEUE = 2;

const same = (a: Pt, b: Pt) => a.x === b.x && a.y === b.y;
const has = (list: Pt[], p: Pt) => list.some((q) => same(q, p));

export function newGame(w: number, h: number, rng: Rng = Math.random): SnakeState {
  const cy = Math.floor(h / 2);
  const hx = Math.max(3, Math.floor(w / 3));
  const s: SnakeState = {
    w,
    h,
    snake: [
      { x: hx, y: cy },
      { x: hx - 1, y: cy },
      { x: hx - 2, y: cy },
    ],
    dir: 'right',
    queue: [],
    apple: null,
    golden: null,
    obstacles: [],
    score: 0,
    applesEaten: 0,
    level: 1,
    grow: 0,
    alive: true,
    won: false,
  };
  s.apple = freeCell(s, rng, { minHeadDist: 4 });
  return s;
}

/** Queue a turn (max 2 buffered). Reversing into yourself or repeating the last direction is ignored. */
export function enqueueTurn(s: SnakeState, d: Dir): SnakeState {
  if (!s.alive) return s;
  const ref = s.queue.length ? s.queue[s.queue.length - 1]! : s.dir;
  if (d === ref || d === OPPOSITE[ref]) return s;
  if (s.queue.length >= MAX_QUEUE) return s;
  return { ...s, queue: [...s.queue, d] };
}

/** Milliseconds per step: faster as the snake grows and levels rise. */
export function stepInterval(s: SnakeState): number {
  return Math.max(62, Math.round(145 - (s.snake.length - 3) * 1.8 - (s.level - 1) * 2));
}

export function isOccupied(s: SnakeState, p: Pt): boolean {
  return (
    has(s.snake, p) ||
    has(s.obstacles, p) ||
    (!!s.apple && same(s.apple, p)) ||
    (!!s.golden && same(s.golden.pos, p))
  );
}

export function freeCell(s: SnakeState, rng: Rng, opts: { minHeadDist?: number; avoidAhead?: boolean } = {}): Pt | null {
  const free: Pt[] = [];
  const head = s.snake[0]!;
  for (let y = 0; y < s.h; y++) {
    for (let x = 0; x < s.w; x++) {
      const p = { x, y };
      if (isOccupied(s, p)) continue;
      if (opts.minHeadDist && Math.abs(x - head.x) + Math.abs(y - head.y) < opts.minHeadDist) continue;
      free.push(p);
    }
  }
  if (!free.length) return null;
  return free[Math.floor(rng() * free.length) % free.length]!;
}

function addObstacles(s: SnakeState, rng: Rng): Pt[] {
  const out = [...s.obstacles];
  const tmp = { ...s, obstacles: out };
  const clumps = Math.min(2, 1 + Math.floor(s.level / 4));
  for (let i = 0; i < clumps; i++) {
    const p = freeCell(tmp, rng, { minHeadDist: 7 });
    if (!p) break;
    out.push(p);
    const horizontal = rng() < 0.5;
    const q = { x: p.x + (horizontal ? 1 : 0), y: p.y + (horizontal ? 0 : 1) };
    const head = s.snake[0]!;
    if (q.x < s.w && q.y < s.h && !isOccupied(tmp, q) && Math.abs(q.x - head.x) + Math.abs(q.y - head.y) >= 7) out.push(q);
  }
  return out;
}

export function levelFor(applesEaten: number): number {
  return 1 + Math.floor(applesEaten / APPLES_PER_LEVEL);
}

/** Advance the game by one tick. */
export function step(prev: SnakeState, rng: Rng = Math.random): { state: SnakeState; events: SnakeEvent[] } {
  if (!prev.alive) return { state: prev, events: [] };
  const events: SnakeEvent[] = [];
  const s: SnakeState = { ...prev, queue: [...prev.queue], snake: [...prev.snake], obstacles: prev.obstacles };
  const d = s.queue.shift() ?? s.dir;
  s.dir = d;
  const head = s.snake[0]!;
  const nh = { x: head.x + DELTA[d].x, y: head.y + DELTA[d].y };

  const die = (reason: 'wall' | 'self' | 'block') => {
    s.alive = false;
    events.push({ type: 'dead', reason });
    return { state: s, events };
  };

  if (nh.x < 0 || nh.y < 0 || nh.x >= s.w || nh.y >= s.h) return die('wall');
  if (has(s.obstacles, nh)) return die('block');
  // The tail cell is vacated this tick unless we are growing.
  const body = s.grow > 0 ? s.snake : s.snake.slice(0, -1);
  if (has(body, nh)) return die('self');

  s.snake.unshift(nh);
  if (s.grow > 0) s.grow--;
  else s.snake.pop();

  // Golden apple timer.
  if (s.golden) {
    s.golden = { ...s.golden, ttl: s.golden.ttl - 1 };
    if (s.golden.ttl <= 0) {
      s.golden = null;
      events.push({ type: 'goldenGone' });
    }
  }

  let leveled = false;
  if (s.golden && same(s.golden.pos, nh)) {
    const points = 40 * s.level + s.golden.ttl * 3;
    s.score += points;
    s.grow += 2;
    events.push({ type: 'golden', pos: nh, points });
    s.golden = null;
  } else if (s.apple && same(s.apple, nh)) {
    const points = 10 * s.level;
    s.score += points;
    s.grow += 1;
    s.applesEaten += 1;
    events.push({ type: 'apple', pos: nh, points });
    const lvl = levelFor(s.applesEaten);
    if (lvl > s.level) {
      s.level = lvl;
      leveled = true;
      s.obstacles = addObstacles(s, rng);
      events.push({ type: 'level', level: lvl });
    }
    s.apple = null;
    s.apple = freeCell(s, rng, { minHeadDist: 3 });
    if (!s.apple) {
      s.alive = false;
      s.won = true;
      events.push({ type: 'dead', reason: 'full' });
      return { state: s, events };
    }
    // Every 4th apple (not on a level-up tick) offers a timed golden one.
    if (!s.golden && s.applesEaten % 4 === 0 && !leveled) {
      const pos = freeCell(s, rng, { minHeadDist: 4 });
      if (pos) {
        const dist = Math.abs(pos.x - nh.x) + Math.abs(pos.y - nh.y);
        const max = dist + 16;
        s.golden = { pos, ttl: max, max };
      }
    }
  }
  return { state: s, events };
}
