/**
 * Mouse look for real-time games (report 05 §3.4): pointer motion and horizontal wheel turned into a
 * per-step look delta in angle units (fixed.ts: ANGLE_UNITS per turn).
 *
 * Terminals have no pointer lock and no relative motion. What they do give is a report per motion
 * with the pointer's cell (and pixel, with 1016), from which the tracker sums the motion since the
 * previous step (`PointerState.moveX/movePx`, `wheelX`). Three sources, all optional:
 * - **Motion**: cells (or pixels, finer) times a gain. The pointer stops at the window edge, so…
 * - **Edge zones**: a pointer pushed outwards into the outer strip of the view keeps the look turning,
 *   the faster the nearer it is to the edge, so turning never hits a wall. Past the view (the sessions
 *   list stands beside it) it turns as at the very edge. Only such a push starts it;
 *   any other movement (back inwards, up, down) ends it at once and it stays ended, and a pointer left
 *   lying there ends it after one full turn: nobody knows whether a hand is still on the mouse.
 * - **Horizontal wheel** (a trackpad swipe): relative and unbounded, the best turn source there is.
 *
 * **Sideways only.** A game with a level view (`sidewaysOnly`) turns left and right and nothing else. A
 * finger on a trackpad never goes straight up: its stroke drifts sideways, and the view would swing
 * with it. So travel counts as a turn only while the last strokes went more sideways than up or down;
 * steeper ones fade out, and below half as wide as high they turn nothing.
 *
 * Rules that make it fit a fixed-step, replayable simulation:
 * - **Deterministic**: integer arithmetic only (motion and wheel sums are integers, gains are
 *   integers, the fractional part carries to the next step), so the same pointer sequence gives the
 *   same deltas on every machine; the deltas go into the game's input and are recorded with it.
 * - **Frame-rate independent**: motion is summed per sim step, so the render rate never matters;
 *   the edge rate and the clamp are per second and spread over steps with a carried remainder, so a
 *   30 Hz and a 60 Hz game turn the same amount per second.
 * - **Re-entry is not motion**: a pointer that left the window on one side and came back on the other
 *   reports one leap; travel of more than half the view in one step is dropped.
 * - **Clamped**: at most `maxPerSecond / simHz` units per step and axis; the excess is dropped (a
 *   flick across the window never spins the view more than a set amount in one step).
 */

import { ANGLE_UNITS, type PointerState, type Size } from '../../contracts/index.js';

/** Options for `createMouseLook`. */
export interface MouseLookOptions {
  /** The game's simulation rate (`meta.simHz`). */
  readonly simHz: number;
  /** Angle units per cell of pointer motion (default 24: sweeping 80 columns is about half a turn). */
  readonly cellGain?: number;
  /** Angle units per horizontal wheel notch (default 24, like a cell of motion: a swipe sends many). */
  readonly wheelGain?: number;
  /** Largest turn per second on each axis, in angle units (default 16384, 4 turns: a flick, not a spin). */
  readonly maxPerSecond?: number;
  /** Width of each edge zone in percent of the view width (default 6; 0 turns edge zones off). */
  readonly edgePercent?: number;
  /** Turn rate at the very edge, angle units per second (default 2600, falling towards the middle). */
  readonly edgeRate?: number;
  /** Sensitivity in percent, applied to motion and wheel (default 100; Settings offers 25–400). */
  readonly sensitivity?: number;
  /** The view has no up and down: up-and-down strokes turn nothing, whatever their drift (default false). */
  readonly sidewaysOnly?: boolean;
  /** Pointer up looks down (default false: moving the pointer up looks up, which is -y). */
  readonly invertY?: boolean;
}

/** The pointer fields mouse look reads (a PointerState satisfies it). */
export type LookPointer = Pick<PointerState, 'known' | 'x' | 'moveX' | 'moveY' | 'movePx' | 'movePy' | 'wheelX' | 'wheelY'>;

/** One step's look delta. */
export interface LookDelta {
  readonly dx: number;
  readonly dy: number;
}

/** Mouse look state: the carried remainders. */
export interface MouseLook {
  /**
   * The look delta for one sim step, from the pointer's per-step sums. `edges` false: the edge zones
   * rest (a terminal that reports the pointer only while a button is down cannot tell where it is now).
   */
  update(pointer: LookPointer, view: Size, cellPx?: Size, edges?: boolean): LookDelta;
  /** Forgets carried fractions (pause, scheme or sensitivity change). */
  reset(): void;
  /** Largest |delta| per step and axis. */
  readonly maxPerStep: number;
}

export const LOOK_DEFAULTS = Object.freeze({ cellGain: 24, wheelGain: 24, maxPerSecond: 16384, edgePercent: 6, edgeRate: 2600, sensitivity: 100 });

