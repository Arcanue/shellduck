/**
 * Block fonts for Cloud Hopper's headlines and score, drawn either as pixels into the framebuffer
 * (title, score digits, callouts) or as half-block text cells (panel numbers, card titles).
 *
 * The glyph tables are the legacy `src/ui/BlockFont.tsx` ones, copied rather than imported: that
 * file also holds an Ink component, so importing it would pull Ink into an engine game (games may
 * import only contracts, util and their own files; docs/architecture/engine.md §2).
 */

import * as fbModule from './surface-render-fb.js';
import type { FrameBuffer } from './surface-render-fb.js';

// Copied once: vitest turns every read of an imported binding into a getter call, which matters in
// per-pixel loops (render/surface.ts explains). Bundled builds are unaffected.
const { M_PIP, blendPx, mix, setPx } = fbModule;

/** 5-row font for headlines. Every row of one glyph has the same width. */
const BIG: Readonly<Record<string, readonly string[]>> = {
  A: [' ██ ', '█  █', '████', '█  █', '█  █'],
  B: ['███ ', '█  █', '███ ', '█  █', '███ '],
  C: [' ███', '█   ', '█   ', '█   ', ' ███'],
  D: ['███ ', '█  █', '█  █', '█  █', '███ '],
  E: ['████', '█   ', '███ ', '█   ', '████'],
  F: ['████', '█   ', '███ ', '█   ', '█   '],
  G: [' ███', '█   ', '█ ██', '█  █', ' ███'],
  H: ['█  █', '█  █', '████', '█  █', '█  █'],
  I: ['███', ' █ ', ' █ ', ' █ ', '███'],
  J: ['  ██', '   █', '   █', '█  █', ' ██ '],
  K: ['█  █', '█ █ ', '██  ', '█ █ ', '█  █'],
  L: ['█   ', '█   ', '█   ', '█   ', '████'],
  M: ['█   █', '██ ██', '█ █ █', '█   █', '█   █'],
  N: ['█   █', '██  █', '█ █ █', '█  ██', '█   █'],
  O: [' ██ ', '█  █', '█  █', '█  █', ' ██ '],
  P: ['███ ', '█  █', '███ ', '█   ', '█   '],
  Q: [' ██ ', '█  █', '█  █', '█ ██', ' ███'],
  R: ['███ ', '█  █', '███ ', '█ █ ', '█  █'],
  S: [' ███', '█   ', ' ██ ', '   █', '███ '],
  T: ['███', ' █ ', ' █ ', ' █ ', ' █ '],
  U: ['█  █', '█  █', '█  █', '█  █', ' ██ '],
  V: ['█   █', '█   █', '█   █', ' █ █ ', '  █  '],
  W: ['█   █', '█   █', '█ █ █', '██ ██', '█   █'],
  X: ['█   █', ' █ █ ', '  █  ', ' █ █ ', '█   █'],
  Y: ['█ █', '█ █', ' █ ', ' █ ', ' █ '],
  Z: ['████', '   █', ' ██ ', '█   ', '████'],
  '0': [' ██ ', '█  █', '█  █', '█  █', ' ██ '],
  '1': [' █ ', '██ ', ' █ ', ' █ ', '███'],
  '2': ['███ ', '   █', ' ██ ', '█   ', '████'],
  '3': ['███ ', '   █', ' ██ ', '   █', '███ '],
  '4': ['█  █', '█  █', '████', '   █', '   █'],
  '5': ['████', '█   ', '███ ', '   █', '███ '],
  '6': [' ██ ', '█   ', '███ ', '█  █', ' ██ '],
  '7': ['████', '   █', '  █ ', ' █  ', ' █  '],
  '8': [' ██ ', '█  █', ' ██ ', '█  █', ' ██ '],
  '9': [' ██ ', '█  █', ' ███', '   █', ' ██ '],
  '!': ['█', '█', '█', ' ', '█'],
  '?': ['███ ', '   █', ' ██ ', '    ', ' █  '],
  '.': [' ', ' ', ' ', ' ', '█'],
  ':': [' ', '█', ' ', '█', ' '],
  '-': ['   ', '   ', '███', '   ', '   '],
  '+': ['   ', ' █ ', '███', ' █ ', '   '],
  "'": ['█', '█', ' ', ' ', ' '],
  ' ': ['  ', '  ', '  ', '  ', '  '],
};

