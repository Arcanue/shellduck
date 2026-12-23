/**
 * Featherstorm's detail ladder: how much the renderer draws, stepped down when frames come late
 * and back up when they come on time again.
 *
 * It sits on top of the engine's own QualityLadder (engine/loop/ladder.ts), which lowers the frame
 * rate, then the pixel mode, then the colour depth, from what it measures at the terminal. A game
 * cannot see those measurements, but it can see their effect: the time between two of its own
 * `render` calls. When the engine has had to drop to 20 or 15 frames a second, or the machine is too
 * busy to draw 30, frames arrive more than 45 ms apart, and that is this ladder's signal to send
 * less: flatter walls first, then half the rays, then half the rows. Fewer bytes and less raster
 * work let the engine climb back, and this ladder follows it up.
 *
 * Input never depends on any of this. The simulation runs at its own fixed 60 steps a second and
 * takes every input in the step it arrives in; a slow or skipped frame only means the player sees
 * fewer pictures of the same run (module-keymap.test.ts, 'under load', drives a session through a
 * stalled renderer to hold that; budget.test.ts, 'the detail ladder', checks the steps and their cost;
 * debug-hud.test.ts and the new-games-budget gate's detail run show the level in a real hub).
 *
 * This file is bookkeeping only: plain numbers in, a level out. It never reads a clock itself and
 * never touches the game state, so the simulation stays deterministic whatever it decides.
 */

/** Detail levels, from everything to the least. */
export const DETAIL_FULL = 0;
/** Coarser wall textures (one level of detail down). */
export const DETAIL_SOFT = 1;
/** Flat walls in plain light, and one ray for every two columns. */
export const DETAIL_WIDE = 2;
/** As WIDE, and one pixel row per cell instead of two. */
export const DETAIL_COARSE = 3;
export const DETAIL_LEVELS = 4;

/** What the renderer does at a detail level. */
export interface DetailSpec {
  /** Added to every wall's level of detail (0: as measured, 4: always flat). */
  readonly lodBias: number;
  /** Columns per ray. */
  readonly stride: 1 | 2;
  /** Lamplight, flagstones, shadows and what hangs on the walls. */
  readonly rich: boolean;
  /** One pixel row per cell (half the rows) instead of half blocks. */
  readonly cellRows: boolean;
}

export const DETAIL_SPECS: readonly DetailSpec[] = Object.freeze([
  Object.freeze({ lodBias: 0, stride: 1 as const, rich: true, cellRows: false }),
  Object.freeze({ lodBias: 1, stride: 1 as const, rich: true, cellRows: false }),
  Object.freeze({ lodBias: 4, stride: 2 as const, rich: false, cellRows: false }),
  Object.freeze({ lodBias: 4, stride: 2 as const, rich: false, cellRows: true }),
]);

export const DETAIL_TUNING = Object.freeze({
  /** A frame this long after the previous one is late (30 fps is 33 ms; 20 fps is 50 ms). */
  slowMs: 45,
  /** Gaps longer than this are not frames at all (a pause, a hidden window): ignored. */
  ignoreMs: 250,
  /** Frames looked back on, and how many late ones among them step down. */
  window: 10,
  downAt: 5,
  /** Time at a level before it may step down again. */
  downCooldownMs: 1000,
  /** On-time frames in a row before the first climb; doubles after a climb that did not hold. */
  climbMs: 3000,
  climbMaxMs: 60_000,
  /** A climb "held" when the level stays up this long. */
  heldMs: 5000,
});

/** The ladder's memory. Create one per view; pass the same one to every `observeDetail`. */
export interface DetailState {
  level: number;
  /** Time of the last frame seen, or -1. */
  lastMs: number;
  /** The last `window` frames: 1 for late, 0 for on time (a ring), and how many are filled. */
  readonly recent: Uint8Array;
  at: number;
  filled: number;
  /** When the level last changed, and whether that change was a climb. */
  changedMs: number;
  climbed: boolean;
  /** When the current run of on-time frames began, or -1. */
  fastSinceMs: number;
  /** On-time time needed before the next climb. */
  climbWaitMs: number;
}

export function createDetail(level = DETAIL_FULL): DetailState {
  return { level, lastMs: -1, recent: new Uint8Array(DETAIL_TUNING.window), at: 0, filled: 0, changedMs: 0, climbed: false, fastSinceMs: -1, climbWaitMs: DETAIL_TUNING.climbMs };
}

/**
 * Tells the ladder a frame is being drawn at `nowMs` (the render context's clock) and returns the
 * detail level to draw it at.
 */
export function observeDetail(d: DetailState, nowMs: number): number {
  const T = DETAIL_TUNING;
  const last = d.lastMs;
  d.lastMs = nowMs;
  if (last < 0) {
    d.changedMs = nowMs;
    return d.level;
  }
  const dt = nowMs - last;
  if (!(dt > 0) || dt > T.ignoreMs) {
    // Not a frame gap: start measuring again from here.
    d.filled = 0;
    d.at = 0;
    d.fastSinceMs = -1;
    return d.level;
  }
  const late = dt > T.slowMs;
  d.recent[d.at] = late ? 1 : 0;
  d.at = (d.at + 1) % T.window;
  if (d.filled < T.window) d.filled++;
  if (late) d.fastSinceMs = -1;
  else if (d.fastSinceMs < 0) d.fastSinceMs = last;

  let lateCount = 0;
  for (let i = 0; i < d.filled; i++) lateCount += d.recent[i]!;
  if (lateCount >= T.downAt && d.level < DETAIL_LEVELS - 1 && nowMs - d.changedMs >= T.downCooldownMs) {
    // A climb that fell straight back did not hold: wait twice as long before the next try.
    if (d.climbed && nowMs - d.changedMs < T.heldMs) d.climbWaitMs = Math.min(T.climbMaxMs, d.climbWaitMs * 2);
    d.level++;
    d.changedMs = nowMs;
    d.climbed = false;
    d.filled = 0;
    d.at = 0;
    d.fastSinceMs = -1;
    return d.level;
  }
  if (d.level > DETAIL_FULL && d.fastSinceMs >= 0 && nowMs - d.fastSinceMs >= d.climbWaitMs) {
    // The last climb held: the next one may come as quickly as the first.
    if (d.climbed && nowMs - d.changedMs >= T.heldMs) d.climbWaitMs = T.climbMs;
    d.level--;
    d.changedMs = nowMs;
    d.climbed = true;
    d.filled = 0;
    d.at = 0;
    d.fastSinceMs = nowMs;
  }
  return d.level;
}
