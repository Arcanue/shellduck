/**
 * The typed-array Surface (contracts/surface.ts): a root that owns one `Uint32Array` of cells and
 * clipped views that draw into it.
 *
 * One class serves the root and every view. Its only field is a private `ViewState` (a clip window
 * in root coordinates plus the shared core), held in an ES private field, so code holding a view
 * has no property path to the root, its storage or other regions (decision O4). The root subclass
 * adds `storage`, `resize`, `setCaps` and `setPixelMode`.
 *
 * Hot paths (`set` with a code point, `text` with ASCII, `fill`, the pixel layer) write words
 * straight into the cell array through the helpers in surface-core.ts and allocate nothing; the
 * grapheme segmenter only runs for text that is not printable ASCII.
 *
 * Coordinates are floored to integers; non-finite coordinates draw nothing.
 */

import * as glyphContract from '../contracts/glyph.js';
import type { PixelMode } from '../contracts/glyph.js';
import type { Point, Rect, Size } from '../contracts/geometry.js';
import * as surfaceContract from '../contracts/surface.js';
import type { BlitOptions, BoxOptions, CellSnapshot, Glyph, GlyphMeasure, PixelBuffer, RootSurface, Style, Surface, SurfaceCaps, SurfaceOptions, SurfaceStorage } from '../contracts/surface.js';
import * as colorContract from '../contracts/color.js';
import type { Color } from '../contracts/color.js';
import * as glyphTokens from './glyph-tokens.js';
import * as pixelOps from './pixel-ops.js';
import * as surfaceCore from './surface-core.js';
import type { MutableStorage, PaintStyle, SurfaceCore, ViewState } from './surface-core.js';
import * as surfaceDamage from './surface-damage.js';
import * as surfaceTables from './surface-tables.js';
import * as textLayout from './text-layout.js';

// Imported values are copied to module constants once, here. Imported bindings are live, and
// module runners that rewrite ESM for tests (vitest) compile every read of one into a getter call:
// in a loop over a 160×48 frame that is a 10× slowdown, which would make tests and benchmarks lie.
// Bundled and native-ESM builds are unaffected either way.
const { borderFor } = glyphContract;
const { ATTR_MASK, CELL_WORDS, CellWord, GLYPH_SPACE, MAX_LINK_ID, META_CONTINUATION, META_LINK_SHIFT, META_WIDE, META_WIDTH_MASK, UNDERLINE_MASK, graphemeIdOf, graphemeRef, isGraphemeRef } = surfaceContract;
const { TRANSPARENT } = colorContract;
const { ellipsisFor } = glyphTokens;
const { blitPixels, fillPixelRect, plotPixel, readPixel } = pixelOps;
const { blankCells, clampPixelMode, clampWidth, codePointWidthOf, codePointWord, createPaintStyle, detachWide, ensureScratch, isLive, normalizePixelModes, paintNarrow, putNarrow, putWide, resolvePaint, sanitizeCluster, singleCodePoint } = surfaceCore;
const { createDamageTracker } = surfaceDamage;
const { createGraphemePool, createLinkTable } = surfaceTables;
const { truncateText } = textLayout;

/** Largest root width or height. Guards against absurd resize reports allocating gigabytes. */
export const MAX_SURFACE_SIZE = 4096;

/** A lone format character (ZWSP, BOM, bidi marks…) that `text()` drops; ZWJ and ZWNJ are kept. */
const LONE_FORMAT = /^(?![\u200c\u200d])\p{Cf}/u;

/** Floors a coordinate; non-finite values become `fallback`. */
function toInt(n: number, fallback = 0): number {
  return Number.isFinite(n) ? Math.floor(n) : fallback;
}

// ─── Glyph resolution ────────────────────────────────────────────────────────────────────────────

/** GLYPH word of the last `resolveGlyph` call (module scratch, so resolution never allocates). */
let resolvedWord: number = GLYPH_SPACE;

/** Resolves a code point argument; sets `resolvedWord` and returns its width. */
function resolveCodePoint(core: SurfaceCore, cp: number): 0 | 1 | 2 {
  const word = codePointWord(cp);
  resolvedWord = word;
  return word === GLYPH_SPACE ? 1 : core.cpWidth(word);
}

/**
 * Resolves a `Glyph` argument to a GLYPH word (in `resolvedWord`) and returns its width. A string
 * holding several graphemes uses its first; controls and bidi overrides are removed first.
 */
