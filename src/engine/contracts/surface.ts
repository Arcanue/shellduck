/**
 * The Surface: a cell grid backed by one typed array, which games, the hub chrome and the sessions
 * sidebar draw into and the presenter diffs against the previous frame.
 *
 * ## Storage layout (exact; the presenter depends on it)
 *
 * A root surface of `width × height` cells owns one `Uint32Array` of `width * height * CELL_WORDS`
 * words. Cell `(x, y)` starts at `cellOffset(x, y, width)`, i.e. `(y * width + x) * CELL_WORDS`, and
 * holds five consecutive words:
 *
 * ```text
 * word  name       contents
 *  +0   GLYPH      Unicode code point (0x20..0x10FFFF), or GRAPHEME_FLAG | pool id for a multi-code-
 *                  point grapheme, or 0 on the continuation (right) half of a wide glyph
 *  +1   FG         packed Color (color.ts)
 *  +2   BG         packed Color
 *  +3   UNDERLINE  packed Color of the underline; DEFAULT_COLOR means "same as fg"
 *  +4   META       bits  0..11  attributes (Attr, UNDERLINE_MASK)
 *                  bit      12  WIDE: lead (left) cell of a two-column glyph
 *                  bit      13  CONT: continuation (right) cell of the wide glyph to its left
 *                  bits 14..15  reserved, always 0
 *                  bits 16..31  OSC 8 hyperlink id (0 = none; see LinkTable)
 * ```
 *
 * Why interleaved words and not one array per field: the presenter compares a cell against its front
 * buffer as five consecutive words, copies changed rows with one `set()`, and encodes a cell reading
 * all of its fields at once. One allocation also makes resize, snapshot and transfer trivial.
 * 160×48 cells cost 154 KB.
 *
 * ## Invariants every writer keeps
 *
 * 1. A WIDE lead at `(x, y)` is always followed by a CONT cell at `(x + 1, y)` in the same root row,
 *    and every CONT cell follows a WIDE lead. Overwriting either half turns the orphaned other half
 *    into a space that keeps its colours. That repair is the only write that may land outside a view.
 * 2. No cell ever holds a C0/C1 control code point or DEL: they would reach the terminal raw
 *    (report 05 §4.12, terminal-injection defence).
 * 3. A cell's colours are never TRANSPARENT (that sentinel exists only in pixel buffers).
 * 4. Every write marks damage on the root, so the presenter can skip clean rows.
 * 5. Visually equal cells are equal words: UNDERLINE is DEFAULT_COLOR whenever the underline style is
 *    None, so a stale underline colour never makes the presenter re-send an unchanged cell.
 * 6. Both halves of a wide pair carry the same style (fg, bg, underline colour, attrs, link). The
 *    terminal paints a pair from its lead alone, so a continuation that disagrees would be a colour
 *    the frame claims but no terminal shows, and a diff against it would miss or repeat changes.
 *
 * ## Paint rules (how a `Style` applies)
 *
 * Every call that writes a glyph (`set`, `text`, `fill`, `box`) applies its style as a patch:
 * - `fg` and `bg` left undefined **keep** the cell's current value. Text drawn over a painted panel
 *   keeps the panel's background, like a painter's layer.
 * - `attrs`, `underlineColor` and `link` left undefined **reset** (to 0 / DEFAULT_COLOR). They belong
 *   to the text being drawn: bold, a curly red underline or a hyperlink never leaks from what was
 *   drawn there before.
 * `clear(style)` first resets every field to its default, then applies `style`. `restyle()` is the one
 * call that leaves glyphs alone; it changes only the fields it is given.
 *
 * ## Wide glyphs at the edges
 *
 * A terminal cannot show half of a two-column glyph, so writers never store one:
 * - A wide glyph whose right half would fall outside the surface (or past `maxWidth` in `text()`) is
 *   drawn as a space in the same style, so the edge column never shows stale content. `set()` returns
 *   1 for it; `text()` counts that column and stops.
 * - A wide glyph whose left half falls left of the surface (text scrolled sideways, `x` = -1) is drawn
 *   as a space in its visible right half.
 * - Writing over either half of an existing wide glyph turns the other half into a space that keeps
 *   its colours (invariant 1), even when that half lies outside the view.
 * - A zero-width grapheme on its own (a lone combining mark or ZWJ) is never stored: `text()` keeps it
 *   in the cluster before it and `set()` ignores it (returns 0).
 *
 * ## Views
 *
 * `view(rect)` returns a Surface over a clipped sub-rectangle with its own origin, sharing the root's
 * storage: the hub chrome, the sessions sidebar and the game all draw into the same cells with no
 * copying, and one `present()` sends whatever changed. Games always draw into a view (decision O4: the
 * sidebar takes part of the window, so a game never owns the full screen). Views of views compose. A
 * view exposes no handle to its root or storage, so a module holding only a view cannot draw outside
 * it, resize the screen or read other regions. A view remembers the root generation it was created in;
 * after the root resizes, every operation on a stale view is a no-op.
 */

