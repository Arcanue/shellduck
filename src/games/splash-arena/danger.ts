/**
 * Splash Arena's danger map: which cells will be wet at which tick, and where a duck can get to
 * without being soaked on the way.
 *
 * `forecast` plays the pond forward with nobody touching anything: every seed bursts at its time,
 * bursts set off other seeds two ticks later, reeds in the way burst and stop the arm, the tide
 * takes its cells. The result is exact for a pond in which no seed is sliding and nobody drops
 * another one (danger.test.ts checks it against the real simulation, tick by tick).
 *
 * `plan` then searches cell by tick: a duck stands a tick, or walks to a neighbour in two or three,
 * and each tick the cell its middle is in must be dry. It finds, for every cell in reach, the first
 * tick the duck can stand there with nothing wet to come.
 *
 * The bots (bot.ts) use both, and so do the tests as an oracle. Integers only.
 */

import { TIDE_ORDER, POND_CELLS } from './arena.js';
import {
  BLAST_TICKS,
  CELLS,
  CELL_X,
  CELL_Y,
  CHAIN_TICKS,
  DX,
  DY,
  FUSE_TICKS,
  Mode,
  SHRINK_EVERY,
  STEP,
  Tile,
  WET_REED,
  cellAt,
  centreX,
  centreY,
  type SplashState,
} from './rules.js';

/** Ticks the forecast covers. Every seed in the pond has burst and dried long before the end. */
export const HORIZON = 64;
/** "Not within the forecast". */
export const NEVER = 255;

/** What `forecast` fills in. */
export interface Timeline {
  /**
   * Per cell, 64 bits in two words: bit t says the soak check of tick t finds the cell wet. Tick 0
   * is the tick about to be stepped.
   */
  readonly lo: Uint32Array;
  readonly hi: Uint32Array;
  /**
   * The first tick a duck may start walking into the cell: 0 for open water, the tick after the seed
   * or reed in it bursts, NEVER for stone, deep water and what does not burst in time.
   */
  readonly openAt: Uint8Array;
  /** Reeds the extra seed bursts, and whether it sets off (or is set off by) another seed. */
  reeds: number;
  chained: number;
}

export function createTimeline(): Timeline {
  return { lo: new Uint32Array(CELLS), hi: new Uint32Array(CELLS), openAt: new Uint8Array(CELLS), reeds: 0, chained: 0 };
}

/** A seed that is not in the pond yet: "what if I dropped one here now". */
export interface ExtraSeed {
  readonly x: number;
  readonly y: number;
  readonly range: number;
}

/** Bits `from`..`to` of a 32-bit word (0 ≤ from ≤ to ≤ 31). */
function bits(from: number, to: number): number {
  const upTo = to >= 31 ? 0xffffffff : ((1 << (to + 1)) - 1) >>> 0;
  return ((upTo >>> from) << from) >>> 0;
}

/** Marks cell `c` wet for the ticks `from`..`to` (cut off at the horizon). */
function mark(tl: Timeline, c: number, from: number, to: number): void {
  if (from >= HORIZON) return;
  const end = to >= HORIZON ? HORIZON - 1 : to;
  if (from <= 31) tl.lo[c] = (tl.lo[c]! | bits(from, end > 31 ? 31 : end)) >>> 0;
  if (end >= 32) tl.hi[c] = (tl.hi[c]! | bits(from > 32 ? from - 32 : 0, end - 32)) >>> 0;
}

/** True when the soak check of tick `t` finds cell `c` wet. Past the horizon: as at its last tick. */
export function wetAt(tl: Timeline, c: number, t: number): boolean {
  if (t <= 31) return ((tl.lo[c]! >>> t) & 1) === 1;
  return ((tl.hi[c]! >>> (t >= HORIZON ? 31 : t - 32)) & 1) === 1;
}

/** True when cell `c` is dry at tick `t` and stays dry as far as the forecast goes. */
export function dryFrom(tl: Timeline, c: number, t: number): boolean {
  if (t >= HORIZON) return (tl.hi[c]! >>> 31) === 0;
  if (t >= 32) return tl.hi[c]! >>> (t - 32) === 0;
  return tl.hi[c] === 0 && tl.lo[c]! >>> t === 0;
}

/** Forgets every wet tick from `t` on: how a duck sees the pond that only looks `t` ticks ahead. */
export function shortSight(tl: Timeline, t: number): void {
  if (t >= HORIZON) return;
  const keepLo = t >= 32 ? 0xffffffff : t <= 0 ? 0 : bits(0, t - 1);
  const keepHi = t > 32 ? bits(0, t - 33) : 0;
  for (let c = 0; c < CELLS; c++) {
    tl.lo[c] = (tl.lo[c]! & keepLo) >>> 0;
    tl.hi[c] = (tl.hi[c]! & keepHi) >>> 0;
  }
}