/** Creates mouse look for a game running at `options.simHz`. */
export function createMouseLook(options: MouseLookOptions): MouseLook {
  const simHz = Math.max(1, Math.trunc(options.simHz));
  const int = (v: number | undefined, d: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Math.trunc(v ?? d)));
  const cellGain = int(options.cellGain, LOOK_DEFAULTS.cellGain, 0, 4096);
  const wheelGain = int(options.wheelGain, LOOK_DEFAULTS.wheelGain, 0, 4096);
  const maxPerSecond = int(options.maxPerSecond, LOOK_DEFAULTS.maxPerSecond, 0, 1 << 20);
  const edgePercent = int(options.edgePercent, LOOK_DEFAULTS.edgePercent, 0, 50);
  const edgeRate = int(options.edgeRate, LOOK_DEFAULTS.edgeRate, 0, 1 << 20);
  const sensitivity = int(options.sensitivity, LOOK_DEFAULTS.sensitivity, 1, 1000);
  const ySign = options.invertY ? -1 : 1;
  const maxPerStep = Math.trunc(maxPerSecond / simHz);

  // Remainders, as numerators over each source's own denominator.
  let carryX = 0;
  let carryY = 0;
  let carryEdge = 0;
  /** What the edge zones may still turn before the pointer has to move again. */
  let edgeLeft = 0;
  /** Recent travel sideways and up or down, fading by a quarter each step. */
  let wide = 0;
  let high = 0;

  /** How much of a stroke is a turn, in eighths: all of one wider than high, none below half as wide. */
  const turning = (h: number, v: number): number => {
    wide += h * 16 - (wide >> 2);
    high += v * 16 - (high >> 2);
    return wide >= high ? 8 : wide * 2 <= high ? 0 : Math.trunc((8 * (2 * wide - high)) / high);
  };

  /** acc += num; returns the whole part of acc / den (toward zero) and keeps the rest. */
  const take = (acc: number, num: number, den: number): [number, number] => {
    const total = acc + num;
    const whole = Math.trunc(total / den);
    return [whole, total - whole * den];
  };

  const clamp = (v: number): number => Math.min(maxPerStep, Math.max(-maxPerStep, v));

  return {
    maxPerStep,

    update(pointer, view, cellPx, edges = true) {
      if (!pointer.known) return { dx: 0, dy: 0 };
      // Motion: pixels when the terminal reports them (finer), else cells.
      const pixels = pointer.movePx !== undefined && pointer.movePy !== undefined && cellPx !== undefined && cellPx.width > 0 && cellPx.height > 0;
      const leap = Math.abs(pointer.moveX) * 2 > view.width || Math.abs(pointer.moveY) * 2 > view.height;
      const mx = leap ? 0 : pixels ? pointer.movePx! * cellPx!.height : pointer.moveX;
      const my = leap ? 0 : pixels ? pointer.movePy! * cellPx!.width : pointer.moveY;
      // Pixel motion is scaled so one cell's worth of pixels equals one cell (x by width, y by height):
      // both axes share the denominator width × height × 100.
      const area = pixels ? cellPx!.width * cellPx!.height : 1;
      const den = area * 800;
      let share = 8;
      if (options.sidewaysOnly === true) {
        // In lengths on the glass: pixels, or cells taken as twice as high as wide.
        const cw = pixels ? cellPx!.width : 1;
        const ch = pixels ? cellPx!.height : 2;
        const h = leap ? 0 : Math.abs(pixels ? pointer.movePx! : pointer.moveX);
        const v = leap ? 0 : Math.abs(pixels ? pointer.movePy! : pointer.moveY * 2);
        share = turning(h + Math.abs(pointer.wheelX) * cw, v + Math.abs(pointer.wheelY) * ch);
      }
      let dx: number;
      let dy: number;
      [dx, carryX] = take(carryX, (mx * cellGain + pointer.wheelX * wheelGain * area) * sensitivity * share, den);
      [dy, carryY] = take(carryY, my * cellGain * sensitivity * ySign * 8, den);
      // Edge zones: in the outer strip the look goes on turning, up to edgeRate per second at its last cell.
      const zone = Math.max(1, Math.trunc((view.width * edgePercent) / 100));
      const side = pointer.x < zone ? -1 : pointer.x >= view.width - zone ? 1 : 0;
      // A push outwards starts it; going back inwards, or up or down for more than a tremble, ends it.
      // A push that has arrived at the edge of the screen reports no more travel: a still pointer goes on.
      if (side === 0 || mx * side < 0 || share < 8) edgeLeft = 0;
      else if (mx * side > 0) edgeLeft = ANGLE_UNITS;
      if (edges && edgePercent > 0 && side !== 0 && edgeLeft > 0) {
        const depth = Math.min(zone, side < 0 ? zone - pointer.x : pointer.x - (view.width - zone) + 1);
        let e: number;
        [e, carryEdge] = take(carryEdge, side * edgeRate * depth, simHz * zone);
        edgeLeft -= Math.abs(e);
        dx += e;
      } else carryEdge = 0;
      return { dx: clamp(dx), dy: clamp(dy) };
    },

    reset() {
      carryX = 0;
      carryY = 0;
      carryEdge = 0;
      edgeLeft = 0;
      wide = 0;
      high = 0;
    },
  };
}
