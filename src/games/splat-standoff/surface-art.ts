/**
 * Splat Standoff's picture: the pond at dusk, the two banks, the covers, the ducks and the pigment,
 * as half-block pixels. All of it is original art drawn here from simple shapes: reed bundles, bread
 * crates and an overturned rowboat for cover; ducks in swim goggles with a paint blaster and a
 * bandana in their crew's pigment. The near bank is drawn larger than the far one, so the pond has
 * depth.
 *
 * Shapes are measured in units: a cover is 13 × 8 units and a duck about 11 × 10. How many pixels a
 * unit is follows from the layout (surface-layout.ts), so a click finds the cover it was drawn on.
 */

import type { Color } from '../../engine/contracts/index.js';
import { hex } from '../../engine/contracts/index.js';
import { Pix, blend, c, noise } from '../../engine/util/pixkit.js';
import type { SplatLayout } from './surface-layout.js';

/** The two crews' pigments, by seat: round pink splats and spiky indigo ones (shape and brightness differ, not hue alone). */
export const PIGMENT: readonly Color[] = Object.freeze([hex('#F0409A'), hex('#4A46E8')]);
export const PIGMENT_LIGHT: readonly Color[] = Object.freeze([hex('#FF9CCB'), hex('#A9A7FF')]);

const DARK = c(0x17202c);
const WHITE = c(0xffffff);
const BODY: readonly (readonly [Color, Color, Color])[] = [
  [c(0xffd23f), c(0xdfa31c), c(0xffe88f)],
  [c(0xe9e4da), c(0xb9b2a8), c(0xffffff)],
];
const BEAK = c(0xff8a3d);
const BEAK_LOW = c(0xd4632a);
const LENS = c(0xdff3ff);
const STEEL = c(0x5c6b7d);
const STEEL_LIGHT = c(0x93a4b5);

const WOOD = c(0xb67e48);
const WOOD_DARK = c(0x7c5230);
const WOOD_LIGHT = c(0xe0b073);
const REED = c(0xd2bf64);
const REED_DARK = c(0xa08e3b);
const REED_HEAD = c(0x7a4e2c);
const BAND = c(0xf3e7b5);
const HULL = c(0xc8573f);
const HULL_DARK = c(0x8b3a2b);
const KEEL = c(0xefdcb2);

const POND = [c(0x35708f), c(0x2b6d92), c(0x24648a), c(0x1f5a80)] as const;
const GLINT = c(0x62aecb);
const GRASS = c(0x4b8b43);
const GRASS_DARK = c(0x3b7238);
const GRASS_LIGHT = c(0x65a352);
const FAR_GRASS = c(0x3b7a4b);
const HILL = c(0x2d5f58);
const HEDGE = c(0x22503f);
const HEDGE_LIGHT = c(0x2e6549);

/** The sky of a set: afternoon in its first round, dusk in its last. */
const DAY = [0xf6cf86, 0xf3b56e, 0xe8955f].map(c);
const DUSK = [0x3c3560, 0x74497a, 0xc4616a].map(c);

// ─── Where things are ────────────────────────────────────────────────────────────────────────────

/** One bank in pixels of the picture (its row 0 is the scene's first row). */
export interface Bank {
  readonly far: boolean;
  /** Pixels a unit. */
  readonly u: number;
  /** The rows of the bank. */
  readonly top: number;
  readonly bottom: number;
  /** Where the covers and the ducks stand. */
  readonly coverBase: number;
  readonly duckBase: number;
}

export function bankOf(lay: SplatLayout, far: boolean): Bank {
  const band = far ? lay.farBank : lay.nearBank;
  const top = (band.y - lay.scene.y) * 2;
  const px = band.height * 2;
  const wide = (lay.spotW - 1) / 13;
  const raw = Math.min(wide, px / (far ? 14 : 13)) * (far ? 0.9 : 1);
  // Half steps keep the shapes even; under one pixel a unit everything counts.
  const u = Math.min(4, raw >= 1 ? Math.floor(raw * 2) / 2 : Math.max(0.45, raw));
  const bottom = top + px;
  const coverBase = far ? bottom - Math.max(1, Math.round(1.2 * u)) : top + Math.round(8.6 * u);
  return { far, u, top, bottom, coverBase, duckBase: far ? coverBase : Math.min(bottom - 1, coverBase + Math.round(3.6 * u)) };
}

