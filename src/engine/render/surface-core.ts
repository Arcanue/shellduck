/**
 * Internals shared by the Surface implementation and the pixel layer: the root's mutable state,
 * a view's clip window, resolved paint styles and the low-level cell writers that keep the
 * invariants of `contracts/surface.ts` (wide pairs, no control code points, no TRANSPARENT).
 *
 * Nothing here is exported from the render layer's public index: games and the hub only ever see
 * the `Surface` / `RootSurface` interfaces.
 */

import * as colorContract from '../contracts/color.js';
import type { Color } from '../contracts/color.js';
import * as glyphContract from '../contracts/glyph.js';
import type { PixelMode } from '../contracts/glyph.js';
import * as surfaceContract from '../contracts/surface.js';
import type { GlyphMeasure, GraphemePool, LinkTable, Style, SurfaceCaps } from '../contracts/surface.js';
import type { ResizableDamage } from './surface-damage.js';

// Imported values are copied to module constants once, here. Imported bindings are live, and
// module runners that rewrite ESM for tests (vitest) compile every read of one into a getter call:
// in a loop over a 160×48 frame that is a 10× slowdown, which would make tests and benchmarks lie.
// Bundled and native-ESM builds are unaffected either way.
const { TRANSPARENT } = colorContract;
const { PIXEL_MODES } = glyphContract;
const { ATTR_MASK, CELL_WORDS, CellWord, GLYPH_SPACE, MAX_LINK_ID, META_CONTINUATION, META_LINK_SHIFT, META_WIDE, META_WIDTH_MASK, UNDERLINE_MASK } = surfaceContract;

// ─── State ───────────────────────────────────────────────────────────────────────────────────────

/** The root's backing store; one stable object whose fields change on resize. */
export interface MutableStorage {
  width: number;
  height: number;
  cells: Uint32Array;
  readonly graphemes: GraphemePool;
  readonly links: LinkTable;
  readonly damage: ResizableDamage;
  generation: number;
}

/** State shared by a root and all of its views. */
export interface SurfaceCore {
  readonly storage: MutableStorage;
  caps: SurfaceCaps;
  /** Effective default pixel mode (requested, clamped to caps). */
  pixelMode: PixelMode;
  /** What `setPixelMode` asked for; undefined means "the best available". */
  requestedMode: PixelMode | undefined;
  readonly measure: GlyphMeasure;
  /** Width of a single code point (cached, allocation-free). */
  readonly cpWidth: (cp: number) => 0 | 1 | 2;
  /** Scratch words for copies that must read the source first (grown on demand, never shrunk). */
  scratch: Uint32Array;
  /** Scratch pixels for resampled blits (grown on demand). */
  scratchPixels: Uint32Array;
  /** Reused paint style, so per-call style resolution never allocates. */
  readonly paint: PaintStyle;
}

/**
 * A surface's window onto the root, in root coordinates. `ox, oy` is where the surface's (0,0)
 * lands (it may lie outside the root when a view rect starts at a negative offset); `[x0, x1) ×
 * [y0, y1)` is the clip every write is limited to. Mutable only for the root, on resize.
 */
export interface ViewState {
  readonly core: SurfaceCore;
  ox: number;
  oy: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
  height: number;
  /** Root generation this surface belongs to; a mismatch means the view is stale. */
  gen: number;
}

/** True when the view still belongs to the root's current generation. */
export function isLive(v: ViewState): boolean {
  return v.gen === v.core.storage.generation;
}

// ─── Paint styles ────────────────────────────────────────────────────────────────────────────────

/** A Style resolved once per call into the words a write stores (see "Paint rules"). */
export interface PaintStyle {
  fgSet: boolean;
  fg: number;
  bgSet: boolean;
  bg: number;
  /** UNDERLINE word: DEFAULT whenever the underline style is None (invariant 5). */
  ul: number;
  /** META word without width flags. */
  meta: number;
}

/** A fresh, empty paint style. */
export function createPaintStyle(): PaintStyle {
  return { fgSet: false, fg: 0, bgSet: false, bg: 0, ul: 0, meta: 0 };
}

/**
 * Resolves `style` into `out` with the patch rules: fg/bg undefined keep the cell's value; attrs,
 * underline colour and link undefined reset. TRANSPARENT fg/bg count as undefined (a cell never
 * stores it), and a TRANSPARENT underline colour as DEFAULT. With `reset` (for `clear`), missing
 * fg/bg become DEFAULT instead of being kept.
 */
