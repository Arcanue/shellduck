/**
 * The pond: the living backdrop of the hub's screens. Sky by the time of day, hills, water that
 * glints, reeds that sway, lily pads, fireflies at night. A pure function of the canvas, the palette
 * and the clock; positions come from `noise`, so nothing is stored and every size has its own pond.
 */

import { blend, noise, type PixelPainter } from '../../../tui/pixel/index.js';
import type { PondPalette } from './palette.js';

export interface PondOptions {
  /** The waterline as a part of the height (default 0.46). */
  readonly horizon?: number;
  /** Ms on the scene clock (0: a still picture). */
  readonly t: number;
  /** Moves the scenery sideways, in pixels at the near shore (parallax while the player browses). */
  readonly pan?: number;
  /** Pull the whole picture towards the deep colour, 0..1 (behind text-heavy screens). */
  readonly dim?: number;
  readonly reeds?: boolean;
}

/** The waterline's pixel row. */
export function waterline(height: number, horizon = 0.46): number {
  return Math.max(2, Math.round((height * horizon) / 2) * 2);
}

const wrap = (v: number, n: number): number => ((v % n) + n) % n;

/** Draws the pond over the whole canvas. */
export function drawPond(p: PixelPainter, c: PondPalette, o: PondOptions): void {
  const w = p.width;
  const h = p.height;
  const t = o.t;
  const pan = o.pan ?? 0;
  const hz = waterline(h, o.horizon);
  // Behind a page of text the sun shines less, also where the scene is not dimmed as a whole.
  const orb = c.few && (o.dim ?? 0) > 0 ? c.fit(blend(c.orb, c.deep, 0.55)) : c.orb;
  p.gradient(0, 0, w, hz, c.sky, 4, !c.few);

  // Sky: stars and a moon at night, else a sun, and slow clouds.
  if (c.phase === 'night' || c.phase === 'dusk') {
    const count = Math.round((w * hz) / (c.phase === 'night' ? 150 : 420));
    for (let i = 0; i < count; i++) {
      // In the upper half of its cell: words lie on the lower one, so no letter ever stands on a star.
      const y = Math.floor((noise(i, 2) ** 1.4 * hz * 0.8) / 2) * 2;
      const twinkle = noise(i, 3) > 0.82 ? 0.5 + 0.5 * Math.sin(t / 900 + i) : 1;
      p.set(wrap(Math.floor(noise(i, 1) * w - pan * 0.08), w), y, c.star, (0.25 + 0.55 * noise(i, 4)) * twinkle);
    }
  }
  const r = Math.max(3, Math.min(7, Math.round(Math.min(w / 20, hz / 7))));
  const ox = Math.round(w * (c.phase === 'dawn' ? 0.1 : 0.9) - pan * 0.12);
  const oy = c.phase === 'night' ? Math.round(hz * 0.3) : c.phase === 'day' ? Math.round(hz * 0.26) : Math.round(hz * 0.78);
  p.disc(ox, oy, r * 1.9, orb, 0.07);
  p.disc(ox, oy, r * 1.4, orb, 0.1);
  p.disc(ox, oy, r, orb);
  if (c.phase === 'night') {
    p.disc(ox - r * 0.35, oy - r * 0.2, Math.max(1, r * 0.22), c.orbShade);
    p.disc(ox + r * 0.3, oy + r * 0.35, Math.max(1, r * 0.3), c.orbShade);
    p.disc(ox + r * 0.35, oy - r * 0.45, Math.max(1, r * 0.14), c.orbShade);
  }
  const clouds = Math.max(2, Math.round(w / 60));
  for (let i = 0; i < clouds; i++) {
    const cw = 14 + Math.floor(noise(i, 11) * 18);
    const x = wrap(noise(i, 10) * (w + 60) + (t / 1000) * (0.5 + noise(i, 13) * 0.6) - pan * 0.2, w + 60) - 40;
    const y = Math.round(hz * (0.14 + 0.4 * noise(i, 12)));
    p.rect(x, y, cw, 2, c.cloud, 0.5);
    p.rect(x + cw * 0.2, y - 2, cw * 0.45, 2, c.cloud, 0.5);
    p.rect(x + cw * 0.35, y + 2, cw * 0.5, 1, c.cloud, 0.3);
  }

  // Two ranges of hills, the nearer with a tree line.
  for (let x = 0; x < w; x++) {
    const a = x + pan * 0.25;
    const far = hz * (0.13 + 0.07 * Math.sin(a / 23) + 0.05 * Math.sin(a / 11 + 2));
    p.vline(x, hz - far, far, c.hillFar);
    const b = x + pan * 0.45;
    const tree = noise(Math.floor(b / 2), 21) * hz * 0.045;
    const near = hz * (0.055 + 0.035 * Math.sin(b / 31 + 1)) + tree;
    p.vline(x, hz - near, near, c.hillNear);
  }

  // Water, with the light of the sky's orb broken across it.
  const wh = h - hz;
  p.gradient(0, hz, w, wh, c.water, 4, !c.few);
  p.hline(0, hz, w, c.glint, 0.35);
  for (let row = 1; row < wh; row += 2) {
    const depth = row / wh;
    const span = r * (0.7 + depth * 1.6) * (0.55 + 0.45 * noise(row, Math.floor(t / 420)));
    if (noise(row, 31) > 0.25) p.hline(Math.round(ox - span + 2 * Math.sin(t / 700 + row)), hz + row, Math.round(span * 2), c.orb, 0.3 * (1 - depth) ** 1.5);
  }
  const glints = Math.round((w * wh) / 190);
  for (let i = 0; i < glints; i++) {
    const depth = noise(i, 41) ** 1.3;
    const y = hz + 2 + Math.floor(depth * (wh - 3));
    const life = Math.sin(t / 1300 + noise(i, 42) * 40);
    if (life < 0.15) continue;
    const len = 2 + Math.round(depth * 7);
    const x = wrap(noise(i, 43) * w - pan * (0.4 + depth * 0.6), w + 10) - 5;
    p.hline(Math.round(x), y, len, c.glint, 0.12 + 0.3 * life * (1 - depth * 0.5));
  }

  // Lily pads on the near water.
  const pads = Math.max(2, Math.round(w / 34));
  for (let i = 0; i < pads; i++) {
    const depth = 0.3 + 0.62 * noise(i, 51);
    const x = Math.round(wrap(noise(i, 52) * w * 1.1 - pan * (0.4 + depth * 0.6), w + 24) - 12);
    const y = Math.round(hz + depth * wh);
    const rx = 2 + Math.round(depth * 4);
    p.ellipse(x, y + 1, rx, 1.2 + depth, c.padDark);
    p.ellipse(x, y, rx, 1 + depth, c.pad);
    p.set(x + 1, y, c.padDark);
    if (noise(i, 53) > 0.55) {
      p.rect(x - 1, y - 2, 2, 2, c.flower);
      p.set(x - 2, y - 1, c.flower, 0.8);
      p.set(x + 1, y - 1, c.flower, 0.8);
    }
  }

  if (o.reeds !== false) {
    const clump = Math.max(5, Math.round(w / 18));
    for (let side = 0; side < 2; side++) {
      for (let i = 0; i < clump; i++) {
        const k = i / clump;
        const x0 = side === 0 ? k * clump * 1.5 - pan * 0.6 : w - 1 - k * clump * 1.5 - pan * 0.6;
        const height = h * (0.2 + 0.26 * noise(i, 61 + side)) * (1 - k * 0.55);
        const sway = Math.sin(t / 1500 + i * 0.7 + side) * (1.2 + noise(i, 63));
        const color = noise(i, 64) > 0.45 ? c.reed : c.reedDark;
        const lean = side === 0 ? 1.5 : -1.5;
        for (let s = 0; s <= height; s++) {
          const f = s / height;
          p.set(x0 + (sway + lean) * f * f, h - 1 - s, color);
        }
        if (noise(i, 65) > 0.6) p.rect(Math.round(x0 + sway + lean), Math.round(h - 1 - height - 3), 1, 5, c.head);
      }
    }
  }

  if (c.phase === 'night' || c.phase === 'dusk') {
    const flies = Math.round(w / 22);
    for (let i = 0; i < flies; i++) {
      const glow = Math.sin(t / 620 + i * 2.1);
      if (glow < 0.1) continue;
      const x = noise(i, 71) * w + 6 * Math.sin(t / 2600 + i);
      const y = hz * 0.75 + noise(i, 72) * wh * 0.7 + 4 * Math.sin(t / 1900 + i * 1.7);
      p.set(x, y, c.firefly, glow * 0.9);
    }
  }
  if (o.dim !== undefined && o.dim > 0 && !c.few) p.fill(c.deep, o.dim);
}

/** Rings that spread on the water and fade (`age` 0..1). */
export function drawRipple(p: PixelPainter, c: PondPalette, x: number, y: number, age: number, reach = 16): void {
  if (age <= 0 || age >= 1) return;
  p.ring(x, y, 2 + age * reach, 1 + age * reach * 0.28, c.glint, (1 - age) * 0.8);
  if (age > 0.25) p.ring(x, y, 1 + (age - 0.25) * reach, 0.6 + (age - 0.25) * reach * 0.28, c.glint, (1 - age) * 0.5);
}

export { blend };
