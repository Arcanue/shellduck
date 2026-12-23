/**
 * The world in pixels: sky gradient, stars, sun and moon, god rays, aurora, shooting stars, two cloud
 * layers, mountains, hills with pines and lanterns, crystal spires, the mossy brick ground, particles
 * and Cinder. Ported from the legacy render.ts, painting into the framebuffer (surface-render-fb.ts)
 * through the layout's camera (surface-render-layout.ts) instead of a window-sized world.
 *
 * Everything here reads the state and the layout and writes only the framebuffer. Animation runs on
 * the world clock (`sim.t`, advanced by `step`), so a replay draws the same frames; under reduced
 * motion the backdrop stops drifting and twinkling (`WorldLook.bgT`, `bgScrollPx`).
 *
 * Previews (`WorldLook.still`, attract mode) also hold the ground and the spires' shimmer still: a
 * picker preview must stay near FRAME_BUDGETS.hubIdle (4 KB a frame), and a drifting backdrop, a
 * scrolling brick ground and pulsing crystal cores repaint most of the picture every frame. The
 * spires and Cinder still move, so the preview plays the game.
 */

import { PILLAR_W, TIP_H, type Pillar, type State } from './logic.js';
import type { Particle } from './module-fx.js';
import type { HopperState } from './module-state.js';
import type { Pal, Sky } from './palette.js';
import * as paletteModule from './palette.js';
import * as fbModule from './surface-render-fb.js';
import type { FrameBuffer } from './surface-render-fb.js';
import type { HopperLayout } from './surface-render-layout.js';
import { pipRadiusPx, worldX, worldY } from './surface-render-layout.js';

// Copied once: vitest turns every read of an imported binding into a getter call, which matters in
// these per-pixel loops (render/surface.ts explains). Bundled builds are unaffected.
const { BRASS, CRYSTALS, EMBER_RAMP, PIP, h01, hash2, moonAt, noise, ramp, smooth, sunAt } = paletteModule;
const { M_CLOUD, M_GROUND, M_HILL, M_MOUNT, M_PILLAR, M_PIP, M_SKY, M_SUN, blendPx, mix, setPx } = fbModule;

/** What a frame of the world looks like, beyond the state itself. */
export interface WorldLook {
  /** World clock for things that move with the game (spires, ground gems, Cinder). */
  readonly t: number;
  /** Clock for the backdrop (clouds, rays, aurora, stars); frozen at 0 under reduced motion. */
  readonly bgT: number;
  readonly sky: Sky;
  /** Eased sky stage (sun and moon positions). */
  readonly skyK: number;
  /** Distance scrolled, in pixels, for the backdrop (0 under reduced motion) and for the ground. */
  readonly bgScrollPx: number;
  readonly scrollPx: number;
  /** A preview: the ground stays put and the spires do not shimmer (only what plays moves). */
  readonly still?: boolean;
}

/** Spires grow in for this long when they appear inside the view. */
const RISE_S = 0.5;

// ─── Sky ─────────────────────────────────────────────────────────────────────────────────────────

function paintSky(f: FrameBuffer, pxH: number, sky: Sky, t: number, starOff: number): void {
  const { pal, night } = sky;
  const w = f.w;
  for (let y = 0; y < pxH && y < f.h; y++) {
    const v = y / Math.max(1, pxH - 1);
    const c = v < 0.55 ? mix(pal.top, pal.mid, smooth(v / 0.55)) : mix(pal.mid, pal.hor, smooth((v - 0.55) / 0.45));
    f.px.fill(c, y * w, y * w + w);
  }
  if (night <= 0.05) return;
  const so = Math.floor(starOff);
  const rows = pxH * 0.7;
  for (let y = 0; y < rows; y++) {
    const fade = 1 - y / rows;
    for (let x = 0; x < w; x++) {
      const hh = hash2(x + so, y * 7 + 3);
      if (hh % 47 !== 0) continue;
      const tw = 0.55 + 0.45 * Math.sin(t * (1.5 + (hh % 7) * 0.4) + (hh % 100));
      blendPx(f, x, y, hh & 1 ? 0xffffff : 0xcfe0ff, night * tw * (0.5 + 0.5 * fade));
    }
  }
}

