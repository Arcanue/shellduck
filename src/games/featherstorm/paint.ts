/**
 * A tiny painter in colour ids: Featherstorm's sprites and blasters are drawn with it once, at load
 * or at the size of a view, and then only copied. Coordinates are pixels, fractions allowed; a pixel
 * belongs to a shape when its middle does.
 */

import { NONE, colorId } from './palette.js';

export interface Frame {
  readonly w: number;
  readonly h: number;
  /** Colour ids, row-major; NONE where nothing is drawn. */
  readonly px: Uint8Array;
}

export class IdPix {
  readonly w: number;
  readonly h: number;
  readonly px: Uint8Array;

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.px = new Uint8Array(w * h).fill(NONE);
  }

  set(x: number, y: number, color: string): void {
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px >= 0 && py >= 0 && px < this.w && py < this.h) this.px[py * this.w + px] = colorId(color);
  }

  private each(x0: number, y0: number, x1: number, y1: number, color: string, inside: (x: number, y: number) => boolean): void {
    const id = colorId(color);
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.h, Math.ceil(y1)); y++) {
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.w, Math.ceil(x1)); x++) if (inside(x + 0.5, y + 0.5)) this.px[y * this.w + x] = id;
    }
  }

  /** Takes a rectangle of pixels out again. */
  clear(x: number, y: number, w: number, h: number): void {
    for (let py = y; py < Math.min(this.h, y + h); py++) this.px.fill(NONE, py * this.w + x, py * this.w + Math.min(this.w, x + w));
  }

  rect(x: number, y: number, w: number, h: number, color: string): void {
    this.each(x, y, x + w, y + h, color, (px, py) => px >= x && px < x + w && py >= y && py < y + h);
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, color: string): void {
    this.each(cx - rx, cy - ry, cx + rx, cy + ry, color, (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1);
  }

  /** A filled shape through `points` (x, y pairs), by the even-odd rule. */
  poly(points: readonly number[], color: string): void {
    const xs = points.filter((_, i) => i % 2 === 0);
    const ys = points.filter((_, i) => i % 2 === 1);
    this.each(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), color, (x, y) => {
      let odd = false;
      for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
        if (ys[i]! > y !== ys[j]! > y && x < ((xs[j]! - xs[i]!) * (y - ys[i]!)) / (ys[j]! - ys[i]!) + xs[i]!) odd = !odd;
      }
      return odd;
    });
  }

  /** A straight stroke `width` wide. */
  line(x0: number, y0: number, x1: number, y1: number, width: number, color: string): void {
    const r = width / 2;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy || 1;
    this.each(Math.min(x0, x1) - r, Math.min(y0, y1) - r, Math.max(x0, x1) + r, Math.max(y0, y1) + r, color, (x, y) => {
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len2));
      return (x - x0 - t * dx) ** 2 + (y - y0 - t * dy) ** 2 <= r * r;
    });
  }

  /** Puts a dark line around everything drawn, where there is room for it. */
  outline(color = 'outline'): void {
    const id = colorId(color);
    const { w, h, px } = this;
    const was = px.slice();
    const full = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h && was[y * w + x] !== NONE;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!full(x, y) && (full(x - 1, y) || full(x + 1, y) || full(x, y - 1) || full(x, y + 1))) px[y * w + x] = id;
  }
}
