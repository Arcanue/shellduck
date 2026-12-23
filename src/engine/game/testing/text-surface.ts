/**
 * A small, slow, readable Surface for the game host's tests: the real typed-array surface lives in
 * `render/` and is built in parallel, so the host is tested against this stand-in that follows the
 * same contract rules (clipping, view origins, paint rules, wide-glyph repair, stale views after a
 * resize). Not for production: no damage tracking, no grapheme pool, approximate widths.
 */

import type { BlitOptions, BoxOptions, CellSnapshot, Color, Glyph, GlyphMeasure, GlyphTier, PixelBuffer, PixelMode, Point, Rect, Style, Surface, SurfaceCaps } from '../../contracts/index.js';
import { BORDERS, DEFAULT_COLOR, TRANSPARENT, borderFor, rect, rectIntersect } from '../../contracts/index.js';

const SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Approximate East Asian Wide and emoji ranges; enough for tests. */
function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** A GlyphMeasure good enough for ASCII, box drawing, CJK and common emoji. */
export const testMeasure: GlyphMeasure = {
  graphemeWidth(g) {
    const cp = g.codePointAt(0);
    if (cp === undefined || /^\p{Cc}/u.test(g) || /^\p{M}+$/u.test(g) || cp === 0x200d) return 0;
    return isWide(cp) ? 2 : 1;
  },
  *graphemes(text) {
    for (const s of SEGMENTER.segment(text)) yield s.segment;
  },
  width(text) {
    let w = 0;
    for (const s of SEGMENTER.segment(text.replace(/\t/g, ' '))) w += this.graphemeWidth(s.segment);
    return w;
  },
};

interface Grid {
  width: number;
  height: number;
  generation: number;
  writes: number;
  glyph: string[];
  width2: Uint8Array;
  fg: Uint32Array;
  bg: Uint32Array;
  ul: Uint32Array;
  attrs: Uint32Array;
  link: Uint32Array;
}

function allocate(grid: Grid, width: number, height: number): void {
  const n = Math.max(0, width) * Math.max(0, height);
  grid.width = width;
  grid.height = height;
  grid.glyph = new Array<string>(n).fill(' ');
  grid.width2 = new Uint8Array(n).fill(1);
  grid.fg = new Uint32Array(n);
  grid.bg = new Uint32Array(n);
  grid.ul = new Uint32Array(n);
  grid.attrs = new Uint32Array(n);
  grid.link = new Uint32Array(n);
}

/** The root of a test surface. */
export interface TextSurface extends Surface {
  /** Reallocates (contents cleared); views made before go stale and ignore every call. */
  resize(width: number, height: number): void;
  readonly generation: number;
  /** Count of cell writes so far, to assert that something (or nothing) was drawn. */
  readonly writes: number;
}

/** Options for `createTextSurface`. */
export interface TextSurfaceOptions {
  readonly glyphTier?: GlyphTier;
  readonly pixelModes?: readonly PixelMode[];
}

/** A root test surface of `width × height` cells. */
export function createTextSurface(width: number, height: number, options: TextSurfaceOptions = {}): TextSurface {
  const grid = { generation: 0, writes: 0 } as Grid;
  allocate(grid, width, height);
  const caps: SurfaceCaps = { glyphTier: options.glyphTier ?? 1, pixelModes: options.pixelModes ?? ['cell', 'half'], colorDepth: 'truecolor' };
  const root = new View(grid, caps, 0, 0, width, height, 0, true);
  return Object.assign(root, {
    resize(w: number, h: number) {
      grid.generation++;
      allocate(grid, w, h);
      root.w = w;
      root.h = h;
      root.gen = grid.generation;
    },
    get generation() {
      return grid.generation;
    },
    get writes() {
      return grid.writes;
    },
  }) as unknown as TextSurface;
}

class View implements Surface {
  readonly measure = testMeasure;
  readonly pixelMode: PixelMode = 'half';