export function resolvePaint(out: PaintStyle, style: Style | undefined, reset = false): PaintStyle {
  const fg = style?.fg === undefined ? TRANSPARENT : style.fg >>> 0;
  const bg = style?.bg === undefined ? TRANSPARENT : style.bg >>> 0;
  out.fgSet = reset || fg !== TRANSPARENT;
  out.fg = fg === TRANSPARENT ? 0 : fg;
  out.bgSet = reset || bg !== TRANSPARENT;
  out.bg = bg === TRANSPARENT ? 0 : bg;
  const attrs = (style?.attrs ?? 0) & ATTR_MASK;
  const ulc = style?.underlineColor === undefined ? 0 : style.underlineColor >>> 0;
  out.ul = (attrs & UNDERLINE_MASK) === 0 || ulc === TRANSPARENT ? 0 : ulc;
  out.meta = (attrs | (((style?.link ?? 0) & MAX_LINK_ID) << META_LINK_SHIFT)) >>> 0;
  return out;
}

// ─── Cell writers ────────────────────────────────────────────────────────────────────────────────

/**
 * Before root cell `(rx, ry)` is overwritten: when it is half of a wide glyph, turns the other half
 * into a space that keeps its colours and attributes (invariant 1) and marks it dirty. The partner
 * is only touched when it really carries the matching flag, so a corrupted neighbour is never
 * "repaired" into a blank.
 */
export function detachWide(st: MutableStorage, rx: number, ry: number): void {
  const cells = st.cells;
  const w = st.width;
  const off = (ry * w + rx) * CELL_WORDS;
  const meta = cells[off + CellWord.Meta]!;
  if ((meta & META_WIDTH_MASK) === 0) return;
  let p: number;
  let px: number;
  if ((meta & META_WIDE) !== 0) {
    px = rx + 1;
    p = off + CELL_WORDS;
    if (px >= w || (cells[p + CellWord.Meta]! & META_CONTINUATION) === 0) return;
  } else {
    px = rx - 1;
    p = off - CELL_WORDS;
    if (px < 0 || (cells[p + CellWord.Meta]! & META_WIDE) === 0) return;
  }
  cells[p + CellWord.Glyph] = GLYPH_SPACE;
  cells[p + CellWord.Meta] = cells[p + CellWord.Meta]! & ~META_WIDTH_MASK;
  st.damage.mark(px, ry, 1, 1);
}

/** Paints a narrow glyph into the cell at `off` (no partner repair, no damage). */
export function paintNarrow(cells: Uint32Array, off: number, glyph: number, ps: PaintStyle): void {
  cells[off] = glyph;
  if (ps.fgSet) cells[off + CellWord.Fg] = ps.fg;
  if (ps.bgSet) cells[off + CellWord.Bg] = ps.bg;
  cells[off + CellWord.Underline] = ps.ul;
  cells[off + CellWord.Meta] = ps.meta;
}

/**
 * Paints a wide glyph into the cell at `off` and its continuation at `off + CELL_WORDS`. The
 * continuation copies the lead's resulting colours, so the pair always agrees.
 */
export function paintWide(cells: Uint32Array, off: number, glyph: number, ps: PaintStyle): void {
  cells[off] = glyph;
  if (ps.fgSet) cells[off + CellWord.Fg] = ps.fg;
  if (ps.bgSet) cells[off + CellWord.Bg] = ps.bg;
  cells[off + CellWord.Underline] = ps.ul;
  cells[off + CellWord.Meta] = (ps.meta | META_WIDE) >>> 0;
  const c = off + CELL_WORDS;
  cells[c] = 0;
  cells[c + CellWord.Fg] = cells[off + CellWord.Fg]!;
  cells[c + CellWord.Bg] = cells[off + CellWord.Bg]!;
  cells[c + CellWord.Underline] = ps.ul;
  cells[c + CellWord.Meta] = (ps.meta | META_CONTINUATION) >>> 0;
}

/** Writes a narrow glyph at root `(rx, ry)`, repairing a wide pair it cuts. Caller marks damage. */
export function putNarrow(st: MutableStorage, rx: number, ry: number, glyph: number, ps: PaintStyle): void {
  detachWide(st, rx, ry);
  paintNarrow(st.cells, (ry * st.width + rx) * CELL_WORDS, glyph, ps);
}

/** Writes a wide glyph at root `(rx, ry)` and `(rx + 1, ry)`, repairing pairs it cuts. */
export function putWide(st: MutableStorage, rx: number, ry: number, glyph: number, ps: PaintStyle): void {
  detachWide(st, rx, ry);
  detachWide(st, rx + 1, ry);
  paintWide(st.cells, (ry * st.width + rx) * CELL_WORDS, glyph, ps);
}

/** Writes words for a blank (default space) into `cells` for every cell. */
export function blankCells(cells: Uint32Array): void {
  cells.fill(0);
  for (let i = 0; i < cells.length; i += CELL_WORDS) cells[i] = GLYPH_SPACE;
}

// ─── Glyph arguments ─────────────────────────────────────────────────────────────────────────────

/** Replacement for invalid code points and lone surrogates. */
export const REPLACEMENT_CHAR = 0xfffd;

/**
 * Code points removed from multi-code-point clusters before storing: C0/C1 controls and DEL
 * (invariant 2) and the bidi controls of "Trojan Source" attacks, which would reorder what the
 * terminal shows around them.
 */