/** How much of a sunset the eased sky stage is (peaks at stage 1). */
function sunsetness(k: number): number {
  const kk = ((k % 4) + 4) % 4;
  return Math.max(0, 1 - Math.abs(kk - 1) * 1.4);
}

function paintBodies(f: FrameBuffer, pxH: number, k: number, sky: Sky): void {
  const W = f.w;
  const dusk = sunsetness(k);
  const sun = sunAt(k);
  const sx = sun.x * W;
  const sy = sun.y * pxH;
  const sr = Math.max(2.2, sun.r * pxH);
  if (sy - sr * 3 < pxH) {
    const g = sr * 3;
    const disc = mix(sky.pal.sun, 0xff7a3a, dusk * 0.6);
    for (let y = Math.max(0, Math.floor(sy - g)); y <= sy + g && y < pxH; y++) {
      for (let x = Math.max(0, Math.floor(sx - g)); x <= sx + g && x < W; x++) {
        const dx = x + 0.5 - sx;
        const dy = y + 0.5 - sy;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d <= sr) {
          if (dusk > 0.4 && dy > sr * 0.15 && Math.floor(dy + sr) % 3 === 0) continue; // sunset bands
          setPx(f, x, y, mix(0xfffbe6, disc, (y + 0.5 - (sy - sr)) / (2 * sr)), M_SUN);
        } else if (d < g) {
          const a = 1 - (d - sr) / (g - sr);
          blendPx(f, x, y, sky.pal.sunGlow, a * a * 0.55);
        }
      }
    }
  }
  const moon = moonAt(k);
  const mx = moon.x * W;
  const my = moon.y * pxH;
  const mr = Math.max(2.2, moon.r * pxH);
  if (my - mr * 3 >= pxH) return;
  const g = mr * 3;
  for (let y = Math.max(0, Math.floor(my - g)); y <= my + g && y < pxH; y++) {
    for (let x = Math.max(0, Math.floor(mx - g)); x <= mx + g && x < W; x++) {
      const dx = x + 0.5 - mx;
      const dy = y + 0.5 - my;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d <= mr) {
        const cx = x + 0.5 - (mx + mr * 0.5);
        const cy = y + 0.5 - (my - mr * 0.3);
        if (Math.sqrt(cx * cx + cy * cy) < mr * 0.92) blendPx(f, x, y, 0xf3efd8, 0.1);
        else setPx(f, x, y, hash2(x - Math.floor(mx), y - Math.floor(my)) % 7 === 0 ? 0xd8d2b4 : 0xf6f2dc, M_SUN);
      } else if (d < g) {
        const a = 1 - (d - mr) / (g - mr);
        blendPx(f, x, y, 0x8fa8ff, a * a * 0.3);
      }
    }
  }
}

/** Soft light shafts fanning out from the sun across sky, clouds and (fainter) mountains. */
function paintRays(f: FrameBuffer, pxH: number, k: number, sky: Sky, t: number): void {
  const day = 1 - sky.night;
  if (day < 0.2) return;
  const sun = sunAt(k);
  const sx = sun.x * f.w;
  const sy = sun.y * pxH;
  if (sy > pxH * 1.1) return;
  const dusk = sunsetness(k);
  const col = mix(0xfff6d6, 0xffb06a, dusk);
  const reach = Math.sqrt(f.w * f.w + pxH * pxH) * 0.8;
  const strength = 0.13 * day + 0.1 * dusk;
  const drift = t * 0.15;
  for (let y = 0; y < pxH; y++) {
    const dy = y + 0.5 - sy;
    const row = y * f.w;
    for (let x = 0; x < f.w; x++) {
      const m = f.mask[row + x];
      if (m !== M_SKY && m !== M_CLOUD && m !== M_MOUNT) continue;
      const dx = x + 0.5 - sx;
      const b = (noise((Math.atan2(dy, dx) + Math.PI) * 7 + drift, 61) - 0.5) / 0.5;
      if (b <= 0) continue;
      const fall = 1 - Math.sqrt(dx * dx + dy * dy) / reach;
      if (fall <= 0) continue;
      blendPx(f, x, y, col, strength * b * fall * (m === M_MOUNT ? 0.45 : 1));
    }
  }
}

