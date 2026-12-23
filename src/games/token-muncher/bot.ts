/**
 * Token Muncher's autopilot, for attract previews, golden replays and tests. It plays the way a
 * person does, through `dir` inputs only (latched turns, taken at the next opening), and never
 * changes the state.
 *
 * It thinks once per tile: on the step before the spark reaches its next tile (or while it stands
 * still) it weighs each way out of that tile. A way is safe when it leads into enough maze the spark
 * reaches before any unscared bug can (its escape space, a flood fill over "who gets there first",
 * which sees a pincer coming as well as a bug straight ahead). Among safe ways it takes the one
 * closest to something worth eating, and it does not turn back on a whim.
 * - easy: settles for little room, never hunts, and wobbles at random;
 * - normal: keeps its escape space and chases scared bugs while the Debugger lasts;
 * - hard: wants more room, and heads for a Debugger when a bug gets close.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { DIRS, OPPOSITE, VEC, canMove, playerSpeed, wrapX, type Dir, type Maze, type State } from './logic.js';
import { turnInput, type TmInput } from './module-keymap.js';
import { CARD_DELAY, STEP_MS, distFrom, type TmGame } from './module-state.js';

/** Steps the bot waits on the title screen and on the game-over card before pressing a key. */
export const BOT_READY_STEPS = 24;
export const BOT_RETRY_STEPS = CARD_DELAY + 54;

const FAR = 999;

interface Tuning {
  /** Escape space (tiles) below which a way counts as a trap. */
  readonly room: number;
  /** Tiles of lead the spark wants over a bug for a tile to count as its own. */
  readonly lead: number;
  /** Chance of a random way at a junction. */
  readonly wobble: number;
  readonly hunt: boolean;
  /** Values a Debugger more while a bug is within this many tiles. */
  readonly powerWhenNear: number;
}

const TUNING: Readonly<Record<BotLevel, Tuning>> = Object.freeze({
  easy: Object.freeze({ room: 3, lead: 0, wobble: 0.2, hunt: false, powerWhenNear: 0 }),
  normal: Object.freeze({ room: 10, lead: 1, wobble: 0, hunt: true, powerWhenNear: 0 }),
  hard: Object.freeze({ room: 16, lead: 1, wobble: 0, hunt: true, powerWhenNear: 6 }),
});

/** Escape space counted up to this many tiles. */
const ROOM_CAP = 40;

const tileOf = (m: Maze, x: number, y: number): number => y * m.w + wrapX(m, x);

function step(m: Maze, t: number, d: Dir): number {
  const [dx, dy] = VEC[d];
  return tileOf(m, (t % m.w) + dx, Math.floor(t / m.w) + dy);
}

function ways(m: Maze, t: number): Dir[] {
  return DIRS.filter((d) => canMove(m, t % m.w, Math.floor(t / m.w), d));
}

/** The tile the spark will decide at: the next one while moving, else where it stands. */
function decisionTile(s: State): number {
  const p = s.player;
  if (!p.moving) return tileOf(s.maze, p.x, p.y);
  const [dx, dy] = VEC[p.dir];
  return tileOf(s.maze, p.x + dx, p.y + dy);
}

/** True on the step before the spark reaches a tile, or while it stands still. */
function deciding(s: State): boolean {
  const p = s.player;
  return !p.moving || p.acc + (playerSpeed(s.level) * Math.max(...STEP_MS)) / 1000 >= 1;
}

/**
 * Path distance from the nearest of `threats` to every tile (-1 where none reaches), the bugs'
 * side of "who gets there first".
 */
export function threatField(m: Maze, threats: readonly number[]): Int16Array {
  const out = new Int16Array(m.w * m.h).fill(-1);
  for (const t of threats) {
    const d = distFrom(m, t);
    for (let i = 0; i < out.length; i++) {
      const v = d[i]!;
      if (v >= 0 && (out[i]! < 0 || v < out[i]!)) out[i] = v;
    }
  }
  return out;
}

/**
 * How much maze the spark keeps if it leaves tile `from` by way `d`: the tiles it can reach (without
 * coming back through `from`) at least `lead` steps before any bug, counted up to ROOM_CAP. 0 when a
 * bug gets to the first tile first.
 */
