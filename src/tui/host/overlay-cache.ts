/**
 * The cells overlays drew inside slots, kept so `UiRoot.paintOverlays` can put them back after a
 * slot owner painted its frame, with no React, no layout and no allocation (hub.md §9.3).
 *
 * After every UI paint the root saves, for each (overlay root bounds ∩ slot rect), the composite
 * cells straight from the root storage. Restoring copies them back and repairs wide glyphs the slot
 * owner left straddling the edges. A scrim also dims the slot like the UI around it (`dimCells`:
 * idempotent, because the owner may repaint only part of its rect each frame).
 *
 * It also keeps what the owner had drawn where an overlay lies (`keep`, brought up to date with every
 * frame of the owner). The next UI paint that touches the slot gives those cells back first
 * (`giveBack`), so an overlay can change, move or close over a picture that draws on its own clock:
 * without them the slot would show its empty placeholder until the owner's next frame, and flicker.
 */

import { CELL_WORDS, GLYPH_SPACE, META_CONTINUATION, META_WIDE, META_WIDTH_MASK, type Color, type Surface, type SurfaceStorage } from '../../engine/contracts/index.js';
import { edgesContain, type RectList } from './damage.js';
import { hasBorder, type Edges, type UiNode } from './node.js';
import { dimCells, storageOf } from './paint.js';

interface Saved {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Saved overlay cells over slots, for one root surface. */
export class OverlayCache {
  #cells = new Uint32Array(0);
  readonly #rects: Saved[] = [];
  #count = 0;
  readonly #scrims: Saved[] = [];
  #scrimCount = 0;
  /** Where the owners' cells are kept: the overlay rects, or whole slots under a scrim. */
  readonly #kept: Saved[] = [];
  #keptCount = 0;
  /** The owners' cells there, and what the screen showed there after the last paint. */
  #under = new Uint32Array(0);
  #shown = new Uint32Array(0);
  #graphemeGeneration = -1;
  #linkGeneration = -1;
  #width = -1;
  #storageGeneration = -1;
  #valid = false;

  /** The cache describes the last paint (false before the first save or after a resize). */
  get valid(): boolean {
    return this.#valid;
  }

  /** True when an overlay or scrim reaches into a slot. */
  get active(): boolean {
    return this.#valid && (this.#count > 0 || this.#scrimCount > 0);
  }

  /** Forgets everything (resize, new target). */
  invalidate(): void {
    this.#valid = false;
    this.#count = 0;
    this.#scrimCount = 0;
    this.#keptCount = 0;
  }

  /** The kept cells belong to `target` as it is now (no resize, no cleared grapheme pool since). */
  usable(target: Surface): boolean {
    const st = storageOf(target);
    return this.#valid && st !== undefined && st.width === this.#width && st.generation === this.#storageGeneration && st.graphemes.generation === this.#graphemeGeneration && st.links.generation === this.#linkGeneration;
  }

