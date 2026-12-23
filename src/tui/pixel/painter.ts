/**
 * PixelPainter: a small picture canvas over a rect of cells, two square-ish pixels per cell (`▀`).
 *
 * It starts from what the surface already shows (`load`), so a scene draws over the panel under it
 * and transparency is real: a pixel nobody touched keeps the cell it came from, text included
 * (`flush` writes only the cells whose pixels changed). Colours are packed engine colours; blending
 * works on RGB ones and otherwise picks the nearer of the two, so a terminal-default background never
 * turns into a wrong colour.
 */

import { CELL_WORDS, CellWord, ColorKind, TRANSPARENT, colorKind, encodeHalfCell, halfBottom, halfTop, type Color, type Surface, type SurfaceStorage } from '../../engine/contracts/index.js';

const RGB_TAG = (ColorKind.Rgb << 24) >>> 0;

/** `a` pulled towards `b` by `t` (0..1). Fast path of `mix` for two RGB colours. */
export function blend(a: Color, b: Color, t: number): Color {
  if (t <= 0 || b === TRANSPARENT) return a;
  if (t >= 1 || a === TRANSPARENT) return b;
  if (colorKind(a) !== ColorKind.Rgb || colorKind(b) !== ColorKind.Rgb) return t < 0.5 ? a : b;
  const k = Math.round(t * 256);
  const ar = (a >>> 16) & 0xff;
  const ag = (a >>> 8) & 0xff;
  const ab = a & 0xff;
  const r = ar + ((((b >>> 16) & 0xff) - ar) * k >> 8);
  const g = ag + ((((b >>> 8) & 0xff) - ag) * k >> 8);
  const bl = ab + (((b & 0xff) - ab) * k >> 8);
  return (RGB_TAG | (r << 16) | (g << 8) | bl) >>> 0;
}

/** A half-open cell rect. */
export interface CellEdges {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** The root storage of a surface, when it is one. */
function storageOf(target: Surface): SurfaceStorage | undefined {
  const s = (target as { readonly storage?: SurfaceStorage }).storage;
  return s !== undefined && s.cells instanceof Uint32Array ? s : undefined;
}

/** A pixel canvas. Coordinates are pixels: `width` = columns, `height` = 2 × rows. */
export class PixelPainter {
  width = 0;
  height = 0;
  #data = new Uint32Array(0);
  #orig = new Uint32Array(0);

  /** Sizes the canvas to `cols × rows` cells and reads what `target` shows at (`x`, `y`). */
  load(target: Surface, x: number, y: number, cols: number, rows: number): void {
    this.width = Math.max(0, cols);
    this.height = Math.max(0, rows) * 2;
    const n = this.width * this.height;
    if (this.#data.length < n) {
      this.#data = new Uint32Array(n);
      this.#orig = new Uint32Array(n);
    }
    this.#data.fill(TRANSPARENT, 0, n);
    const st = storageOf(target);
    if (st !== undefined) {
      for (let r = 0; r < rows; r++) {
        const ry = y + r;
        if (ry < 0 || ry >= st.height) continue;
        for (let c = 0; c < cols; c++) {
          const rx = x + c;
          if (rx < 0 || rx >= st.width) continue;
          const off = (ry * st.width + rx) * CELL_WORDS;
          const glyph = st.cells[off + CellWord.Glyph]!;
          const fg = st.cells[off + CellWord.Fg]!;
          const bg = st.cells[off + CellWord.Bg]!;
          this.#data[2 * r * this.width + c] = halfTop(glyph, fg, bg);
          this.#data[(2 * r + 1) * this.width + c] = halfBottom(glyph, fg, bg);
        }
      }
    } else {
      // A view keeps its storage to itself: read it pixel by pixel.
      for (let py = 0; py < this.height; py++) for (let c = 0; c < cols; c++) this.#data[py * this.width + c] = target.pixelAt(x + c, 2 * y + py);
    }
    this.#orig.set(this.#data.subarray(0, n));
  }