import { TRANSPARENT, type Color, type ColorDepth } from './color.js';
import type { Point, Rect, Size } from './geometry.js';
import { BlockGlyph, type BorderChars, type BorderStyle, type GlyphTier, type PixelMode } from './glyph.js';

// ─── Storage layout ──────────────────────────────────────────────────────────────────────────────

/** Number of 32-bit words per cell. */
export const CELL_WORDS = 5;

/** Word offsets inside a cell. */
export const CellWord = {
  Glyph: 0,
  Fg: 1,
  Bg: 2,
  Underline: 3,
  Meta: 4,
} as const;

/** Offset of cell `(x, y)` in a root storage array of `rootWidth` columns. */
export function cellOffset(x: number, y: number, rootWidth: number): number {
  return (y * rootWidth + x) * CELL_WORDS;
}

// ─── GLYPH word ──────────────────────────────────────────────────────────────────────────────────

/** Set in the GLYPH word when the low 31 bits are a GraphemePool id rather than a code point. */
export const GRAPHEME_FLAG = 0x80000000;

/** The canonical blank cell glyph. Surfaces are created and cleared with it. */
export const GLYPH_SPACE = BlockGlyph.Space;

/** GLYPH value of a continuation cell (the right half of a wide glyph). */
export const GLYPH_CONTINUATION = 0;

/**
 * GLYPH value no real cell ever holds. The presenter may write it into its *front* buffer to force a
 * repaint of those cells (after `invalidate()` or a terminal reset). Never stored in a Surface.
 */
export const GLYPH_INVALID = 0xffffffff;

/** True when a GLYPH word refers to the grapheme pool. */
export function isGraphemeRef(glyph: number): boolean {
  return glyph >= GRAPHEME_FLAG && glyph !== GLYPH_INVALID;
}

/** The GLYPH word for a pool id. */
export function graphemeRef(id: number): number {
  return (GRAPHEME_FLAG | (id & 0x7fffffff)) >>> 0;
}

/** The pool id inside a GLYPH word (only meaningful when `isGraphemeRef`). */
export function graphemeIdOf(glyph: number): number {
  return glyph & 0x7fffffff;
}

/** A glyph argument: one grapheme cluster as a string, or a single Unicode code point. */
export type Glyph = string | number;

// ─── META word ───────────────────────────────────────────────────────────────────────────────────

/** Attribute bits in the META word (bits 0..11). Combine with `|`. */
export const Attr = {
  Bold: 1 << 0,
  Dim: 1 << 1,
  Italic: 1 << 2,
  // bits 3..5 hold the underline style (UnderlineStyle), not a flag
  Blink: 1 << 6,
  Inverse: 1 << 7,
  Invisible: 1 << 8,
  Strike: 1 << 9,
  Overline: 1 << 10,
} as const;

/** Underline styles (SGR 4:0..4:5), stored in META bits 3..5. */
export const UnderlineStyle = {
  None: 0,
  Single: 1,
  Double: 2,
  Curly: 3,
  Dotted: 4,
  Dashed: 5,
} as const;
export type UnderlineStyle = (typeof UnderlineStyle)[keyof typeof UnderlineStyle];

/** Shift of the 3-bit underline style field. */
export const UNDERLINE_SHIFT = 3;
/** Mask of the underline style field. */
export const UNDERLINE_MASK = 0b111 << UNDERLINE_SHIFT;
/** Every attribute bit, including the underline field. */
export const ATTR_MASK = 0x0fff;
/** META bit: lead cell of a two-column glyph. */
export const META_WIDE = 1 << 12;
/** META bit: continuation cell of a two-column glyph. */
export const META_CONTINUATION = 1 << 13;
/** Both width flags. */
export const META_WIDTH_MASK = META_WIDE | META_CONTINUATION;
/** Shift of the 16-bit hyperlink id. */
export const META_LINK_SHIFT = 16;
/** Largest hyperlink id that fits in META. */
export const MAX_LINK_ID = 0xffff;