export const spotCentre = (lay: SplatLayout, spot: number): number => lay.spotX[spot]! + (lay.spotW >> 1);

// ─── The background ──────────────────────────────────────────────────────────────────────────────

/** Sky, hills, hedge, pond and grass, with the spots outside `lo`..`hi` under water. `late` 0–1: how near dusk it is; `few`: sixteen colours, no half tones. */
export function paintBackdrop(art: Pix, lay: SplatLayout, late: number, lo: number, hi: number, few = false): void {
  const far = bankOf(lay, true);
  const near = bankOf(lay, false);
  const w = art.width;
  const horizon = Math.max(far.top, far.coverBase - Math.round(6 * far.u));
  art.bands(far.top, horizon - far.top, few ? [DAY[0]!] : DAY.map((color, i) => blend(color, DUSK[i]!, late)));
  // The sun goes down behind the hills as the set goes on.
  if (horizon - far.top >= 5) art.ellipse(w * 0.78, far.top + 3 + (horizon - far.top) * (0.1 + late * 0.8), 3.2 * far.u, 3.2 * far.u, blend(c(0xfff2c2), c(0xff9a6a), late));
  // From the hills down nothing changes with the hour: a new round repaints the sky, not the window.
  for (let x = 0; x < w; x++) {
    const hill = 2.2 * far.u * (1 + Math.sin(x / (17 * far.u)) * 0.6 + Math.sin(x / (7.3 * far.u) + 1) * 0.3);
    art.rect(x, horizon - hill, 1, far.bottom - horizon + hill, HILL);
  }
  // The hedge: a row of round bushes.
  const step = Math.max(3, Math.round(4 * far.u));
  for (let i = 0; i * step < w + step; i++) {
    const r = (2 + noise(i, 3) * 1.4) * far.u;
    art.ellipse(i * step, horizon + 2.4 * far.u, step * 0.7, r, HEDGE);
    if (noise(i, 5) > 0.5) art.ellipse(i * step - far.u, horizon + 1.4 * far.u, far.u, 0.6 * far.u, HEDGE_LIGHT);
  }
  art.rect(0, horizon + 3 * far.u, w, far.bottom - horizon, HEDGE);
  const lawn = far.coverBase - Math.round(1.4 * far.u);
  art.rect(0, lawn, w, far.bottom - lawn, FAR_GRASS);
  // The pond, with the far bank's shadow on it.
  art.bands(far.bottom, near.top - far.bottom, POND);
  art.rect(0, far.bottom, w, 1, c(0x1c4d5c));
  // The near bank: a lit edge, tufts, a flower here and there.
  art.rect(0, near.top, w, near.bottom - near.top, GRASS);
  art.rect(0, near.top, w, 1, GRASS_DARK);
  for (let i = 0; i < (w * (near.bottom - near.top)) / 60; i++) {
    const x = Math.floor(noise(i, 11) * w);
    const y = near.top + 2 + Math.floor(noise(i, 12) * (near.bottom - near.top - 3));
    const kind = noise(i, 13);
    art.rect(x, y, kind < 0.5 ? 2 : 1, 1, kind < 0.62 ? GRASS_DARK : GRASS_LIGHT);
    if (kind > 0.94 && near.u >= 1.5) (art.rect(x, y - 1, 2, 2, c(0xf6e7b0)), art.set(x, y - 1, c(0xf2b84b)));
  }
  for (let spot = 0; spot < lay.spotX.length; spot++) {
    if (spot >= lo && spot <= hi) continue;
    const x0 = spot === 0 ? 0 : lay.spotX[spot]!;
    const x1 = spot === lay.spotX.length - 1 ? w : lay.spotX[spot]! + lay.spotW;
    art.rect(x0, lawn, x1 - x0, far.bottom - lawn, POND[0]);
    art.rect(x0, near.top, x1 - x0, near.bottom - near.top, POND[3]);
  }
}

/**
 * Sixteen colours have no dark green, brown or slate: grass, pond, hedge and crates would all come
 * out as one grey. There each takes a colour of its own.
 */