/** Night aurora: drifting curtains, violet at the top, bright green along the lower hem. */
function paintAurora(f: FrameBuffer, pxH: number, sky: Sky, t: number, off: number): void {
  const n = (sky.night - 0.45) / 0.55;
  if (n <= 0) return;
  for (let x = 0; x < f.w; x++) {
    const wx = x + off;
    const hem = pxH * (0.2 + 0.12 * noise(wx * 0.03 + t * 0.06, 81));
    const tall = pxH * (0.12 + 0.1 * noise(wx * 0.05 - t * 0.09, 82));
    const curtain = 0.35 + 0.65 * noise(wx * 0.25 - t * 0.7, 83);
    const top = hem - tall;
    for (let y = Math.max(0, Math.floor(top)); y < Math.min(pxH, hem + 2); y++) {
      if (f.mask[y * f.w + x] !== M_SKY) continue;
      const v = (y - top) / Math.max(1, tall);
      const shape = y <= hem ? Math.pow(Math.max(0, v), 1.6) : 1 - (y - hem) / 2;
      if (shape <= 0) continue;
      blendPx(f, x, y, mix(0xa86bff, 0x5cffb0, Math.min(1, v * 1.25)), 0.42 * n * shape * curtain);
    }
  }
}

/** Now and then a shooting star streaks across the night sky. */
function paintShootingStar(f: FrameBuffer, pxH: number, sky: Sky, t: number): void {
  if (sky.night < 0.6) return;
  const P = 2.6;
  const idx = Math.floor(t / P);
  const ph = t - idx * P;
  if (ph > 0.75 || h01(idx, 91) < 0.3) return;
  const sx = f.w * (0.4 + 0.6 * h01(idx, 92));
  const sy = pxH * (0.03 + 0.25 * h01(idx, 93));
  const v = Math.max(60, f.w * 0.9);
  const hx = sx - ph * v;
  const hy = sy + ph * v * 0.3;
  const fade = ph < 0.08 ? ph / 0.08 : 1 - (ph - 0.08) / 0.67;
  const len = 14;
  for (let i = 0; i < len; i++) {
    const x = Math.round(hx + i);
    const y = Math.round(hy - i * 0.3);
    if (x < 0 || y < 0 || x >= f.w || y >= pxH || f.mask[y * f.w + x] !== M_SKY) continue;
    blendPx(f, x, y, i < 2 ? 0xffffff : 0xcfe0ff, sky.night * fade * (1 - i / len));
  }
}

// ─── Clouds, mountains, hills ────────────────────────────────────────────────────────────────────

interface CloudLayer {
  readonly par: number;
  readonly drift: number;
  readonly slot: number;
  readonly yMin: number;
  readonly yMax: number;
  readonly sMin: number;
  readonly sMax: number;
  readonly seed: number;
  readonly alpha: number;
  readonly density: number;
}

const FAR_CLOUDS: CloudLayer = { par: 0.12, drift: 1.2, slot: 0.95, yMin: 0.08, yMax: 0.4, sMin: 0.035, sMax: 0.06, seed: 31, alpha: 0.55, density: 0.75 };
const NEAR_CLOUDS: CloudLayer = { par: 0.45, drift: 2.5, slot: 1.35, yMin: 0.14, yMax: 0.58, sMin: 0.06, sMax: 0.1, seed: 47, alpha: 0.92, density: 0.62 };

/** A cloud is the union of these puffs: `[dx, dy, r]` in units of its size. */
const PUFFS: readonly (readonly [number, number, number])[] = [
  [-1.45, 0.2, 0.72],
  [-0.6, -0.3, 1.0],
  [0.35, -0.5, 1.12],
  [1.3, 0.05, 0.8],
  [0.0, 0.25, 0.9],
];

function insideCloud(x: number, y: number, cx: number, cy: number, sz: number, flat: number): boolean {
  if (y > flat) return false;
  for (const [dx, dy, r] of PUFFS) {
    const ddx = x - (cx + dx * sz * 1.25);
    const ddy = y - (cy + dy * sz);
    if (ddx * ddx + ddy * ddy <= r * r * sz * sz) return true;
  }
  return false;
}