/** Attribute bits for an underline style, to `|` into other attributes. */
export function underline(style: UnderlineStyle): number {
  return (style & 0b111) << UNDERLINE_SHIFT;
}

/** The underline style inside an attribute set. */
export function underlineStyleOf(attrs: number): UnderlineStyle {
  return ((attrs & UNDERLINE_MASK) >>> UNDERLINE_SHIFT) as UnderlineStyle;
}

/** Packs a META word. Out-of-range parts are masked, never spill into neighbouring fields. */
export function packMeta(attrs: number, widthFlags: number, link: number): number {
  return ((attrs & ATTR_MASK) | (widthFlags & META_WIDTH_MASK) | ((link & MAX_LINK_ID) << META_LINK_SHIFT)) >>> 0;
}

/** Attribute bits of a META word. */
export function metaAttrs(meta: number): number {
  return meta & ATTR_MASK;
}

/** Hyperlink id of a META word (0 = none). */
export function metaLink(meta: number): number {
  return meta >>> META_LINK_SHIFT;
}

/** True when the META word marks the lead cell of a wide glyph. */
export function isWideLead(meta: number): boolean {
  return (meta & META_WIDE) !== 0;
}

/** True when the META word marks the continuation cell of a wide glyph. */
export function isContinuation(meta: number): boolean {
  return (meta & META_CONTINUATION) !== 0;
}

// ─── Half-block pixel cells ──────────────────────────────────────────────────────────────────────

/**
 * Writes the canonical encoding of a half-block cell (top and bottom pixel colours) at `offset`, so
 * equal pixels always produce equal words and diff to nothing. Rules, in order:
 * 1. `top === bottom` → a space with fg DEFAULT and bg = that colour.
 * 2. `top` is DEFAULT → `▄` with fg = bottom and bg = DEFAULT. (`▀` cannot show the terminal's default
 *    *background* in its fg slot, so the glyph flips.)
 * 3. otherwise → `▀` with fg = top and bg = bottom.
 * UNDERLINE and META are zeroed: pixel cells carry no attributes, links or width flags. The caller
 * repairs wide-glyph neighbours (invariant 1) before overwriting a lead or continuation cell.
 */
export function encodeHalfCell(cells: Uint32Array, offset: number, top: Color, bottom: Color): void {
  if (top === bottom) {
    cells[offset + CellWord.Glyph] = BlockGlyph.Space;
    cells[offset + CellWord.Fg] = 0;
    cells[offset + CellWord.Bg] = top;
  } else if (top === 0) {
    cells[offset + CellWord.Glyph] = BlockGlyph.LowerHalf;
    cells[offset + CellWord.Fg] = bottom;
    cells[offset + CellWord.Bg] = 0;
  } else {
    cells[offset + CellWord.Glyph] = BlockGlyph.UpperHalf;
    cells[offset + CellWord.Fg] = top;
    cells[offset + CellWord.Bg] = bottom;
  }
  cells[offset + CellWord.Underline] = 0;
  cells[offset + CellWord.Meta] = 0;
}

/** The top pixel of a cell read back as half blocks: `▀`/`█` → fg; `▄`, space and text → bg. */
export function halfTop(glyph: number, fg: Color, bg: Color): Color {
  return glyph === BlockGlyph.UpperHalf || glyph === BlockGlyph.FullBlock ? fg : bg;
}

/** The bottom pixel of a cell read back as half blocks: `▄`/`█` → fg; `▀`, space and text → bg. */
export function halfBottom(glyph: number, fg: Color, bg: Color): Color {
  return glyph === BlockGlyph.LowerHalf || glyph === BlockGlyph.FullBlock ? fg : bg;
}

// ─── Style ───────────────────────────────────────────────────────────────────────────────────────

