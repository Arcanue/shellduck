/**
 * Where everything goes in a view of any size: the HUD band, the world window, the scale (columns
 * per tile), and the camera that maps world tiles to view cells.
 *
 * There are two layouts of the same view:
 * - `runnerLayout`, the one `step` reads a mouse position with. Changing it changes what a recorded
 *   click does: bump the sim ABI (meta.ts).
 * - `drawnLayout`, the one `render` draws with: the world fills the view. They differ only in views
 *   of 28 rows and more, where every level fits, so both windows show the world from its floor up
 *   and `simRow` turns a drawn row into the row `step` finds the same world point at.
 *
 * - **Scale.** Views at least 92 columns wide draw each tile two columns wide (square-ish tiles, a
 *   chunkier robot), as the legacy game did; narrower views use one column per tile.
 * - **HUD.** One row; two (the facts, then the track to the portal) when the tallest level fits
 *   under them.
 */

import type { Rect } from '../../engine/contracts/index.js';
import { HERO_H, type Game } from './logic.js';

/** Rows of the tallest level (CLOUD LAYER). */
export const TALLEST = 24;
/** Columns from which tiles are drawn two columns wide. */
export const WIDE_FROM = 92;
/** Rows `runnerLayout` sets aside over the world in tall views. */
const ROOMY_HUD = 4;

/** One view's layout. */
export interface RunnerLayout {
  readonly cols: number;
  readonly rows: number;
  /** Columns per tile (1 or 2). */
  readonly sc: 1 | 2;
  /** The HUD band, full width. */
  readonly hud: Rect;
  /** The world window under it. */
  readonly world: Rect;
}

/** The layout `step` maps a mouse position with: the world at most eight rows taller than the tallest level, centred. */
export function runnerLayout(cols: number, rows: number): RunnerLayout {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const sc: 1 | 2 = c >= WIDE_FROM ? 2 : 1;
  const hudRows = r - ROOMY_HUD >= TALLEST ? ROOMY_HUD : r >= 2 ? 1 : 0;
  const viewH = Math.max(0, Math.min(r - hudRows, TALLEST + 8));
  const top = Math.max(0, Math.floor((r - hudRows - viewH) / 2));
  return {
    cols: c,
    rows: r,
    sc,
    hud: { x: 0, y: top, width: c, height: hudRows },
    world: { x: 0, y: top + hudRows, width: c, height: viewH },
  };
}

/** The layout `render` draws with: `runnerLayout`, but in tall views the world takes everything under a two-row HUD. */
export function drawnLayout(cols: number, rows: number): RunnerLayout {
  const lay = runnerLayout(cols, rows);
  if (lay.hud.height < ROOMY_HUD) return lay;
  return { ...lay, hud: { x: 0, y: 0, width: lay.cols, height: 2 }, world: { x: 0, y: 2, width: lay.cols, height: lay.rows - 2 } };
}

/** The `runnerLayout` row that shows what row `y` of the drawn view shows; rows of sky above its window count as its first. */
export function simRow(cols: number, rows: number, y: number): number {
  const drawn = drawnLayout(cols, rows).world;
  const sim = runnerLayout(cols, rows).world;
  if (drawn.y === sim.y && drawn.height === sim.height) return y;
  if (y < drawn.y) return Math.min(y, sim.y - 1);
  return Math.max(sim.y, y - (drawn.y + drawn.height) + sim.y + sim.height);
}

/** What the camera reads from the match state. */
export interface CameraSource {
  readonly g: Pick<Game, 'player' | 'world'>;
  /** Smoothed look-ahead, in tiles (positive: to the right). */
  readonly look: number;
  /** Smoothed vertical focus, in world rows. */
  readonly focusY: number;
}

/** The camera: world tile (x, y) is drawn at view cell `(round(x × sc) − cam.x, y − cam.y + world.y)`. */
export interface Camera {
  /** In view columns (tile x × sc). */
  readonly x: number;
  /** In world rows. */
  readonly y: number;
  readonly sc: 1 | 2;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * The camera for `src` in `lay`: the hero ahead of centre by the look-ahead, clamped to the level,
 * and locked to whole cells on the hero so its sprite never jitters against the scrolling world.
 */
export function cameraFor(src: CameraSource, lay: RunnerLayout): Camera {
  const sc = lay.sc;
  const w = src.g.world;
  const p = src.g.player;
  const vw = lay.world.width / sc;
  const vh = lay.world.height;
  const lookScale = clamp(vw / 40, 0.5, 1.5);
  let tx = p.x + 1 + src.look * lookScale - vw / 2;
  tx = w.w <= vw ? (w.w - vw) / 2 : clamp(tx, 0, w.w - vw);
  const ty = w.h <= vh ? w.h - vh : clamp(src.focusY + HERO_H / 2 - vh * 0.55, 0, w.h - vh);
  const psx = Math.round((p.x - tx) * sc);
  const psy = Math.round(p.y - ty);
  return { x: Math.round(p.x * sc) - psx, y: Math.round(p.y) - psy, sc };
}

/** The world point (tiles, fractional) under view cell (x, y), centre of the cell; undefined outside the world window. */
export function worldPointAt(lay: RunnerLayout, cam: Camera, x: number, y: number): { readonly x: number; readonly y: number } | undefined {
  const wr = lay.world;
  if (x < wr.x || x >= wr.x + wr.width || y < wr.y || y >= wr.y + wr.height) return undefined;
  return { x: (x - wr.x + cam.x + 0.5) / cam.sc, y: y - wr.y + cam.y + 0.5 };
}
