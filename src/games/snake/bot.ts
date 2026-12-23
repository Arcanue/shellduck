/**
 * Snake's bot, for attract previews, simulations and replays. Three levels:
 * - easy: greedy. Heads for the apple by straight-line distance and only refuses moves that kill it
 *   on the spot (with an occasional random wobble), so it boxes itself in sooner or later.
 * - normal: shortest path to the apple (or a golden apple it can still reach) through a
 *   time-aware map, where a body cell counts as free once the tail will have left it; when there is
 *   no path it takes the move with the most room.
 * - hard: normal's path, but only when the snake could still reach its own tail after eating;
 *   otherwise it follows its tail (the classic "never trap yourself" rule), so it rarely dies.
 *
 * The bot keeps no memory and never changes the state. It only thinks on the step where a move is
 * due and nothing is queued, so it costs nothing on the other 60 Hz steps.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { DELTA, OPPOSITE, type Dir, type SnakeState } from './logic.js';
import { turnInput, type SnakeInput } from './module-keymap.js';
import { RETRY_DELAY, WORLD_H, WORLD_W, stepsToMove, type SnakeGame } from './module-state.js';

/** Steps the bot waits on the ready screen and the game-over card before pressing a key. */
export const BOT_READY_STEPS = 20;
export const BOT_RETRY_STEPS = RETRY_DELAY + 30;

const DIRS: readonly Dir[] = Object.freeze(['up', 'right', 'down', 'left']);
const N = WORLD_W * WORLD_H;
/** "Never frees" in the time map (stones, and walls by bounds). */
const NEVER = 0x7fff;

// Scratch buffers, rewritten in full on every call (the bot is single-threaded and re-entrant-free).
const freeAt = new Int16Array(N);
const dist = new Int16Array(N);
const prev = new Int16Array(N);
const queue = new Int16Array(N);
const seen = new Uint8Array(N);

/**
 * Fills `freeAt`: the move number from which each cell can be entered. 0 = free now; body segment i
 * (0 = head) of a `len`-long body with `grow` pending frees at move `len - i + grow`; stones never.
 */
function buildTimeMap(rules: SnakeState, body: readonly number[] = cellsOf(rules), grow: number = rules.grow): void {
  freeAt.fill(0);
  for (const o of rules.obstacles) freeAt[o.y * WORLD_W + o.x] = NEVER;
  const len = body.length;
  for (let i = 0; i < len; i++) freeAt[body[i]!] = Math.max(freeAt[body[i]!]!, len - i + grow);
}

function cellsOf(rules: SnakeState): number[] {
  return rules.snake.map((p) => p.y * WORLD_W + p.x);
}

/** The cell one move from `at` in `d`, or -1 off the board. */
function next(at: number, d: Dir): number {
  const x = (at % WORLD_W) + DELTA[d].x;
  const y = Math.floor(at / WORLD_W) + DELTA[d].y;
  if (x < 0 || y < 0 || x >= WORLD_W || y >= WORLD_H) return -1;
  return y * WORLD_W + x;
}

/**
 * Breadth-first search from `start` through the time map (never leaving `start` towards `banned`). Fills `dist` (moves, -1 unreached) and
 * `prev` for every cell reachable while respecting when body cells free up.
 */
function bfs(start: number, banned: Dir | undefined): void {
  dist.fill(-1);
  dist[start] = 0;
  prev[start] = -1;
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  while (head < tail) {
    const at = queue[head++]!;
    const t = dist[at]! + 1;
    for (const d of DIRS) {
      if (at === start && d === banned) continue;
      const n = next(at, d);
      if (n < 0 || dist[n] !== -1 || freeAt[n]! > t) continue;
      dist[n] = t;
      prev[n] = at;
      queue[tail++] = n;
    }
  }
}

/** The first move on the BFS path to `goal` (needs a prior `bfs`), or undefined when unreached. */
function firstMove(rules: SnakeState, goal: number): Dir | undefined {
  if (dist[goal]! <= 0) return undefined;
  const h = rules.snake[0]!;
  const start = h.y * WORLD_W + h.x;
  let at = goal;
  while (prev[at] !== start) at = prev[at]!;
  return dirBetween(start, at);
}

function dirBetween(a: number, b: number): Dir {
  if (b === a - WORLD_W) return 'up';
  if (b === a + WORLD_W) return 'down';
  return b === a - 1 ? 'left' : 'right';
}

/** Cells reachable from `from` (now-free cells only; the tail end counts as free), capped at `cap`. */
function room(from: number, cap: number, ownTailFree: number): number {
  seen.fill(0);
  let head = 0;
  let tail = 0;
  queue[tail++] = from;
  seen[from] = 1;
  while (head < tail && tail < cap) {
    const at = queue[head++]!;
    for (const d of DIRS) {
      const n = next(at, d);
      if (n < 0 || seen[n] || freeAt[n]! > ownTailFree) continue;
      seen[n] = 1;
      queue[tail++] = n;
    }
  }
  return tail;
}

/** Moves that do not die on the spot (no wall, stone or body that is still there next move). */
function safeMoves(rules: SnakeState): Dir[] {
  const h = rules.snake[0]!;
  const start = h.y * WORLD_W + h.x;
  const out: Dir[] = [];
  for (const d of DIRS) {
    if (d === OPPOSITE[rules.dir]) continue;
    const n = next(start, d);
    if (n >= 0 && freeAt[n]! <= 1) out.push(d);
  }
  return out;
}

