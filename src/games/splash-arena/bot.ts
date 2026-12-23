/**
 * Splash Arena's bots. `botByte` gives the input byte of one duck for one tick, from the state and
 * the state's own random stream: the simulation calls it for every duck nobody is playing, so a
 * match with bots replays from the players' bytes alone and LAN peers need not send bot inputs.
 *
 * How a bot thinks, each time it stands free in a cell:
 * 1. It forecasts the pond (danger.ts): which cells are wet at which tick.
 * 2. If its own cell has anything wet coming, it walks the quickest way to a cell that has not.
 * 3. Otherwise it may drop a seed, when one is worth it here (a reed in reach, a rival in the line of
 *    the burst, a rival left with no way out) and the forecast WITH that seed still leaves it a way
 *    to a dry cell.
 * 4. Otherwise it walks towards the best cell in reach: a power-up, a place to burst reeds from, a
 *    rival. It strolls only through cells with nothing wet coming, so every step stays dry.
 *
 * So a Normal or Hard bot never walks into a burst it could see coming and never drops a seed it
 * cannot get away from; what soaks it is a rival's seed that closes its last way out, or the tide.
 *
 * The three levels differ in how far ahead they see, how fast they react, how carefully they drop,
 * and what they go after (SKILLS below). Easy sees only a second ahead, dithers before it runs and
 * now and then drops a seed without looking for a way out. Normal sees every burst but reckons with
 * the tide only a few cells ahead when it picks where to stand, so sudden death can leave it cut off;
 * Hard plans the whole of it, traps a rival when it can, and runs to where there is room.
 *
 * Integers only; no clock; randomness only from `state.rng`.
 */

import { sfc32Next } from '../../engine/contracts/index.js';
import { HORIZON, NEVER, createPlan, createTimeline, dryFrom, forecast, plan, shortSight, stroll, type Timeline } from './danger.js';
import {
  CELLS,
  CELL_X,
  CELL_Y,
  FUSE_TICKS,
  IN_SEED,
  Item,
  MAX_LIVE_SEEDS,
  STEP,
  Tile,
  WET_REED,
  cellAt,
  centreX,
  centreY,
  dirBit,
  liveSeeds,
  rngInt,
  seedAt,
  type Duck,
  type SplashState,
} from './rules.js';

/** What makes a level. */
interface Skill {
  /** Ticks of the forecast the bot sees (HORIZON: all of it). */
  readonly sight: number;
  /** Ticks of the tide's course it reckons with: how well it plans its last stand. */
  readonly tide: number;
  /** Ticks it dithers before it runs from a danger it has seen. */
  readonly dither: number;
  /** Ticks between two looks for something new to do. */
  readonly think: number;
  /** How far it looks for somewhere to go, in ticks of walking. */
  readonly reach: number;
  /** Out of 100: seeds it drops without looking for a way out first. */
  readonly reckless: number;
  /** Out of 100: how often it takes a good place to drop a seed. */
  readonly eager: number;
  /** It checks whether a seed would leave a rival no way out, and keeps out of dead ends itself. */
  readonly traps: boolean;
  /** When it runs, it runs to a cell with room around it, not just the nearest dry one. */
  readonly roomy: boolean;
  /** What a power-up, a rival in the line of a burst, and being near a rival are worth to it. */
  readonly items: number;
  readonly hunt: number;
  readonly close: number;
}

export const SKILLS: readonly Skill[] = Object.freeze([
  { sight: 13, tide: 4, dither: 2, think: 9, reach: 18, reckless: 10, eager: 45, traps: false, roomy: false, items: 14, hunt: 12, close: 0 },
  { sight: HORIZON, tide: 8, dither: 0, think: 4, reach: 30, reckless: 0, eager: 75, traps: false, roomy: false, items: 40, hunt: 24, close: 4 },
  { sight: HORIZON, tide: HORIZON, dither: 0, think: 2, reach: 45, reckless: 0, eager: 100, traps: true, roomy: true, items: 70, hunt: 40, close: 4 },
]);

/** "Stays dry as far as anyone can see". */
const SAFE = 99;

/** The pond's future as the bot sees it (its own sight, its own reckoning with the tide). */
const now = createTimeline();
/** The same with the whole of the tide's course: what a Normal or Hard bot runs and drops by. */
const full = createTimeline();
const withSeed = createTimeline();
const mine = createPlan();
const theirs = createPlan();
/** Per cell: bit i set when duck i's middle is in it. */
const ducksIn = new Uint8Array(CELLS);

