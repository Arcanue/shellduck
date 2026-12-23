/** Sprites as rows of palette letters (`.` transparent), drawn by `PixelPainter`. */

import type { Color } from '../../engine/contracts/index.js';
import type { PixelPainter } from './painter.js';

/** Pixel rows; every letter is a palette key, `.` and space are transparent. */
export type Sprite = readonly string[];

/** Letters to colours. */
export type SpritePalette = Readonly<Record<string, Color | undefined>>;

export interface SpriteOptions {
  /** Mirror left to right. */
  readonly flip?: boolean;
  /** Whole-number size (default 1). */
  readonly scale?: number;
  readonly alpha?: number;
  /** Every pixel in this colour (a shadow, a silhouette). */
  readonly solid?: Color;
  /** Draw only the first `rows` pixel rows (a sprite rising out of water). */
  readonly rows?: number;
}

export const spriteWidth = (s: Sprite): number => s.reduce((w, r) => Math.max(w, r.length), 0);

/** Draws `s` with its top-left at (`x`, `y`). */
export function drawSprite(p: PixelPainter, s: Sprite, palette: SpritePalette, x: number, y: number, o: SpriteOptions = {}): void {
  const k = Math.max(1, Math.round(o.scale ?? 1));
  const w = spriteWidth(s);
  const rows = Math.min(s.length, o.rows ?? s.length);
  x = Math.round(x);
  y = Math.round(y);
  for (let sy = 0; sy < rows; sy++) {
    const row = s[sy]!;
    let sx = 0;
    while (sx < row.length) {
      const ch = row[sx]!;
      let end = sx + 1;
      while (end < row.length && row[end] === ch) end++;
      const c = ch === '.' || ch === ' ' ? undefined : (palette[ch] === undefined ? undefined : (o.solid ?? palette[ch]));
      if (c !== undefined) p.rect(x + (o.flip === true ? w - end : sx) * k, y + sy * k, (end - sx) * k, k, c, o.alpha ?? 1);
      sx = end;
    }
  }
}

/** Changes single pixels of a sprite: `[row, column, letter]` (a blink, an open bill). */
export function patchSprite(s: Sprite, patch: readonly (readonly [number, number, string])[]): Sprite {
  const rows = s.map((r) => [...r]);
  for (const [y, x, ch] of patch) if (rows[y] !== undefined && x >= 0 && x < rows[y]!.length) rows[y]![x] = ch;
  return rows.map((r) => r.join(''));
}