function paintClouds(f: FrameBuffer, pxH: number, L: CloudLayer, scrollPx: number, t: number, pal: Pal): void {
  const slot = pxH * L.slot;
  const off = scrollPx * L.par + t * L.drift;
  const i0 = Math.floor(off / slot) - 1;
  const i1 = Math.floor((off + f.w) / slot) + 1;
  for (let i = i0; i <= i1; i++) {
    if (h01(i, L.seed) > L.density) continue;
    const cx = i * slot + h01(i, L.seed + 1) * slot * 0.45 - off;
    const cy = pxH * (L.yMin + (L.yMax - L.yMin) * h01(i, L.seed + 2));
    const sz = pxH * (L.sMin + (L.sMax - L.sMin) * h01(i, L.seed + 3));
    const flat = cy + sz * 0.42;
    const topY = cy - sz * 1.62;
    for (let y = Math.max(0, Math.floor(topY)); y <= flat && y < pxH; y++) {
      for (let x = Math.max(0, Math.floor(cx - sz * 2.9)); x <= cx + sz * 2.9 && x < f.w; x++) {
        if (!insideCloud(x + 0.5, y + 0.5, cx, cy, sz, flat)) continue;
        const v = (y + 0.5 - topY) / (flat - topY);
        let c = mix(pal.cloud, pal.cloudShade, smooth((v - 0.35) / 0.6));
        if (!insideCloud(x + 0.5, y - 0.5, cx, cy, sz, flat)) c = mix(c, 0xffffff, 0.45);
        if (L.alpha >= 1) setPx(f, x, y, c, M_CLOUD);
        else {
          blendPx(f, x, y, c, L.alpha);
          f.mask[y * f.w + x] = M_CLOUD;
        }
      }
    }
  }
}

function mountainHeight(x: number, off: number, sc: number, pxH: number): number {
  const mx = (x + off) / sc;
  const ridge = 1 - Math.abs(2 * noise(mx, 11) - 1);
  return pxH * (0.16 + 0.27 * Math.pow(ridge, 1.6) + 0.07 * noise(mx * 2.9, 12));
}

function paintMountains(f: FrameBuffer, pxH: number, scrollPx: number, pal: Pal): void {
  const sc = pxH * 0.42;
  const off = scrollPx * 0.08;
  const snowLine = pxH * 0.62;
  let prev = mountainHeight(-1, off, sc, pxH);
  let h = mountainHeight(0, off, sc, pxH);
  for (let x = 0; x < f.w; x++) {
    const next = mountainHeight(x + 1, off, sc, pxH);
    const top = Math.round(pxH - h);
    const lit = (next < h || prev < h) && next <= prev;
    const snowTo = top + Math.max(1, (snowLine - top) * 0.55);
    for (let y = Math.max(0, top); y < pxH; y++) {
      let c = lit ? pal.mountLit : pal.mount;
      if (top < snowLine && y < snowTo) c = lit ? pal.snow : mix(pal.snow, pal.mount, 0.35);
      c = mix(c, pal.hor, ((y - top) / Math.max(1, pxH - top)) * 0.35); // haze near the foot
      setPx(f, x, y, c, M_MOUNT);
    }
    prev = h;
    h = next;
  }
}

let hillTops = new Int32Array(0);

function paintHills(f: FrameBuffer, pxH: number, scrollPx: number, sky: Sky, t: number): void {
  const { pal, night } = sky;
  const sc = pxH * 0.3;
  const off = scrollPx * 0.3;
  if (hillTops.length < f.w) hillTops = new Int32Array(f.w);
  const tops = hillTops;
  const crest = mix(pal.hillLit, pal.hill, 0.5);
  for (let x = 0; x < f.w; x++) {
    const hx = (x + off) / sc;
    const top = Math.round(pxH - pxH * (0.07 + 0.12 * noise(hx, 21) + 0.04 * noise(hx * 2.3, 22)));
    tops[x] = top;
    for (let y = Math.max(0, top); y < pxH; y++) {
      const c = y === top ? pal.hillLit : y === top + 1 ? crest : mix(pal.hill, pal.hillDark, (y - top) / Math.max(1, pxH - top));
      setPx(f, x, y, c, M_HILL);
    }
  }
  // Pine trees and, at night, lantern windows.
  const o = Math.floor(off);
  const tall = Math.max(2, Math.round(pxH / 18));
  const shade = mix(pal.tree, pal.hillLit, 0.18);
  for (let x = -2; x < f.w + 2; x++) {
    const hh = hash2(x + o, 5);
    if (hh % 7 !== 0) continue;
    const top = tops[Math.max(0, Math.min(f.w - 1, x))]!;
    const th = tall + (hh % 3);
    for (let j = 0; j < th; j++) {
      const half = Math.floor(((j * 1.2) / Math.max(1, th - 1)) * 1.6);
      for (let dx = -half; dx <= half; dx++) setPx(f, x + dx, top - th + j + 1, dx < 0 ? shade : pal.tree, M_HILL);
    }
    if (night > 0.3 && hh % 3 === 0) {
      const on = 0.6 + 0.4 * Math.sin(t * 2 + (hh % 50));
      setPx(f, x + 1, top + 2, mix(pal.hill, 0xffd27a, night * on), M_HILL);
    }
  }
}