function roll(state: SplashState, percent: number): boolean {
  if (percent >= 100) return true;
  if (percent <= 0) return false;
  return rngInt(state.rng, 100, sfc32Next) < percent;
}

function stepByte(step: number): number {
  return step === 0 ? 0 : dirBit(step);
}

/** The byte of duck `i` for the coming tick. Changes only the duck's bot memory and `state.rng`. */
export function botByte(state: SplashState, i: number): number {
  const d = state.ducks[i]!;
  // Between two cells there is nothing to decide.
  if (d.moveT > 0 || d.alive === 0) return 0;
  const skill = SKILLS[d.level] ?? SKILLS[1]!;
  const here = cellAt(d.x, d.y);

  forecast(state, now, undefined, skill.tide);
  if (skill.sight < HORIZON) shortSight(now, skill.sight);
  // When there are bursts about, a bot that sees them all also counts the whole tide: it never runs
  // from a burst, or drops a seed, towards water that is about to rise. Easy has only what it sees.
  let sure = now;
  if (skill.sight >= HORIZON && skill.tide < HORIZON && burstsAbout(state)) {
    sure = full;
    forecast(state, full);
  }

  // Something wet is coming here: get out.
  if (!dryFrom(now, here, 0)) {
    d.goal = -1;
    d.think = 0;
    if (d.alarm < skill.dither) {
      d.alarm++;
      return 0;
    }
    plan(state, i, sure, mine, HORIZON - 1, !skill.roomy);
    if (mine.count > 0) return stepByte(mine.step[skill.roomy ? roomiest(state, i) : mine.nearest]!);
    // Nowhere stays dry (the tide, or a rival's seed across the only way out): last as long as it
    // can. The careful bot looks for a seed that makes it the last one dry.
    const lastStep = mine.lastStep;
    if (skill.traps) {
      const stand = lastStand(state, i, d, here, mine.lastTick);
      if (stand >= 0) return stand;
    }
    return stepByte(lastStep);
  }
  d.alarm = 0;

  if (d.think > 0) d.think--;
  // A bot that does not see far sits tight where it went to wait for its own seed.
  if (skill.sight < HORIZON && d.goal === here && d.think > 0) return 0;
  let dropFailed = false;
  if (d.think === 0 || d.goal < 0 || d.goal === here) {
    // A seed, here and now?
    const drop = considerDrop(state, i, d, skill, here);
    if (drop >= 0) return drop;
    dropFailed = drop === -2;
    chooseGoal(state, i, d, skill, here, dropFailed);
    d.think = skill.think;
  } else {
    stroll(state, i, now, mine, skill.reach);
  }
  // On towards the goal (the plan in `mine` is the current one either way).
  if (d.goal < 0 || d.goal === here || mine.safeAt[d.goal] === NEVER) {
    if (d.goal !== here) d.goal = -1;
    return 0;
  }
  return stepByte(mine.step[d.goal]!);
}

/**
 * Of the dry cells in `mine`: not simply the first one, but one with room around it, away from the
 * rivals: a duck that runs into a pocket is easy to shut in.
 */
