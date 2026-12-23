/**
 * The computer riders of Wake Riders: three skills that ride visibly differently.
 *
 * A bot chooses once per cell, on the step its rider is about to cross into the next one (the last
 * moment, so it sees the freshest pond), between going straight, left and right:
 *
 * - **easy** looks a few cells ahead along each way and turns when the water runs out, with a wander
 *   now and then. It never boosts and it does not think about being boxed in, so it traps itself.
 * - **normal** counts the open water it could still reach each way (a flood fill) and takes the most,
 *   keeps out of cells a rival could enter at the same moment, and boosts on long clear runs.
 * - **hard** counts the water it would reach *before* any rival (territory), knows that wakes fade
 *   and reeds close by the time it gets there, hugs edges to waste no water, and boosts to win races
 *   for a gap.
 *
 * None of them rides into a blocked cell while another way is open, which is also why no bot hits
 * the bank on its first turn.
 *
 * The reeds are a deadline, not a wall: a cell that will close can still be crossed if the rider is
 * out of it in time. normal and hard count on that (their searches carry the time of arrival), so
 * they ride out of a closing ring; easy only sees the reeds when they are two cells away, and is
 * caught when it dawdles on the outermost row.
 *
 * Pure in (state, rider, skill, rng): it reads the state and draws only from the generator it is
 * given (the host's for seat bots, the state's own for riders beyond the seats). The scratch arrays
 * below are overwritten on every call and carry nothing between calls. Integers only.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { FIXED_ONE } from '../../engine/fixed/index.js';
import { CELLS, DX, DY, GRID_H, GRID_W, cellIndex, type Arena } from './arena.js';
import { DIR_BIT, IN_BOOST, type WakeInput } from './module-input.js';
import {
  BASE_SPEED,
  BOOST_SPEED,
  FUEL_MAX,
  LEVELS,
  PHASE_RACE,
  STEPS_PER_CELL,
  WAKE_LIFE,
  arenaOf,
  raceSpeed,
  reedStep,
  wakeLeft,
  type Rider,
  type WakeState,
} from './module-state.js';

/** Steps ahead a skill wants its water to last: cells the reeds take sooner are not worth heading for. */
const REED_HORIZON: readonly number[] = Object.freeze([10, 60, 90]);
/** Cells easy looks ahead. */
const EASY_LOOK = 6;
/** A cell that never opens, a place nobody reaches. */
const NEVER = 0xffff;
/** Steps a rider needs a cell to stay open to ride through it: a cell's crossing and the step after. */
const THROUGH = STEPS_PER_CELL + 1;

/** The four neighbours of every cell (up, right, down, left), -1 past the grid. */
const NEIGHBOUR = new Int16Array(CELLS * 4);
for (let c = 0; c < CELLS; c++) {
  const x = c % GRID_W;
  const y = (c - x) / GRID_W;
  for (let k = 0; k < 4; k++) {
    const nx = x + DX[k]!;
    const ny = y + DY[k]!;
    NEIGHBOUR[c * 4 + k] = nx < 0 || ny < 0 || nx >= GRID_W || ny >= GRID_H ? -1 : cellIndex(nx, ny);
  }
}

// A search counts in cells from the rider: depth 1 is its very next cell, entered on the coming step,
// depth d a cell entered (d - 1) cells later. A cell can be ridden through at depth d when the wake
// in it has faded by then (d >= fromDepth) and the reeds come only after the rider has left it again
// (d <= toDepth).
/** Per cell: the first depth at which no wake is left (1: open now; NEVER for rock). */
const fromDepth = new Uint16Array(CELLS);
/** Per cell: the last depth at which the reeds are still far enough (0: taken, or rock). */
const toDepth = new Uint16Array(CELLS);
/** Per cell: steps until the reeds take it (0: taken already, and for rock). */
const shut = new Uint16Array(CELLS);
/** Per cell: 1 when the reeds leave it alone for the skill's horizon. */
const lasting = new Uint8Array(CELLS);
/** Per cell: cells from the nearest rival's place (NEVER when out of reach). */
const rivalDist = new Uint16Array(CELLS);
const dist = new Uint16Array(CELLS);
const queue = new Int32Array(CELLS);
/** The ways open to the rider this step (headings), `openCount` of them. */
const openWays = new Int32Array(3);
let openCount = 0;

/**
 * `GameModule.bot`. The skill is the rider's own (`Rider.level`: the seat's level at the start, or
 * what the setup card chose since); `level` covers a rider the state does not know.
 */
export function wakeBot(state: WakeState, player: number, level: BotLevel, rng: Rng): WakeInput {
  const r = state.r[player];
  return decide(state, player, r !== undefined && player < state.riders ? r.level : Math.max(0, LEVELS.indexOf(level)), rng);
}