const SPARSE: ReadonlyMap<Color, Color> = new Map([
  ...[...POND, c(0x1c4d5c)].map((color) => [color, c(0x0000ee)] as const),
  ...[GRASS, FAR_GRASS].map((color) => [color, c(0x00cd00)] as const),
  ...[GRASS_DARK, GRASS_LIGHT, HEDGE, HEDGE_LIGHT, HILL].map((color) => [color, c(0x000000)] as const),
  [DAY[0]!, c(0x00cdcd)],
  [GLINT, c(0x00cdcd)],
  [WOOD, c(0x7f7f7f)],
  [WOOD_DARK, c(0x000000)],
  [WOOD_LIGHT, c(0xe5e5e5)],
  [REED, c(0xcdcd00)],
  [REED_DARK, c(0x000000)],
]);

/** Redraws the picture's in-between colours for a terminal of sixteen. */
export function toSixteen(art: Pix): void {
  for (let i = 0; i < art.data.length; i++) {
    const to = SPARSE.get(art.data[i]!);
    if (to !== undefined) art.data[i] = to;
  }
}

/** The light on the water at `tick`: short bright dashes that drift. */
export function paintWater(art: Pix, lay: SplatLayout, tick: number, few = false): void {
  const top = (lay.pond.y - lay.scene.y) * 2 + 2;
  const rows = lay.pond.height * 2 - 3;
  for (let y = 0; y < rows; y += 2) {
    const near = y / Math.max(1, rows);
    const gap = 13 + Math.round(near * 8);
    for (let i = 0; i * gap < art.width; i++) {
      if (noise(i, y) < 0.55) continue;
      const x = (i * gap + Math.floor(noise(y, i) * gap) + tick) % art.width;
      art.rect(x, top + y, 2 + Math.round(near * 2), 1, GLINT, few ? 1 : 0.75);
    }
  }
}

// ─── Covers ──────────────────────────────────────────────────────────────────────────────────────

/** Which cover stands on each spot (the same on both banks): reeds, a crate, a boat. */
const COVER_KIND: readonly number[] = [0, 1, 2, 1, 0];

/** The cover on `spot`: whole at 2 hit points, stained at 1, flattened and soaked at 0. `by` is the seat whose pigment hit it. */
export function drawCover(art: Pix, bank: Bank, cx: number, spot: number, hp: number, by: number): void {
  const u = bank.u;
  const base = bank.coverBase;
  const box = (x: number, y: number, w: number, h: number, color: Color): void => art.rect(Math.round(cx + x * u), Math.round(base + y * u), Math.max(1, Math.round(w * u)), Math.max(1, Math.round(h * u)), color);
  const kind = COVER_KIND[spot]!;
  art.ellipse(cx, base, 7.2 * u, Math.max(0.6, 0.9 * u), DARK, 0.3);
  if (hp <= 0) {
    // Flattened: a low heap in the cover's own colour, and the pigment that did it.
    const [main, low] = kind === 0 ? [REED, REED_DARK] : kind === 1 ? [WOOD, WOOD_DARK] : [HULL, HULL_DARK];
    box(-6.5, -1, 13, 1, low);
    box(-5, -1.8, 6, 0.9, main);
    box(1, -2.2, 4.6, 0.9, main);
    drawBlot(art, cx - u, base - 1.4 * u, 2 * u, by);
    return;
  }
  if (kind === 0) {
    for (let i = 0; i < 9; i++) {
      const tall = 7.2 + ((i * 7) % 4) * 0.45;
      box(-6.4 + i * 1.45, -tall, 1.3, tall, i % 2 === 0 ? REED : REED_DARK);
      if (i % 2 === 0) box(-6.3 + i * 1.45, -tall - 1.2, 1.1, 1.9, REED_HEAD);
    }
    box(-6.7, -4.6, 13.4, 1.3, BAND);
    box(-6.7, -3.5, 13.4, 0.5, REED_DARK);
  } else if (kind === 1) {
    box(-6.5, -7.6, 13, 7.6, WOOD);
    if (u >= 1.5) for (const y of [-5.4, -3.4, -1.6]) box(-6.5, y, 13, 0.4, blend(WOOD, WOOD_DARK, 0.5));
    if (u >= 1) art.line(cx - 5 * u, base - 1.4 * u, cx + 5 * u, base - 6.4 * u, WOOD_DARK, u * 0.35);
    box(-6.5, -7.6, 1.4, 7.6, WOOD_DARK);
    box(5.1, -7.6, 1.4, 7.6, WOOD_DARK);
    box(-6.5, -0.9, 13, 0.9, WOOD_DARK);
    box(-6.9, -8.3, 13.8, 1.2, WOOD_LIGHT);
  } else {
    // An overturned rowboat.
    const rows = Math.round(7.4 * u);
    for (let y = 0; y < rows; y++) {
      const half = 7.1 * u * Math.sqrt(Math.max(0, 1 - ((y + 0.5) / rows) ** 2.4));
      const at = y / rows;
      const color = at < 0.16 ? HULL_DARK : at > 0.5 && at < 0.68 ? KEEL : at > 0.86 ? blend(HULL, WHITE, 0.25) : HULL;
      art.rect(Math.round(cx - half), base - 1 - y, Math.round(half * 2), 1, color);
    }
  }
  if (hp === 1) {
    drawBlot(art, cx + 2.6 * u, base - 4.2 * u, 2.2 * u, by);
    if (u >= 1) art.line(cx - 3 * u, base - 6.8 * u, cx - 2 * u, base - 3.4 * u, DARK, 0, 0.7);
  }
}