const UNSAFE_IN_CLUSTER = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** A cluster made safe to store: controls and bidi overrides removed, lone surrogates replaced. */
export function sanitizeCluster(g: string): string {
  let s = g;
  UNSAFE_IN_CLUSTER.lastIndex = 0;
  if (UNSAFE_IN_CLUSTER.test(s)) s = s.replace(UNSAFE_IN_CLUSTER, '');
  LONE_SURROGATE.lastIndex = 0;
  if (LONE_SURROGATE.test(s)) s = s.replace(LONE_SURROGATE, '\ufffd');
  return s;
}

/** The single code point of `s`, or -1 when it holds more (or less) than one. */
export function singleCodePoint(s: string): number {
  const n = s.length;
  if (n === 1) return s.charCodeAt(0);
  if (n === 2) {
    const hi = s.charCodeAt(0);
    const lo = s.charCodeAt(1);
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) return s.codePointAt(0)!;
  }
  return -1;
}

/**
 * The GLYPH word for a code point argument: controls become a space (contract), invalid values and
 * lone surrogates U+FFFD.
 */
export function codePointWord(cp: number): number {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return REPLACEMENT_CHAR;
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return GLYPH_SPACE;
  return cp;
}

// ─── Code point widths for any GlyphMeasure ──────────────────────────────────────────────────────

const widthFns = new WeakMap<GlyphMeasure, (cp: number) => 0 | 1 | 2>();

/**
 * An allocation-free code point width function for a measure: the measure's own
 * `codePointWidth` when it has one (render's TextMeasure), else a cache around `graphemeWidth`.
 */
export function codePointWidthOf(measure: GlyphMeasure): (cp: number) => 0 | 1 | 2 {
  const own = (measure as { codePointWidth?: unknown }).codePointWidth;
  if (typeof own === 'function') return own as (cp: number) => 0 | 1 | 2;
  let fn = widthFns.get(measure);
  if (fn === undefined) {
    const bmp = new Uint8Array(0x10000);
    const astral = new Map<number, 0 | 1 | 2>();
    fn = (cp: number): 0 | 1 | 2 => {
      if (cp >= 0x20 && cp < 0x7f) return 1;
      if (cp < 0x10000) {
        const c = bmp[cp];
        if (c === undefined) return 0;
        if (c !== 0) return (c - 1) as 0 | 1 | 2;
        const w = clampWidth(measure.graphemeWidth(String.fromCharCode(cp)));
        bmp[cp] = w + 1;
        return w;
      }
      if (!Number.isInteger(cp) || cp > 0x10ffff) return 0;
      let w = astral.get(cp);
      if (w === undefined) {
        w = clampWidth(measure.graphemeWidth(String.fromCodePoint(cp)));
        astral.set(cp, w);
      }
      return w;
    };
    widthFns.set(measure, fn);
  }
  return fn;
}

/** Forces any width to the 0 | 1 | 2 a cell model can hold. */
export function clampWidth(w: number): 0 | 1 | 2 {
  return w <= 0 ? 0 : w >= 2 ? 2 : 1;
}

// ─── Pixel modes ─────────────────────────────────────────────────────────────────────────────────

/** The pixel modes in caps, validated, de-duplicated and ordered coarsest first; always has 'cell'. */
export function normalizePixelModes(modes: readonly PixelMode[]): readonly PixelMode[] {
  return Object.freeze(PIXEL_MODES.filter((m) => m === 'cell' || modes.includes(m)));
}

/**
 * `mode` when available, else the finest available mode coarser than it ('cell' at worst). With no
 * request, the finest available mode.
 */
export function clampPixelMode(mode: PixelMode | undefined, available: readonly PixelMode[]): PixelMode {
  if (mode === undefined) return available[available.length - 1] ?? 'cell';
  if (available.includes(mode)) return mode;
  for (let i = PIXEL_MODES.indexOf(mode) - 1; i >= 0; i--) {
    const m = PIXEL_MODES[i]!;
    if (available.includes(m)) return m;
  }
  return 'cell';
}

/** Ensures a scratch array can hold `n` words, growing it (never shrinking). */
export function ensureScratch(core: SurfaceCore, n: number): Uint32Array {
  if (core.scratch.length < n) core.scratch = new Uint32Array(Math.max(n, core.scratch.length * 2));
  return core.scratch;
}

/** Ensures the scratch pixel array can hold `n` pixels. */
export function ensureScratchPixels(core: SurfaceCore, n: number): Uint32Array {
  if (core.scratchPixels.length < n) core.scratchPixels = new Uint32Array(Math.max(n, core.scratchPixels.length * 2));
  return core.scratchPixels;
}

/** A colour argument made safe to compare with words read from a Uint32Array. */
export function u32(c: Color): number {
  return c >>> 0;
}