/** The input rider `i` gives this step at skill `level` (0 easy, 1 normal, 2 hard). */
export function decide(s: WakeState, i: number, level: number, rng: Rng): WakeInput {
  const r = s.r[i];
  if (r === undefined || i < 0 || i >= s.riders || s.phase !== PHASE_RACE || s.paused || !r.alive || r.qn > 0) return 0;
  // Only on the step that carries the rider into its next cell.
  if (r.progress + (r.boosting ? BOOST_SPEED : BASE_SPEED) * raceSpeed(s) < FIXED_ONE) return 0;

  const horizon = REED_HORIZON[level] ?? 60;
  survey(s, arenaOf(s), i, horizon);
  const here = cellIndex(r.x, r.y);
  openCount = 0;
  for (let k = 0; k < 3; k++) {
    // Straight on, then left, then right.
    const d = k === 0 ? r.dir : k === 1 ? (r.dir + 3) & 3 : (r.dir + 1) & 3;
    const n = NEIGHBOUR[here * 4 + d]!;
    if (n >= 0 && fromDepth[n]! <= 1 && toDepth[n]! >= 1) openWays[openCount++] = d;
  }
  if (openCount === 0) return 0;

  let way: number;
  if (level <= 0) way = easyWay(r, horizon, rng);
  else {
    if (level >= 2) fillRivalDist(s, i);
    let best = -0x7fffffff;
    way = openWays[0]!;
    for (let k = 0; k < openCount; k++) {
      const d = openWays[k]!;
      const n = NEIGHBOUR[here * 4 + d]!;
      let score = level >= 2 ? territory(n) * 8 + edges(n) : reach(n) * 8;
      if (d === r.dir) score += 3;
      // A cell a rival can enter on the same beat is a coin toss for both.
      if (contested(s, i, n)) score -= level >= 2 ? 200 : 120;
      score += rng.int(3);
      if (score > best) {
        best = score;
        way = d;
      }
    }
  }

  let input = way === r.dir ? 0 : DIR_BIT[way]!;
  if (level >= 1 && way === r.dir && !r.spent && r.burst === 0) {
    const clear = runAhead(here, r.dir, 14, horizon);
    if (level === 1) {
      if (clear >= 12 && r.fuel >= FUEL_MAX - 10 && rng.int(6) === 0) input |= IN_BOOST;
    } else if (clear >= 8 && r.fuel >= FUEL_MAX / 2 && rivalNear(s, i, 10) && rng.int(2) === 0) input |= IN_BOOST;
  }
  return input;
}

function easyWay(r: Rider, horizon: number, rng: Rng): number {
  const here = cellIndex(r.x, r.y);
  let straight = -1;
  let best = openWays[0]!;
  let bestRun = -1;
  let sides = 0;
  let sideA = -1;
  let sideB = -1;
  for (let k = 0; k < openCount; k++) {
    const d = openWays[k]!;
    const clear = runAhead(here, d, EASY_LOOK, horizon);
    // The draw is made for every way, in order, whatever the outcome: the stream stays in step.
    const run = clear * 4 + rng.int(4);
    if (d === r.dir) straight = run;
    else if (clear >= 3) {
      if (sides === 0) sideA = d;
      else sideB = d;
      sides++;
    }
    if (run > bestRun) {
      bestRun = run;
      best = d;
    }
  }
  const wander = rng.int(24) === 0;
  // Keep going while there is water ahead; wander off now and then.
  if (straight >= 3 * 4 && !wander) return r.dir;
  if (wander && openCount > 1) {
    if (sides > 0) return sides === 1 || rng.int(2) === 0 ? sideA : sideB;
    return straight >= 0 ? r.dir : best;
  }
  return best;
}

/** Cells in a row from the cell after `c` along `d` that are open now and stay so for `steps` steps, at most `max`. */
function runAhead(c: number, d: number, max: number, steps: number): number {
  const need = steps > THROUGH ? steps : THROUGH;
  let n = 0;
  while (n < max) {
    c = NEIGHBOUR[c * 4 + d]!;
    if (c < 0 || fromDepth[c]! > 1 || shut[c]! <= need) break;
    n++;
  }
  return n;
}

/**
 * Fills the per-cell tables for rider `me`: wakes by the depth at which they have faded (riders'
 * places count as fresh wake), reeds by the depth up to which a cell can still be crossed.
 */