  /** The overlays over slots lie where they lay at the last paint. */
  sameRects(rects: RectList, scrim: boolean): boolean {
    if (rects.count !== this.#count || scrim !== this.#scrimCount > 0) return false;
    for (let i = 0; i < this.#count; i++) {
      const a = this.#rects[i]!;
      const b = rects.at(i);
      if (a.x0 !== b.x0 || a.y0 !== b.y0 || a.x1 !== b.x1 || a.y1 !== b.y1) return false;
    }
    return true;
  }

  /** Puts the owners' own cells back where overlays lay in `slots` (call only while `usable`). */
  giveBack(target: Surface, slots: readonly UiNode[]): void {
    const st = storageOf(target);
    if (st === undefined) return;
    let at = 0;
    for (let i = 0; i < this.#keptCount; i++) {
      const r = this.#kept[i]!;
      const rowWords = (r.x1 - r.x0) * CELL_WORDS;
      if (!slots.some((s) => edgesContain(s.clip, r.x0, r.y0, r.x1, r.y1))) {
        at += rowWords * (r.y1 - r.y0);
        continue;
      }
      for (let y = r.y0; y < r.y1; y++, at += rowWords) st.cells.set(this.#under.subarray(at, at + rowWords), (y * st.width + r.x0) * CELL_WORDS);
      st.damage.mark(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    }
  }

  /** Keeps the owners' cells where overlays are about to be painted (`rects`, or whole slots under a scrim). */
  keep(target: Surface, rects: RectList, slots: readonly UiNode[], scrim: boolean): void {
    this.#keptCount = 0;
    const st = storageOf(target);
    if (st === undefined) return;
    let words = 0;
    const add = (r: Edges): void => {
      if (r.x1 <= r.x0 || r.y1 <= r.y0) return;
      setRect(this.#kept, this.#keptCount++, r.x0, r.y0, r.x1, r.y1);
      words += (r.x1 - r.x0) * (r.y1 - r.y0) * CELL_WORDS;
    };
    if (scrim) for (const s of slots) add(s.clip);
    else for (let i = 0; i < rects.count; i++) add(rects.at(i));
    if (this.#under.length < words) this.#under = new Uint32Array(Math.max(words, this.#under.length * 2));
    if (this.#shown.length < words) this.#shown = new Uint32Array(this.#under.length);
    this.#copyKept(st, this.#under);
  }

  #copyKept(st: SurfaceStorage, into: Uint32Array): void {
    let at = 0;
    for (let i = 0; i < this.#keptCount; i++) {
      const r = this.#kept[i]!;
      const rowWords = (r.x1 - r.x0) * CELL_WORDS;
      for (let y = r.y0; y < r.y1; y++, at += rowWords) {
        const from = (y * st.width + r.x0) * CELL_WORDS;
        into.set(st.cells.subarray(from, from + rowWords), at);
      }
    }
  }

  /** The owner painted a frame: what differs from the last composite is its new picture there. */
  #refreshKept(st: SurfaceStorage): void {
    const cells = st.cells;
    const shown = this.#shown;
    const under = this.#under;
    let at = 0;
    for (let i = 0; i < this.#keptCount; i++) {
      const r = this.#kept[i]!;
      for (let y = r.y0; y < r.y1; y++) {
        let from = (y * st.width + r.x0) * CELL_WORDS;
        for (let x = r.x0; x < r.x1; x++, from += CELL_WORDS, at += CELL_WORDS) {
          let same = true;
          for (let k = 0; k < CELL_WORDS && same; k++) same = cells[from + k] === shown[at + k];
          if (same) continue;
          for (let k = 0; k < CELL_WORDS; k++) under[at + k] = cells[from + k]!;
        }
      }
    }
  }

  /**
   * Saves the cells overlays drew inside slots: `rects` (already clipped to slots) from the paint
   * that just ran, and the slot rects to dim when a scrim is up.
   */
  save(target: Surface, rects: RectList, slots: readonly UiNode[], scrim: boolean): void {
    this.#count = 0;
    this.#scrimCount = 0;
    const st = storageOf(target);
    this.#valid = st !== undefined;
    if (st === undefined) return;
    this.#graphemeGeneration = st.graphemes.generation;
    this.#linkGeneration = st.links.generation;
    this.#width = st.width;
    this.#storageGeneration = st.generation;
    let words = 0;
    for (let i = 0; i < rects.count; i++) {
      const r = rects.at(i);
      setRect(this.#rects, this.#count++, r.x0, r.y0, r.x1, r.y1);
      words += (r.x1 - r.x0) * (r.y1 - r.y0) * CELL_WORDS;
    }
    if (scrim) for (const s of slots) setRect(this.#scrims, this.#scrimCount++, s.clip.x0, s.clip.y0, s.clip.x1, s.clip.y1);
    if (this.#cells.length < words) this.#cells = new Uint32Array(Math.max(words, this.#cells.length * 2));
    const cells = st.cells;
    let at = 0;
    for (let i = 0; i < this.#count; i++) {
      const r = this.#rects[i]!;
      const rowWords = (r.x1 - r.x0) * CELL_WORDS;
      for (let y = r.y0; y < r.y1; y++) {
        const from = (y * st.width + r.x0) * CELL_WORDS;
        const saved = this.#cells;
        for (let k = 0; k < rowWords; k++) saved[at + k] = cells[from + k]!;
        at += rowWords;
      }
    }
    this.#copyKept(st, this.#shown);
  }

  /**
   * Puts the saved cells back over whatever the slot owners painted. Returns false when the cache
   * cannot be used for `target` (another surface, a resize, a cleared grapheme pool): the caller
   * then repaints the overlays the slow way.
   */
  restore(target: Surface, scrim?: Color): boolean {
    if (!this.usable(target)) return false;
    const st = storageOf(target)!;
    this.#refreshKept(st);
    for (let i = 0; i < this.#scrimCount; i++) {
      const r = this.#scrims[i]!;
      dimCells(target, r.x0, r.y0, r.x1, r.y1, scrim);
    }
    const cells = st.cells;
    const saved = this.#cells;
    let at = 0;
    for (let i = 0; i < this.#count; i++) {
      const r = this.#rects[i]!;
      const rowWords = (r.x1 - r.x0) * CELL_WORDS;
      for (let y = r.y0; y < r.y1; y++) {
        const row = y * st.width;
        const from = (row + r.x0) * CELL_WORDS;
        // A wide glyph the owner painted across our left edge loses its right half: blank its lead.
        if (r.x0 > 0 && (cells[from - CELL_WORDS + 4]! & META_WIDE) !== 0 && (saved[at + 4]! & META_CONTINUATION) === 0) blank(cells, from - CELL_WORDS);
        for (let k = 0; k < rowWords; k++) cells[from + k] = saved[at + k]!;
        at += rowWords;
        // And across our right edge: its orphaned continuation becomes a blank.
        const after = (row + r.x1) * CELL_WORDS;
        if (r.x1 < st.width && (cells[after + 4]! & META_CONTINUATION) !== 0 && (cells[after - CELL_WORDS + 4]! & META_WIDE) === 0) blank(cells, after);
      }
      st.damage.mark(Math.max(0, r.x0 - 1), r.y0, r.x1 - r.x0 + 2, r.y1 - r.y0);
    }
    this.#copyKept(st, this.#shown);
    return true;
  }
}

function blank(cells: Uint32Array, off: number): void {
  cells[off] = GLYPH_SPACE;
  cells[off + 4] = (cells[off + 4]! & ~META_WIDTH_MASK) >>> 0;
}

function setRect(list: Saved[], i: number, x0: number, y0: number, x1: number, y1: number): void {
  const r = list[i];
  if (r === undefined) list[i] = { x0, y0, x1, y1 };
  else {
    r.x0 = x0;
    r.y0 = y0;
    r.x1 = x1;
    r.y1 = y1;
  }
}

/** True when any overlay root's bounds intersect a slot, or a scrim dims slots. */
export function overlaysReachSlots(overlayRoots: readonly UiNode[], slots: readonly UiNode[], scrims: number): boolean {
  if (slots.length === 0) return false;
  if (scrims > 0) return true;
  for (const o of overlayRoots) for (const s of slots) if (overlap(o.bounds, s.clip)) return true;
  return false;
}

function overlap(a: Edges, b: Edges): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/**
 * Records which overlay cells lie inside slots (what `paintOverlays` must put back) into `out`:
 * whole rects of filled boxes, pictures, text and inputs, and only the frame of a border-only box (its inside
 * shows the slot through).
 */
export function recordOverlayCells(overlayRoots: readonly UiNode[], slots: readonly UiNode[], out: RectList): void {
  const add = (x0: number, y0: number, x1: number, y1: number): void => {
    for (const slot of slots) {
      const s = slot.clip;
      out.add(Math.max(x0, s.x0), Math.max(y0, s.y0), Math.min(x1, s.x1), Math.min(y1, s.y1));
    }
  };
  const visit = (n: UiNode): void => {
    if (!n.visible) return;
    const c = n.clip;
    if (c.x1 > c.x0 && c.y1 > c.y0) {
      if (n.kind === 'text' || n.kind === 'loose' || n.kind === 'input' || n.kind === 'canvas' || n.props.bg !== undefined) add(c.x0, c.y0, c.x1, c.y1);
      else if (hasBorder(n.props)) {
        // The frame's rows and columns, clipped like the node.
        const x0 = Math.max(n.x, c.x0);
        const x1 = Math.min(n.x + n.width, c.x1);
        const y0 = Math.max(n.y, c.y0);
        const y1 = Math.min(n.y + n.height, c.y1);
        if (n.y >= c.y0) add(x0, n.y, x1, n.y + 1);
        if (n.y + n.height <= c.y1) add(x0, n.y + n.height - 1, x1, n.y + n.height);
        if (n.x >= c.x0) add(n.x, y0, n.x + 1, y1);
        if (n.x + n.width <= c.x1) add(n.x + n.width - 1, y0, n.x + n.width, y1);
      }
    }
    if (n.kind !== 'text') for (const child of n.children) visit(child);
  };
  for (const o of overlayRoots) visit(o);
}

const NO_SLOTS: ReadonlySet<string> = new Set();

/** Names of the slots an overlay or scrim reaches into right now. */
export function slotsTouched(overlayRoots: readonly UiNode[], slots: readonly UiNode[], scrims: number): ReadonlySet<string> {
  if (slots.length === 0 || (overlayRoots.length === 0 && scrims === 0)) return NO_SLOTS;
  const out = new Set<string>();
  for (const s of slots) {
    if (scrims > 0) {
      out.add(s.props.slot as string);
      continue;
    }
    for (const o of overlayRoots) {
      const b = o.bounds;
      const c = s.clip;
      if (b.x0 < c.x1 && c.x0 < b.x1 && b.y0 < c.y1 && c.y0 < b.y1) {
        out.add(s.props.slot as string);
        break;
      }
    }
  }
  return out;
}