  private readonly grid: Grid;
  readonly caps: SurfaceCaps;
  /** Root coordinates of this view's (0, 0). */
  private readonly ox: number;
  private readonly oy: number;
  w: number;
  h: number;
  /** Root generation this view was made in. */
  gen: number;
  private readonly isRoot: boolean;

  constructor(grid: Grid, caps: SurfaceCaps, ox: number, oy: number, w: number, h: number, gen: number, isRoot: boolean) {
    this.grid = grid;
    this.caps = caps;
    this.ox = ox;
    this.oy = oy;
    this.w = w;
    this.h = h;
    this.gen = gen;
    this.isRoot = isRoot;
  }

  get width(): number {
    return this.live() ? this.w : 0;
  }
  get height(): number {
    return this.live() ? this.h : 0;
  }
  get origin(): Point {
    return { x: this.ox, y: this.oy };
  }

  private live(): boolean {
    return this.isRoot || this.gen === this.grid.generation;
  }

  private index(x: number, y: number): number {
    return (this.oy + y) * this.grid.width + this.ox + x;
  }

  private inside(x: number, y: number): boolean {
    return this.live() && x >= 0 && y >= 0 && x < this.w && y < this.h;
  }

  /** Turns the other half of a wide glyph at root index `i` into a space (invariant 1). */
  private repair(i: number): void {
    const g = this.grid;
    if (g.width2[i] === 0 && i > 0) {
      g.glyph[i - 1] = ' ';
      g.width2[i - 1] = 1;
    } else if (g.width2[i] === 2 && i + 1 < g.glyph.length) {
      g.glyph[i + 1] = ' ';
      g.width2[i + 1] = 1;
    }
  }

  private paint(i: number, style: Style | undefined): void {
    const g = this.grid;
    if (style?.fg !== undefined) g.fg[i] = style.fg;
    if (style?.bg !== undefined) g.bg[i] = style.bg;
    g.attrs[i] = style?.attrs ?? 0;
    g.ul[i] = style?.underlineColor ?? DEFAULT_COLOR;
    g.link[i] = style?.link ?? 0;
  }

  private put(x: number, y: number, glyph: string, width: 1 | 2, style: Style | undefined): void {
    const i = this.index(x, y);
    this.repair(i);
    if (width === 2) this.repair(i + 1);
    this.grid.glyph[i] = glyph;
    this.grid.width2[i] = width;
    this.paint(i, style);
    if (width === 2) {
      this.grid.glyph[i + 1] = '';
      this.grid.width2[i + 1] = 0;
      this.paint(i + 1, style);
    }
    this.grid.writes++;
  }

