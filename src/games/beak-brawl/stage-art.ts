/**
 * The two stages as pictures. Each is a few flat bands (so a row of sky is one run of one colour on
 * the wire), a far layer that never moves, and a floor whose seams slide with the camera. Behind the
 * fighters everything is dark and quiet, so four differently coloured ducks all stand out.
 *
 * A painted backdrop is kept and reused until the view, the stage or the camera changes; the few
 * things that move (`liven`) are drawn over it.
 */

import type { Color } from '../../engine/contracts/index.js';
import { rgb } from '../../engine/contracts/index.js';
import { canvas, dot, ellipse, fillRect, stroke, type Canvas } from './paint.js';
import { noise } from '../../engine/util/pixkit.js';
import { OFF, ON } from './sprites.js';

const c = (hex: number): Color => rgb((hex >> 16) & 255, (hex >> 8) & 255, hex & 255);

/** What a backdrop is painted for. */
export interface Backdrop {
  readonly stage: number;
  readonly width: number;
  readonly height: number;
  /** Pixels per world pixel. */
  readonly scale: number;
  /** World pixel at the left edge of the picture, and the picture row of the floor line. */
  readonly left: number;
  readonly floorY: number;
  readonly mono: boolean;
}

const kept = new Map<string, Canvas>();
/** Backdrops kept at most: the stage on screen and the two small ones of the select screen's tiles. */
const KEPT_MAX = 6;

/** The backdrop for these numbers, painted once and reused while they stay the same. */
export function backdrop(b: Backdrop): Canvas {
  const key = `${b.stage}|${b.width}|${b.height}|${b.scale}|${b.left}|${b.floorY}|${b.mono ? 1 : 0}`;
  let made = kept.get(key);
  if (made === undefined) {
    const art = canvas(b.width, b.height, b.mono ? OFF : c(0x1b2440));
    if (b.mono) paintMono(art, b);
    else if (b.stage === 1) paintMill(art, b);
    else paintDock(art, b);
    if (kept.size >= KEPT_MAX) kept.delete(kept.keys().next().value!);
    kept.set(key, art);
    made = art;
  }
  return made;
}

/** Rows of `c` shared out among bands by weight, top first. */
function bands(art: Canvas, top: number, bottom: number, colors: readonly (readonly [Color, number])[]): void {
  const total = colors.reduce((sum, [, w]) => sum + w, 0);
  let y = top;
  let used = 0;
  for (const [color, weight] of colors) {
    used += weight;
    const end = top + Math.round(((bottom - top) * used) / total);
    fillRect(art, 0, y, art.width, end - y, color);
    y = end;
  }
}

/** Where the horizon and the moon (or the low sun) are, for the painter and for what moves in front of them. */
function places(b: Backdrop): { readonly horizon: number; readonly moonX: number; readonly moonY: number } {
  const horizon = Math.max(2, b.floorY - (b.stage === 1 ? 23 : 21) * b.scale);
  return { horizon, moonX: Math.round(b.width * (b.stage === 1 ? 0.14 : 0.89)), moonY: Math.max(4 * b.scale, Math.round(horizon * 0.62)) };
}

const STARS = 26;