// ─── Ducks ───────────────────────────────────────────────────────────────────────────────────────

export interface DuckPose {
  /** Blaster up: about to fire, or firing. */
  readonly aim?: boolean;
  /** Pressed down behind the cover. */
  readonly low?: boolean;
  readonly shut?: boolean;
  /** 0–1: how far pigment has spread over it (-1: clean). */
  readonly splat?: number;
  /** The seat that hit it. */
  readonly by?: number;
  /** All one colour: just hit. */
  readonly flash?: boolean;
}

/** A duck of crew `seat` standing at `base`, facing `f` (1 right, -1 left), `u` pixels a unit. */
export function drawDuck(art: Pix, cx: number, base: number, u: number, f: number, seat: number, o: DuckPose = {}): void {
  const [main0, low0, light0] = BODY[seat]!;
  const at = (color: Color): Color => (o.flash === true ? WHITE : color);
  const main = at(main0);
  const low = at(low0);
  const crew = at(PIGMENT[seat]!);
  const sink = o.low === true ? 1.2 * u : 0;
  const by = base - 3.2 * u + sink * 0.4;
  // Tail, body, wing.
  art.poly([[cx - f * 3.6 * u, by - 1.2 * u], [cx - f * 7 * u, by - 3 * u], [cx - f * 5 * u, by + 0.8 * u]], low);
  art.ellipse(cx - f * 0.7 * u, by, 5 * u, 3.1 * u - sink * 0.3, main);
  art.ellipse(cx - f * 0.2 * u, by + 1.7 * u, 4 * u, 1.3 * u, low);
  // Neck and head.
  const hx = cx + f * 2.3 * u;
  const hy = base - 8 * u + sink;
  art.ellipse(cx + f * 1.9 * u, (hy + by) / 2 + 0.6 * u, 2 * u, 2.4 * u, main);
  art.ellipse(hx, hy, 2.7 * u, 2.5 * u, main);
  if (u >= 1.5) art.ellipse(hx - f * 0.8 * u, hy - 1.3 * u, 1 * u, 0.6 * u, at(light0));
  // Beak.
  const bw = Math.max(1, Math.round(2.5 * u));
  const bx = f > 0 ? Math.round(hx + 2.2 * u) : Math.round(hx - 2.2 * u) - bw + 1;
  art.rect(bx, Math.round(hy + 0.1 * u), bw, Math.max(1, Math.round(0.8 * u)), at(BEAK));
  if (u >= 1) art.rect(f > 0 ? bx : bx + Math.round(0.6 * u), Math.round(hy + 0.9 * u), bw - Math.round(0.6 * u), Math.max(1, Math.round(0.6 * u)), at(BEAK_LOW));
  // Goggles: a strap round the head and one big lens.
  if (u >= 1.5) art.rect(Math.round(hx - 2.7 * u), Math.round(hy - 0.9 * u), Math.round(5.2 * u), Math.max(1, Math.round(0.6 * u)), at(DARK));
  if (u >= 1.5) art.ellipse(hx + f * 1.2 * u, hy - 0.6 * u, 1.3 * u, 1.2 * u, at(DARK));
  const eye = u < 0.8 ? 1 : Math.max(2, Math.round(u));
  const ex = Math.round(hx + f * (u < 1.5 ? 0.7 : 1.2) * u - eye / 2);
  const ey = Math.round(hy - 1.1 * u);
  if (eye > 1) art.rect(ex, ey, eye, eye, at(o.shut === true ? low0 : LENS));
  if (o.shut !== true) art.rect(ex + (f > 0 ? eye - (eye >> 1 || 1) : 0), ey + (u >= 1.5 ? 1 : 0), eye >> 1 || 1, eye >> 1 || 1, at(DARK));
  // The crew's bandana, knotted behind the neck.
  const ny = hy + 2 * u;
  art.rect(Math.round(cx + f * 1.9 * u - 2.4 * u), Math.round(ny), Math.round(4.8 * u), Math.max(1, Math.round(1.1 * u)), crew);
  if (u >= 1) art.poly([[cx - f * 0.3 * u, ny], [cx - f * 2.8 * u, ny + 0.2 * u], [cx - f * 1.8 * u, ny + 1.9 * u]], crew);
  // The blaster: slung low, or up with its tank of pigment showing.
  const wx = cx + f * 0.4 * u;
  const wy = by - 0.4 * u;
  if (o.aim === true) {
    const mx = cx + f * 6.2 * u;
    const my = base - 7.2 * u + sink;
    art.line(wx, wy - 0.4 * u, mx, my, at(STEEL), 0.55 * u);
    art.line(wx + f * u, wy - 1.4 * u, wx + f * 3 * u, wy - 2.7 * u, at(STEEL_LIGHT), 0.3 * u);
    art.ellipse(wx + f * 1.6 * u, wy + 0.2 * u, 1.2 * u, 1.1 * u, crew);
  } else if (u >= 1) {
    art.line(cx - f * 2.4 * u, by + 0.6 * u, cx + f * 3.6 * u, by + 0.9 * u, at(STEEL), 0.45 * u);
    art.ellipse(cx + f * 0.4 * u, by + 1.4 * u, 1 * u, 0.8 * u, crew);
  }
  art.ellipse(cx - f * 1.6 * u, by - 0.4 * u, 2.5 * u, 1.6 * u, low);
  if (o.splat !== undefined && o.splat >= 0) {
    drawBlot(art, cx - f * 0.2 * u, by - 0.8 * u, 2.6 * u * o.splat, o.by ?? 1 - seat);
    drawBlot(art, hx - f * 0.9 * u, hy - 0.8 * u, 1.5 * u * o.splat, o.by ?? 1 - seat);
  }
}