/** 3-row compact font from half blocks: about half the height, still very readable. */
const MINI: Readonly<Record<string, readonly string[]>> = {
  '0': ['█▀█', '█ █', '▀▀▀'],
  '1': ['▀█ ', ' █ ', '▀▀▀'],
  '2': ['▀▀█', '█▀▀', '▀▀▀'],
  '3': ['▀▀█', ' ▀█', '▀▀▀'],
  '4': ['█ █', '▀▀█', '  ▀'],
  '5': ['█▀▀', '▀▀█', '▀▀▀'],
  '6': ['█▀▀', '█▀█', '▀▀▀'],
  '7': ['▀▀█', '  █', '  ▀'],
  '8': ['█▀█', '█▀█', '▀▀▀'],
  '9': ['█▀█', '▀▀█', '▀▀▀'],
  A: ['█▀█', '█▀█', '▀ ▀'],
  B: ['█▀▄', '█▀▄', '▀▀ '],
  C: ['█▀▀', '█  ', '▀▀▀'],
  D: ['█▀▄', '█ █', '▀▀ '],
  E: ['█▀▀', '█▀▀', '▀▀▀'],
  F: ['█▀▀', '█▀▀', '▀  '],
  G: ['█▀▀', '█ █', '▀▀▀'],
  H: ['█ █', '█▀█', '▀ ▀'],
  I: ['▀█▀', ' █ ', '▀▀▀'],
  J: ['  █', '  █', '▀▀▀'],
  K: ['█ █', '█▀▄', '▀ ▀'],
  L: ['█  ', '█  ', '▀▀▀'],
  M: ['█▄█', '█ █', '▀ ▀'],
  N: ['█▀█', '█ █', '▀ ▀'],
  O: ['█▀█', '█ █', '▀▀▀'],
  P: ['█▀█', '█▀▀', '▀  '],
  Q: ['█▀█', '█ █', '▀▀▄'],
  R: ['█▀█', '█▀▄', '▀ ▀'],
  S: ['█▀▀', '▀▀█', '▀▀▀'],
  T: ['▀█▀', ' █ ', ' ▀ '],
  U: ['█ █', '█ █', '▀▀▀'],
  V: ['█ █', '█ █', ' ▀ '],
  W: ['█ █', '█▄█', '▀ ▀'],
  X: ['█ █', '▄▀▄', '▀ ▀'],
  Y: ['█ █', '▀█▀', ' ▀ '],
  Z: ['▀▀█', '▄▀ ', '▀▀▀'],
  '!': ['█', '█', '▄'],
  ':': [' ', '▀', '▀'],
  '.': [' ', ' ', '▀'],
  '-': ['  ', '▀▀', '  '],
  '+': [' ▄ ', '▀█▀', '   '],
  '/': ['  █', ' █ ', '█  '],
  ' ': [' ', ' ', ' '],
};

function lines(font: Readonly<Record<string, readonly string[]>>, rows: number, text: string): string[] {
  const out = Array.from({ length: rows }, () => '');
  const chars = [...text.toUpperCase()];
  chars.forEach((ch, i) => {
    const g = font[ch] ?? font[' ']!;
    for (let r = 0; r < rows; r++) out[r] += g[r]! + (i < chars.length - 1 ? ' ' : '');
  });
  return out;
}

/** `text` in the 5-row font: one string per row, all the same width. Unknown characters are blanks. */
export function bigLines(text: string): string[] {
  return lines(BIG, 5, text);
}

/** `text` in the 3-row half-block font. */
export function miniLines(text: string): string[] {
  return lines(MINI, 3, text);
}

/** Columns `text` takes in the mini (default) or big font. */
export function fontWidth(text: string, mini = true): number {
  return [...(mini ? miniLines(text) : bigLines(text))[0]!].length;
}

/** A font rasterized to pixels, with the pixels reachable from outside marked (for outlines). */
export interface Bitmap {
  readonly w: number;
  readonly h: number;
  /** 1 where the glyphs are. */
  readonly bits: Uint8Array;
  /** `(w + 2) × (h + 2)` with a 1-pixel margin: 1 where the outside reaches without crossing a glyph. */
  readonly outside: Uint8Array;
}

/** Bitmaps are immutable and few (a title, the score, a callout), so a small cache saves the flood fill. */
const BITMAPS = new Map<string, Bitmap>();
const BITMAP_CACHE_LIMIT = 64;

/**
 * Rasterizes `str`: a big-font cell is 1×2 pixels and each mini half block is 1 pixel; `k` scales
 * every pixel up to k×k. `outside` marks pixels reachable from the border without crossing the
 * glyphs, so outlines never fill the letters' counters.
 */
