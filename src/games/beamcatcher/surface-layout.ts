/** Where things go in a view: the scale of the world, and the boxes the mouse can press. */

import type { Rect } from '../../engine/contracts/index.js';
import { WORLD_H, WORLD_W } from './tuning.js';

export interface BeamLayout {
  readonly cols: number;
  readonly rows: number;
  /** Half-block pixels a world unit takes, across and down, and where the world's top is. */
  readonly sx: number;
  readonly sy: number;
  readonly top: number;
  /** Large sprites. */
  readonly big: boolean;
}

/** The first row and the last belong to the HUD; the world lies between them. */
export function beamLayout(cols: number, rows: number, hud: boolean): BeamLayout {
  const px = rows * 2;
  const top = hud ? 2 : 0;
  const sx = cols / WORLD_W;
  const sy = Math.max(1, px - top * 2) / WORLD_H;
  return { cols, rows, sx, sy, top, big: sx >= 0.6 && sy >= 0.6 };
}

/** The smallest view that gets the picture instead of glyphs (a preview gets it at any size). */
export const PICTURE_COLS = 56;
export const PICTURE_ROWS = 18;

/** World x under column `col`. */
export const worldX = (col: number, cols: number): number => Math.max(0, Math.min(WORLD_W, ((col + 0.5) / Math.max(1, cols)) * WORLD_W));

/** Cards on a full table. */
const SLOTS = 3;

/**
 * The three places of the card table: side by side where there is room, else one under the other.
 * Always all three, so that a click means the same card whatever lies there.
 */
export function cardRects(cols: number, rows: number): Rect[] {
  const slots = Array.from({ length: SLOTS }, (_, i) => i);
  if (cols >= 80 && rows >= 20) {
    const w = 25;
    const h = 11;
    const gap = cols >= 100 ? 3 : 1;
    const x = (cols - SLOTS * w - (SLOTS - 1) * gap) >> 1;
    const y = Math.max(4, (rows - h) >> 1);
    return slots.map((i) => ({ x: x + i * (w + gap), y, width: w, height: h }));
  }
  const w = Math.min(cols - 4, 36);
  const h = rows >= 18 ? 4 : 3;
  const x = (cols - w) >> 1;
  const y = Math.max(3, (rows - SLOTS * h) >> 1);
  return slots.map((i) => ({ x, y: y + i * h, width: w, height: h }));
}

/** The place at (`x`, `y`), or -1. */
export function cardAt(cols: number, rows: number, x: number, y: number): number {
  return cardRects(cols, rows).findIndex((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height);
}
