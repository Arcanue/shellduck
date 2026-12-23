/**
 * Drawing one tile: its face (with a shadow edge on half-block terminals), and its number, as big
 * 3×5 pixel digits when the tile is large enough, else as bold text. Monochrome terminals get
 * inverse-video tiles with the number in them.
 */

import type { Rect, Style, Surface } from '../../engine/contracts/index.js';
import { Attr, mix } from '../../engine/contracts/index.js';
import { WHITE, tileLook } from './palette.js';

/** 3×5 digits, one string per pixel row ('#' ink). */
const DIGITS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '.##', '..#', '###'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '.#.', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'],
  k: ['#..', '#.#', '##.', '#.#', '#.#'],
});

/** The label of a tile that fits `width` columns: the number, or "16k" style when it is too long. */
export function tileLabel(value: number, width: number): string {
  const full = String(value);
  if (full.length <= width || value < 1024) return full;
  return `${Math.floor(value / 1024)}k`;
}

/** Pixel width of `label` in the big font at scale 1 (3 per glyph, 1 between). */
export const bigWidth = (label: string): number => label.length * 4 - 1;

/**
 * The largest scale (3, 2 or 1) at which `label` fits inside tile `r` with a margin, or 0 for plain
 * text. The digits need 5 pixel rows per scale step plus a row of margin, above the shadow edge.
 */
export function bigScale(label: string, r: Rect): number {
  if (r.height < 4) return 0;
  for (let s = 3; s >= 1; s--) if (bigWidth(label) * s + 2 <= r.width && 5 * s + 2 <= r.height * 2 - 1) return s;
  return 0;
}

/** How a tile is drawn on this surface. */
export interface TileMode {
  readonly mono: boolean;
  /** Half-block pixels (shadow edge, big digits). */
  readonly half: boolean;
}

/**
 * Draws a tile of `value` filling `r` (clipped by the view). `grow` (0..1) shrinks it around its
 * centre for the spawn pop; 1 is full size. `glow` (0..1) lights its face for the merge pop.
 */
export function drawTile(view: Surface, r: Rect, value: number, mode: TileMode, grow = 1, glow = 0): void {
  if (r.width <= 0 || r.height <= 0) return;
  let rect = r;
  if (grow < 1) {
    const w = Math.max(Math.min(r.width, 2), Math.round(r.width * grow));
    const h = Math.max(1, Math.round(r.height * grow));
    rect = { x: r.x + Math.floor((r.width - w) / 2), y: r.y + Math.floor((r.height - h) / 2), width: w, height: h };
  }
  const label = tileLabel(value, rect.width);
  if (mode.mono) {
    view.fill(rect, { attrs: Attr.Inverse | (value >= 128 ? Attr.Bold : 0) });
    centreLabel(view, rect, label, { attrs: Attr.Inverse | Attr.Bold });
    return;
  }
  const plain = tileLook(value);
  const look = glow > 0 ? { ...plain, face: mix(plain.face, WHITE, plain.ink === WHITE ? glow / 2 : glow) } : plain;
  view.fill(rect, { bg: look.face, fg: look.ink });
  if (mode.half && rect.height >= 2) {
    const y = rect.y + rect.height - 1;
    for (let x = rect.x; x < rect.x + rect.width; x++) view.set(x, y, '▄', { fg: look.edge, bg: look.face });
  }
  const scale = mode.half ? bigScale(label, rect) : 0;
  if (scale > 0) {
    bigLabel(view, rect, label, look.ink, scale);
    return;
  }
  // Two rows leave the first for the number; from three on it is the middle one.
  const textRect = mode.half && rect.height === 2 ? { ...rect, height: 1 } : rect;
  centreLabel(view, textRect, label, { fg: look.ink, bg: look.face, attrs: Attr.Bold });
}

function centreLabel(view: Surface, r: Rect, label: string, style: Style): void {
  const text = label.length > r.width ? label.slice(0, r.width) : label;
  const x = r.x + Math.floor((r.width - text.length) / 2);
  const y = r.y + Math.floor((r.height - 1) / 2);
  view.text(x, y, text, style, r.width);
}

/** The label in 3×5 pixel digits, centred in the tile above its shadow edge. */
function bigLabel(view: Surface, r: Rect, label: string, ink: number, scale: number): void {
  const pw = bigWidth(label) * scale;
  // Pixel rows inside the tile, minus the shadow's lower half-row; the digits sit centred in them.
  const rowsPx = r.height * 2 - 1;
  drawDigits(view, r.x + Math.floor((r.width - pw) / 2), r.y * 2 + Math.floor((rowsPx - 5 * scale) / 2), label, ink, scale);
}

/** `label` in 3×5 pixel digits with its top left at pixel (`x0`, `y0`). */
export function drawDigits(view: Surface, x0: number, y0: number, label: string, ink: number, scale: number): void {
  for (let i = 0; i < label.length; i++) {
    const g = DIGITS[label[i]!];
    if (g === undefined) continue;
    for (let gy = 0; gy < 5; gy++) {
      const row = g[gy]!;
      for (let gx = 0; gx < 3; gx++) {
        if (row[gx] !== '#') continue;
        const px = x0 + (i * 4 + gx) * scale;
        const py = y0 + gy * scale;
        for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) view.plot(px + sx, py + sy, ink);
      }
    }
  }
}