/**
 * How to paint a cell. A patch: see "Paint rules" in the file comment for what undefined means.
 * Build attributes with `Attr.Bold | underline(UnderlineStyle.Curly)`. TRANSPARENT in `fg`, `bg` or
 * `underlineColor` means the same as undefined for that colour (keep what the cell has): cells never
 * store TRANSPARENT (invariant 3), so a sprite palette can pass its transparent entry straight in.
 */
export interface Style {
  /** Foreground colour. Undefined keeps the cell's current fg. */
  readonly fg?: Color;
  /** Background colour. Undefined keeps the cell's current bg. */
  readonly bg?: Color;
  /** Attribute bits (Attr and the underline field). Undefined means none. */
  readonly attrs?: number;
  /** Underline colour (SGR 58); DEFAULT_COLOR follows fg. Undefined means DEFAULT_COLOR. */
  readonly underlineColor?: Color;
  /** Hyperlink id from `surface.links.intern(uri)`. Undefined means no link. */
  readonly link?: number;
}

// ─── Shared tables ───────────────────────────────────────────────────────────────────────────────

/**
 * Interns multi-code-point grapheme clusters (emoji sequences, combining marks) so a cell can hold
 * them in one word. Equal strings always get equal ids, so the presenter can compare GLYPH words
 * without looking strings up. One pool is shared by a root surface and the presenter's front buffer.
 */
export interface GraphemePool {
  /** The id for a grapheme (0..0x7FFFFFFF); interns it on first use. */
  intern(grapheme: string): number;
  /** The grapheme for an id, or '' for an unknown id. */
  get(id: number): string;
  /** Number of interned graphemes. */
  readonly size: number;
  /**
   * Bumped by every `clear()`. The presenter compares it frame to frame and repaints everything when
   * it moved, so a pool cleared and refilled past its old size between two presents is still caught.
   */
  readonly generation: number;
  /**
   * Forget every grapheme. Ids already stored in cells become meaningless, so only the host that
   * owns every surface sharing the pool may call it, and only together with a full redraw and
   * `Presenter.invalidate()`. Hosts do this once `size` passes GRAPHEME_POOL_SOFT_LIMIT.
   */
  clear(): void;
}

/** Pool size after which the host should clear the pool and repaint (bounds memory in long sessions). */
export const GRAPHEME_POOL_SOFT_LIMIT = 4096;

/** An OSC 8 hyperlink target. */
export interface LinkTarget {
  /** The URI. Must contain no control characters; the presenter drops links that do. */
  readonly uri: string;
  /** Optional OSC 8 `id=` parameter, so a link split across lines highlights as one. */
  readonly id?: string;
}

/** Interns hyperlink targets into the 16-bit ids stored in META. Id 0 means "no link". */
export interface LinkTable {
  /**
   * The id (1..MAX_LINK_ID) for a target; interns it on first use. Returns 0 (no link; the text still
   * renders) when the table is full, and for a target that cannot be sent safely: an empty URI, a URI
   * or id with C0/C1 controls or DEL, or an id containing ':' or ';' (the OSC 8 separators).
   */
  intern(uri: string, id?: string): number;
  /** The target for an id, or undefined. */
  get(id: number): LinkTarget | undefined;
  /** Number of interned links. */
  readonly size: number;
  /** Bumped by every `clear()` (see `GraphemePool.generation`). */
  readonly generation: number;
  /** Forget every link. Same rules as `GraphemePool.clear()`. */
  clear(): void;
}

/**
 * Per-row dirty spans since the presenter last reset them. Writes mark them; the presenter scans
 * only dirty spans and then calls `reset()`. Spans are conservative (a span may include clean cells).
 */
export interface DamageTracker {
  /** Per row: the first dirty column, or -1 when the row is clean. Length = root height. */
  readonly start: Int32Array;
  /** Per row: one past the last dirty column (0 when clean). Length = root height. */
  readonly end: Int32Array;
  /** True when everything is dirty (new surface, resize, `markAll`). */
  readonly full: boolean;
  /** True when anything is dirty. */
  readonly any: boolean;
  /** Marks a rectangle in root coordinates (clipped to the root). */
  mark(x: number, y: number, width: number, height: number): void;
  /** Marks the whole surface. */
  markAll(): void;
  /** Clears every span. Called by the presenter after it has encoded a frame. */
  reset(): void;
}

