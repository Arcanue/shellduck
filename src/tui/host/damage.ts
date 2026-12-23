/**
 * Damage: the root-cell region the next UI paint must redraw. Kept as one bounding box (cheap to
 * grow, one paint walk), or "everything" after a resize, a theme switch or a new target surface.
 */

import type { Edges } from './node.js';

/** The pending repaint region. */
export class Damage {
  x0 = 0;
  y0 = 0;
  x1 = 0;
  y1 = 0;
  full = false;

  /** True when nothing needs painting. */
  get empty(): boolean {
    return !this.full && (this.x1 <= this.x0 || this.y1 <= this.y0);
  }

  /** Grows the region by a rect given as edges (empty rects are ignored). */
  add(x0: number, y0: number, x1: number, y1: number): void {
    if (x1 <= x0 || y1 <= y0 || this.full) return;
    if (this.x1 <= this.x0 || this.y1 <= this.y0) {
      this.x0 = x0;
      this.y0 = y0;
      this.x1 = x1;
      this.y1 = y1;
      return;
    }
    if (x0 < this.x0) this.x0 = x0;
    if (y0 < this.y0) this.y0 = y0;
    if (x1 > this.x1) this.x1 = x1;
    if (y1 > this.y1) this.y1 = y1;
  }

  /** Grows the region by stored edges. */
  addEdges(e: Edges): void {
    this.add(e.x0, e.y0, e.x1, e.y1);
  }

  /** Everything. */
  all(): void {
    this.full = true;
  }

  reset(): void {
    this.full = false;
    this.x0 = this.y0 = this.x1 = this.y1 = 0;
  }

  /** The region clipped to a `width × height` screen, written into `out`. */
  clipTo(width: number, height: number, out: Edges): Edges {
    if (this.full) {
      out.x0 = 0;
      out.y0 = 0;
      out.x1 = width;
      out.y1 = height;
      return out;
    }
    out.x0 = Math.max(0, this.x0);
    out.y0 = Math.max(0, this.y0);
    out.x1 = Math.min(width, this.x1);
    out.y1 = Math.min(height, this.y1);
    return out;
  }
}

/** Edges helpers (allocation-free where it matters). */
export function edgesEmpty(e: Edges): boolean {
  return e.x1 <= e.x0 || e.y1 <= e.y0;
}

/** True when `outer` covers `inner` completely. */
export function edgesContain(outer: Edges, x0: number, y0: number, x1: number, y1: number): boolean {
  return x0 >= outer.x0 && y0 >= outer.y0 && x1 <= outer.x1 && y1 <= outer.y1;
}

/** A reusable list of rects (edges), skipping rects already covered by one in the list. */
export class RectList {
  readonly #items: Edges[] = [];
  #count = 0;

  get count(): number {
    return this.#count;
  }

  at(i: number): Edges {
    return this.#items[i]!;
  }

  clear(): void {
    this.#count = 0;
  }

  add(x0: number, y0: number, x1: number, y1: number): void {
    if (x1 <= x0 || y1 <= y0) return;
    for (let i = 0; i < this.#count; i++) if (edgesContain(this.#items[i]!, x0, y0, x1, y1)) return;
    const e = this.#items[this.#count];
    if (e === undefined) this.#items.push({ x0, y0, x1, y1 });
    else {
      e.x0 = x0;
      e.y0 = y0;
      e.x1 = x1;
      e.y1 = y1;
    }
    this.#count++;
  }
}