/** Of `moves`, the one leading into the most room (ties keep the current heading, then list order). */
function roomiest(rules: SnakeState, moves: readonly Dir[]): Dir | undefined {
  const h = rules.snake[0]!;
  const start = h.y * WORLD_W + h.x;
  let best: Dir | undefined;
  let bestRoom = -1;
  const cap = rules.snake.length * 2 + 8;
  for (const d of moves) {
    const r = room(next(start, d), cap, 1);
    if (r > bestRoom || (r === bestRoom && d === rules.dir)) {
      best = d;
      bestRoom = r;
    }
  }
  return best;
}

/** The cell of the apple worth chasing: a golden apple it can reach in time, else the apple. */
function target(rules: SnakeState): number | undefined {
  const g = rules.golden;
  if (g !== null) {
    const at = g.pos.y * WORLD_W + g.pos.x;
    if (dist[at]! > 0 && dist[at]! <= g.ttl) return at;
  }
  if (rules.apple === null) return undefined;
  const at = rules.apple.y * WORLD_W + rules.apple.x;
  return dist[at]! > 0 ? at : undefined;
}

/**
 * True when, after following the BFS path to `goal` and eating there, the snake could still reach
 * its own tail: replays the path on a copy of the body, then searches from the new head through the
 * new body's time map. Reaching the tail means it can always chase it out of trouble.
 */
function safeAfter(rules: SnakeState, goal: number, golden: boolean): boolean {
  const h = rules.snake[0]!;
  const start = h.y * WORLD_W + h.x;
  const path: number[] = [];
  for (let at = goal; at !== start; at = prev[at]!) path.push(at);
  path.reverse();
  const body = cellsOf(rules);
  let grow = rules.grow;
  for (const at of path) {
    body.unshift(at);
    if (grow > 0) grow--;
    else body.pop();
  }
  grow += golden ? 2 : 1;
  buildTimeMap(rules, body, grow);
  const tailCell = body[body.length - 1]!;
  if (tailCell === body[0]) return true;
  bfs(body[0]!, undefined);
  return dist[tailCell]! > 0;
}

/** The move the bot wants for this rules state at `level` (undefined: keep going). */
export function chooseDir(rules: SnakeState, level: BotLevel, rng: Rng): Dir | undefined {
  buildTimeMap(rules);
  const safe = safeMoves(rules);
  if (safe.length === 0) return undefined;
  const h = rules.snake[0]!;
  if (level === 'easy') {
    if (safe.length > 1 && rng.chance(0.08)) return rng.pick(safe);
    const goal = rules.golden?.pos ?? rules.apple;
    if (goal === null) return roomiest(rules, safe);
    let best = safe[0]!;
    let bestD = Number.POSITIVE_INFINITY;
    for (const d of safe) {
      const dd = Math.abs(h.x + DELTA[d].x - goal.x) + Math.abs(h.y + DELTA[d].y - goal.y);
      if (dd < bestD || (dd === bestD && d === rules.dir)) {
        best = d;
        bestD = dd;
      }
    }
    return best;
  }
  const start = h.y * WORLD_W + h.x;
  bfs(start, OPPOSITE[rules.dir]);
  const goal = target(rules);
  if (goal !== undefined) {
    const golden = rules.golden !== null && goal === rules.golden.pos.y * WORLD_W + rules.golden.pos.x;
    const first = firstMove(rules, goal);
    if (first !== undefined) {
      if (level === 'normal') {
        // Refuse a path into a pocket smaller than the snake.
        buildTimeMap(rules);
        if (room(next(start, first), rules.snake.length + 2, 1) > rules.snake.length) return first;
        return roomiest(rules, safe);
      }
      if (safeAfter(rules, goal, golden)) return first;
    }
  }
  if (level === 'hard') {
    const chase = chaseTail(rules, safe);
    if (chase !== undefined) return chase;
  }
  buildTimeMap(rules);
  return roomiest(rules, safe);
}

/** Hard's fallback: the safe move from which the tail is furthest away but still reachable. */
function chaseTail(rules: SnakeState, safe: readonly Dir[]): Dir | undefined {
  const h = rules.snake[0]!;
  const start = h.y * WORLD_W + h.x;
  // Of the safe first steps from which the tail is still reachable, take the one furthest from it:
  // stalling keeps the body spread out instead of coiling into a knot.
  let best: Dir | undefined;
  let bestD = -1;
  for (const d of safe) {
    const n = next(start, d);
    const body = cellsOf(rules);
    body.unshift(n);
    if (rules.grow === 0) body.pop();
    buildTimeMap(rules, body, Math.max(0, rules.grow - 1));
    bfs(n, OPPOSITE[d]);
    const reach = dist[body[body.length - 1]!]!;
    if (reach <= 0) continue;
    if (reach > bestD) {
      best = d;
      bestD = reach;
    }
  }
  return best;
}

/** `GameModule.bot`: starts runs, plays again after a crash, and steers when a move is due. */
export function snakeBot(state: SnakeGame, _player: number, level: BotLevel, rng: Rng): SnakeInput | null {
  if (state.paused) return null;
  if (state.phase === 'ready') return state.frames >= BOT_READY_STEPS ? { kind: 'go' } : null;
  if (state.phase === 'over') return state.overFrames >= BOT_RETRY_STEPS ? { kind: 'go' } : null;
  const rules = state.rules;
  if (!rules.alive || rules.queue.length > 0 || stepsToMove(state) !== 1) return null;
  const d = chooseDir(rules, level, rng);
  return d === undefined || d === rules.dir ? null : turnInput(d);
}