// Scratch for `forecast`: the pond as it changes, and the seeds with their burst ticks.
const fTiles = new Uint8Array(CELLS);
const fBlock = new Uint8Array(CELLS);
const fTide = new Uint8Array(CELLS);
const fSeedAt = new Int8Array(CELLS);
const MAX_F_SEEDS = 32;
const fCell = new Uint8Array(MAX_F_SEEDS);
const fTime = new Uint8Array(MAX_F_SEEDS);
const fRange = new Uint8Array(MAX_F_SEEDS);
const fDone = new Uint8Array(MAX_F_SEEDS);

/**
 * Fills `tl` with the pond's future as it is now, or as it would be with `extra` dropped this tick.
 * A sliding seed is taken to burst where it would come to rest if no duck moved. `tideSight` is how
 * many ticks ahead the tide's course is taken into account (all of it by default).
 */
export function forecast(state: SplashState, tl: Timeline, extra?: ExtraSeed, tideSight: number = HORIZON): void {
  const { tiles, wet, wetAx } = state;
  tl.reeds = 0;
  tl.chained = 0;
  for (let c = 0; c < CELLS; c++) {
    const tile = tiles[c]!;
    fTiles[c] = tile;
    fTide[c] = NEVER;
    fSeedAt[c] = -1;
    tl.lo[c] = 0;
    tl.hi[c] = 0;
    tl.openAt[c] = tile === Tile.Floor ? 0 : NEVER;
    const w = wet[c]!;
    fBlock[c] = 0;
    if (tile === Tile.Deep) {
      mark(tl, c, 0, HORIZON - 1);
    } else if (w > 0) {
      mark(tl, c, 0, w - 1);
      if ((wetAx[c]! & WET_REED) !== 0) fBlock[c] = w;
    }
  }

  // The tide: the tick each of the next cells goes under. From then on it soaks for good.
  let first = -1;
  if (state.sudden !== 0) {
    first = (SHRINK_EVERY - ((state.tideT + 1) % SHRINK_EVERY)) % SHRINK_EVERY;
  } else if (state.mode === Mode.Classic && state.clock - state.tick < HORIZON) {
    const start = state.clock - state.tick;
    first = (start < 1 ? 1 : start) + SHRINK_EVERY - 1;
  }
  if (first >= 0) {
    const sight = tideSight < HORIZON ? tideSight : HORIZON;
    for (let n = state.tideN, t = first; n < POND_CELLS && t < sight; n++, t += SHRINK_EVERY) {
      const c = TIDE_ORDER[n]!;
      fTide[c] = t;
      mark(tl, c, t, HORIZON - 1);
    }
  }

  // The seeds, each with the tick it bursts in (fuse f at the start of tick 0: tick f - 1).
  let n = 0;
  for (const s of state.seeds) {
    if (n >= MAX_F_SEEDS - 1) break;
    let x = s.x;
    let y = s.y;
    if (s.dir !== 0) {
      // Sliding: one cell a tick until something is in the way.
      for (let k = 0; k < s.fuse; k++) {
        const nx = x + DX[s.dir]!;
        const ny = y + DY[s.dir]!;
        if (!slideOpen(state, nx, ny, s.x, s.y)) break;
        x = nx;
        y = ny;
      }
    }
    fCell[n] = cellAt(x, y);
    fTime[n] = s.fuse - 1;
    fRange[n] = s.range;
    fDone[n] = 0;
    n++;
  }
  let extraAt = -1;
  if (extra !== undefined) {
    extraAt = n;
    const c = cellAt(extra.x, extra.y);
    fCell[n] = c;
    // Dropped into a burst, it goes off with it.
    fTime[n] = (wet[c]! > 0 ? CHAIN_TICKS : FUSE_TICKS) - 1;
    fRange[n] = extra.range;
    fDone[n] = 0;
    n++;
  }
  for (let k = 0; k < n; k++) {
    const c = fCell[k]!;
    if (fSeedAt[c] < 0) fSeedAt[c] = k;
    tl.openAt[c] = NEVER;
  }

  // Burst them in order of time (seeds of the same tick: in the order they were dropped).
  for (;;) {
    let k = -1;
    let tb = HORIZON;
    for (let j = 0; j < n; j++) {
      if (fDone[j] === 0 && fTime[j]! < tb) {
        tb = fTime[j]!;
        k = j;
      }
    }
    if (k < 0) break;
    fDone[k] = 1;
    const origin = fCell[k]!;
    // The tide got there first: the seed is gone without a burst.
    if (fTide[origin]! < tb) continue;
    if (fSeedAt[origin] === k) fSeedAt[origin] = -1;
    tl.openAt[origin] = tb + 1;
    mark(tl, origin, tb, tb + BLAST_TICKS - 1);
    if (fBlock[origin]! > tb) fBlock[origin] = tb + BLAST_TICKS;
    const range = fRange[k]!;
    for (let dir = 1; dir <= 4; dir++) {
      let c = origin;
      for (let r = 0; r < range; r++) {
        c += STEP[dir]!;
        const tile = fTide[c]! < tb ? Tile.Deep : fTiles[c]!;
        if (tile === Tile.Stone || tile === Tile.Deep) break;
        if (tile === Tile.Reed) {
          fTiles[c] = Tile.Floor;
          fBlock[c] = tb + BLAST_TICKS;
          tl.openAt[c] = tb + 1;
          mark(tl, c, tb, tb + BLAST_TICKS - 1);
          if (k === extraAt) tl.reeds++;
          break;
        }
        mark(tl, c, tb, tb + BLAST_TICKS - 1);
        if (fBlock[c]! > tb) {
          fBlock[c] = tb + BLAST_TICKS;
          break;
        }
        const other = fSeedAt[c]!;
        if (other >= 0 && fDone[other] === 0) {
          if (other === extraAt || k === extraAt) tl.chained = 1;
          if (fTime[other]! > tb + CHAIN_TICKS) fTime[other] = tb + CHAIN_TICKS;
        }
      }
    }
  }
}

