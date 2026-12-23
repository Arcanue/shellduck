/**
 * A small pixel canvas for the renderer: colours in a flat array, a few shapes, and a 3 × 5 pixel
 * font for the big words. Looks only: nothing here is read by the simulation.
 */

import type { Color } from '../../engine/contracts/index.js';
import { TRANSPARENT, rgb } from '../../engine/contracts/index.js';

/** Pixels in rows, top first. `stride` equals `width` (the shape `Surface.blit` takes). */
export interface Canvas {
  readonly width: number;
  readonly height: number;
  readonly stride: number;
  readonly data: Uint32Array;
}

export function canvas(width: number, height: number, fill: Color = TRANSPARENT): Canvas {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  const data = new Uint32Array(w * h);
  data.fill(fill);
  return { width: w, height: h, stride: w, data };
}

/** Every pixel `k` (0..1) of the way to `hex` (0xRRGGBB). */
export function shade(c: Canvas, hex: number, k: number): void {
  const { data } = c;
  const [r, g, b] = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
  // Neighbours are mostly one colour, so the last answer is kept.
  let from = -1;
  let to = 0;
  for (let i = 0; i < data.length; i++) {
    const v = data[i]!;
    if (v !== from) {
      from = v;
      const [vr, vg, vb] = [(v >> 16) & 255, (v >> 8) & 255, v & 255];
      to = rgb(Math.round(vr + (r - vr) * k), Math.round(vg + (g - vg) * k), Math.round(vb + (b - vb) * k));
    }
    data[i] = to;
  }
}

export function fillRect(c: Canvas, x: number, y: number, w: number, h: number, color: Color): void {
  const x0 = Math.max(0, x | 0);
  const y0 = Math.max(0, y | 0);
  const x1 = Math.min(c.width, (x + w) | 0);
  const y1 = Math.min(c.height, (y + h) | 0);
  for (let yy = y0; yy < y1; yy++) c.data.fill(color, yy * c.width + x0, yy * c.width + Math.max(x0, x1));
}

export function dot(c: Canvas, x: number, y: number, color: Color): void {
  const xi = x | 0;
  const yi = y | 0;
  if (xi >= 0 && yi >= 0 && xi < c.width && yi < c.height) c.data[yi * c.width + xi] = color;
}

/** A filled ellipse around (cx, cy), measured at pixel centres. */
export function ellipse(c: Canvas, cx: number, cy: number, rx: number, ry: number, color: Color): void {
  if (rx <= 0 || ry <= 0) return;
  const y0 = Math.max(0, Math.floor(cy - ry));
  const y1 = Math.min(c.height - 1, Math.ceil(cy + ry));
  const x0 = Math.max(0, Math.floor(cx - rx));
  const x1 = Math.min(c.width - 1, Math.ceil(cx + rx));
  for (let y = y0; y <= y1; y++) {
    const dy = (y + 0.5 - cy) / ry;
    for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5 - cx) / rx;
      if (dx * dx + dy * dy <= 1) c.data[y * c.width + x] = color;
    }
  }
}

/** A line of round dots of radius `r` from (x0, y0) to (x1, y1). */
export function stroke(c: Canvas, x0: number, y0: number, x1: number, y1: number, r: number, color: Color): void {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    ellipse(c, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r, r, color);
  }
}

/** Copies `src` onto `dst` with its top-left at (dx, dy), skipping transparent pixels; `flip` mirrors it left to right. */
export function stamp(dst: Canvas, src: Canvas, dx: number, dy: number, flip = false): void {
  const x0 = dx | 0;
  const y0 = dy | 0;
  for (let y = 0; y < src.height; y++) {
    const ty = y0 + y;
    if (ty < 0 || ty >= dst.height) continue;
    const row = y * src.width;
    const out = ty * dst.width;
    for (let x = 0; x < src.width; x++) {
      const tx = x0 + x;
      if (tx < 0 || tx >= dst.width) continue;
      const color = src.data[row + (flip ? src.width - 1 - x : x)]!;
      if (color !== TRANSPARENT) dst.data[out + tx] = color;
    }
  }
}

/** The shape of `src` in one flat colour, placed like `stamp`. */
export function stampFlat(dst: Canvas, src: Canvas, dx: number, dy: number, flip: boolean, color: Color): void {
  for (let y = 0; y < src.height; y++) {
    const ty = (dy | 0) + y;
    if (ty < 0 || ty >= dst.height) continue;
    for (let x = 0; x < src.width; x++) {
      const tx = (dx | 0) + x;
      if (tx < 0 || tx >= dst.width) continue;
      if (src.data[y * src.width + (flip ? src.width - 1 - x : x)] !== TRANSPARENT) dst.data[ty * dst.width + tx] = color;
    }
  }
}

/** 3 × 5 glyphs, five rows of three bits each, top row first. */
const FONT: Readonly<Record<string, number>> = Object.freeze({
  A: 0b010101111101101,
  B: 0b110101110101110,
  C: 0b011100100100011,
  D: 0b110101101101110,
  E: 0b111100110100111,
  F: 0b111100110100100,
  G: 0b011100101101011,
  H: 0b101101111101101,
  I: 0b111010010010111,
  J: 0b001001001101010,
  K: 0b101101110101101,
  L: 0b100100100100111,
  M: 0b101111111101101,
  N: 0b110101101101101,
  O: 0b010101101101010,
  P: 0b110101110100100,
  Q: 0b010101101111011,
  R: 0b110101110101101,
  S: 0b011100010001110,
  T: 0b111010010010010,
  U: 0b101101101101111,
  V: 0b101101101101010,
  W: 0b101101111111101,
  X: 0b101101010101101,
  Y: 0b101101010010010,
  Z: 0b111001010100111,
  '0': 0b111101101101111,
  '1': 0b010110010010111,
  '2': 0b110001010100111,
  '3': 0b110001010001110,
  '4': 0b101101111001001,
  '5': 0b111100110001110,
  '6': 0b011100110101010,
  '7': 0b111001010010010,
  '8': 0b010101010101010,
  '9': 0b010101011001110,
  '!': 0b010010010000010,
  '.': 0b000000000000010,
  '-': 0b000000111000000,
  '?': 0b110001010000010,
});

/** Pixels a word takes at `scale`: glyphs are 3 wide with a gap of 1 (a space is 2 wide). */
export function wordWidth(text: string, scale: number): number {
  let w = 0;
  for (const ch of text) w += (ch === ' ' ? 2 : 3) * scale + scale;
  return Math.max(0, w - scale);
}

/** Draws a word in the pixel font with its top-left at (x, y). Unknown characters are skipped. */
export function word(c: Canvas, text: string, x: number, y: number, scale: number, color: Color): void {
  let at = x;
  for (const ch of text.toUpperCase()) {
    if (ch === ' ') {
      at += 3 * scale;
      continue;
    }
    const bits = FONT[ch];
    if (bits !== undefined) {
      for (let row = 0; row < 5; row++) {
        for (let col = 0; col < 3; col++) {
          if ((bits >> (14 - row * 3 - col)) & 1) fillRect(c, at + col * scale, y + row * scale, scale, scale, color);
        }
      }
    }
    at += 4 * scale;
  }
}

/** A word with a one-pixel shadow down and right, centred on `cx`. */
export function banner(c: Canvas, text: string, cx: number, y: number, scale: number, color: Color, shadow: Color): void {
  const x = Math.round(cx - wordWidth(text, scale) / 2);
  word(c, text, x + 1, y + 1, scale, shadow);
  word(c, text, x, y, scale, color);
}