function survey(s: WakeState, arena: Arena, me: number, horizon: number): void {
  for (let c = 0; c < CELLS; c++) {
    if (arena.rock[c] !== 0) {
      fromDepth[c] = NEVER;
      toDepth[c] = 0;
      shut[c] = 0;
      lasting[c] = 0;
      continue;
    }
    // Gone on the coming step when one step is left; else a cell later for every STEPS_PER_CELL more.
    const life = wakeLeft(s, c);
    fromDepth[c] = life <= 1 ? 1 : 1 + (((life - 1 + STEPS_PER_CELL - 1) / STEPS_PER_CELL) | 0);
    const left = reedStep(s, arena.edge[c]!) - s.roundStep;
    const until = left <= 0 ? 0 : left >= NEVER ? NEVER - 1 : left;
    shut[c] = until;
    // A rider at depth d is in the cell until step d * STEPS_PER_CELL + 1 from now.
    toDepth[c] = until <= 1 ? 0 : ((until - 2) / STEPS_PER_CELL) | 0;
    lasting[c] = until > horizon ? 1 : 0;
  }
  const fresh = 1 + (((WAKE_LIFE - 1 + STEPS_PER_CELL - 1) / STEPS_PER_CELL) | 0);
  for (let j = 0; j < s.riders; j++) {
    const o = s.r[j]!;
    if (!o.alive) continue;
    const c = cellIndex(o.x, o.y);
    if (j === me || fromDepth[c]! < fresh) fromDepth[c] = fresh;
  }
}

/** Fills `rivalDist`: for every cell, how many cells the nearest rival is from it, riding as the bot itself would. */
function fillRivalDist(s: WakeState, me: number): void {
  rivalDist.fill(NEVER);
  let head = 0;
  let tail = 0;
  for (let j = 0; j < s.riders; j++) {
    const o = s.r[j]!;
    if (j === me || !o.alive) continue;
    const c = cellIndex(o.x, o.y);
    if (rivalDist[c] === 0) continue;
    rivalDist[c] = 0;
    queue[tail++] = c;
  }
  while (head < tail) {
    const c = queue[head++]!;
    const d = rivalDist[c]! + 1;
    for (let k = 0; k < 4; k++) {
      const n = NEIGHBOUR[c * 4 + k]!;
      if (n < 0 || rivalDist[n] !== NEVER || d < fromDepth[n]! || d > toDepth[n]!) continue;
      rivalDist[n] = d;
      queue[tail++] = n;
    }
  }
}

/**
 * Water worth having that the rider reaches through `start`, its next cell: cells it can ride to as
 * the wakes lie now (they do not fade in this count), ahead of the reeds, that last the horizon.
 */
function reach(start: number): number {
  dist.fill(NEVER);
  let head = 0;
  let tail = 0;
  let worth = 0;
  dist[start] = 1;
  queue[tail++] = start;
  while (head < tail) {
    const c = queue[head++]!;
    const d = dist[c]! + 1;
    worth += lasting[c]!;
    for (let k = 0; k < 4; k++) {
      const n = NEIGHBOUR[c * 4 + k]!;
      if (n < 0 || dist[n] !== NEVER || fromDepth[n]! > 1 || d > toDepth[n]!) continue;
      dist[n] = d;
      queue[tail++] = n;
    }
  }
  return worth;
}

/**
 * Water worth having that the rider reaches through `start`, its next cell, before any rival does:
 * through wakes that will have faded by then, ahead of the reeds, lasting the horizon.
 */
function territory(start: number): number {
  dist.fill(NEVER);
  let head = 0;
  let tail = 0;
  let mine = 0;
  dist[start] = 1;
  queue[tail++] = start;
  while (head < tail) {
    const c = queue[head++]!;
    const here = dist[c]!;
    if (here < rivalDist[c]!) mine += lasting[c]!;
    const d = here + 1;
    for (let k = 0; k < 4; k++) {
      const n = NEIGHBOUR[c * 4 + k]!;
      if (n < 0 || dist[n] !== NEVER || d < fromDepth[n]! || d > toDepth[n]!) continue;
      dist[n] = d;
      queue[tail++] = n;
    }
  }
  return mine;
}

/** Blocked neighbours of cell `c` as its rider would find them, 0–4: riding along an edge wastes no water. */
function edges(c: number): number {
  let blocked = 0;
  for (let k = 0; k < 4; k++) {
    const n = NEIGHBOUR[c * 4 + k]!;
    if (n < 0 || fromDepth[n]! > 2 || toDepth[n]! < 2) blocked++;
  }
  return blocked;
}

/** True when a rival afloat could ride into cell `c` with its next cell. */
function contested(s: WakeState, me: number, c: number): boolean {
  for (let j = 0; j < s.riders; j++) {
    const o = s.r[j]!;
    if (j === me || !o.alive) continue;
    const at = cellIndex(o.x, o.y) * 4;
    if (NEIGHBOUR[at + o.dir] === c || NEIGHBOUR[at + ((o.dir + 3) & 3)] === c || NEIGHBOUR[at + ((o.dir + 1) & 3)] === c) return true;
  }
  return false;
}

/** True when a rival afloat is within `cells` (city-block) of rider `me`. */
function rivalNear(s: WakeState, me: number, cells: number): boolean {
  const r = s.r[me]!;
  for (let j = 0; j < s.riders; j++) {
    const o = s.r[j]!;
    if (j !== me && o.alive && Math.abs(o.x - r.x) + Math.abs(o.y - r.y) <= cells) return true;
  }
  return false;
}