/** Where the blaster's mouth is, for a duck at (`cx`, `base`). */
export function muzzle(cx: number, base: number, u: number, f: number): readonly [number, number] {
  return [cx + f * 6.6 * u, base - 7.6 * u];
}

// ─── Pigment ─────────────────────────────────────────────────────────────────────────────────────

/** A blot of `seat`'s pigment: seat 0 round with round drops, seat 1 a spiky star. */
export function drawBlot(art: Pix, x: number, y: number, r: number, seat: number): void {
  if (r <= 0) return;
  const color = PIGMENT[seat]!;
  if (r < 1) {
    art.rect(x, y, 1, 1, color);
    return;
  }
  if (seat === 0) {
    art.ellipse(x, y, r, r * 0.9, color);
    for (let i = 0; i < 6; i++) {
      const a = i * 1.05 + 0.4;
      art.ellipse(x + Math.cos(a) * r * 1.25, y + Math.sin(a) * r * 1.1, r * 0.34, r * 0.34, color);
    }
  } else {
    for (let i = 0; i < 4; i++) {
      const a = i * (Math.PI / 4) + 0.2;
      const reach = r * (i % 2 === 0 ? 1.7 : 1.35);
      art.line(x - Math.cos(a) * reach, y - Math.sin(a) * reach, x + Math.cos(a) * reach, y + Math.sin(a) * reach, color, r * 0.18);
    }
    art.poly([[x - r, y], [x, y - r], [x + r, y], [x, y + r]], color);
  }
  if (r >= 2) art.ellipse(x - r * 0.35, y - r * 0.35, r * 0.3, r * 0.25, PIGMENT_LIGHT[seat]!);
}

