/**
 * Where Pond Push draws things in a view of any size, and the mapping between view cells and floe
 * units that the renderer and the mouse share.
 *
 * The pond is seen from the side and above: a unit is wider than it is tall, so the round floe is an
 * ellipse that fills a wide window and the ducks stand on it.
 *
 * - Big views: the pond is the whole view. What is left over in the corners holds the seats (top) and
 *   the controls (bottom: the duck, its aim and its push on the left, LOCK IN on the right).
 * - Small views: a row above the pond for the seats and the timer, a row below it for the controls.
 * - Without a HUD (previews) the pond is the whole view.
 *
 * The scale fits the starting floe, so it never changes within a match and mouse positions mean the
 * same place all match long. Pure functions of the view size: `input()` calls them with the view size
 * it is given to turn a click into floe units, and the renderer with the surface it draws into.
 */

import type { Rect } from '../../engine/contracts/index.js';
import { fromFixed, rectContains, toFixed } from '../../engine/contracts/index.js';
import { FLOE_R0, type DuckBox } from './module-state.js';
import { HAT_ROWS, duckShape } from './sprites.js';

/** From this size on the HUD sits in the corners of the picture. */
export const BIG_COLS = 110;
export const BIG_ROWS = 34;
/** Half the units the pond shows each way: the starting floe and a little water. */
const WORLD_HALF = fromFixed(FLOE_R0) + 0.5;
/** How tall a unit may be for its width: never flatter than this, never rounder than that. */
const FLATTEST = 0.5;
const ROUNDEST = 0.8;

/** Cells of a seat's corner panel and of the two control panels. */
export const SEAT_W = 23;
export const SEAT_H = 3;
export const PANEL_W = 26;
export const PANEL_H = 6;
/** The key that locks in, starts and goes on, as the buttons print it. */
export const GO_KEY = 'Enter';
export const LOCK_TEXT = 'LOCK IN';
export const GO_ON = 'Go on';
const LOCK_W = GO_KEY.length + 2 + LOCK_TEXT.length + 3;

export interface PondLayout {
  readonly width: number;
  readonly height: number;
  readonly big: boolean;
  /** The pond, in cells. */
  readonly pond: Rect;
  /** The row of the seats and the timer (small views). */
  readonly header?: Rect;
  /** The duck's controls: a panel in the corner, or a row under the pond. */
  readonly controls?: Rect;
  /** The timer's row beside LOCK IN (big views). */
  readonly clock?: Rect;
  /** The LOCK IN button (clickable while planning). */
  readonly lock: Rect;
  /** Pixels per world unit across and down, and the middle of the pond in view pixels (x in cells, y in half-cells). */
  readonly scale: number;
  readonly scaleY: number;
  readonly cx: number;
  readonly cy: number;
  /** Pixels the side of the floe shows under its edge. */
  readonly wall: number;
}

/** The layout of a `width` × `height` view, with room for the HUD unless `hud` is false. */
export function pondLayout(width: number, height: number, hud = true): PondLayout {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const big = w >= BIG_COLS && h >= BIG_ROWS;
  const bars = hud && !big && h >= 5;
  const pond: Rect = bars ? { x: 0, y: 1, width: w, height: h - 2 } : { x: 0, y: 0, width: w, height: h };
  const corner: Rect = { x: w - PANEL_W, y: h - PANEL_H, width: PANEL_W, height: PANEL_H };
  const pxH = pond.height * 2;
  const wall = pxH >= 70 ? 4 : pxH >= 36 ? 2 : 1;
  // Heads stand over the far edge, and the near edge has its side and a little water under it.
  const head = pxH >= 70 ? 5 : pxH >= 36 ? 2 : 1;
  const fitX = Math.max(0.2, (w - 2) / (2 * WORLD_HALF));
  const fitY = Math.max(0.1, (pxH - wall - head - 1) / (2 * WORLD_HALF));
  const scaleY = Math.min(fitY, fitX * ROUNDEST);
  const scale = Math.min(fitX, scaleY / FLATTEST);
  const spare = pxH - wall - head - 1 - 2 * WORLD_HALF * scaleY;
  return {
    width: w,
    height: h,
    big,
    pond,
    ...(bars ? { header: { x: 0, y: 0, width: w, height: 1 }, controls: { x: 0, y: h - 1, width: w, height: 1 } } : {}),
    ...(hud && big ? { controls: { x: 0, y: h - PANEL_H, width: PANEL_W, height: PANEL_H }, clock: { x: corner.x + 2, y: corner.y, width: PANEL_W - 4, height: 1 } } : {}),
    lock: big ? { x: corner.x + 2, y: corner.y + 2, width: PANEL_W - 4, height: 3 } : { x: Math.max(0, w - LOCK_W), y: h - 1, width: Math.min(w, LOCK_W), height: 1 },
    scale,
    scaleY,
    cx: w / 2,
    cy: pond.y * 2 + head + Math.max(0, spare / 2) + WORLD_HALF * scaleY,
    wall,
  };
}