// ─── Crystal spires ──────────────────────────────────────────────────────────────────────────────

function tint(c: number, sky: Sky): number {
  return mix(c, sky.pal.ambient, sky.tint * 0.6);
}

function paintPillar(f: FrameBuffer, p: Pillar, lay: HopperLayout, sky: Sky, t: number, still = false): void {
  const sc = lay.scale;
  const pxH = lay.pxH;
  const w = Math.max(3, Math.round(PILLAR_W * sc));
  // A preview moves spires in two-column steps: half the frames repaint nothing of them.
  const x0 = still ? 2 * Math.round(worldX(lay, p.x) / 2) : Math.round(worldX(lay, p.x));
  if (x0 > f.w + 3 || x0 + w < -3) return;
  const cr = CRYSTALS[p.hue % CRYSTALS.length]!;
  const age = t - p.born;
  let rise = 0;
  if (lay.spawnInView && age < RISE_S) {
    const a = age / RISE_S;
    rise = Math.pow(1 - a, 3) * pxH * 0.55;
  }
  const flash = p.passedAt >= 0 && t - p.passedAt < 0.4 ? (1 - (t - p.passedAt) / 0.4) * 0.6 : 0;
  const gt = Math.round(worldY(lay, p.gapY - p.gap / 2) - rise);
  const gb = Math.round(worldY(lay, p.gapY + p.gap / 2) + rise);
  const tipH = Math.max(1, Math.round(TIP_H * sc));
  const maxInset = Math.max(1, 3.4 * sc);
  const collar = Math.max(1, Math.round(2.2 * sc));
  const coreI = Math.floor(w * 0.38);
  const pulseV = still ? 0.5 : 0.5 + 0.5 * Math.sin(t * 3 + p.id * 1.7);
  const night = sky.night;

  const lit = tint(cr.lit, sky);
  const light = tint(cr.light, sky);
  const mid = tint(cr.mid, sky);
  const shadow = tint(cr.shadow, sky);
  const edge = tint(cr.edge, sky);
  const core = mix(mix(light, cr.core, 0.45 + 0.35 * pulseV), cr.core, night * 0.5);
  const bl = tint(BRASS.light, sky);
  const bm = tint(BRASS.mid, sky);
  const bd = tint(BRASS.dark, sky);
  const collarGlow = mix(cr.light, cr.core, pulseV);
  const tipCore = 0.35 + 0.3 * pulseV;

  if (night > 0.2) {
    const halo = Math.max(1, Math.round(4 * sc));
    for (let y = 0; y < pxH; y++) {
      if (y >= gt + 2 && y < gb - 2) continue;
      for (let d = 1; d <= halo; d++) {
        const a = night * 0.2 * (1 - d / (halo + 1));
        blendPx(f, x0 - d, y, cr.light, a);
        blendPx(f, x0 + w - 1 + d, y, cr.light, a);
      }
    }
  }

  const column = (yFrom: number, yTo: number, tipAt: number, dir: 1 | -1): void => {
    for (let y = Math.max(0, yFrom); y < Math.min(pxH, yTo); y++) {
      const e = dir === 1 ? y - tipAt : tipAt - y; // 0 = the very tip
      for (let i = 0; i < w; i++) {
        const x = x0 + i;
        if (x < 0 || x >= f.w) continue;
        let c: number;
        if (e < tipH) {
          const inset = Math.max(1, Math.round(((tipH - e) / tipH) * maxInset));
          if (i < inset || i > w - 1 - inset) continue;
          c = i === inset ? lit : i === w - 1 - inset ? edge : i <= coreI ? light : mid;
          if (e === 0) c = mix(c, cr.core, tipCore);
        } else if (e < tipH + collar) {
          c = i === 0 ? bl : i === w - 1 ? bd : i === Math.floor(w / 2) && e === tipH + Math.floor(collar / 2) ? collarGlow : i < w * 0.4 ? mix(bl, bm, 0.5) : bm;
        } else if ((e - tipH - collar) % 14 === 9) {
          c = i === 0 ? bl : i === w - 1 ? bd : i < w * 0.4 ? mix(bl, bm, 0.4) : bm;
        } else {
          const tt = i / (w - 1);
          if (still) {
            // A flat body: moving changes only the cells at its two ends, in one colour each.
            c = light;
          } else {
            c = i === 0 ? lit : i === w - 1 ? edge : tt < 0.38 ? light : tt < 0.7 ? mid : shadow;
            if (i === coreI && w >= 5) c = core;
            else if (i > 0 && i < w - 1 && (((y - i * 2 + p.id * 7) % 11) + 11) % 11 === 0) c = mix(c, lit, 0.55);
          }
          if (!still && hash2(p.id * 31 + i, y) % 211 === 0 && Math.sin(t * 5 + y) > 0.6) c = 0xffffff;
        }
        if (flash > 0) c = mix(c, 0xffffff, flash);
        setPx(f, x, y, c, M_PILLAR);
      }
    }
  };
  column(0, gt, gt - 1, -1);
  column(gb, pxH, gb, 1);
}