/** A splat as it happens: `age` in steps since it landed; it bursts, throws drops, and fades out of the air. */
export function drawBurst(art: Pix, x: number, y: number, u: number, seat: number, age: number, wide = 1): void {
  const grow = Math.min(1, (age + 1) / 4);
  if (age < 9) drawBlot(art, x, y, 3.2 * u * grow, seat);
  if (age > 22) return;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * 2 * Math.PI + noise(i, seat);
    const speed = (0.55 + noise(i, 7) * 0.6) * u * wide;
    const dx = Math.cos(a) * speed * age;
    const dy = Math.sin(a) * speed * 0.7 * age + 0.035 * u * age * age;
    const size = Math.max(1, Math.round((1.3 - age / 22) * u * (0.5 + noise(i, 9))));
    art.rect(x + dx, y + dy, size, size, i % 3 === 0 ? PIGMENT_LIGHT[seat]! : PIGMENT[seat]!);
  }
}

/** A pellet in the air (`r` its radius), with a tail behind it. */
export function drawPellet(art: Pix, x: number, y: number, dx: number, dy: number, r: number, seat: number): void {
  for (let i = 4; i >= 1; i--) art.ellipse(x - dx * i, y - dy * i, Math.max(0.3, r * (1 - i * 0.2)), Math.max(0.3, r * (1 - i * 0.2)), PIGMENT[seat]!, 0.55 - i * 0.1);
  art.ellipse(x, y, r, r, PIGMENT[seat]!);
  art.rect(x - r * 0.4, y - r * 0.5, Math.max(1, r * 0.6), Math.max(1, r * 0.6), WHITE);
}

/** The aim: a ring with four ticks around the far cover, breathing with `beat` (0–1). */
export function drawAim(art: Pix, x: number, y: number, u: number, beat: number, seat: number): void {
  const color = PIGMENT_LIGHT[seat]!;
  const rx = (7.6 + beat * 0.7) * u;
  const ry = (5.4 + beat * 0.7) * u;
  const arm = Math.max(2, Math.round(2.4 * u));
  const thick = u >= 1.4 ? 2 : 1;
  const x0 = Math.round(x - rx);
  const x1 = Math.round(x + rx);
  const y0 = Math.round(y - ry);
  const y1 = Math.round(y + ry);
  for (const [cx, sx] of [[x0, 1], [x1, -1]] as const) {
    for (const [cy, sy] of [[y0, 1], [y1, -1]] as const) {
      art.rect(sx > 0 ? cx : cx - arm + 1, sy > 0 ? cy : cy - thick + 1, arm, thick, color);
      art.rect(sx > 0 ? cx : cx - thick + 1, sy > 0 ? cy : cy - arm + 1, thick, arm, color);
    }
  }
}

/** The way a shot would go: dots from my duck to the target, straight, or over the pond in an arc. */
export function drawPath(art: Pix, from: readonly [number, number], to: readonly [number, number], lift: number, phase: number, seat: number, size: number): void {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const n = Math.max(4, Math.round(long / (4 + size * 2)));
  for (let i = 0; i < n; i++) {
    const t = (i + phase) / n;
    art.rect(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t - Math.sin(Math.PI * t) * lift, size, size, PIGMENT_LIGHT[seat]!, 0.9);
  }
}

// ─── Icons ───────────────────────────────────────────────────────────────────────────────────────

const ICONS: Readonly<Record<string, readonly string[]>> = {
  feather: ['...##', '..##+', '.###.', '.#+#.', '#+#..', '+....'],
  pellet: ['.##.', '#+##', '####', '.##.'],
  charge: ['..##', '.##.', '####', '..#.', '.#..'],
  shoot: ['.........', '######.#.', '#+####.##', '.##....#.', '.##......'],
  brace: ['#######', '#+++++#', '#+++++#', '.#+++#.', '...#...'],
  reload: ['..###...', '.#...#..', '#...###.', '#....#..', '.####...'],
  lob: ['...###...', '..#...#..', '.#.....#.', '#.....###', '.......#.'],
  lock: ['......#', '.....##', '#...##.', '##.##..', '.###...'],
};

/** A small picture: `#` in `color`, `+` in `light`. Returns its width. */
export function drawIcon(art: Pix, name: string, x: number, y: number, color: Color, light: Color, k = 1): number {
  const rows = ICONS[name]!;
  rows.forEach((row, r) => {
    for (let q = 0; q < row.length; q++) if (row[q] !== '.') art.rect(x + q * k, y + r * k, k, k, row[q] === '#' ? color : light);
  });
  return rows[0]!.length * k;
}