function resolveGlyph(core: SurfaceCore, glyph: Glyph): 0 | 1 | 2 {
  if (typeof glyph === 'number') return resolveCodePoint(core, glyph);
  const cp = singleCodePoint(glyph);
  if (cp >= 0) return resolveCodePoint(core, cp);
  if (glyph.length === 0) return 0;
  let first = '';
  for (const g of core.measure.graphemes(glyph)) {
    first = g;
    break;
  }
  return resolveCluster(core, sanitizeCluster(first));
}

/** Resolves an already-sanitized grapheme cluster. */
function resolveCluster(core: SurfaceCore, g: string): 0 | 1 | 2 {
  const cp = singleCodePoint(g);
  if (cp >= 0) return resolveCodePoint(core, cp);
  if (g.length === 0) return 0;
  const w = clampWidth(core.measure.graphemeWidth(g));
  if (w !== 0) resolvedWord = graphemeRef(core.storage.graphemes.intern(g));
  return w;
}

/**
 * Draws a wide glyph at root column `rx` limited to columns `[left, limit)`, applying the edge
 * rules: right half cut → a space at `rx`; left half cut → a space at `left`.
 */
function putWideClipped(st: MutableStorage, rx: number, ry: number, word: number, left: number, limit: number, ps: PaintStyle): void {
  if (rx >= limit || rx + 1 < left) return;
  if (rx + 1 >= limit) {
    if (rx >= left) putNarrow(st, rx, ry, GLYPH_SPACE, ps);
    return;
  }
  if (rx < left) {
    putNarrow(st, left, ry, GLYPH_SPACE, ps);
    return;
  }
  putWide(st, rx, ry, word, ps);
}

/** Fills root cells `[rx0, rx1) × [ry0, ry1)` (already clipped) with a narrow glyph. */
function fillNarrow(st: MutableStorage, rx0: number, ry0: number, rx1: number, ry1: number, word: number, ps: PaintStyle): void {
  const cells = st.cells;
  for (let ry = ry0; ry < ry1; ry++) {
    // Only the edge cells can cut a wide pair whose other half lies outside the rect.
    detachWide(st, rx0, ry);
    detachWide(st, rx1 - 1, ry);
    let off = (ry * st.width + rx0) * CELL_WORDS;
    for (let rx = rx0; rx < rx1; rx++, off += CELL_WORDS) paintNarrow(cells, off, word, ps);
  }
  st.damage.mark(rx0, ry0, rx1 - rx0, ry1 - ry0);
}

// ─── The Surface ─────────────────────────────────────────────────────────────────────────────────

let stateOf: (s: SurfaceImpl) => ViewState;

/** A root surface or a view of one. */
class SurfaceImpl implements Surface {
  readonly #v: ViewState;
  readonly #origin: Point;

  static {
    stateOf = (s: SurfaceImpl): ViewState => s.#v;
  }

  constructor(v: ViewState) {
    this.#v = v;
    this.#origin = Object.freeze({ x: v.ox, y: v.oy });
  }

  get width(): number {
    return this.#v.width;
  }

  get height(): number {
    return this.#v.height;
  }

  get origin(): Point {
    return this.#origin;
  }

  get caps(): SurfaceCaps {
    return this.#v.core.caps;
  }

  get pixelMode(): PixelMode {
    return this.#v.core.pixelMode;
  }

  get measure(): GlyphMeasure {
    return this.#v.core.measure;
  }

  clear(style?: Style): void {
    const v = this.#v;
    if (!isLive(v) || v.x1 <= v.x0 || v.y1 <= v.y0) return;
    fillNarrow(v.core.storage, v.x0, v.y0, v.x1, v.y1, GLYPH_SPACE, resolvePaint(v.core.paint, style, true));
  }

  fill(rect: Rect, style?: Style, glyph?: Glyph): void {
    const v = this.#v;
    if (!isLive(v)) return;
    const left = v.ox + toInt(rect.x, NaN);
    const top = v.oy + toInt(rect.y, NaN);
    const right = left + Math.max(0, toInt(rect.width));
    const bottom = top + Math.max(0, toInt(rect.height));
    const rx0 = Math.max(v.x0, left);
    const rx1 = Math.min(v.x1, right);
    const ry0 = Math.max(v.y0, top);
    const ry1 = Math.min(v.y1, bottom);
    if (!(rx0 < rx1 && ry0 < ry1)) return;
    const core = v.core;
    let w: 0 | 1 | 2 = 1;
    let word: number = GLYPH_SPACE;
    if (glyph !== undefined) {
      w = resolveGlyph(core, glyph);
      word = resolvedWord;
      if (w === 0) {
        w = 1;
        word = GLYPH_SPACE;
      }
    }
    const ps = resolvePaint(core.paint, style);
    const st = core.storage;
    if (w === 1) {
      fillNarrow(st, rx0, ry0, rx1, ry1, word, ps);
      return;
    }
    // Wide glyphs tile from the rect's own left edge, so a clipped fill lines up with an unclipped one.
    const first = left + 2 * Math.max(0, Math.floor((rx0 - 1 - left) / 2));
    for (let ry = ry0; ry < ry1; ry++) {
      for (let rx = first; rx < rx1; rx += 2) putWideClipped(st, rx, ry, word, rx0, rx1, ps);
    }
    st.damage.mark(rx0, ry0, rx1 - rx0, ry1 - ry0);
  }