// ─── Ground ──────────────────────────────────────────────────────────────────────────────────────

function paintGround(f: FrameBuffer, pxH: number, scrollPx: number, sky: Sky, t: number): void {
  const { pal, night } = sky;
  const o = Math.floor(scrollPx);
  const flowerA = mix(0xff8fc8, pal.ambient, sky.tint);
  const flowerB = mix(0xffe066, pal.ambient, sky.tint);
  // Grass blades and flowers poke up into the sky.
  if (pxH >= 1) {
    for (let x = 0; x < f.w; x++) {
      const hb = hash2(x + o, 9);
      if (hb % 3 === 0) setPx(f, x, pxH - 1, mix(pal.mossLit, pal.moss, (hb >> 4) % 2 ? 0.2 : 0.6), M_GROUND);
      if (hb % 29 === 0) setPx(f, x, pxH - 1, (hb >> 6) % 2 ? flowerA : flowerB, M_GROUND);
    }
  }
  const nightTint = night > 0 ? sky.tint * 0.25 : 0;
  for (let y = pxH; y < f.h; y++) {
    const j = y - pxH;
    const row = y * f.w;
    for (let x = 0; x < f.w; x++) {
      const gx = x + o;
      let c: number;
      if (j === 0) c = hash2(gx, 1) % 5 === 0 ? pal.moss : pal.mossLit;
      else if (j === 1) c = hash2(gx, 2) % 6 === 0 ? mix(pal.moss, pal.mossLit, 0.5) : pal.moss;
      else if (j === 2) c = hash2(gx, 3) % 3 !== 0 ? mix(pal.moss, pal.rockDark, 0.55) : pal.rockDark;
      else {
        const jj = j - 3;
        const band = Math.floor(jj / 3);
        const inB = jj % 3;
        const sh = band % 2 ? 4 : 0;
        const bx = Math.floor((gx + sh) / 8);
        const col = (((gx + sh) % 8) + 8) % 8;
        if (col === 0 || inB === 2) c = pal.mortar;
        else {
          const hv = hash2(bx, band + 40);
          c = hv % 3 === 0 ? pal.rockLit : hv % 3 === 1 ? pal.rock : mix(pal.rock, pal.rockDark, 0.5);
          if (inB === 0 && col === 1) c = mix(c, 0xffffff, 0.18);
          if (hv % 11 === 0 && col === 4 && inB === 1) {
            const g = CRYSTALS[hv % 3]!;
            c = mix(g.light, g.core, t < 0 ? 0.5 : 0.5 + 0.5 * Math.sin(t * 3 + bx));
          }
        }
        c = mix(c, 0x000000, Math.min(0.35, jj * 0.04)); // deeper rock is darker
      }
      if (nightTint > 0) c = mix(c, pal.ambient, nightTint);
      f.px[row + x] = c;
      f.mask[row + x] = M_GROUND;
    }
  }
}