/** The root's backing store, exposed for the presenter and for hot paths that write cells directly. */
export interface SurfaceStorage {
  /** Root columns: also the row stride, in cells, of `cells`. */
  readonly width: number;
  /** Root rows. */
  readonly height: number;
  /** `width * height * CELL_WORDS` words; see the layout in the file comment. */
  readonly cells: Uint32Array;
  /** Pool for multi-code-point graphemes referenced from GLYPH words. */
  readonly graphemes: GraphemePool;
  /** Table for hyperlink ids referenced from META words. */
  readonly links: LinkTable;
  /** Dirty spans. Direct writers to `cells` must mark what they touch. */
  readonly damage: DamageTracker;
  /** Incremented on every resize; views made in an older generation are stale. */
  readonly generation: number;
}

/** What the terminal can draw, as far as drawing code needs to know. Comes from TerminalCaps. */
export interface SurfaceCaps {
  /** Highest safe glyph tier (glyph.ts). Borders and theme glyphs degrade below it. */
  readonly glyphTier: GlyphTier;
  /** Pixel modes the terminal renders correctly, coarsest first; always contains 'cell'. */
  readonly pixelModes: readonly PixelMode[];
  /** Colours the presenter will emit (it quantizes; drawing code may pick simpler art for '16'). */
  readonly colorDepth: ColorDepth;
  /**
   * Cell size in pixels, when the terminal reported it. Half-block pixels are only square when the
   * cell is exactly 1:2, so raycasters and circles correct their aspect with it (report 05 §2.3 #6).
   */
  readonly cellPx?: Size;
}

/**
 * Measures text the way the terminal will lay it out. Implemented in `render/` on top of
 * `string-width` and `Intl.Segmenter`, adjusted by the probe's Unicode findings (ambiguous-wide mode,
 * emoji width). Surface.text() and every layout calculation must use the same instance.
 */
export interface GlyphMeasure {
  /** Columns one grapheme cluster occupies: 0 (zero-width or control), 1 or 2. */
  graphemeWidth(grapheme: string): 0 | 1 | 2;
  /** Splits text into grapheme clusters. */
  graphemes(text: string): Iterable<string>;
  /** Total columns of `text` under the same rules as `Surface.text()` (controls dropped). */
  width(text: string): number;
  /**
   * Columns of a single code point standing alone (the same answer `graphemeWidth` gives for it).
   * Optional fast path for `set()`/`fill()` with numeric glyphs; surfaces adapt measures without it.
   */
  codePointWidth?(cp: number): 0 | 1 | 2;
}

// ─── Pixel layer ─────────────────────────────────────────────────────────────────────────────────

/**
 * A rectangle of packed colours (row-major). Pixels may be any Color kind: indexed palette art stays
 * indexed (fewer bytes), DEFAULT shows the terminal background, TRANSPARENT is skipped by blits.
 */
export interface PixelBuffer {
  readonly width: number;
  readonly height: number;
  /** Pixel `(x, y)` is `data[y * stride + x]`. */
  readonly data: Uint32Array;
  /** Words per row (≥ width), so sub-images can share a parent buffer. */
  readonly stride: number;
}

/** Allocates a pixel buffer filled with one colour (TRANSPARENT by default). */
export function createPixelBuffer(width: number, height: number, fill: Color = TRANSPARENT): PixelBuffer {
  const w = Math.max(0, Math.trunc(width));
  const h = Math.max(0, Math.trunc(height));
  const data = new Uint32Array(w * h);
  if (fill !== 0) data.fill(fill);
  return { width: w, height: h, data, stride: w };
}

/** Options for `Surface.blit`. */
export interface BlitOptions {
  /**
   * Pixel mode the **source** is authored in, and therefore the unit of `dx`/`dy` and the source scale
   * (glyph.ts PIXELS_PER_CELL). Defaults to the surface's `pixelMode`. The surface draws it in the
   * finest mode that is no finer than both this and `Surface.pixelMode` (which the quality ladder may
   * have lowered) and that the terminal can draw, box-filtering the source down when that is coarser,
   * so the image always covers the same cells. A game can therefore always pass the mode its buffer
   * was drawn for.
   */
  readonly mode?: PixelMode;
  /** Sub-rectangle of the source to copy, in source pixels. Defaults to the whole buffer. */
  readonly source?: Rect;
  /** When true (default), TRANSPARENT source pixels leave the destination pixel unchanged. */
  readonly transparent?: boolean;
}