/** As the simulation's own check for a sliding seed, with the ducks where they are now. */
function slideOpen(state: SplashState, x: number, y: number, selfX: number, selfY: number): boolean {
  if (state.tiles[cellAt(x, y)] !== Tile.Floor) return false;
  for (const s of state.seeds) if (s.x === x && s.y === y && !(s.x === selfX && s.y === selfY)) return false;
  for (let i = 0; i < state.ducksN; i++) {
    const d = state.ducks[i]!;
    if (d.alive === 1 && centreX(d) === x && centreY(d) === y) return false;
  }
  return true;
}

// ─── The search ──────────────────────────────────────────────────────────────────────────────────

/** What `plan` fills in for one duck. */
export interface Plan {
  /**
   * Per cell: the first tick the duck can stand in it, free to act, with nothing wet to come there
   * (NEVER when there is no such tick in reach).
   */
  readonly safeAt: Uint8Array;
  /** Per cell: the first step of the way there: 0 wait, 1..4 a direction. */
  readonly step: Uint8Array;
  /** Cells with a `safeAt`. */
  count: number;
  /** The cell that is safe soonest (-1: none), and the first step towards it. */
  nearest: number;
  /** With no safe cell: the latest tick some way stays dry until, and its first step. */
  lastTick: number;
  lastStep: number;
  /** The duck is in the middle of a move that takes it into the wet before it can act again. */
  caught: number;
}

export function createPlan(): Plan {
  return { safeAt: new Uint8Array(CELLS), step: new Uint8Array(CELLS), count: 0, nearest: -1, lastTick: 0, lastStep: 0, caught: 0 };
}

const MAX_T = HORIZON;
/** Per (tick, cell): 0 not reached, else 1 + the first step that led there (5: no step taken yet). */
const pSeen = new Uint8Array((MAX_T + 4) * CELLS);
const pFront = new Uint8Array((MAX_T + 4) * CELLS);
const pLen = new Uint8Array(MAX_T + 4);
const ROOT = 5;

/**
 * Searches where duck `i` can get to in the pond that `tl` describes, up to tick `maxT`. The duck
 * walks at its own pace (Flippers or not); a shield is not counted on. With `firstOnly` the search
 * stops at the first safe cell.
 */