// ─── Cinder ─────────────────────────────────────────────────────────────────────────────────────────

/** Wing frame: 0 up, 1 level, 2 down. */
export function wingFrame(s: State): number {
  if (s.phase === 'ready') return [0, 1, 2, 1][Math.floor(s.t * 11) % 4]!;
  if (s.phase === 'play') return s.flapAge < 0.3 ? [0, 1, 2, 1][Math.floor(s.flapAge / 0.075) % 4]! : s.vy > 55 ? 0 : 1;
  return s.grounded ? 1 : 0;
}

const WING_V = [-0.62, 0.08, 0.6] as const;

function paintCinder(f: FrameBuffer, cx: number, cy: number, r: number, angle: number, wing: number, t: number, dead: boolean, sky: Sky): void {
  const cs = Math.cos(angle);
  const sn = Math.sin(angle);
  const reach = r * 2.3 + 2;
  const glowA = 0.1 + 0.25 * sky.night; // warm glow, stronger at night
  const x0 = Math.floor(cx - reach);
  const y0 = Math.floor(cy - reach);
  for (let y = y0; y <= cy + reach; y++) {
    for (let x = x0; x <= cx + reach; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > r && d < reach) {
        const k = 1 - (d - r) / (reach - r);
        blendPx(f, x, y, 0xff8a3d, glowA * k * k);
      }
    }
  }
  const flick = Math.floor(t * 14) % 2;
  const wingV = WING_V[wing]! * r;
  const wa = Math.max(1.0, r * 0.66);
  const wb = Math.max(0.65, r * 0.36);
  const bx0 = r * 0.74;
  const bl = Math.max(1.3, r * 0.6);
  const ex = r * 0.3;
  const ey = -r * 0.3;
  const er = Math.max(0.62, r * 0.3);
  const tl = Math.max(1.3, r * 0.75);
  const ambient = sky.pal.ambient;
  const tintK = sky.tint * 0.3;
  for (let y = y0; y <= cy + reach; y++) {
    for (let x = x0; x <= cx + reach; x++) {
      const fx = x + 0.5 - cx;
      const fy = y + 0.5 - cy;
      const u = fx * cs + fy * sn;
      const v = -fx * sn + fy * cs;
      const d2 = u * u + v * v;
      let c = -1;
      if (u >= bx0 && u <= bx0 + bl) {
        const half = (bx0 + bl - u) * 0.5 + 0.3;
        const vc = r * 0.12;
        if (Math.abs(v - vc) <= half) c = v < vc ? PIP.beak : PIP.beakDark;
      }
      if (c < 0) {
        const de = (u - ex) * (u - ex) + (v - ey) * (v - ey);
        if (de <= er * er) {
          if (dead) c = Math.abs(v - ey) < 0.55 ? PIP.pupil : PIP.light;
          else if (r < 2.5) c = PIP.pupil;
          else c = u - ex > -er * 0.15 ? PIP.pupil : PIP.eye;
        }
      }
      if (c < 0) {
        const wu = (u + r * 0.22) / wa;
        const wv = (v - wingV) / wb;
        if (wu * wu + wv * wv <= 1) c = wv < -0.35 ? PIP.wingLit : PIP.wing;
      }
      if (c < 0 && d2 <= r * r) {
        const l = (-fx * 0.55 - fy * 0.83) / r;
        c = l > 0.62 ? PIP.hilite : l > 0.15 ? PIP.light : l > -0.5 ? PIP.body : PIP.shadow;
        if (v > r * 0.2 && u > -r * 0.15) c = mix(c, PIP.belly, 0.55);
        if (r >= 2.8 && d2 > (r - 0.9) * (r - 0.9) && l < 0.25) c = PIP.outline;
      }
      // Flame crest and tail embers.
      if (c < 0 && !dead) {
        const c1 = Math.abs(u - r * 0.05) <= 0.55 && Math.abs(v + r + 0.35) <= 0.6;
        const c2 = Math.abs(u + r * 0.4) <= 0.5 && Math.abs(v + r * 0.92) <= 0.5;
        if (c1) c = flick ? PIP.flameA : PIP.flameB;
        else if (c2) c = flick ? PIP.flameB : PIP.flameA;
      }
      if (c < 0 && u < -r * 0.7 && u >= -r - tl) {
        const half = (u + r + tl) * 0.42;
        if (Math.abs(v + r * 0.05) <= half) c = (Math.floor(u * 2) + flick) % 2 ? PIP.flameA : PIP.flameB;
      }
      if (c >= 0) setPx(f, x, y, mix(c, ambient, tintK), M_PIP);
    }
  }
}