export function escapeSpace(m: Maze, from: number, d: Dir, bugs: Int16Array, lead: number): number {
  const first = step(m, from, d);
  const mine = (tile: number, t: number): boolean => {
    const b = bugs[tile]!;
    return b < 0 || t + lead < b;
  };
  if (!mine(first, 1) || !mine(from, 0)) return 0;
  const seen = new Set<number>([from, first]);
  const queue: [number, number][] = [[first, 1]];
  let count = 1;
  for (let i = 0; i < queue.length && count < ROOM_CAP; i++) {
    const [tile, t] = queue[i]!;
    for (const w of ways(m, tile)) {
      const n = step(m, tile, w);
      if (seen.has(n)) continue;
      seen.add(n);
      if (!mine(n, t + 1)) continue;
      count++;
      queue.push([n, t + 1]);
    }
  }
  return count;
}

/** The best way out of the decision tile for the bot at `level` (exported for tests). */
export function chooseWay(s: State, level: BotLevel, rng: Rng): Dir | null {
  const m = s.maze;
  const tune = TUNING[level];
  const from = decisionTile(s);
  const out = ways(m, from);
  if (out.length === 0) return null;
  if (tune.wobble > 0 && out.length > 2 && rng.chance(tune.wobble)) return rng.pick(out);

  const threats: number[] = [];
  const prey: number[] = [];
  const huntPrey = tune.hunt && s.frightT > 1000;
  for (const b of s.bugs) {
    if (b.state !== 'active' && b.state !== 'leaving') continue;
    if (b.frightened && s.frightT > 0) {
      if (huntPrey && b.state === 'active') prey.push(tileOf(m, b.x, b.y));
    } else threats.push(tileOf(m, b.x, b.y));
  }
  const me = tileOf(m, s.player.x, s.player.y);
  let nearest = FAR;
  if (threats.length > 0) {
    const d = distFrom(m, me);
    for (const t of threats) if (d[t]! >= 0) nearest = Math.min(nearest, d[t]!);
  }
  const wantPower = tune.powerWhenNear > 0 && nearest <= tune.powerWhenNear && s.frightT === 0;
  const field = threatField(m, threats);
  const room = new Map<Dir, number>(out.map((d) => [d, escapeSpace(m, from, d, field, tune.lead)]));
  const p = s.player;
  const ahead = p.moving ? (room.get(p.dir) ?? 0) : 0;

  let best: Dir | null = null;
  let bestScore = -Infinity;
  for (const d of out) {
    const space = room.get(d)!;
    let score: number;
    if (space < tune.room) {
      // A trap: only taken when every way is one, the roomiest first.
      score = -100_000 + space * 100;
    } else {
      const dist = distFrom(m, step(m, from, d));
      // The nearest thing worth eating from there: tokens, Debuggers, the bonus, scared bugs.
      let food = FAR;
      for (let y = 0; y < m.h; y++) {
        const row = m.tiles[y]!;
        for (let x = 0; x < m.w; x++) {
          const c = row[x]!;
          if (c !== '.' && c !== 'o') continue;
          const v = dist[y * m.w + x]!;
          if (v < 0) continue;
          const w = c === 'o' && wantPower ? Math.max(0, v - 8) : v;
          if (w < food) food = w;
        }
      }
      if (s.bonus !== null) {
        const v = dist[tileOf(m, s.bonus.x, s.bonus.y)]!;
        if (v >= 0) food = Math.min(food, Math.max(0, v - 10));
      }
      for (const t of prey) if (dist[t]! >= 0) food = Math.min(food, Math.max(0, dist[t]! - 4));
      score = -food * 10 + space * 0.25;
      // Turning back costs a lot while the way ahead is safe: no dithering in a corridor.
      if (p.moving && d === OPPOSITE[p.dir] && ahead >= tune.room) score -= 120;
    }
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

/** `GameModule.bot`: the autopilot's input this step, or null. */
export function tokenMuncherBot(state: TmGame, _player: number, level: BotLevel, rng: Rng): TmInput | null {
  if (state.paused) return null;
  if (state.waiting) return state.titleT >= BOT_READY_STEPS ? { kind: 'go' } : null;
  const s = state.core;
  if (s.phase === 'over') return state.overFrames >= BOT_RETRY_STEPS ? { kind: 'go' } : null;
  if (s.phase !== 'play' && s.phase !== 'ready') return null;
  if (s.phase === 'play' && !deciding(s)) return null;
  if (s.phase === 'ready' && s.player.want !== null) return null;
  const d = chooseWay(s, level, rng);
  if (d === null) return null;
  const p = s.player;
  if (p.want === d) return null;
  if (p.want === null && p.moving && p.dir === d) {
    const t = decisionTile(s);
    if (canMove(s.maze, t % s.maze.w, Math.floor(t / s.maze.w), d)) return null;
  }
  return turnInput(d);
}
