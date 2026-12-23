/**
 * Where everything goes in a view of any size: sky and ground rows, the world-to-pixel scale, and the camera over the fixed-width world.
 *
 * The world is WORLD_W units wide and 100 tall (module-state.ts), but views come in every shape:
 * a 32×11 corner of the picker, 80×24, 160×48, or a tall slice beside the sessions sidebar. So:
 * - The sky's height sets the scale (`pxH / 100`), as in the legacy game, unless the view is so narrow
 *   that fewer than MIN_VIEW_UNITS would show; then the width sets it and the world sinks to the
 *   ground, with extra sky above it (Cinder's soft ceiling is the top of the world, not of the view).
 * - A camera keeps Cinder 30% in from the left, so wide and narrow views both show what lies ahead.
 *   Spires that would pop into existence inside a very wide view grow in from the sky instead.
 * - The picture has the whole view: the score and the next medal are in it, not in a panel beside it.
 */

import { H } from './logic.js';
import { PIP_X, SPAWN_X } from './module-state.js';

/** Fewest world units a view shows across; below it the scale follows the width. */
export const MIN_VIEW_UNITS = 100;
/** Cinder's position across the game area, as a fraction of its width. */
const PIP_FRACTION = 0.3;
/**
 * Leftmost world x the camera may show: logic.ts drops a spire once its right edge passes x = -20,
 * so the camera must never show that far left or spires would vanish in view.
 */
const CAMERA_MIN_X = -20;

/** One frame's layout, in cells and half-block pixels. */
export interface HopperLayout {
  /** The view. */
  readonly cols: number;
  readonly rows: number;
  readonly skyRows: number;
  readonly groundRows: number;
  /** Sky height in pixels (`skyRows × 2`); the ground starts at this pixel row. */
  readonly pxH: number;
  /** All pixel rows (`rows × 2`). */
  readonly totalPx: number;
  /** Pixels per world unit. */
  readonly scale: number;
  /** Pixel row of world y = 0 (0 unless the width set the scale). */
  readonly oy: number;
  /** World x at the view's left edge. */
  readonly camX: number;
  /** World units across the view. */
  readonly viewUnits: number;
  /** New spires appear inside the view, so they should grow in rather than pop. */
  readonly spawnInView: boolean;
}

/** The layout for a `cols × rows` view (cols, rows ≥ 1). */
export function layoutFor(cols: number, rows: number): HopperLayout {
  const groundRows = rows >= 26 ? 3 : rows >= 8 ? 2 : 1;
  const skyRows = Math.max(1, rows - groundRows);
  const pxH = skyRows * 2;
  const scale = Math.min(pxH / H, cols / MIN_VIEW_UNITS);
  const viewUnits = cols / scale;
  const camX = Math.max(CAMERA_MIN_X, PIP_X - viewUnits * PIP_FRACTION);
  return {
    cols,
    rows,
    skyRows,
    groundRows,
    pxH,
    totalPx: rows * 2,
    scale,
    oy: pxH - H * scale,
    camX,
    viewUnits,
    spawnInView: SPAWN_X < camX + viewUnits,
  };
}

/** World x → framebuffer pixel column (not rounded). */
export function worldX(lay: HopperLayout, x: number): number {
  return (x - lay.camX) * lay.scale;
}

/** World y → framebuffer pixel row (not rounded). */
export function worldY(lay: HopperLayout, y: number): number {
  return lay.oy + y * lay.scale;
}

/** Cinder's drawn radius in pixels: the legacy size, never smaller than a readable dot. */
export function pipRadiusPx(scale: number): number {
  return Math.max(1.8, 4.8 * scale);
}

/** The Get Ready title uses the 5-row font when the game area is this roomy, else the mini font. */
export function titleBig(lay: HopperLayout): boolean {
  return lay.cols >= 62 && lay.skyRows >= 17;
}

/** Cell row of the title and the score digits (one row of air when the sky is tall enough). */
export function titleRow(lay: HopperLayout): number {
  return lay.skyRows >= 14 ? 1 : 0;
}

/** The score digits are drawn at twice the font's size where the sky is this tall. */
export function scoreScale(lay: HopperLayout): number {
  return lay.skyRows >= 18 ? 2 : 1;
}

/** Cell row of a callout's big text (below the score digits, above Cinder's usual height). */
export function calloutRow(lay: HopperLayout): number {
  return Math.max(titleRow(lay) + (scoreScale(lay) === 2 ? 6 : 4), Math.floor(lay.skyRows * 0.24));
}