// ─── Particles ───────────────────────────────────────────────────────────────────────────────────

function paintParticles(f: FrameBuffer, particles: readonly Particle[], lay: HopperLayout, sky: Sky): void {
  const pxH = lay.pxH;
  const streakK = 1 - sky.night * 0.5;
  for (const q of particles) {
    if (q.kind === 'glyph') continue;
    const a = 1 - q.life / q.max;
    const x = Math.floor(worldX(lay, q.x));
    const y = Math.floor(worldY(lay, q.y));
    if (q.kind === 'streak') {
      // A thin wind line, faded in and out, only over open sky and scenery.
      const k = Math.min(1, (q.life / q.max) * 4, a * 3);
      const len = 5 + (Math.abs(Math.round(q.vx)) % 5);
      if (y < 0 || y >= pxH) continue;
      for (let i = 0; i < len; i++) {
        if (x + i < 0 || x + i >= f.w || f.mask[y * f.w + x + i]! > M_HILL) continue;
        blendPx(f, x + i, y, 0xffffff, 0.3 * k * (1 - i / len) * streakK);
      }
    } else if (q.kind === 'ember') {
      blendPx(f, x, y, ramp(EMBER_RAMP, q.life / q.max), Math.min(1, a * 1.8));
    } else if (q.kind === 'dust') {
      blendPx(f, x, y, q.color, a * 0.7);
    } else {
      blendPx(f, x, y, q.color, Math.min(1, a * 2));
      blendPx(f, x + (Math.sin(q.life * 7) > 0 ? 1 : -1), y, mix(q.color, 0xffffff, 0.3), Math.min(1, a * 1.5));
    }
  }
}

// ─── The world ───────────────────────────────────────────────────────────────────────────────────

/** Paints everything but text: backdrop, spires, ground, particles and Cinder. */
export function paintWorld(f: FrameBuffer, state: HopperState, lay: HopperLayout, look: WorldLook): void {
  const s = state.sim;
  const { sky, t, bgT } = look;
  const pxH = Math.min(lay.pxH, f.h);
  const pal = sky.pal;
  const bg = look.bgScrollPx;

  paintSky(f, pxH, sky, bgT, bg * 0.03);
  paintBodies(f, pxH, look.skyK, sky);
  paintAurora(f, pxH, sky, bgT, bg * 0.02);
  if (bgT > 0) paintShootingStar(f, pxH, sky, bgT);
  paintClouds(f, pxH, FAR_CLOUDS, bg, bgT, pal);
  paintMountains(f, pxH, bg, pal);
  paintClouds(f, pxH, NEAR_CLOUDS, bg, bgT, pal);
  paintRays(f, pxH, look.skyK, sky, bgT);
  paintHills(f, pxH, bg, sky, bgT);
  const still = look.still === true;
  for (const p of s.pillars) paintPillar(f, p, lay, sky, t, still);
  paintGround(f, pxH, still ? 0 : look.scrollPx, sky, still ? -1 : t);
  // Embers and feathers are juice for the player; a preview keeps its bytes for the play itself.
  if (!still) paintParticles(f, state.particles, lay, sky);
  paintCinder(f, worldX(lay, s.pipX), worldY(lay, s.y), pipRadiusPx(lay.scale), s.angle, wingFrame(s), t, s.phase === 'dead', sky);
}