  set(x: number, y: number, glyph: Glyph, style?: Style): number {
    const v = this.#v;
    if (!isLive(v)) return 0;
    const ry = v.oy + Math.floor(y);
    const rx = v.ox + Math.floor(x);
    if (!(ry >= v.y0 && ry < v.y1 && rx + 1 >= v.x0 && rx < v.x1)) return 0;
    const core = v.core;
    const w = resolveGlyph(core, glyph);
    if (w === 0) return 0;
    const st = core.storage;
    const ps = resolvePaint(core.paint, style);
    if (w === 1) {
      if (rx < v.x0) return 0;
      putNarrow(st, rx, ry, resolvedWord, ps);
      st.damage.mark(rx, ry, 1, 1);
      return 1;
    }
    putWideClipped(st, rx, ry, resolvedWord, v.x0, v.x1, ps);
    st.damage.mark(rx, ry, 2, 1);
    return rx + 1 >= v.x1 ? 1 : 2;
  }

  text(x: number, y: number, str: string, style?: Style, maxWidth?: number): number {
    const v = this.#v;
    if (!isLive(v)) return 0;
    const ry = v.oy + Math.floor(y);
    if (!(ry >= v.y0 && ry < v.y1)) return 0;
    const start = v.ox + Math.floor(x);
    let limit = v.x1;
    if (maxWidth !== undefined) {
      const m = maxWidth === Infinity ? Infinity : toInt(maxWidth);
      limit = Math.min(limit, start + Math.max(0, m));
    }
    if (!(start < limit)) return 0;
    const left = v.x0;
    const core = v.core;
    const st = core.storage;
    const ps = resolvePaint(core.paint, style);
    let rx = start;
    let lo = Infinity;
    let hi = -Infinity;

    // Printable ASCII prefix: one code point per column, no segmenter. The last ASCII character
    // before anything else goes to the slow path, since a combining mark may extend it.
    const n = str.length;
    let i = 0;
    while (i < n) {
      const c = str.charCodeAt(i);
      if (c < 0x20 || c > 0x7e) break;
      i++;
    }
    const asciiEnd = i === n ? n : Math.max(0, i - 1);
    for (let k = 0; k < asciiEnd && rx < limit; k++, rx++) {
      if (rx >= left) {
        putNarrow(st, rx, ry, str.charCodeAt(k), ps);
        if (rx < lo) lo = rx;
        hi = rx;
      }
    }

    if (asciiEnd < n && rx < limit) {
      // A cluster is written only once the next one arrives, so lone zero-width graphemes (a
      // combining mark after a dropped control, a stray ZWJ) can join it first.
      let pending = '';
      let stopped = false;
      const emit = (): boolean => {
        if (rx >= limit) return false;
        const w = resolveCluster(core, pending);
        const word = resolvedWord;
        if (w === 0) return true;
        if (w === 1) {
          if (rx >= left) {
            putNarrow(st, rx, ry, word, ps);
            if (rx < lo) lo = rx;
            hi = rx;
          }
          rx++;
          return true;
        }
        const cutRight = rx + 1 >= limit;
        putWideClipped(st, rx, ry, word, left, limit, ps);
        const a = Math.max(rx, left);
        const b = Math.min(rx + 1, limit - 1);
        if (a <= b) {
          if (a < lo) lo = a;
          if (b > hi) hi = b;
        }
        rx += cutRight ? 1 : 2;
        return !cutRight;
      };
      const measure = core.measure;
      for (const raw of measure.graphemes(asciiEnd === 0 ? str : str.slice(asciiEnd))) {
        let g = raw;
        let w: 0 | 1 | 2;
        if (g.length === 1) {
          const c = g.charCodeAt(0);
          if (c < 0x20 || (c >= 0x7f && c < 0xa0)) {
            if (c !== 0x09) continue;
            g = ' ';
          }
          w = core.cpWidth(g.charCodeAt(0));
          if (c >= 0xd800 && c <= 0xdfff) w = 1;
        } else {
          g = sanitizeCluster(g);
          if (g.length === 0) continue;
          const cp = singleCodePoint(g);
          w = cp >= 0 ? core.cpWidth(cp) : clampWidth(measure.graphemeWidth(g));
        }
        if (w === 0) {
          if (pending !== '' && !LONE_FORMAT.test(g)) pending += g;
          continue;
        }
        if (pending !== '' && !emit()) {
          stopped = true;
          pending = '';
          break;
        }
        pending = g;
      }
      if (!stopped && pending !== '') emit();
    }

    if (hi >= lo) st.damage.mark(lo, ry, hi - lo + 1, 1);
    return rx - start;
  }

