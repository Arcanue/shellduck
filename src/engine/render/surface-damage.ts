/**
 * Damage tracking: per-row dirty column spans that writes mark and the presenter consumes.
 *
 * Why per-row spans rather than one dirty rectangle: the hub draws a clock in the top bar and a
 * game draws a sprite in the middle; one bounding box would cover most of the screen. Per-row
 * spans keep both small while staying O(rows) to reset. Spans are conservative: a span may cover
 * clean cells between two writes on the same row, which the presenter's cell diff then skips.
 */

import type { DamageTracker } from '../contracts/surface.js';

/** A DamageTracker that the owning surface can resize. */
export interface ResizableDamage extends DamageTracker {
  /** Root columns the tracker clips to. */
  readonly width: number;
  /** Root rows (the length of `start` and `end`). */
  readonly height: number;
  /** First and last dirty rows (inclusive), or -1/-2 when clean: lets the presenter skip scanning. */
  readonly minRow: number;
  readonly maxRow: number;
  /** Reallocates for a new root size and marks everything dirty. */
  resize(width: number, height: number): void;
}

/** A tracker for a `width × height` root, starting fully dirty (a new surface must be painted). */
export function createDamageTracker(width: number, height: number): ResizableDamage {
  let w = width;
  let h = height;
  let start = new Int32Array(h).fill(-1);
  let end = new Int32Array(h);
  let full = false;
  let any = false;
  let minRow = -1;
  let maxRow = -2;

  const tracker: ResizableDamage = {
    get start() {
      return start;
    },
    get end() {
      return end;
    },
    get full() {
      return full;
    },
    get any() {
      return any;
    },
    get width() {
      return w;
    },
    get height() {
      return h;
    },
    get minRow() {
      return minRow;
    },
    get maxRow() {
      return maxRow;
    },
    mark(x: number, y: number, width: number, height: number): void {
      // Widen fractional rects to whole cells; the negated test also rejects NaN.
      const fx0 = Math.floor(x);
      const fy0 = Math.floor(y);
      const fx1 = Math.ceil(x + width);
      const fy1 = Math.ceil(y + height);
      const x0 = fx0 < 0 ? 0 : fx0;
      const y0 = fy0 < 0 ? 0 : fy0;
      const x1 = fx1 > w ? w : fx1;
      const y1 = fy1 > h ? h : fy1;
      if (!(x0 < x1 && y0 < y1)) return;
      for (let row = y0; row < y1; row++) {
        const s = start[row]!;
        if (s < 0 || x0 < s) start[row] = x0;
        if (x1 > end[row]!) end[row] = x1;
      }
      if (!any || y0 < minRow) minRow = y0;
      if (!any || y1 - 1 > maxRow) maxRow = y1 - 1;
      any = true;
    },
    markAll(): void {
      start.fill(0);
      end.fill(w);
      full = true;
      any = w > 0 && h > 0;
      minRow = any ? 0 : -1;
      maxRow = any ? h - 1 : -2;
    },
    reset(): void {
      start.fill(-1);
      end.fill(0);
      full = false;
      any = false;
      minRow = -1;
      maxRow = -2;
    },
    resize(width: number, height: number): void {
      w = width;
      h = height;
      start = new Int32Array(h);
      end = new Int32Array(h);
      tracker.markAll();
    },
  };
  tracker.markAll();
  return tracker;
}