  /** Writes the changed cells back, clipped to `clip` (cells of `target`). */
  flush(target: Surface, x: number, y: number, clip: CellEdges): void {
    const st = storageOf(target);
    if (st === undefined) {
      this.#flushView(target, x, y, clip);
      return;
    }
    const x0 = Math.max(0, clip.x0, x);
    const y0 = Math.max(0, clip.y0, y);
    const x1 = Math.min(st.width, clip.x1, x + this.width);
    const y1 = Math.min(st.height, clip.y1, y + this.height / 2);
    if (x1 <= x0 || y1 <= y0) return;
    const w = this.width;
    for (let ry = y0; ry < y1; ry++) {
      const row = (ry - y) * 2 * w - x;
      for (let rx = x0; rx < x1; rx++) {
        const a = row + rx;
        const b = a + w;
        const top = this.#data[a]!;
        const bottom = this.#data[b]!;
        if (top === this.#orig[a] && bottom === this.#orig[b]) continue;
        const off = (ry * st.width + rx) * CELL_WORDS;
        encodeHalfCell(st.cells, off, top === TRANSPARENT ? 0 : top, bottom === TRANSPARENT ? 0 : bottom);
      }
    }
    st.damage.mark(x0, y0, x1 - x0, y1 - y0);
  }

  #flushView(target: Surface, x: number, y: number, clip: CellEdges): void {
    const w = this.width;
    for (let ry = Math.max(0, clip.y0, y); ry < Math.min(target.height, clip.y1, y + this.height / 2); ry++) {
      for (let rx = Math.max(0, clip.x0, x); rx < Math.min(target.width, clip.x1, x + w); rx++) {
        const a = (ry - y) * 2 * w + rx - x;
        if (this.#data[a] === this.#orig[a] && this.#data[a + w] === this.#orig[a + w]) continue;
        target.plot(rx, 2 * ry, this.#data[a]!);
        target.plot(rx, 2 * ry + 1, this.#data[a + w]!);
      }
    }
  }

  get(x: number, y: number): Color {
    return x < 0 || y < 0 || x >= this.width || y >= this.height ? TRANSPARENT : this.#data[y * this.width + x]!;
  }

  /** One pixel; `a` (0..1) blends it over what is there. */
  set(x: number, y: number, c: Color, a = 1): void {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.width || y >= this.height || c === TRANSPARENT || a <= 0) return;
    const i = y * this.width + x;
    this.#data[i] = a >= 1 ? c : blend(this.#data[i]!, c, a);
  }

  rect(x: number, y: number, w: number, h: number, c: Color, a = 1): void {
    if (c === TRANSPARENT || a <= 0) return;
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    for (let py = y0; py < y1; py++) {
      const row = py * this.width;
      if (a >= 1) {
        if (x1 > x0) this.#data.fill(c, row + x0, row + x1);
      } else for (let px = x0; px < x1; px++) this.#data[row + px] = blend(this.#data[row + px]!, c, a);
    }
  }

  fill(c: Color, a = 1): void {
    this.rect(0, 0, this.width, this.height, c, a);
  }

  /** A horizontal run. */
  hline(x: number, y: number, w: number, c: Color, a = 1): void {
    this.rect(x, y, w, 1, c, a);
  }

  /** A vertical run. */
  vline(x: number, y: number, h: number, c: Color, a = 1): void {
    this.rect(x, y, 1, h, c, a);
  }

  /** A filled rect with its corners cut by `r` pixels (stepped, so it reads as round). */
  roundRect(x: number, y: number, w: number, h: number, r: number, c: Color, a = 1): void {
    x = Math.round(x);
    y = Math.round(y);
    w = Math.round(w);
    h = Math.round(h);
    const k = Math.max(0, Math.min(r, w >> 1, h >> 1));
    for (let row = 0; row < h; row++) {
      const edge = Math.min(row, h - 1 - row);
      const cut = edge >= k ? 0 : Math.round(k - Math.sqrt(Math.max(0, k * k - (k - edge - 0.5) * (k - edge - 0.5))));
      this.hline(x + cut, y + row, w - 2 * cut, c, a);
    }
  }

  /** A filled ellipse around (`cx`, `cy`). */
  ellipse(cx: number, cy: number, rx: number, ry: number, c: Color, a = 1): void {
    if (rx <= 0 || ry <= 0) return;
    for (let y = Math.ceil(cy - ry); y <= cy + ry; y++) {
      // Half a pixel wider than the radii, so a circle has flat sides instead of one-pixel nubs.
      const k = 1 - ((y - cy) / (ry + 0.4)) ** 2;
      if (k < 0) continue;
      const half = (rx + 0.4) * Math.sqrt(k);
      const x0 = Math.ceil(cx - half);
      const x1 = Math.floor(cx + half);
      if (x1 >= x0) this.hline(x0, y, x1 - x0 + 1, c, a);
    }
  }

  disc(cx: number, cy: number, r: number, c: Color, a = 1): void {
    this.ellipse(cx, cy, r, r, c, a);
  }

  /** The outline of an ellipse (a ripple). */
  ring(cx: number, cy: number, rx: number, ry: number, c: Color, a = 1): void {
    if (rx <= 0 || ry <= 0) return;
    const steps = Math.max(8, Math.ceil(2 * Math.PI * Math.max(rx, ry)));
    let lx = Number.NaN;
    let ly = Number.NaN;
    for (let i = 0; i < steps; i++) {
      const t = (i / steps) * 2 * Math.PI;
      const x = Math.round(cx + rx * Math.cos(t));
      const y = Math.round(cy + ry * Math.sin(t));
      if (x === lx && y === ly) continue;
      this.set(x, y, c, a);
      lx = x;
      ly = y;
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, c: Color, a = 1): void {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let i = 0; i <= steps; i++) this.set(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, c, a);
  }

  /** A filled triangle or convex polygon (scanline). */
  poly(points: readonly (readonly [number, number])[], c: Color, a = 1): void {
    if (points.length < 3) return;
    let top = Number.POSITIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    for (const [, y] of points) {
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    for (let y = Math.max(0, Math.ceil(top)); y <= Math.min(this.height - 1, Math.floor(bottom)); y++) {
      let l = Number.POSITIVE_INFINITY;
      let r = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i]!;
        const [bx, by] = points[(i + 1) % points.length]!;
        if (ay === by ? ay !== y : (y < Math.min(ay, by) || y > Math.max(ay, by))) continue;
        const px = ay === by ? ax : ax + ((y - ay) * (bx - ax)) / (by - ay);
        l = Math.min(l, px, ay === by ? bx : px);
        r = Math.max(r, px, ay === by ? bx : px);
      }
      if (r >= l) this.hline(Math.round(l), y, Math.round(r) - Math.round(l) + 1, c, a);
    }
  }

  /** Vertical gradient through `stops`, in flat bands of `band` pixels (bands diff cheaply and look drawn). */
  gradient(x: number, y: number, w: number, h: number, stops: readonly Color[], band = 2, mix = true): void {
    if (stops.length === 0 || h <= 0) return;
    for (let row = 0; row < h; row += band) {
      const at = h <= band ? 0 : (row / Math.max(1, h - band)) * (stops.length - 1);
      const t = mix ? at : Math.round(at);
      const i = Math.min(stops.length - 1, Math.floor(t));
      this.rect(x, y + row, w, Math.min(band, h - row), blend(stops[i]!, stops[Math.min(stops.length - 1, i + 1)]!, t - i));
    }
  }

  /** Pulls everything drawn so far towards `c` (depth haze, a dimmed neighbour). */
  tint(x: number, y: number, w: number, h: number, c: Color, a: number): void {
    this.rect(x, y, w, h, c, a);
  }
}