  box(rect: Rect, options: BoxOptions = {}): void {
    const v = this.#v;
    if (!isLive(v)) return;
    const x = toInt(rect.x, NaN);
    const y = toInt(rect.y, NaN);
    const w = Math.max(0, toInt(rect.width));
    const h = Math.max(0, toInt(rect.height));
    if (w === 0 || h === 0 || Number.isNaN(x) || Number.isNaN(y)) return;
    const core = v.core;
    const border = options.border ?? 'rounded';
    const chars = typeof border === 'string' ? borderFor(border, core.caps.glyphTier) : border;
    const style = options.style;
    if (options.fill !== undefined) this.fill({ x, y, width: w, height: h }, options.fill);
    if (h === 1 || w === 1) {
      this.fill({ x, y, width: w, height: h }, style, h === 1 ? chars.top : chars.left);
      return;
    }
    this.set(x, y, chars.topLeft, style);
    this.set(x + w - 1, y, chars.topRight, style);
    this.set(x, y + h - 1, chars.bottomLeft, style);
    this.set(x + w - 1, y + h - 1, chars.bottomRight, style);
    if (w > 2) {
      this.fill({ x: x + 1, y, width: w - 2, height: 1 }, style, chars.top);
      this.fill({ x: x + 1, y: y + h - 1, width: w - 2, height: 1 }, style, chars.bottom);
    }
    if (h > 2) {
      this.fill({ x, y: y + 1, width: 1, height: h - 2 }, style, chars.left);
      this.fill({ x: x + w - 1, y: y + 1, width: 1, height: h - 2 }, style, chars.right);
    }
    const title = options.title;
    if (title === undefined || title === '' || w < 5) return;
    // The padded title sits between one border cell after the left corner and one before the right.
    const measure = core.measure;
    const text = truncateText(measure, title, w - 6, ellipsisFor(core.caps.glyphTier));
    const tw = measure.width(text);
    if (tw === 0) return;
    const padded = tw + 2;
    const align = options.titleAlign ?? 'left';
    const tx = align === 'left' ? x + 2 : align === 'right' ? x + w - 2 - padded : x + 1 + Math.floor((w - 2 - padded) / 2);
    this.text(tx, y, ` ${text} `, options.titleStyle ?? style, padded);
  }

  view(rect: Rect): Surface {
    const v = this.#v;
    const ox = v.ox + toInt(rect.x);
    const oy = v.oy + toInt(rect.y);
    const w = Math.max(0, toInt(rect.width));
    const h = Math.max(0, toInt(rect.height));
    let x0 = Math.max(v.x0, ox);
    let x1 = Math.min(v.x1, ox + w);
    let y0 = Math.max(v.y0, oy);
    let y1 = Math.min(v.y1, oy + h);
    let width = x1 - ox;
    let height = y1 - oy;
    if (x1 <= x0 || y1 <= y0) {
      x1 = x0 = Math.min(Math.max(ox, v.x0), v.x1);
      y1 = y0 = Math.min(Math.max(oy, v.y0), v.y1);
      width = 0;
      height = 0;
    }
    return new SurfaceImpl({ core: v.core, ox, oy, x0, y0, x1, y1, width, height, gen: v.gen });
  }