// ─── Read-back ───────────────────────────────────────────────────────────────────────────────────

/** A decoded cell, for tests, hit-testing and debugging. Not for hot loops. */
export interface CellSnapshot {
  /** The grapheme ('' on a continuation cell). */
  readonly glyph: string;
  /** 2 on a wide lead, 0 on a continuation, else 1. */
  readonly width: 0 | 1 | 2;
  readonly fg: Color;
  readonly bg: Color;
  readonly underlineColor: Color;
  /** Attribute bits (Attr and the underline field). */
  readonly attrs: number;
  /** Hyperlink id (0 = none). */
  readonly link: number;
}

// ─── The Surface ─────────────────────────────────────────────────────────────────────────────────

/** Options for `Surface.box`. */
export interface BoxOptions {
  /**
   * Border to draw (default 'rounded'). A named style degrades to ASCII below its glyph tier
   * (`borderFor`); explicit characters are drawn as given.
   */
  readonly border?: BorderStyle | BorderChars;
  /** Paint for the border cells. */
  readonly style?: Style;
  /** When given, the interior is filled with spaces in this style before the border is drawn. */
  readonly fill?: Style;
  /** Title drawn over the top edge, one space of padding each side, truncated to fit. */
  readonly title?: string;
  /** Paint for the title (defaults to `style`). */
  readonly titleStyle?: Style;
  /** Title position on the top edge (default 'left', starting two cells in). */
  readonly titleAlign?: 'left' | 'center' | 'right';
}

/**
 * A drawable cell grid: the root surface or a clipped view of it. Coordinates are relative to this
 * surface's own top-left; anything outside `[0, width) × [0, height)` is clipped silently. Pixel
 * coordinates (`px`, `py`) address the half-block grid: `px` in `[0, width)`, `py` in `[0, 2 * height)`.
 */
export interface Surface {
  /** Columns in this surface (a view's clipped width). */
  readonly width: number;
  /** Rows in this surface. */
  readonly height: number;
  /** This surface's top-left in root coordinates (0,0 for the root). Hosts use it to map mouse events. */
  readonly origin: Point;
  /** What the terminal can draw. Shared by the root and all of its views. */
  readonly caps: SurfaceCaps;
  /** The pixel mode blits use by default: the best available, possibly lowered by the fps ladder. */
  readonly pixelMode: PixelMode;
  /** The text measurer this surface lays text out with. */
  readonly measure: GlyphMeasure;

  /** Resets every cell to a default-coloured space, then applies `style`. */
  clear(style?: Style): void;
  /** Fills a rect (clipped) with `glyph` (default space) painted with `style`. */
  fill(rect: Rect, style?: Style, glyph?: Glyph): void;
  /**
   * Writes one glyph and returns the columns it used: 1, 2 for a wide glyph, or 0 when it lies wholly
   * outside the surface or is zero-width. A wide glyph cut by an edge becomes a space (see "Wide
   * glyphs at the edges"). Control code points are stored as a space.
   */
  set(x: number, y: number, glyph: Glyph, style?: Style): number;
  /**
   * Writes a string grapheme by grapheme from `(x, y)` on one row (no wrapping) and returns the
   * columns it advanced. Widths come from `measure`. C0/C1 controls and DEL are dropped (a tab becomes
   * one space), so untrusted strings (peer names, paste) cannot smuggle escape sequences to the
   * terminal. `x` may be negative: graphemes left of the surface are skipped but still advance.
   * Stops at `maxWidth` columns or the right edge; a wide grapheme cut there becomes a space.
   */
  text(x: number, y: number, str: string, style?: Style, maxWidth?: number): number;
  /** Draws a border around `rect` (and optionally fills it); see BoxOptions. */
  box(rect: Rect, options?: BoxOptions): void;
  /**
   * A clipped sub-surface whose (0,0) is `rect`'s top-left. Shares storage; cheap to create per frame.
   * `rect` may start outside this surface: (0,0) stays at the requested corner (so `origin` can be
   * negative), and `width`/`height` run from that corner to the clipped far edge. `restyle` changes a
   * wide glyph only when both halves lie inside the view. A view goes stale (every call is a no-op)
   * after its root is resized.
   */
  view(rect: Rect): Surface;
  /**
   * Changes the style of existing cells in `rect` without touching their glyphs. Unlike the paint
   * rules for writes, only the fields given change (`attrs` and `link` too). For hover and selection
   * highlights over drawn text and for scrims behind overlays (`{ attrs: Attr.Dim }`). Wide pairs stay
   * intact: restyling either half restyles both.
   */
  restyle(rect: Rect, style: Style): void;
  /**
   * Passes the fg, bg and underline colours of every cell in `rect` (clipped) through `map`, leaving
   * glyphs and attributes alone. For a region drawn by someone else whose colours must be reduced
   * before the frame goes out (the hub's previews: fewer distinct colours, fewer bytes). `map` must
   * be pure and should be idempotent, since cells that were not redrawn pass through it again; it
   * must not return TRANSPARENT (such a result is ignored). A row whose cells all map to themselves
   * is not marked dirty. Both halves of a wide pair are mapped, so they stay equal.
   */
  recolor(rect: Rect, map: (color: Color) => Color): void;
  /**
   * Copies cells from `source` (its whole area, or `sourceRect` of it) so that their top-left lands at
   * `(x, y)`, clipped to this surface. Overlapping copies within one root behave as if the source were
   * read first. Both surfaces must share one grapheme pool and link table (create offscreen surfaces
   * with `SurfaceOptions.graphemes`/`links`); wide glyphs cut by the clip follow the edge rules. Used
   * for transitions (the picker's dither dissolve, the launch wipe), Continue-shelf thumbnails (the
   * game's last frame, report 03 §4.8) and overlays that put back what was under them.
   */
  copyFrom(source: Surface, x: number, y: number, sourceRect?: Rect): void;