/** Pond Dock at dusk: a pale moon, a far shore with lit windows, still water, reeds, and planks. */
function paintDock(art: Canvas, b: Backdrop): void {
  const s = b.scale;
  const W = art.width;
  const floor = b.floorY;
  const { horizon, moonX, moonY } = places(b);
  bands(art, 0, horizon, [
    [c(0x141a36), 5],
    [c(0x1d2750), 3],
    [c(0x2f3a6e), 2],
    [c(0x54508a), 1.4],
    [c(0x8a628f), 1],
  ]);
  for (let i = 0; i < STARS; i++) {
    const x = Math.floor(noise(i, 1) * W);
    const y = Math.floor(noise(i, 2) * horizon * 0.55);
    dot(art, x, y, i % 4 === 0 ? c(0xd9dcf5) : c(0x6f7bb0));
  }
  // The moon and the far shore do not move with the camera: they are far away.
  ellipse(art, moonX, moonY, 4 * s, 4 * s, c(0xf3e6b3));
  ellipse(art, moonX - 1.3 * s, moonY - 0.8 * s, 1.1 * s, 0.9 * s, c(0xdfce93));
  ellipse(art, moonX + 1.6 * s, moonY + 1.2 * s, 0.8 * s, 0.7 * s, c(0xdfce93));
  for (let x = 0; x < W; x++) {
    const back = Math.round((Math.sin(x / (15 * s) + 2) + Math.sin(x / (31 * s))) * 1.8 * s + 6 * s);
    fillRect(art, x, horizon - back, 1, back, c(0x2b2c58));
  }
  for (let x = 0; x < W; x++) {
    const hill = Math.round((Math.sin(x / (9 * s)) + Math.sin(x / (23 * s) + 1.3)) * 1.4 * s + 3 * s);
    fillRect(art, x, horizon - hill, 1, hill, c(0x141b33));
  }
  for (let i = 0; i < 5; i++) dot(art, Math.floor(W * (0.1 + 0.19 * i + 0.05 * noise(i, 3))), horizon - 2 - (i % 2), c(0xf2c063));
  bands(art, horizon, floor, [
    [c(0x2c4a7c), 1],
    [c(0x234270), 2],
    [c(0x1d3a5f), 4],
    [c(0x173150), 3],
  ]);
  // Reeds at both ends of the picture, in the dark.
  for (let i = 0; i < 9; i++) {
    const side = i % 2 === 0 ? 0 : 1;
    const x = side === 0 ? Math.round((1 + i * 1.7) * s) : W - 1 - Math.round((i * 1.9) * s);
    const tall = Math.round((9 + noise(i, 5) * 9) * s);
    fillRect(art, x, floor - tall, Math.max(1, s >> 1), tall, c(0x122a3a));
    fillRect(art, x - (s >> 1), floor - tall - 3 * s, Math.max(1, s), 3 * s, c(0x4a3326));
  }
  // The dock: a light edge, planks with seams that slide with the camera, a darker front.
  const deep = art.height - floor;
  fillRect(art, 0, floor, W, deep, c(0x6f4d33));
  fillRect(art, 0, floor + Math.max(2 * s, Math.min(6 * s, deep >> 1)), W, deep, c(0x5b3e29));
  fillRect(art, 0, floor, W, s, c(0xc89b6c));
  for (let wx = Math.floor(b.left / 8) * 8; (wx - b.left) * s < W; wx += 8) {
    const x = Math.round((wx - b.left) * s);
    fillRect(art, x, floor + s, Math.max(1, s >> 1), art.height, c(0x4f3524));
  }
}

/** Mill Roof at sunset: a bright low sun, far roofs with lit windows, the mill's tower, tiles underfoot. */
function paintMill(art: Canvas, b: Backdrop): void {
  const s = b.scale;
  const W = art.width;
  const floor = b.floorY;
  const { horizon: skyline, moonX, moonY } = places(b);
  bands(art, 0, skyline, [
    [c(0x33264f), 4],
    [c(0x55305f), 3],
    [c(0x803f68), 2],
    [c(0xb05669), 1.5],
    [c(0xe08a63), 1],
  ]);
  ellipse(art, moonX, Math.max(moonY, skyline - 3 * s), 5 * s, 5 * s, c(0xffd98a));
  // Two thin clouds in front of the sun.
  fillRect(art, moonX - 9 * s, skyline - 5 * s, 12 * s, Math.max(1, s >> 1), c(0xb05669));
  fillRect(art, moonX - 2 * s, skyline - 2 * s, 13 * s, Math.max(1, s >> 1), c(0xb05669));
  // Far roofs: one dark band behind the fighters, with a stepped top.
  fillRect(art, 0, skyline, W, floor - skyline, c(0x2a2140));
  for (let i = 0; i * 14 * s < W; i++) {
    const x = i * 14 * s;
    const hgt = (2 + (i % 3) * 2) * s;
    fillRect(art, x, skyline - hgt, 9 * s, hgt, c(0x2a2140));
    for (let r = 0; r < 2; r++) if (noise(i, 7 + r) > 0.45) fillRect(art, x + (2 + r * 4) * s, skyline + (2 + r * 5) * s, s, s, c(0xc98a4a));
  }
  const { top, mx } = millAt(b);
  fillRect(art, mx - 4 * s, top, 8 * s, floor - top, c(0x1f1830));
  fillRect(art, mx - 5 * s, top + 12 * s, 10 * s, floor - top, c(0x1f1830));
  fillRect(art, mx - s, top + 8 * s, 2 * s, 2 * s, c(0xe0a552));
  // The ridge: a light edge and round tiles that slide with the camera.
  fillRect(art, 0, floor, W, art.height - floor, c(0x8f3f2c));
  fillRect(art, 0, floor, W, s, c(0xe07a5f));
  for (let wx = Math.floor(b.left / 6) * 6; (wx - b.left) * s < W; wx += 6) {
    const x = Math.round((wx - b.left) * s);
    for (let r = 0; floor + (2 + r * 4) * s < art.height; r++) fillRect(art, x + (r % 2) * 3 * s, floor + (2 + r * 4) * s, 2 * s, s, c(0x6b2e20));
  }
}