  clear(style?: Style): void {
    if (!this.live()) return;
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const i = this.index(x, y);
        this.grid.fg[i] = DEFAULT_COLOR;
        this.grid.bg[i] = DEFAULT_COLOR;
        this.put(x, y, ' ', 1, style);
      }
    }
  }

  fill(r: Rect, style?: Style, glyph: Glyph = ' '): void {
    const g = typeof glyph === 'number' ? String.fromCodePoint(glyph) : glyph;
    const c = rectIntersect(r, rect(0, 0, this.w, this.h));
    for (let y = c.y; y < c.y + c.height; y++) for (let x = c.x; x < c.x + c.width; x++) this.set(x, y, g, style);
  }

  set(x: number, y: number, glyph: Glyph, style?: Style): number {
    const g = typeof glyph === 'number' ? String.fromCodePoint(glyph) : glyph;
    const w = this.measure.graphemeWidth(g);
    if (w === 0 && !/^\p{Cc}/u.test(g)) return 0;
    if (!this.inside(x, y)) return 0;
    if (w === 0) {
      this.put(x, y, ' ', 1, style);
      return 1;
    }
    if (w === 2 && x + 1 >= this.w) {
      this.put(x, y, ' ', 1, style);
      return 1;
    }
    this.put(x, y, g, w, style);
    return w;
  }

  text(x: number, y: number, str: string, style?: Style, maxWidth?: number): number {
    const limit = maxWidth === undefined ? this.w : Math.min(this.w, x + Math.max(0, maxWidth));
    let col = x;
    for (const raw of this.measure.graphemes(str.replace(/\t/g, ' '))) {
      if (/^[\p{Cc}]/u.test(raw)) continue;
      const w = this.measure.graphemeWidth(raw);
      if (w === 0) continue;
      if (col >= limit) break;
      if (col + w > limit) {
        if (col >= 0 && this.inside(col, y)) this.put(col, y, ' ', 1, style);
        col += 1;
        break;
      }
      if (col < 0) {
        if (col + w > 0 && this.inside(0, y)) this.put(0, y, ' ', 1, style);
      } else if (this.inside(col, y)) {
        this.put(col, y, raw, w as 1 | 2, style);
      }
      col += w;
    }
    return col - x;
  }

  box(r: Rect, options: BoxOptions = {}): void {
    if (r.width < 2 || r.height < 2) return;
    const chars = typeof options.border === 'object' ? options.border : borderFor(options.border ?? 'rounded', this.caps.glyphTier);
    if (options.fill !== undefined) this.fill(rect(r.x + 1, r.y + 1, r.width - 2, r.height - 2), options.fill);
    const s = options.style;
    const x1 = r.x + r.width - 1;
    const y1 = r.y + r.height - 1;
    for (let x = r.x + 1; x < x1; x++) {
      this.set(x, r.y, chars.top, s);
      this.set(x, y1, chars.bottom, s);
    }
    for (let y = r.y + 1; y < y1; y++) {
      this.set(r.x, y, chars.left, s);
      this.set(x1, y, chars.right, s);
    }
    this.set(r.x, r.y, chars.topLeft, s);
    this.set(x1, r.y, chars.topRight, s);
    this.set(r.x, y1, chars.bottomLeft, s);
    this.set(x1, y1, chars.bottomRight, s);
    if (options.title !== undefined && r.width > 4) {
      const title = ` ${options.title} `;
      const room = r.width - 4;
      const tw = Math.min(this.measure.width(title), room);
      const align = options.titleAlign ?? 'left';
      const tx = align === 'left' ? r.x + 2 : align === 'right' ? x1 - 1 - tw : r.x + Math.floor((r.width - tw) / 2);
      this.text(tx, r.y, title, options.titleStyle ?? s, room);
    }
  }

  view(r: Rect): Surface {
    const c = rectIntersect(r, rect(0, 0, this.width, this.height));
    return new View(this.grid, this.caps, this.ox + c.x, this.oy + c.y, c.width, c.height, this.isRoot ? this.grid.generation : this.gen, false);
  }

  restyle(r: Rect, style: Style): void {
    const c = rectIntersect(r, rect(0, 0, this.width, this.height));
    const g = this.grid;
    for (let y = c.y; y < c.y + c.height; y++) {
      for (let x = c.x; x < c.x + c.width; x++) {
        const i = this.index(x, y);
        if (style.fg !== undefined) g.fg[i] = style.fg;
        if (style.bg !== undefined) g.bg[i] = style.bg;
        if (style.attrs !== undefined) g.attrs[i] = style.attrs;
        if (style.underlineColor !== undefined) g.ul[i] = style.underlineColor;
        if (style.link !== undefined) g.link[i] = style.link;
      }
    }
  }

  recolor(r: Rect, map: (color: Color) => Color): void {
    const c = rectIntersect(r, rect(0, 0, this.width, this.height));
    const g = this.grid;
    const mapped = (color: Color): Color => {
      const out = map(color);
      return out === TRANSPARENT ? color : out;
    };
    for (let y = c.y; y < c.y + c.height; y++) {
      for (let x = c.x; x < c.x + c.width; x++) {
        const i = this.index(x, y);
        g.fg[i] = mapped(g.fg[i]!);
        g.bg[i] = mapped(g.bg[i]!);
        if (g.ul[i] !== DEFAULT_COLOR) g.ul[i] = mapped(g.ul[i]!);
      }
    }
  }

  copyFrom(source: Surface, x: number, y: number, sourceRect?: Rect): void {
    const src = sourceRect ?? rect(0, 0, source.width, source.height);
    const cells: (CellSnapshot | undefined)[][] = [];
    for (let sy = 0; sy < src.height; sy++) {
      const row: (CellSnapshot | undefined)[] = [];
      for (let sx = 0; sx < src.width; sx++) row.push(source.cellAt(src.x + sx, src.y + sy));
      cells.push(row);
    }
    cells.forEach((row, dy) =>
      row.forEach((cell, dx) => {
        if (cell === undefined || cell.width === 0) return;
        this.set(x + dx, y + dy, cell.glyph, { fg: cell.fg, bg: cell.bg, attrs: cell.attrs, underlineColor: cell.underlineColor, link: cell.link });
      }),
    );
  }

  plot(px: number, py: number, color: Color): void {
    if (color === TRANSPARENT) return;
    const x = Math.floor(px);
    const cy = Math.floor(py / 2);
    if (!this.inside(x, cy)) return;
    const i = this.index(x, cy);
    const g = this.grid;
    const currentTop = g.glyph[i] === '▀' ? g.fg[i]! : g.bg[i]!;
    const currentBottom = g.bg[i]!;
    const t = py % 2 === 0 ? color : currentTop;
    const b = py % 2 === 0 ? currentBottom : color;
    if (t === b) this.put(x, cy, ' ', 1, { fg: DEFAULT_COLOR, bg: t });
    else this.put(x, cy, '▀', 1, { fg: t, bg: b });
  }

  pixelAt(px: number, py: number): Color {
    const x = Math.floor(px);
    const cy = Math.floor(py / 2);
    if (!this.inside(x, cy)) return DEFAULT_COLOR;
    const i = this.index(x, cy);
    const g = this.grid;
    if (g.glyph[i] === '▀') return py % 2 === 0 ? g.fg[i]! : g.bg[i]!;
    return g.bg[i]!;
  }

  fillPixels(pixels: Rect, color: Color): void {
    for (let y = pixels.y; y < pixels.y + pixels.height; y++) for (let x = pixels.x; x < pixels.x + pixels.width; x++) this.plot(x, y, color);
  }

  blit(src: PixelBuffer, dx: number, dy: number, options?: BlitOptions): void {
    const s = options?.source ?? rect(0, 0, src.width, src.height);
    for (let y = 0; y < s.height; y++) {
      for (let x = 0; x < s.width; x++) {
        const c = src.data[(s.y + y) * src.stride + s.x + x]!;
        if (c === TRANSPARENT && options?.transparent !== false) continue;
        this.plot(dx + x, dy + y, c);
      }
    }
  }

  cellAt(x: number, y: number): CellSnapshot | undefined {
    if (!this.inside(x, y)) return undefined;
    const i = this.index(x, y);
    const g = this.grid;
    return { glyph: g.glyph[i]!, width: g.width2[i] as 0 | 1 | 2, fg: g.fg[i]!, bg: g.bg[i]!, underlineColor: g.ul[i]!, attrs: g.attrs[i]!, link: g.link[i]! };
  }

  rowText(y: number): string {
    if (!this.inside(0, y)) return '';
    let out = '';
    for (let x = 0; x < this.w; x++) {
      const i = this.index(x, y);
      if (this.grid.width2[i] !== 0) out += this.grid.glyph[i];
    }
    return out;
  }

  toText(): string {
    const rows: string[] = [];
    for (let y = 0; y < this.height; y++) rows.push(this.rowText(y));
    return rows.join('\n');
  }

  markDirty(): void {}
}

/** Every border character set, re-exported so tests can assert on box corners. */
export const TEST_BORDERS = BORDERS;