/** The corner panel of seat `p` in a big view: the even seats on the left, the odd ones on the right. */
export function seatPanel(lay: PondLayout, p: number): Rect {
  return { x: p % 2 === 0 ? 0 : lay.width - SEAT_W, y: (p >> 1) * (SEAT_H + 1), width: SEAT_W, height: SEAT_H };
}

/** A world point (floats) as view pixels. */
export function toPixel(lay: PondLayout, x: number, y: number): { readonly px: number; readonly py: number } {
  return { px: lay.cx + x * lay.scale, py: lay.cy + y * lay.scaleY };
}

/** The world point (floats) at the centre of view cell (col, row). */
export function cellToWorld(lay: PondLayout, col: number, row: number): { readonly x: number; readonly y: number } {
  return { x: (col + 0.5 - lay.cx) / lay.scale, y: (row * 2 + 1 - lay.cy) / lay.scaleY };
}

/**
 * How the pond was last drawn. A press has to find the duck that was drawn under it, and an input is
 * not told how many colours the terminal has: only the picture knows whether ducks are figures, which
 * overlap, or single characters, which do not.
 */
export const lastDrawn = { figures: true };

/** Pixels from a duck's place on the ice down to the last row of its foot. */
export function footOf(lay: PondLayout): number {
  return Math.max(1, lay.scaleY * 0.6);
}

/**
 * Where a duck is drawn around its place on the ice, in floe units: a press goes with it to the step,
 * which finds the duck under the pointer without knowing the view.
 */
export function duckBox(lay: PondLayout): DuckBox {
  const shape = duckShape(lay.scale);
  const foot = footOf(lay);
  const across = (cells: number): number => toFixed((cells + 1) / 2 / lay.scale);
  const down = (pixels: number): number => toFixed(pixels / lay.scaleY);
  return {
    head: across(shape.head),
    body: across(shape.body),
    top: HAT_ROWS.map((hat) => down(foot - shape.height - (shape.height >= 8 ? hat : 0) + 0.5)),
    neck: down(foot - shape.height + shape.neck + 0.5),
    foot: down(foot + 1.5),
    pixel: down(1),
  };
}

/** The numbers of your ducks in the controls (` 1 2 3 4 `): the one under a cell, or undefined. */
export function duckNumberAt(lay: PondLayout, x: number, y: number): number | undefined {
  const at = duckNumbers(lay);
  if (at === undefined || y !== at.y || x < at.x + 1 || x > at.x + 7 || (x - at.x) % 2 === 0) return undefined;
  return (x - at.x - 1) >> 1;
}

/** Where that row of numbers starts: after its key and its word. */
export function duckNumbers(lay: PondLayout): { readonly x: number; readonly y: number; readonly words: boolean } | undefined {
  const r = lay.controls;
  if (r === undefined) return undefined;
  if (lay.big) return { x: r.x + 14, y: r.y, words: true };
  const words = r.width - lay.lock.width >= 52;
  return { x: r.x + 6 + (words ? 5 : 0), y: r.y, words };
}

/** The pause card: the one thing on it goes on. */
export function pausePanel(lay: PondLayout): Rect {
  const width = GO_ON.length + 8;
  return { x: (lay.width - width) >> 1, y: Math.round((lay.pond.y + lay.pond.height / 2) * 2) >> 1, width, height: 3 };
}

/** Whether a cell lies in a rect. */
export function inRect(r: Rect, x: number, y: number): boolean {
  return rectContains(r, x, y);
}