  restyle(rect: Rect, style: Style): void {
    const v = this.#v;
    if (!isLive(v)) return;
    const left = v.ox + toInt(rect.x, NaN);
    const top = v.oy + toInt(rect.y, NaN);
    let rx0 = Math.max(v.x0, left);
    let rx1 = Math.min(v.x1, left + Math.max(0, toInt(rect.width)));
    const ry0 = Math.max(v.y0, top);
    const ry1 = Math.min(v.y1, top + Math.max(0, toInt(rect.height)));
    if (!(rx0 < rx1 && ry0 < ry1)) return;
    const fg = style.fg === undefined ? TRANSPARENT : style.fg >>> 0;
    const bg = style.bg === undefined ? TRANSPARENT : style.bg >>> 0;
    const hasAttrs = style.attrs !== undefined;
    const attrs = (style.attrs ?? 0) & ATTR_MASK;
    const ulRaw = style.underlineColor;
    const hasUl = ulRaw !== undefined;
    const ul = ulRaw === undefined || ulRaw >>> 0 === TRANSPARENT ? 0 : ulRaw >>> 0;
    const hasLink = style.link !== undefined;
    const linkBits = (((style.link ?? 0) & MAX_LINK_ID) << META_LINK_SHIFT) >>> 0;
    const st = v.core.storage;
    const cells = st.cells;
    const sw = st.width;
    const baseX0 = rx0;
    const baseX1 = rx1;
    for (let ry = ry0; ry < ry1; ry++) {
      // A pair cut by the rect is restyled whole when its other half is still inside the view, and
      // not at all when the view's own edge cuts it: restyling one half would leave a pair whose
      // halves disagree (invariant 6), and the terminal paints a pair from its lead alone.
      rx0 = baseX0;
      rx1 = baseX1;
      if ((cells[(ry * sw + rx0) * CELL_WORDS + CellWord.Meta]! & META_CONTINUATION) !== 0) {
        if (rx0 > v.x0) rx0--;
        else rx0++;
      }
      if ((cells[(ry * sw + rx1 - 1) * CELL_WORDS + CellWord.Meta]! & META_WIDE) !== 0) {
        if (rx1 < v.x1) rx1++;
        else rx1--;
      }
      if (rx0 >= rx1) continue;
      let off = (ry * sw + rx0) * CELL_WORDS;
      for (let rx = rx0; rx < rx1; rx++, off += CELL_WORDS) {
        if (fg !== TRANSPARENT) cells[off + CellWord.Fg] = fg;
        if (bg !== TRANSPARENT) cells[off + CellWord.Bg] = bg;
        let meta = cells[off + CellWord.Meta]!;
        if (hasAttrs) meta = (meta & ~ATTR_MASK) | attrs;
        if (hasLink) meta = (meta & 0xffff) | linkBits;
        cells[off + CellWord.Meta] = meta >>> 0;
        if ((meta & UNDERLINE_MASK) === 0) cells[off + CellWord.Underline] = 0;
        else if (hasUl) cells[off + CellWord.Underline] = ul;
      }
      st.damage.mark(rx0, ry, rx1 - rx0, 1);
    }
  }

  recolor(rect: Rect, map: (color: Color) => Color): void {
    const v = this.#v;
    if (!isLive(v)) return;
    const left = v.ox + toInt(rect.x, NaN);
    const top = v.oy + toInt(rect.y, NaN);
    let rx0 = Math.max(v.x0, left);
    let rx1 = Math.min(v.x1, left + Math.max(0, toInt(rect.width)));
    const ry0 = Math.max(v.y0, top);
    const ry1 = Math.min(v.y1, top + Math.max(0, toInt(rect.height)));
    if (!(rx0 < rx1 && ry0 < ry1)) return;
    const st = v.core.storage;
    const cells = st.cells;
    const sw = st.width;
    const baseX0 = rx0;
    const baseX1 = rx1;
    // Neighbouring cells mostly share colours: remember the last colour mapped.
    let lastIn = TRANSPARENT;
    let lastOut = TRANSPARENT;
    const mapped = (c: number): number => {
      if (c === lastIn) return lastOut;
      const out = map(c) >>> 0;
      lastIn = c;
      lastOut = out === TRANSPARENT ? c : out;
      return lastOut;
    };
    for (let ry = ry0; ry < ry1; ry++) {
      // A pair cut by the rect is mapped whole when its other half is inside the view, and not at
      // all when the view's own edge cuts it (invariant 6, as in restyle()).
      rx0 = baseX0;
      rx1 = baseX1;
      if ((cells[(ry * sw + rx0) * CELL_WORDS + CellWord.Meta]! & META_CONTINUATION) !== 0) {
        if (rx0 > v.x0) rx0--;
        else rx0++;
      }
      if ((cells[(ry * sw + rx1 - 1) * CELL_WORDS + CellWord.Meta]! & META_WIDE) !== 0) {
        if (rx1 < v.x1) rx1++;
        else rx1--;
      }
      if (rx0 >= rx1) continue;
      let first = -1;
      let last = -1;
      let off = (ry * sw + rx0) * CELL_WORDS;
      for (let rx = rx0; rx < rx1; rx++, off += CELL_WORDS) {
        const fg = cells[off + CellWord.Fg]!;
        const bg = cells[off + CellWord.Bg]!;
        const ul = cells[off + CellWord.Underline]!;
        const nfg = mapped(fg);
        const nbg = mapped(bg);
        // DEFAULT_COLOR in the underline word means "same as fg" (or no underline): never mapped.
        const nul = ul === 0 ? 0 : mapped(ul);
        if (nfg === fg && nbg === bg && nul === ul) continue;
        cells[off + CellWord.Fg] = nfg;
        cells[off + CellWord.Bg] = nbg;
        cells[off + CellWord.Underline] = nul;
        if (first < 0) first = rx;
        last = rx;
      }
      if (first >= 0) st.damage.mark(first, ry, last - first + 1, 1);
    }
  }