function millAt(b: Backdrop): { readonly top: number; readonly mx: number } {
  return { top: Math.max(b.scale, places(b).horizon - 18 * b.scale), mx: Math.round(b.width * 0.5) };
}

/**
 * What moves on a stage, over its backdrop: the moon's road on the water, or the mill's sails.
 * `tick` counts slowly (a few a second), so a still moment costs next to nothing to send.
 */
export function liven(art: Canvas, b: Backdrop, tick: number): void {
  const s = b.scale;
  if (b.mono) return;
  const { horizon, moonX } = places(b);
  if (b.stage === 1) {
    const { top, mx } = millAt(b);
    const hub = top + 2 * s;
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + tick * 0.035 + 0.5;
      stroke(art, mx, hub, mx + Math.cos(a) * 12 * s, hub + Math.sin(a) * 12 * s, 0.6 * s, c(0x1f1830));
      const sx = Math.cos(a + 0.22) * 10 * s;
      const sy = Math.sin(a + 0.22) * 10 * s;
      stroke(art, mx + sx * 0.4, hub + sy * 0.4, mx + sx, hub + sy, 0.5 * s, c(0x43304f));
    }
    return;
  }
  // The moon's road: short bars that sway, wider towards the viewer.
  const deep = b.floorY - horizon;
  for (let y = 1; y < deep - s; y += 2 * s) {
    const wide = (1.5 + (y / deep) * 5) * s;
    const sway = Math.round(Math.sin(y * 0.9 + tick * 0.6) * 1.4 * s);
    fillRect(art, Math.round(moonX - wide / 2) + sway, horizon + y, Math.round(wide), Math.max(1, s >> 1), y < deep * 0.3 ? c(0xb9b48f) : c(0x6f86a0));
  }
  // Glints that come and go.
  for (let i = 0; i < 9; i++) {
    const beat = (tick + i * 5) % 18;
    if (beat > 9) continue;
    const gx = Math.floor(noise(i, 11) * b.width);
    const gy = horizon + 3 * s + Math.floor(noise(i, 12) * Math.max(1, deep - 6 * s));
    fillRect(art, gx, gy, (beat < 2 || beat > 7 ? 2 : 4) * s, Math.max(1, s >> 1), c(0x3b6a9a));
  }
}

/** One colour: a floor line with seams, and one landmark per stage (a moon, a mill). */
function paintMono(art: Canvas, b: Backdrop): void {
  const s = b.scale;
  const W = art.width;
  const floor = b.floorY;
  fillRect(art, 0, floor, W, s, ON);
  const every = b.stage === 1 ? 6 : 8;
  for (let wx = Math.floor(b.left / every) * every; (wx - b.left) * s < W; wx += every) dot(art, Math.round((wx - b.left) * s), floor + 2 * s, ON);
  if (b.stage === 1) {
    const mx = Math.round(W * 0.5);
    const top = Math.max(s, floor - 46 * s);
    for (const [dx, dy] of [
      [11, 6],
      [-11, -6],
      [6, -11],
      [-6, 11],
    ] as const) {
      stroke(art, mx, top, mx + dx * s, top + dy * s, 0.5, ON);
    }
  } else {
    const cx = W * 0.78;
    const cy = Math.max(4 * s, (floor - 26 * s) * 0.35);
    ellipse(art, cx, cy, 4 * s, 4 * s, ON);
    ellipse(art, cx, cy, 4 * s - 1, 4 * s - 1, OFF);
  }
}