function roomiest(state: SplashState, i: number): number {
  let best = mine.nearest;
  let bestScore = -9999;
  const soonest = mine.safeAt[mine.nearest]!;
  for (let c = 0; c < CELLS; c++) {
    const t = mine.safeAt[c]!;
    // Not much later than the quickest way out: running is still the point.
    if (t === NEVER || t > soonest + 9) continue;
    let far = 6;
    for (let k = 0; k < state.ducksN; k++) {
      const o = state.ducks[k]!;
      if (k === i || o.alive === 0) continue;
      const gap = (CELL_X[c]! > o.x ? CELL_X[c]! - o.x : o.x - CELL_X[c]!) + (CELL_Y[c]! > o.y ? CELL_Y[c]! - o.y : o.y - CELL_Y[c]!);
      if (gap < far) far = gap;
    }
    const score = (exits(state, c) * 6 + far * 2 - (t - soonest) * 2) * 8 + ((c * 5 + i * 3) & 7);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

/** True when there is a seed in the pond, or a burst that has not dried. */
function burstsAbout(state: SplashState): boolean {
  if (state.seeds.length > 0) return true;
  for (let c = 0; c < CELLS; c++) if (state.wet[c]! > 0) return true;
  return false;
}

/** How long duck `k` can stay dry in the pond `tl` describes: SAFE, or the tick it is soaked in. */
function survival(state: SplashState, k: number, tl: Timeline): number {
  plan(state, k, tl, theirs, HORIZON - 1, true);
  return theirs.count > 0 ? SAFE : theirs.lastTick;
}

/**
 * For a duck with no dry cell left to go to: a seed here, if with it the duck outlasts every rival
 * and without it it would not. Returns the byte, or -1.
 */
function lastStand(state: SplashState, i: number, d: Duck, here: number, myLast: number): number {
  if (!canDrop(state, i, d, here)) return -1;
  let rivalsNow = -1;
  for (let k = 0; k < state.ducksN; k++) {
    const o = state.ducks[k]!;
    if (k === i || o.alive === 0) continue;
    // A shield takes the burst: no use.
    if (o.shield === 1) return -1;
    const s = survival(state, k, now);
    if (s > rivalsNow) rivalsNow = s;
  }
  if (rivalsNow < 0 || myLast > rivalsNow) return -1;
  forecast(state, withSeed, { x: d.x, y: d.y, range: d.range });
  let rivalsThen = -1;
  for (let k = 0; k < state.ducksN; k++) {
    const o = state.ducks[k]!;
    if (k === i || o.alive === 0) continue;
    const s = survival(state, k, withSeed);
    if (s > rivalsThen) rivalsThen = s;
  }
  plan(state, i, withSeed, mine, HORIZON - 1, true);
  const mineThen = mine.count > 0 ? SAFE : mine.lastTick;
  if (mineThen <= rivalsThen) return -1;
  return IN_SEED | stepByte(mine.count > 0 ? mine.step[mine.nearest]! : mine.lastStep);
}

/** What a seed dropped in cell `c` with `range` would reach: reeds, and which rivals stand in its line. */
function scan(state: SplashState, c: number, range: number, self: number): number {
  let reeds = 0;
  let rivals = 0;
  const own = ducksIn[c]! & ~(1 << self);
  if (own !== 0) rivals |= own;
  for (let dir = 1; dir <= 4; dir++) {
    let at = c;
    for (let r = 0; r < range; r++) {
      at += STEP[dir]!;
      const tile = state.tiles[at]!;
      if (tile === Tile.Stone || tile === Tile.Deep) break;
      if (tile === Tile.Reed) {
        reeds++;
        break;
      }
      if (state.wet[at]! > 0 && (state.wetAx[at]! & WET_REED) !== 0) break;
      rivals |= ducksIn[at]! & ~(1 << self);
    }
  }
  return reeds | (rivals << 8);
}

function markDucks(state: SplashState): void {
  ducksIn.fill(0);
  for (let k = 0; k < state.ducksN; k++) {
    const o = state.ducks[k]!;
    if (o.alive === 1) {
      const c = cellAt(centreX(o), centreY(o));
      ducksIn[c] = ducksIn[c]! | (1 << k);
    }
  }
}

function canDrop(state: SplashState, i: number, d: Duck, here: number): boolean {
  return (
    state.tiles[here] === Tile.Floor &&
    state.seeds.length < MAX_LIVE_SEEDS &&
    liveSeeds(state, i) < d.cap &&
    seedAt(state, d.x, d.y) === undefined
  );
}

/**
 * Decides about a seed in the duck's cell. Returns the byte that drops it and takes the first step
 * away, -1 when there is no reason for one here, -2 when there is a reason but no way out after it.
 */
function considerDrop(state: SplashState, i: number, d: Duck, skill: Skill, here: number): number {
  if (!canDrop(state, i, d, here)) return -1;
  markDucks(state);
  const seen = scan(state, here, d.range, i);
  const reeds = seen & 255;
  const inLine = seen >> 8;
  // A rival close by may be worth a look even when it is not in the line: it may have no way round.
  let near = false;
  if (skill.traps) {
    for (let k = 0; k < state.ducksN && !near; k++) {
      const o = state.ducks[k]!;
      if (k === i || o.alive === 0) continue;
      const dx = o.x > d.x ? o.x - d.x : d.x - o.x;
      const dy = o.y > d.y ? o.y - d.y : d.y - o.y;
      near = dx + dy <= d.range + 2;
    }
  }
  const hunting = skill.hunt > 0 && inLine !== 0;
  if (reeds === 0 && !hunting && !near) return -1;

  const seed = { x: d.x, y: d.y, range: d.range };
  // The way out must hold against the whole tide (for Easy: against all it would see if it looked).
  forecast(state, withSeed, seed);
  plan(state, i, withSeed, mine, HORIZON - 1, true);
  const wayOut = mine.count > 0;
  const firstStep = wayOut ? mine.step[mine.nearest]! : 0;
  const refuge = wayOut ? mine.nearest : -1;

  let trapped = false;
  if (skill.traps && wayOut) {
    for (let k = 0; k < state.ducksN && !trapped; k++) {
      const o = state.ducks[k]!;
      if (k === i || o.alive === 0 || o.shield === 1 || o.inv > FUSE_TICKS) continue;
      // Only a rival that has a way out now can be said to lose it to this seed.
      trapped = survival(state, k, now) === SAFE && survival(state, k, withSeed) < SAFE;
    }
  }
  if (reeds === 0 && !hunting && !trapped) return -1;
  if (!wayOut) {
    if (!roll(state, skill.reckless)) return -2;
    // Easy, now and then: drop it anyway and hope.
    d.goal = -1;
    d.think = skill.think;
    return IN_SEED;
  }
  if (!trapped && !roll(state, skill.eager)) return -1;
  // Drop, and start for the dry cell at once. A bot that does not see far holds on to that cell
  // until its seed has burst.
  d.goal = refuge;
  d.think = skill.sight < HORIZON ? FUSE_TICKS + 4 : skill.think;
  return IN_SEED | stepByte(firstStep);
}

/** Picks the best cell in reach and plans the way (left in `mine`). */
function chooseGoal(state: SplashState, i: number, d: Duck, skill: Skill, here: number, dropFailed: boolean): void {
  stroll(state, i, now, mine, skill.reach);
  markDucks(state);
  const haveSeed = liveSeeds(state, i) < d.cap;
  // The nearest rival, to drift towards when there is nothing better to do.
  let rivalX = -1;
  let rivalY = -1;
  let rivalFar = 99;
  for (let k = 0; k < state.ducksN; k++) {
    const o = state.ducks[k]!;
    if (k === i || o.alive === 0) continue;
    const far = (o.x > d.x ? o.x - d.x : d.x - o.x) + (o.y > d.y ? o.y - d.y : d.y - o.y);
    if (far < rivalFar) {
      rivalFar = far;
      rivalX = o.x;
      rivalY = o.y;
    }
  }
  // A bot with nothing to gain anywhere still moves: a cell picked by the dice.
  const whim = skill.close === 0 ? rngInt(state.rng, CELLS, sfc32Next) : -1;

  let best = here;
  let bestScore = -9999;
  for (let c = 0; c < CELLS; c++) {
    const t = mine.safeAt[c]!;
    if (t === NEVER) continue;
    let score = -t;
    if (state.items[c] !== Item.None) score += skill.items;
    if (haveSeed && !(dropFailed && c === here)) {
      const seen = scan(state, c, d.range, i);
      const reeds = seen & 255;
      if (reeds > 0) score += 10 + 5 * reeds;
      if (seen >> 8 !== 0) score += skill.hunt;
    }
    if (skill.close > 0 && rivalX >= 0) {
      const far = (CELL_X[c]! > rivalX ? CELL_X[c]! - rivalX : rivalX - CELL_X[c]!) + (CELL_Y[c]! > rivalY ? CELL_Y[c]! - rivalY : rivalY - CELL_Y[c]!);
      score -= skill.close * far;
    }
    if (skill.traps && rivalFar <= 6 && exits(state, c) <= 1) score -= 12;
    if (whim >= 0) score += 12 - ((c > whim ? c - whim : whim - c) % 13);
    // Ties: a fixed order that differs from duck to duck.
    score = score * 8 + ((c * 5 + i * 3) & 7);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  d.goal = best;
}

/** Open neighbours of cell `c` (a dead end has one). */
function exits(state: SplashState, c: number): number {
  let n = 0;
  for (let dir = 1; dir <= 4; dir++) {
    const to = c + STEP[dir]!;
    if (state.tiles[to] === Tile.Floor && seedAt(state, CELL_X[to]!, CELL_Y[to]!) === undefined) n++;
  }
  return n;
}