export function fontBitmap(str: string, mini: boolean, k = 1): Bitmap {
  const key = `${mini ? 'm' : 'b'}${k}:${str}`;
  const cached = BITMAPS.get(key);
  if (cached !== undefined) return cached;
  const rows = (mini ? miniLines(str) : bigLines(str)).map((l) => [...l]);
  const w = rows[0]!.length * k;
  const h = rows.length * 2 * k;
  const bits = new Uint8Array(w * h);
  const fill = (x: number, y: number): void => {
    for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) bits[(y * k + dy) * w + x * k + dx] = 1;
  };
  rows.forEach((line, r) =>
    line.forEach((ch, i) => {
      if (ch === '█' || ch === '▀') fill(i, r * 2);
      if (ch === '█' || ch === '▄') fill(i, r * 2 + 1);
    }),
  );
  const W2 = w + 2;
  const H2 = h + 2;
  const outside = new Uint8Array(W2 * H2);
  const stack = [0];
  outside[0] = 1;
  while (stack.length > 0) {
    const i = stack.pop()!;
    const x = i % W2;
    const y = (i - x) / W2;
    for (let d = 0; d < 4; d++) {
      const nx = x + (d === 0 ? 1 : d === 1 ? -1 : 0);
      const ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0);
      if (nx < 0 || ny < 0 || nx >= W2 || ny >= H2) continue;
      const j = ny * W2 + nx;
      if (outside[j] === 1) continue;
      const bx = nx - 1;
      const by = ny - 1;
      if (bx >= 0 && by >= 0 && bx < w && by < h && bits[by * w + bx] === 1) continue;
      outside[j] = 1;
      stack.push(j);
    }
  }
  const bm: Bitmap = { w, h, bits, outside };
  if (BITMAPS.size >= BITMAP_CACHE_LIMIT) BITMAPS.clear();
  BITMAPS.set(key, bm);
  return bm;
}

/** Per-pixel colour of a bitmap's face, `(x, y)` inside the bitmap. */
export type FaceColor = (x: number, y: number) => number;

/** Draws a bitmap with a dark outline (outside only) and a soft drop shadow, so it reads over any sky. */
export function pixelText(f: FrameBuffer, x0: number, y0: number, bm: Bitmap, color: FaceColor, outline: number, alpha = 1): void {
  const on = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < bm.w && y < bm.h && bm.bits[y * bm.w + x] === 1;
  const out = (x: number, y: number): boolean => x < -1 || y < -1 || x > bm.w || y > bm.h || bm.outside[(y + 1) * (bm.w + 2) + x + 1] === 1;
  for (let y = -1; y <= bm.h + 1; y++) {
    for (let x = -1; x <= bm.w + 1; x++) {
      if (on(x, y) || !out(x, y)) continue;
      let near = false;
      for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1 && !near; dx++) if (on(x + dx, y + dy)) near = true;
      if (near) blendPx(f, x0 + x, y0 + y, outline, (on(x - 1, y - 1) || on(x, y - 1) ? 0.8 : 0.55) * alpha);
      else if (on(x - 1, y - 2) || on(x, y - 2)) blendPx(f, x0 + x, y0 + y, outline, 0.3 * alpha);
    }
  }
  for (let y = 0; y < bm.h; y++) {
    for (let x = 0; x < bm.w; x++) {
      if (!on(x, y)) continue;
      const px = x0 + x;
      const py = y0 + y;
      blendPx(f, px, py, color(x, y), alpha);
      // Foreground, like the title: a preview must not average the letters into the sky.
      if (px >= 0 && py >= 0 && px < f.w && py < f.h) f.mask[py * f.w + px] = M_PIP;
    }
  }
}

/**
 * Headline text with a 3D extrusion: the face, a darker slab `depth` pixels below it, a dark outline
 * around both and a warm glow behind everything.
 */
export function extrudedText(f: FrameBuffer, x0: number, y0: number, bm: Bitmap, face: FaceColor, depth: number, side: readonly [number, number], glow: number): void {
  const on = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < bm.w && y < bm.h && bm.bits[y * bm.w + x] === 1;
  const depthAt = (x: number, y: number): number => {
    for (let d = 0; d <= depth; d++) if (on(x, y - d)) return d;
    return -1;
  };
  const gx = 5;
  const gy = 4;
  for (let y = -gy; y < bm.h + depth + gy; y++) {
    for (let x = -gx; x < bm.w + gx; x++) {
      const dx = x < 0 ? -x / gx : x >= bm.w ? (x - bm.w + 1) / gx : 0;
      const dy = y < 0 ? -y / gy : y >= bm.h + depth ? (y - bm.h - depth + 1) / gy : 0;
      const d = Math.min(1, Math.sqrt(dx * dx + dy * dy));
      blendPx(f, x0 + x, y0 + y, glow, 0.28 * (1 - d) * (1 - d));
    }
  }
  for (let y = -1; y <= bm.h + depth; y++) {
    for (let x = -1; x <= bm.w; x++) {
      const d = depthAt(x, y);
      if (d === 0) setPx(f, x0 + x, y0 + y, face(x, y), M_PIP);
      else if (d > 0) setPx(f, x0 + x, y0 + y, mix(side[0], side[1], d / depth), M_PIP);
      else if (depthAt(x - 1, y) >= 0 || depthAt(x + 1, y) >= 0 || depthAt(x, y - 1) >= 0 || depthAt(x, y + 1) >= 0) blendPx(f, x0 + x, y0 + y, 0x1a0a04, 0.85);
    }
  }
}