  copyFrom(source: Surface, x: number, y: number, sourceRect?: Rect): void {
    const d = this.#v;
    if (!isLive(d)) return;
    if (!(source instanceof SurfaceImpl)) {
      this.#copyForeign(source, x, y, sourceRect);
      return;
    }
    const s = stateOf(source);
    if (!isLive(s)) return;
    const srX = sourceRect === undefined ? 0 : toInt(sourceRect.x, NaN);
    const srY = sourceRect === undefined ? 0 : toInt(sourceRect.y, NaN);
    const srW = sourceRect === undefined ? s.width : Math.max(0, toInt(sourceRect.width));
    const srH = sourceRect === undefined ? s.height : Math.max(0, toInt(sourceRect.height));
    const shiftX = toInt(x, NaN) - srX;
    const shiftY = toInt(y, NaN) - srY;
    // Source columns u / rows w (source view coordinates), clipped by the source and the destination.
    const u0 = Math.max(srX, s.x0 - s.ox, d.x0 - d.ox - shiftX);
    const u1 = Math.min(srX + srW, s.x1 - s.ox, d.x1 - d.ox - shiftX);
    const w0 = Math.max(srY, s.y0 - s.oy, d.y0 - d.oy - shiftY);
    const w1 = Math.min(srY + srH, s.y1 - s.oy, d.y1 - d.oy - shiftY);
    if (!(u0 < u1 && w0 < w1)) return;
    const n = u1 - u0;
    const rows = w1 - w0;
    const srx = s.ox + u0;
    const sry = s.oy + w0;
    const drx = d.ox + u0 + shiftX;
    const dry = d.oy + w0 + shiftY;
    const sst = s.core.storage;
    const dst = d.core.storage;
    const rowWords = n * CELL_WORDS;

    // 1. Read the source first (overlapping copies within one root, and repairs below, must not
    //    change what is copied).
    const buf = ensureScratch(d.core, rowWords * rows);
    for (let r = 0; r < rows; r++) {
      const at = ((sry + r) * sst.width + srx) * CELL_WORDS;
      buf.set(sst.cells.subarray(at, at + rowWords), r * rowWords);
    }

    // 2. Wide glyphs cut by the copied region become spaces in their copied half.
    // 3. Different tables: re-intern graphemes and links (normally both are shared).
    const samePool = sst.graphemes === dst.graphemes;
    const sameLinks = sst.links === dst.links;
    for (let r = 0; r < rows; r++) {
      const base = r * rowWords;
      orphanInBuffer(buf, base, true);
      orphanInBuffer(buf, base + rowWords - CELL_WORDS, false);
      if (samePool && sameLinks) continue;
      for (let o = base; o < base + rowWords; o += CELL_WORDS) {
        const g = buf[o]!;
        if (!samePool && isGraphemeRef(g)) {
          const str = sst.graphemes.get(graphemeIdOf(g));
          buf[o] = str === '' ? GLYPH_SPACE : graphemeRef(dst.graphemes.intern(str));
        }
        const meta = buf[o + CellWord.Meta]!;
        if (!sameLinks && meta >>> META_LINK_SHIFT !== 0) {
          const target = sst.links.get(meta >>> META_LINK_SHIFT);
          const id = target === undefined ? 0 : dst.links.intern(target.uri, target.id);
          buf[o + CellWord.Meta] = ((meta & 0xffff) | (id << META_LINK_SHIFT)) >>> 0;
        }
      }
    }

    // 4. Repair destination pairs cut by the region's edges, then 5. write.
    for (let r = 0; r < rows; r++) {
      detachWide(dst, drx, dry + r);
      detachWide(dst, drx + n - 1, dry + r);
      dst.cells.set(buf.subarray(r * rowWords, (r + 1) * rowWords), ((dry + r) * dst.width + drx) * CELL_WORDS);
    }
    dst.damage.mark(drx, dry, n, rows);
  }