  /**
   * Sets one half-block pixel. TRANSPARENT is a no-op. In 'cell' mode (ambiguous-wide terminals, where
   * `▀` is two columns) both pixels of a cell are its background, so the last plot to a cell wins.
   */
  plot(px: number, py: number, color: Color): void;
  /**
   * Reads one half-block pixel back. Cells holding anything but `▀ ▄ █` or a space read as their
   * background; outside the surface, or on a stale view, it reads TRANSPARENT.
   */
  pixelAt(px: number, py: number): Color;
  /** Fills a rect given in half-block pixels. */
  fillPixels(pixels: Rect, color: Color): void;
  /**
   * Copies a pixel buffer to `(dx, dy)`, measured in pixels of the blit's mode, fitting two colours per
   * cell (mean-luma split for the finer modes). Cells only partly covered keep their other pixels.
   */
  blit(src: PixelBuffer, dx: number, dy: number, options?: BlitOptions): void;

  /** The decoded cell at `(x, y)`, or undefined outside this surface. */
  cellAt(x: number, y: number): CellSnapshot | undefined;
  /** Row `y` as text: each cell's grapheme in order, continuation cells skipped, trailing spaces kept. */
  rowText(y: number): string;
  /** Every row as text joined with '\n' (golden tests). */
  toText(): string;
  /** Marks a rect (default: the whole surface) dirty, after writing the root's `storage.cells` directly. */
  markDirty(rect?: Rect): void;
}

/**
 * The surface that owns storage: the hub (or `sudocade play`) holds it, the presenter presents it, and
 * hot paths that hold it may write `storage.cells` directly. Everyone else gets a view.
 */
export interface RootSurface extends Surface {
  /** The typed-array store; see the layout in the file comment. */
  readonly storage: SurfaceStorage;
  /** Reallocates for a new size: contents cleared, damage full, generation bumped, old views stale. */
  resize(size: Size): void;
  /** Updates drawing capabilities after a late probe reply; clamps `pixelMode` to what is available. */
  setCaps(caps: SurfaceCaps): void;
  /** Sets the default blit mode (the fps ladder lowers it under load). Clamped to `caps.pixelModes`. */
  setPixelMode(mode: PixelMode): void;
}

/** Options for creating a root surface (`render/createSurface`). */
export interface SurfaceOptions {
  readonly size: Size;
  readonly caps: SurfaceCaps;
  readonly measure: GlyphMeasure;
  /** Share a grapheme pool (an offscreen surface composited into another must share its pool). */
  readonly graphemes?: GraphemePool;
  /** Share a link table, for the same reason. */
  readonly links?: LinkTable;
}