export function plan(state: SplashState, i: number, tl: Timeline, out: Plan, maxT: number = MAX_T - 1, firstOnly = false): void {
  const d = state.ducks[i]!;
  const limit = maxT >= MAX_T ? MAX_T - 1 : maxT;
  out.safeAt.fill(NEVER);
  out.step.fill(0);
  out.count = 0;
  out.nearest = -1;
  out.lastTick = 0;
  out.lastStep = 0;
  out.caught = 0;
  const pace = d.flippers === 1 ? 2 : 3;

  // A move under way runs its course first.
  const t0 = d.moveT;
  for (let k = 0; k < t0; k++) {
    const left = t0 - (k + 1);
    const c = left * 2 > d.moveN ? cellAt(d.fx, d.fy) : cellAt(d.x, d.y);
    if (wetAt(tl, c, k)) {
      out.caught = 1;
      out.lastTick = k;
      return;
    }
  }
  if (t0 > limit) return;
  for (let t = t0; t <= limit + 3; t++) pLen[t] = 0;
  const start = cellAt(d.x, d.y);
  pSeen.fill(0, t0 * CELLS, (limit + 4) * CELLS);
  pSeen[t0 * CELLS + start] = ROOT + 1;
  pFront[t0 * CELLS] = start;
  pLen[t0] = 1;

  for (let t = t0; t <= limit; t++) {
    const base = t * CELLS;
    const len = pLen[t]!;
    for (let f = 0; f < len; f++) {
      const c = pFront[base + f]!;
      const label = pSeen[base + c]! - 1;
      if (t >= out.lastTick) {
        // The latest tick any way reaches: for a duck with no way out, the way that lasts longest.
        if (t > out.lastTick || out.lastStep === 0) {
          out.lastTick = t;
          out.lastStep = label === ROOT ? 0 : label;
        }
      }
      if (out.safeAt[c] === NEVER && dryFrom(tl, c, t)) {
        out.safeAt[c] = t;
        out.step[c] = label === ROOT ? 0 : label;
        if (out.count === 0) out.nearest = c;
        out.count++;
        if (firstOnly) return;
      }
      if (t === limit) continue;
      const dryHere = !wetAt(tl, c, t);
      // Stand a tick.
      if (dryHere) push(t + 1, c, label === ROOT ? 0 : label);
      // Walk to a neighbour.
      for (let dir = 1; dir <= 4; dir++) {
        const to = c + STEP[dir]!;
        if (tl.openAt[to]! > t) continue;
        if (pace === 3) {
          if (!dryHere || wetAt(tl, to, t + 1) || wetAt(tl, to, t + 2)) continue;
        } else if (wetAt(tl, to, t) || wetAt(tl, to, t + 1)) {
          continue;
        }
        push(t + pace, to, label === ROOT ? dir : label);
      }
    }
  }
}

function push(t: number, c: number, label: number): void {
  const at = t * CELLS + c;
  if (pSeen[at] !== 0) return;
  pSeen[at] = label + 1;
  pFront[t * CELLS + pLen[t]!] = c;
  pLen[t] = pLen[t]! + 1;
}

const sQueue = new Uint8Array(CELLS);

/**
 * The cheap search, for a duck that stands somewhere safe and is in no hurry: where it can walk
 * through cells that have nothing wet coming at all, so that the timing does not matter. Fills
 * `out.safeAt` with the ticks of walking to each such cell (up to `maxT`) and `out.step` with the
 * first step.
 */
export function stroll(state: SplashState, i: number, tl: Timeline, out: Plan, maxT: number): void {
  const d = state.ducks[i]!;
  out.safeAt.fill(NEVER);
  out.step.fill(0);
  out.count = 0;
  out.nearest = -1;
  out.lastTick = 0;
  out.lastStep = 0;
  out.caught = 0;
  const pace = d.flippers === 1 ? 2 : 3;
  const start = cellAt(d.x, d.y);
  out.safeAt[start] = 0;
  out.nearest = start;
  out.count = 1;
  sQueue[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const c = sQueue[head++]!;
    const t = out.safeAt[c]! + pace;
    if (t > maxT) continue;
    for (let dir = 1; dir <= 4; dir++) {
      const to = c + STEP[dir]!;
      if (out.safeAt[to] !== NEVER || tl.openAt[to] !== 0 || !dryFrom(tl, to, 0)) continue;
      out.safeAt[to] = t;
      out.step[to] = c === start ? dir : out.step[c]!;
      out.count++;
      sQueue[tail++] = to;
    }
  }
}

const oracleTimeline = createTimeline();
const oraclePlan = createPlan();

/**
 * True when duck `i` can still stay dry in the pond as it is, if nobody drops another seed: the
 * question the bots ask before every step, and the tests ask about every step the bots took.
 * With `extra`: the same, had the duck just dropped that seed. With `tideSight`: counting only that
 * much of the tide's course.
 */
export function canStayDry(state: SplashState, i: number, extra?: ExtraSeed, tideSight: number = HORIZON): boolean {
  forecast(state, oracleTimeline, extra, tideSight);
  plan(state, i, oracleTimeline, oraclePlan, MAX_T - 1, true);
  return oraclePlan.count > 0;
}

/** The column and row of a cell (for callers that walk cells by index). */
export function cellX(c: number): number {
  return CELL_X[c]!;
}
export function cellY(c: number): number {
  return CELL_Y[c]!;
}