  /** copyFrom for a Surface from another implementation: cell by cell through its read-back API. */
  #copyForeign(source: Surface, x: number, y: number, sourceRect?: Rect): void {
    const sr = sourceRect ?? { x: 0, y: 0, width: source.width, height: source.height };
    const sx = toInt(sr.x);
    const sy = toInt(sr.y);
    const dx = toInt(x);
    const dy = toInt(y);
    for (let j = 0; j < Math.max(0, toInt(sr.height)); j++) {
      for (let i = 0; i < Math.max(0, toInt(sr.width)); i++) {
        const cell = source.cellAt(sx + i, sy + j);
        if (cell === undefined || cell.width === 0) continue;
        this.set(dx + i, dy + j, cell.glyph === '' ? ' ' : cell.glyph, { fg: cell.fg, bg: cell.bg, attrs: cell.attrs, underlineColor: cell.underlineColor });
      }
    }
  }

  plot(px: number, py: number, color: Color): void {
    plotPixel(this.#v, px, py, color);
  }

  pixelAt(px: number, py: number): Color {
    return readPixel(this.#v, px, py);
  }

  fillPixels(pixels: Rect, color: Color): void {
    fillPixelRect(this.#v, pixels, color);
  }

  blit(src: PixelBuffer, dx: number, dy: number, options?: BlitOptions): void {
    blitPixels(this.#v, src, dx, dy, options);
  }

  cellAt(x: number, y: number): CellSnapshot | undefined {
    const v = this.#v;
    if (!isLive(v)) return undefined;
    const rx = v.ox + Math.floor(x);
    const ry = v.oy + Math.floor(y);
    if (!(rx >= v.x0 && rx < v.x1 && ry >= v.y0 && ry < v.y1)) return undefined;
    const st = v.core.storage;
    const off = (ry * st.width + rx) * CELL_WORDS;
    const cells = st.cells;
    const g = cells[off]!;
    const meta = cells[off + CellWord.Meta]!;
    const cont = (meta & META_CONTINUATION) !== 0;
    return {
      glyph: cont ? '' : glyphString(st, g),
      width: cont ? 0 : (meta & META_WIDE) !== 0 ? 2 : 1,
      fg: cells[off + CellWord.Fg]!,
      bg: cells[off + CellWord.Bg]!,
      underlineColor: cells[off + CellWord.Underline]!,
      attrs: meta & ATTR_MASK,
      link: meta >>> META_LINK_SHIFT,
    };
  }

  /**
   * Row `y` of the visible area as text. A wide glyph cut by the view's edge reads as a space, so
   * every row of a view is exactly as many columns wide as the view shows.
   */
  rowText(y: number): string {
    const v = this.#v;
    if (!isLive(v)) return '';
    const ry = v.oy + Math.floor(y);
    if (!(ry >= v.y0 && ry < v.y1)) return '';
    const st = v.core.storage;
    const cells = st.cells;
    let out = '';
    for (let rx = v.x0; rx < v.x1; rx++) {
      const off = (ry * st.width + rx) * CELL_WORDS;
      const meta = cells[off + CellWord.Meta]!;
      if ((meta & META_CONTINUATION) !== 0) {
        if (rx === v.x0) out += ' ';
        continue;
      }
      if ((meta & META_WIDE) !== 0 && rx === v.x1 - 1) {
        out += ' ';
        continue;
      }
      out += glyphString(st, cells[off]!);
    }
    return out;
  }

  toText(): string {
    const v = this.#v;
    if (!isLive(v)) return '';
    const rows: string[] = [];
    for (let ry = v.y0; ry < v.y1; ry++) rows.push(this.rowText(ry - v.oy));
    return rows.join('\n');
  }

  markDirty(rect?: Rect): void {
    const v = this.#v;
    if (!isLive(v)) return;
    let rx0 = v.x0;
    let rx1 = v.x1;
    let ry0 = v.y0;
    let ry1 = v.y1;
    if (rect !== undefined) {
      const left = v.ox + toInt(rect.x, NaN);
      const top = v.oy + toInt(rect.y, NaN);
      rx0 = Math.max(rx0, left);
      rx1 = Math.min(rx1, left + Math.max(0, toInt(rect.width)));
      ry0 = Math.max(ry0, top);
      ry1 = Math.min(ry1, top + Math.max(0, toInt(rect.height)));
    }
    if (rx0 < rx1 && ry0 < ry1) v.core.storage.damage.mark(rx0, ry0, rx1 - rx0, ry1 - ry0);
  }
}

/** Turns a copied half of a wide glyph into a space (first cell: a CONT; last cell: a lead). */
function orphanInBuffer(buf: Uint32Array, o: number, first: boolean): void {
  const meta = buf[o + CellWord.Meta]!;
  if ((meta & (first ? META_CONTINUATION : META_WIDE)) === 0) return;
  buf[o] = GLYPH_SPACE;
  buf[o + CellWord.Meta] = (meta & ~META_WIDTH_MASK) >>> 0;
}

function glyphString(st: MutableStorage, g: number): string {
  if (isGraphemeRef(g)) return st.graphemes.get(graphemeIdOf(g));
  if (g === 0) return '';
  return g <= 0x10ffff ? String.fromCodePoint(g) : '\ufffd';
}

// ─── The root ────────────────────────────────────────────────────────────────────────────────────

/** The surface that owns storage. */
class RootSurfaceImpl extends SurfaceImpl implements RootSurface {
  get storage(): SurfaceStorage {
    return stateOf(this).core.storage;
  }

  resize(size: Size): void {
    const v = stateOf(this);
    const st = v.core.storage;
    const w = clampSize(size.width);
    const h = clampSize(size.height);
    st.cells = new Uint32Array(w * h * CELL_WORDS);
    blankCells(st.cells);
    st.width = w;
    st.height = h;
    st.generation++;
    st.damage.resize(w, h);
    v.x1 = w;
    v.y1 = h;
    v.width = w;
    v.height = h;
    v.gen = st.generation;
  }

  setCaps(caps: SurfaceCaps): void {
    const core = stateOf(this).core;
    core.caps = normalizeCaps(caps);
    core.pixelMode = clampPixelMode(core.requestedMode, core.caps.pixelModes);
  }

  setPixelMode(mode: PixelMode): void {
    const core = stateOf(this).core;
    core.requestedMode = mode;
    core.pixelMode = clampPixelMode(mode, core.caps.pixelModes);
  }
}

function clampSize(n: number): number {
  return Math.min(MAX_SURFACE_SIZE, Math.max(0, toInt(n)));
}

function normalizeCaps(caps: SurfaceCaps): SurfaceCaps {
  const tier = Math.min(3, Math.max(0, Math.floor(caps.glyphTier))) as SurfaceCaps['glyphTier'];
  return Object.freeze({
    glyphTier: Number.isFinite(tier) ? tier : 0,
    pixelModes: normalizePixelModes(caps.pixelModes),
    colorDepth: caps.colorDepth,
    ...(caps.cellPx === undefined ? {} : { cellPx: Object.freeze({ width: caps.cellPx.width, height: caps.cellPx.height }) }),
  });
}

/**
 * Creates a root surface: every cell a default-coloured space, damage full. Offscreen surfaces
 * that will be composited into another (`copyFrom`) should pass that root's `graphemes` and
 * `links` so cells copy without re-interning.
 */
export function createSurface(options: SurfaceOptions): RootSurface {
  const w = clampSize(options.size.width);
  const h = clampSize(options.size.height);
  const cells = new Uint32Array(w * h * CELL_WORDS);
  blankCells(cells);
  const storage: MutableStorage = {
    width: w,
    height: h,
    cells,
    graphemes: options.graphemes ?? createGraphemePool(),
    links: options.links ?? createLinkTable(),
    damage: createDamageTracker(w, h),
    generation: 1,
  };
  const caps = normalizeCaps(options.caps);
  const core: SurfaceCore = {
    storage,
    caps,
    pixelMode: clampPixelMode(undefined, caps.pixelModes),
    requestedMode: undefined,
    measure: options.measure,
    cpWidth: codePointWidthOf(options.measure),
    scratch: new Uint32Array(0),
    scratchPixels: new Uint32Array(0),
    paint: createPaintStyle(),
  };
  return new RootSurfaceImpl({ core, ox: 0, oy: 0, x0: 0, y0: 0, x1: w, y1: h, width: w, height: h, gen: storage.generation });
}
