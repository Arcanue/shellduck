/**
 * Cloud Hopper drawing. The world is painted into a pixel framebuffer (packed RGB numbers) that has
 * twice the vertical resolution of the terminal, then folded into half-block cells (`▀`, fg = top
 * pixel, bg = bottom pixel). Text and glyph effects are drawn on top of the cells afterwards.
 */
import { blockLines, miniLines } from '../../ui/BlockFont.js';
import type { Cell } from '../../ui/Grid.js';
import { colors } from '../../ui/theme.js';
import { H, MEDALS, PILLAR_W, TIP_H, SKY_NAMES, SKY_STEP, medalFor, nextMedal, skyPhase, speedFor, type Medal, type Pillar } from './logic.js';
import {
  BRASS,
  CRYSTALS,
  PIP,
  h01,
  hash2,
  hex,
  lerp,
  moonAt,
  noise,
  num,
  skyAt,
  smooth,
  sunAt,
  type Pal,
  type RGB,
  type Sky,
} from './palette.js';
import { pipRadius, type Layout, type Scene } from './scene.js';

// Mask values: what was painted last at a pixel.
const M_SKY = 0;
const M_SUN = 1;
const M_CLOUD = 2;
const M_MOUNT = 3;
const M_HILL = 4;
const M_PILLAR = 5;
const M_GROUND = 6;
const M_PIP = 7;

interface FB {
  w: number;
  h: number;
  px: Int32Array;
  mask: Uint8Array;
}

function fb(w: number, h: number): FB {
  return { w, h, px: new Int32Array(w * h), mask: new Uint8Array(w * h) };
}

function set(f: FB, x: number, y: number, c: RGB, m: number): void {
  if (x < 0 || y < 0 || x >= f.w || y >= f.h) return;
  const i = y * f.w + x;
  f.px[i] = c;
  f.mask[i] = m;
}

function blend(f: FB, x: number, y: number, c: RGB, t: number): void {
  if (x < 0 || y < 0 || x >= f.w || y >= f.h || t <= 0) return;
  const i = y * f.w + x;
  f.px[i] = lerp(f.px[i]!, c, t);
}

// ── sky ─────────────────────────────────────────────────────────────────────────

function paintSky(f: FB, pxH: number, sky: Sky, t: number, starOff: number): void {
  const { pal, night } = sky;
  for (let y = 0; y < pxH; y++) {
    const v = y / Math.max(1, pxH - 1);
    const c = v < 0.55 ? lerp(pal.top, pal.mid, smooth(v / 0.55)) : lerp(pal.mid, pal.hor, smooth((v - 0.55) / 0.45));
    f.px.fill(c, y * f.w, y * f.w + f.w);
  }
  if (night > 0.05) {
    const so = Math.floor(starOff);
    for (let y = 0; y < pxH * 0.7; y++)
      for (let x = 0; x < f.w; x++) {
        const hh = hash2(x + so, y * 7 + 3);
        if (hh % 47 !== 0) continue;
        const tw = 0.55 + 0.45 * Math.sin(t * (1.5 + (hh % 7) * 0.4) + (hh % 100));
        const fade = 1 - y / (pxH * 0.7);
        blend(f, x, y, (hh & 1) ? 0xffffff : 0xcfe0ff, night * tw * (0.5 + 0.5 * fade));
      }
  }
}

function paintBodies(f: FB, pxH: number, k: number, sky: Sky): void {
  const W = f.w;
  const kk = ((k % 4) + 4) % 4;
  const sunsetness = Math.max(0, 1 - Math.abs(kk - 1) * 1.4);
  const sun = sunAt(k);
  const s = { x: sun.x * W, y: sun.y * pxH, r: Math.max(2.2, sun.r * pxH) };
  if (s.y - s.r * 3 < pxH) {
    const g = s.r * 3;
    for (let y = Math.floor(s.y - g); y <= s.y + g; y++)
      for (let x = Math.floor(s.x - g); x <= s.x + g; x++) {
        if (y < 0 || y >= pxH || x < 0 || x >= W) continue;
        const d = Math.hypot(x + 0.5 - s.x, (y + 0.5 - s.y) * 1);
        if (d <= s.r) {
          const dy = y + 0.5 - s.y;
          if (sunsetness > 0.4 && dy > s.r * 0.15 && Math.floor(dy + s.r) % 3 === 0) continue; // sunset bands
          const v = (y + 0.5 - (s.y - s.r)) / (2 * s.r);
          const c = lerp(0xfffbe6, lerp(sky.pal.sun, 0xff7a3a, sunsetness * 0.6), v);
          set(f, x, y, c, M_SUN);
        } else if (d < g) {
          const a = 1 - (d - s.r) / (g - s.r);
          blend(f, x, y, sky.pal.sunGlow, a * a * 0.55);
        }
      }
  }
  const moon = moonAt(k);
  const m = { x: moon.x * W, y: moon.y * pxH, r: Math.max(2.2, moon.r * pxH) };
  if (m.y - m.r * 3 < pxH) {
    const g = m.r * 3;
    for (let y = Math.floor(m.y - g); y <= m.y + g; y++)
      for (let x = Math.floor(m.x - g); x <= m.x + g; x++) {
        if (y < 0 || y >= pxH || x < 0 || x >= W) continue;
        const d = Math.hypot(x + 0.5 - m.x, y + 0.5 - m.y);
        if (d <= m.r) {
          const sd = Math.hypot(x + 0.5 - (m.x + m.r * 0.5), y + 0.5 - (m.y - m.r * 0.3));
          if (sd < m.r * 0.92) blend(f, x, y, 0xf3efd8, 0.1);
          else {
            const crater = hash2(x - Math.floor(m.x), y - Math.floor(m.y)) % 7 === 0;
            set(f, x, y, crater ? 0xd8d2b4 : 0xf6f2dc, M_SUN);
          }
        } else if (d < g) {
          const a = 1 - (d - m.r) / (g - m.r);
          blend(f, x, y, 0x8fa8ff, a * a * 0.3);
        }
      }
  }
}

// ── atmosphere: god rays, aurora, shooting stars ────────────────────────────────

/** Soft light shafts fanning out from the sun across sky, clouds and (fainter) mountains. */
function paintRays(f: FB, pxH: number, k: number, sky: Sky, t: number): void {
  const day = 1 - sky.night;
  if (day < 0.2) return;
  const sun = sunAt(k);
  const sx = sun.x * f.w;
  const sy = sun.y * pxH;
  if (sy > pxH * 1.1) return;
  const kk = ((k % 4) + 4) % 4;
  const sunsetness = Math.max(0, 1 - Math.abs(kk - 1) * 1.4);
  const col = lerp(0xfff6d6, 0xffb06a, sunsetness);
  const reach = Math.hypot(f.w, pxH) * 0.8;
  const strength = 0.13 * day + 0.1 * sunsetness;
  for (let y = 0; y < pxH; y++)
    for (let x = 0; x < f.w; x++) {
      const m = f.mask[y * f.w + x];
      if (m !== M_SKY && m !== M_CLOUD && m !== M_MOUNT) continue;
      const dx = x + 0.5 - sx;
      const dy = y + 0.5 - sy;
      const d = Math.hypot(dx, dy);
      const beam = noise((Math.atan2(dy, dx) + Math.PI) * 7 + t * 0.15, 61);
      const b = (beam - 0.5) / 0.5;
      if (b <= 0) continue;
      const fall = Math.max(0, 1 - d / reach);
      blend(f, x, y, col, strength * b * fall * (m === M_MOUNT ? 0.45 : 1));
    }
}

/** Night aurora: drifting curtains, violet at the top, bright green along the lower hem. */
function paintAurora(f: FB, pxH: number, sky: Sky, t: number, off: number): void {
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
      const c = lerp(0xa86bff, 0x5cffb0, Math.min(1, v * 1.25));
      blend(f, x, y, c, 0.42 * n * shape * curtain);
    }
  }
}

/** Now and then a shooting star streaks across the night sky. */
function paintShootingStar(f: FB, pxH: number, sky: Sky, t: number): void {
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
    blend(f, x, y, i < 2 ? 0xffffff : 0xcfe0ff, sky.night * fade * (1 - i / len));
  }
}

interface CloudLayer {
  par: number;
  drift: number;
  slot: number;
  yMin: number;
  yMax: number;
  sMin: number;
  sMax: number;
  seed: number;
  alpha: number;
  density: number;
}

const PUFFS = [
  [-1.45, 0.2, 0.72],
  [-0.6, -0.3, 1.0],
  [0.35, -0.5, 1.12],
  [1.3, 0.05, 0.8],
  [0.0, 0.25, 0.9],
] as const;

function paintClouds(f: FB, pxH: number, L: CloudLayer, scrollPx: number, t: number, pal: Pal): void {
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
    const inside = (x: number, y: number) => {
      if (y > flat) return false;
      for (const [dx, dy, r] of PUFFS) {
        const ddx = x - (cx + dx * sz * 1.25);
        const ddy = y - (cy + dy * sz);
        if (ddx * ddx + ddy * ddy <= r * r * sz * sz) return true;
      }
      return false;
    };
    for (let y = Math.max(0, Math.floor(topY)); y <= flat && y < pxH; y++)
      for (let x = Math.max(0, Math.floor(cx - sz * 2.9)); x <= cx + sz * 2.9 && x < f.w; x++) {
        if (!inside(x + 0.5, y + 0.5)) continue;
        const v = (y + 0.5 - topY) / (flat - topY);
        let c = lerp(pal.cloud, pal.cloudShade, smooth((v - 0.35) / 0.6));
        if (!inside(x + 0.5, y - 0.5)) c = lerp(c, 0xffffff, 0.45);
        if (L.alpha >= 1) set(f, x, y, c, M_CLOUD);
        else {
          blend(f, x, y, c, L.alpha);
          f.mask[y * f.w + x] = M_CLOUD;
        }
      }
  }
}

function paintMountains(f: FB, pxH: number, scrollPx: number, pal: Pal): void {
  const sc = pxH * 0.42;
  const off = scrollPx * 0.08;
  const height = (x: number) => {
    const mx = (x + off) / sc;
    const n = noise(mx, 11);
    const ridge = 1 - Math.abs(2 * n - 1);
    return pxH * (0.16 + 0.27 * Math.pow(ridge, 1.6) + 0.07 * noise(mx * 2.9, 12));
  };
  let prev = height(-1);
  for (let x = 0; x < f.w; x++) {
    const h = height(x);
    const next = height(x + 1);
    const top = Math.round(pxH - h);
    const lit = next < h || prev < h ? (next <= prev ? 1 : 0) : 0;
    const snowLine = pxH * 0.62;
    for (let y = Math.max(0, top); y < pxH; y++) {
      let c = lit ? pal.mountLit : pal.mount;
      if (top < snowLine && y < top + Math.max(1, (snowLine - top) * 0.55)) c = lit ? pal.snow : lerp(pal.snow, pal.mount, 0.35);
      // Haze near the foot of the range.
      c = lerp(c, pal.hor, ((y - top) / Math.max(1, pxH - top)) * 0.35);
      set(f, x, y, c, M_MOUNT);
    }
    prev = h;
  }
}

function paintHills(f: FB, pxH: number, scrollPx: number, sky: Sky, t: number): number[] {
  const { pal, night } = sky;
  const sc = pxH * 0.3;
  const par = 0.3;
  const off = scrollPx * par;
  const tops: number[] = [];
  for (let x = 0; x < f.w; x++) {
    const hx = (x + off) / sc;
    const h = pxH * (0.07 + 0.12 * noise(hx, 21) + 0.04 * noise(hx * 2.3, 22));
    const top = Math.round(pxH - h);
    tops.push(top);
    for (let y = Math.max(0, top); y < pxH; y++) {
      const d = (y - top) / Math.max(1, pxH - top);
      let c = y === top ? pal.hillLit : lerp(pal.hill, pal.hillDark, d);
      if (y === top + 1) c = lerp(pal.hillLit, pal.hill, 0.5);
      set(f, x, y, c, M_HILL);
    }
  }
  // Pine trees and, at night, lantern windows.
  const o = Math.floor(off);
  const tall = Math.max(2, Math.round(pxH / 18));
  for (let x = -2; x < f.w + 2; x++) {
    const wc = x + o;
    const hh = hash2(wc, 5);
    if (hh % 7 !== 0) continue;
    const top = tops[Math.max(0, Math.min(f.w - 1, x))]!;
    const th = tall + (hh % 3);
    for (let j = 0; j < th; j++) {
      const half = Math.floor((j * 1.2) / Math.max(1, th - 1) * 1.6);
      for (let dx = -half; dx <= half; dx++) set(f, x + dx, top - th + j + 1, dx < 0 ? lerp(pal.tree, pal.hillLit, 0.18) : pal.tree, M_HILL);
    }
    if (night > 0.3 && hh % 3 === 0) {
      const on = 0.6 + 0.4 * Math.sin(t * 2 + (hh % 50));
      set(f, x + 1, top + 2, lerp(pal.hill, 0xffd27a, night * on), M_HILL);
    }
  }
  return tops;
}

// ── crystal spires ──────────────────────────────────────────────────────────────

function tintC(c: RGB, sky: Sky): RGB {
  return lerp(c, sky.pal.ambient, sky.tint * 0.6);
}

function paintPillar(f: FB, p: Pillar, lay: Layout, sky: Sky, t: number): void {
  const sc = lay.scale;
  const pxH = lay.pxH;
  const w = Math.max(3, Math.round(PILLAR_W * sc));
  const x0 = Math.round(p.x * sc);
  if (x0 > f.w + 3 || x0 + w < -3) return;
  const cr = CRYSTALS[p.hue % CRYSTALS.length]!;
  const age = t - p.born;
  let rise = 0;
  if (p.rise && age < 0.5) {
    const a = age / 0.5;
    rise = (1 - (1 - Math.pow(1 - a, 3))) * pxH * 0.55;
  }
  const flash = p.passedAt >= 0 && t - p.passedAt < 0.4 ? (1 - (t - p.passedAt) / 0.4) * 0.6 : 0;
  const gt = Math.round((p.gapY - p.gap / 2) * sc - rise);
  const gb = Math.round((p.gapY + p.gap / 2) * sc + rise);
  const tipH = Math.max(1, Math.round(TIP_H * sc));
  const maxInset = Math.max(1, 3.4 * sc);
  const collar = Math.max(1, Math.round(2.2 * sc));
  const coreI = Math.floor(w * 0.38);
  const pulseV = 0.5 + 0.5 * Math.sin(t * 3 + p.id * 1.7);
  const night = sky.night;

  const lit = tintC(cr.lit, sky);
  const light = tintC(cr.light, sky);
  const mid = tintC(cr.mid, sky);
  const shadow = tintC(cr.shadow, sky);
  const edge = tintC(cr.edge, sky);
  const core = lerp(lerp(light, cr.core, 0.45 + 0.35 * pulseV), cr.core, night * 0.5);
  const bl = tintC(BRASS.light, sky);
  const bm = tintC(BRASS.mid, sky);
  const bd = tintC(BRASS.dark, sky);

  // Night glow halo around the spires.
  if (night > 0.2) {
    for (let y = 0; y < pxH; y++) {
      if (y >= gt + 2 && y < gb - 2) continue;
      const halo = Math.max(1, Math.round(4 * sc));
      for (let d = 1; d <= halo; d++) {
        const a = night * 0.2 * (1 - d / (halo + 1));
        blend(f, x0 - d, y, cr.light, a);
        blend(f, x0 + w - 1 + d, y, cr.light, a);
      }
    }
  }

  const column = (yFrom: number, yTo: number, tipAt: number, dir: 1 | -1) => {
    for (let y = Math.max(0, yFrom); y < Math.min(pxH, yTo); y++) {
      const e = dir === 1 ? y - tipAt : tipAt - y; // 0 = the very tip
      for (let i = 0; i < w; i++) {
        const x = x0 + i;
        if (x < 0 || x >= f.w) continue;
        let c: RGB;
        if (e < tipH) {
          const inset = Math.max(1, Math.round(((tipH - e) / tipH) * maxInset));
          if (i < inset || i > w - 1 - inset) continue;
          c = i === inset ? lit : i === w - 1 - inset ? edge : i <= coreI ? light : mid;
          if (e === 0) c = lerp(c, cr.core, 0.35 + 0.3 * pulseV);
        } else if (e < tipH + collar) {
          c = i === 0 ? bl : i === w - 1 ? bd : i === Math.floor(w / 2) && e === tipH + Math.floor(collar / 2) ? lerp(cr.light, cr.core, pulseV) : i < w * 0.4 ? lerp(bl, bm, 0.5) : bm;
        } else if ((e - tipH - collar) % 14 === 9) {
          c = i === 0 ? bl : i === w - 1 ? bd : i < w * 0.4 ? lerp(bl, bm, 0.4) : bm;
        } else {
          const tt = i / (w - 1);
          c = i === 0 ? lit : i === w - 1 ? edge : tt < 0.38 ? light : tt < 0.7 ? mid : shadow;
          if (i === coreI && w >= 5) c = core;
          else if (i > 0 && i < w - 1 && ((y - i * 2 + p.id * 7) % 11 + 11) % 11 === 0) c = lerp(c, lit, 0.55);
          if (hash2(p.id * 31 + i, y) % 211 === 0 && Math.sin(t * 5 + y) > 0.6) c = 0xffffff;
        }
        if (flash > 0) c = lerp(c, 0xffffff, flash);
        set(f, x, y, c, M_PILLAR);
      }
    }
  };
  column(0, gt, gt - 1, -1);
  column(gb, pxH, gb, 1);
}

// ── ground ──────────────────────────────────────────────────────────────────────

function paintGround(f: FB, lay: Layout, scrollPx: number, sky: Sky, t: number): void {
  const { pal, night } = sky;
  const y0 = lay.pxH;
  const o = Math.floor(scrollPx);
  // Grass blades and flowers poke up into the sky.
  for (let x = 0; x < f.w; x++) {
    const gx = x + o;
    const hb = hash2(gx, 9);
    if (hb % 3 === 0) set(f, x, y0 - 1, lerp(pal.mossLit, pal.moss, (hb >> 4) % 2 ? 0.2 : 0.6), M_GROUND);
    if (hb % 29 === 0) set(f, x, y0 - 1, (hb >> 6) % 2 ? lerp(0xff8fc8, pal.ambient, sky.tint) : lerp(0xffe066, pal.ambient, sky.tint), M_GROUND);
  }
  for (let y = y0; y < f.h; y++) {
    const j = y - y0;
    for (let x = 0; x < f.w; x++) {
      const gx = x + o;
      let c: RGB;
      if (j === 0) c = hash2(gx, 1) % 5 === 0 ? pal.moss : pal.mossLit;
      else if (j === 1) c = hash2(gx, 2) % 6 === 0 ? lerp(pal.moss, pal.mossLit, 0.5) : pal.moss;
      else if (j === 2) c = hash2(gx, 3) % 3 !== 0 ? lerp(pal.moss, pal.rockDark, 0.55) : pal.rockDark;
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
          c = hv % 3 === 0 ? pal.rockLit : hv % 3 === 1 ? pal.rock : lerp(pal.rock, pal.rockDark, 0.5);
          if (inB === 0 && col === 1) c = lerp(c, 0xffffff, 0.18);
          if (hv % 11 === 0 && col === 4 && inB === 1) {
            const g = CRYSTALS[hv % 3]!;
            c = lerp(g.light, g.core, 0.5 + 0.5 * Math.sin(t * 3 + bx));
          }
        }
        // Deeper rock is darker.
        c = lerp(c, 0x000000, Math.min(0.35, jj * 0.04));
      }
      if (night > 0) c = lerp(c, pal.ambient, sky.tint * 0.25);
      set(f, x, y, c, M_GROUND);
    }
  }
}

// ── Cinder ─────────────────────────────────────────────────────────────────────────

function paintCinder(f: FB, cx: number, cy: number, r: number, angle: number, wing: number, t: number, dead: boolean, sky: Sky): void {
  const cs = Math.cos(angle);
  const sn = Math.sin(angle);
  const reach = r * 2.3 + 2;
  // Warm glow, stronger at night.
  const glowA = 0.1 + 0.25 * sky.night;
  for (let y = Math.floor(cy - reach); y <= cy + reach; y++)
    for (let x = Math.floor(cx - reach); x <= cx + reach; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d > r && d < reach) blend(f, x, y, 0xff8a3d, glowA * (1 - (d - r) / (reach - r)) ** 2);
    }
  const flick = Math.floor(t * 14) % 2;
  const wingV = [-0.62, 0.08, 0.6][wing]! * r;
  const wa = Math.max(1.0, r * 0.66);
  const wb = Math.max(0.65, r * 0.36);
  const bx0 = r * 0.74;
  const bl = Math.max(1.3, r * 0.6);
  const ex = r * 0.3;
  const ey = -r * 0.3;
  const er = Math.max(0.62, r * 0.3);
  const tl = Math.max(1.3, r * 0.75);
  for (let y = Math.floor(cy - reach); y <= cy + reach; y++)
    for (let x = Math.floor(cx - reach); x <= cx + reach; x++) {
      const fx = x + 0.5 - cx;
      const fy = y + 0.5 - cy;
      const u = fx * cs + fy * sn;
      const v = -fx * sn + fy * cs;
      const d2 = u * u + v * v;
      let c = -1;
      // beak
      if (u >= bx0 && u <= bx0 + bl) {
        const half = (bx0 + bl - u) * 0.5 + 0.3;
        const vc = r * 0.12;
        if (Math.abs(v - vc) <= half) c = v < vc ? PIP.beak : PIP.beakDark;
      }
      // eye
      if (c < 0) {
        const de = (u - ex) ** 2 + (v - ey) ** 2;
        if (de <= er * er) {
          if (dead) c = Math.abs(v - ey) < 0.55 ? PIP.pupil : PIP.light;
          else if (r < 2.5) c = PIP.pupil;
          else c = u - ex > -er * 0.15 ? PIP.pupil : PIP.eye;
        }
      }
      // wing
      if (c < 0) {
        const wu = (u + r * 0.22) / wa;
        const wv = (v - wingV) / wb;
        if (wu * wu + wv * wv <= 1) c = wv < -0.35 ? PIP.wingLit : PIP.wing;
      }
      // body
      if (c < 0 && d2 <= r * r) {
        const l = (-fx * 0.55 - fy * 0.83) / r;
        c = l > 0.62 ? PIP.hilite : l > 0.15 ? PIP.light : l > -0.5 ? PIP.body : PIP.shadow;
        if (v > r * 0.2 && u > -r * 0.15) c = lerp(c, PIP.belly, 0.55);
        if (r >= 2.8 && d2 > (r - 0.9) ** 2 && l < 0.25) c = PIP.outline;
      }
      // flame crest (a nod to the ✻) and tail embers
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
      if (c >= 0) set(f, x, y, lerp(c, sky.pal.ambient, sky.tint * 0.3), M_PIP);
    }
}

// ── cell helpers ────────────────────────────────────────────────────────────────

type Buf = Cell[][];

function put(b: Buf, x: number, y: number, c: Cell): void {
  const row = b[y];
  if (!row || x < 0 || x >= row.length) return;
  row[x] = c;
}

const bgAt = (b: Buf, x: number, y: number): string | undefined => b[y]?.[x]?.bg;

function text(b: Buf, x: number, y: number, s: string, fg: string, bg?: string, bold = false): void {
  [...s].forEach((ch, i) => put(b, x + i, y, { ch, fg, bg: bg ?? bgAt(b, x + i, y), bold }));
}

/** A rounded chip: ▐ text ▌ on a solid background. */
function chip(b: Buf, x: number, y: number, s: string, fg: string, bg: string, bold = true): number {
  put(b, x, y, { ch: '▐', fg: bg, bg: bgAt(b, x, y) });
  text(b, x + 1, y, s, fg, bg, bold);
  const n = [...s].length;
  put(b, x + 1 + n, y, { ch: '▌', fg: bg, bg: bgAt(b, x + 1 + n, y) });
  return n + 2;
}

function keycap(b: Buf, x: number, y: number, k: string): number {
  text(b, x, y, ` ${k} `, colors.cream, colors.surfaceHi, true);
  return [...k].length + 2;
}

/** Block-font text (5-row big or 3-row mini) with a gradient, shine and a drop shadow. */
function blockText(
  b: Buf,
  x0: number,
  y0: number,
  s: string,
  from: RGB,
  to: RGB,
  opts: { mini?: boolean; shine?: number; shadow?: boolean; fade?: number } = {},
): void {
  const lines = opts.mini ? miniLines(s) : blockLines(s);
  const w = lines[0]!.length;
  const fade = opts.fade ?? 1;
  if (opts.shadow !== false)
    lines.forEach((line, r) =>
      [...line].forEach((ch, i) => {
        if (ch === ' ') return;
        const bx = x0 + i + 1;
        const by = y0 + r + 1;
        const bg = bgAt(b, bx, by);
        if (!bg) return;
        const sh = lerp(num(bg), 0x000000, 0.45 * fade);
        put(b, bx, by, { ch: ' ', bg: hex(sh) });
      }),
    );
  lines.forEach((line, r) =>
    [...line].forEach((ch, i) => {
      if (ch === ' ') return;
      let c = lerp(from, to, w > 1 ? i / (w - 1) : 0);
      if (opts.shine !== undefined) {
        const d = Math.abs(i - r * 2 - opts.shine);
        if (d < 4) c = lerp(c, 0xffffff, (4 - d) / 5);
      }
      const bg = bgAt(b, x0 + i, y0 + r);
      if (fade < 1 && bg) c = lerp(num(bg), c, fade);
      put(b, x0 + i, y0 + r, { ch, fg: hex(c), bg, bold: true });
    }),
  );
}

const blockW = (s: string, mini = false) => (mini ? miniLines(s) : blockLines(s))[0]!.length;

// ── medal art ───────────────────────────────────────────────────────────────────

/** A 5×4 medal: ribbon, then a shaded disc with a star. Grey and hollow when not earned. */
export function medalArt(m: Medal | undefined, f = 0, bg?: string): Cell[][] {
  const color = m ? m.color : '#5E5650';
  const light = m ? m.light : '#7A7069';
  const dark = m ? m.dark : '#3D3530';
  const shine = m && m.name === 'Starfire' ? ['#9FF3FF', '#FF8FC8', '#FFE066', '#C792EA'][Math.floor(f / 3) % 4]! : light;
  const rib = (c: string) => ({ fg: m ? c : '#5E5650', bg });
  return [
    [{ ch: ' ', bg }, { ch: '╲', ...rib('#FF5C6E') }, { ch: '▾', ...rib('#FFC857') }, { ch: '╱', ...rib('#6C9BFF') }, { ch: ' ', bg }],
    [{ ch: '▄', fg: light, bg }, { ch: '█', fg: light, bg }, { ch: '█', fg: color, bg }, { ch: '█', fg: color, bg }, { ch: '▄', fg: dark, bg }],
    [{ ch: '█', fg: light, bg }, { ch: '█', fg: color, bg }, { ch: m ? '✦' : '·', fg: m ? shine : '#7A7069', bg: color, bold: true }, { ch: '█', fg: color, bg }, { ch: '█', fg: dark, bg }],
    [{ ch: '▀', fg: color, bg }, { ch: '█', fg: color, bg }, { ch: '█', fg: dark, bg }, { ch: '█', fg: dark, bg }, { ch: '▀', fg: dark, bg }],
  ];
}

// ── pixel font ──────────────────────────────────────────────────────────────────

interface Bitmap {
  w: number;
  h: number;
  bits: Uint8Array;
  outside: Uint8Array;
}

/**
 * Rasterize the shared block fonts into pixels: a big-font cell is 1×2 pixels and each mini half
 * block is 1 pixel; `k` scales every pixel up to k×k. `outside` marks pixels reachable from the
 * border without crossing the glyphs, so outlines never fill the letters' counters.
 */
function fontBitmap(str: string, mini: boolean, k = 1): Bitmap {
  const lines = (mini ? miniLines(str) : blockLines(str)).map((l) => [...l]);
  const w = lines[0]!.length * k;
  const h = lines.length * 2 * k;
  const bits = new Uint8Array(w * h);
  const fillPx = (x: number, y: number) => {
    for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) bits[(y * k + dy) * w + x * k + dx] = 1;
  };
  lines.forEach((line, r) =>
    line.forEach((ch, i) => {
      if (ch === '█' || ch === '▀') fillPx(i, r * 2);
      if (ch === '█' || ch === '▄') fillPx(i, r * 2 + 1);
    }),
  );
  // Flood-fill the outside (with a 1-pixel margin) so counters stay open.
  const W2 = w + 2;
  const H2 = h + 2;
  const outside = new Uint8Array(W2 * H2);
  const stack = [0];
  outside[0] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % W2;
    const y = (i - x) / W2;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W2 || ny >= H2) continue;
      const j = ny * W2 + nx;
      if (outside[j]) continue;
      const bx = nx - 1;
      const by = ny - 1;
      if (bx >= 0 && by >= 0 && bx < w && by < h && bits[by * w + bx]) continue;
      outside[j] = 1;
      stack.push(j);
    }
  }
  return { w, h, bits, outside };
}

/** Draw a bitmap with a dark outline (outside only) and a soft drop shadow, so it reads over any sky. */
function pixelText(f: FB, x0: number, y0: number, bm: Bitmap, color: (x: number, y: number) => RGB, outline: RGB, alpha = 1): void {
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < bm.w && y < bm.h && bm.bits[y * bm.w + x] === 1;
  const out = (x: number, y: number) => x < -1 || y < -1 || x > bm.w || y > bm.h || bm.outside[(y + 1) * (bm.w + 2) + x + 1] === 1;
  for (let y = -1; y <= bm.h + 1; y++)
    for (let x = -1; x <= bm.w + 1; x++) {
      if (on(x, y) || !out(x, y)) continue;
      let near = false;
      for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1 && !near; dx++) if (on(x + dx, y + dy)) near = true;
      if (near) blend(f, x0 + x, y0 + y, outline, (on(x - 1, y - 1) || on(x, y - 1) ? 0.8 : 0.55) * alpha);
      else if (on(x - 1, y - 2) || on(x, y - 2)) blend(f, x0 + x, y0 + y, outline, 0.3 * alpha);
    }
  for (let y = 0; y < bm.h; y++)
    for (let x = 0; x < bm.w; x++) if (on(x, y)) blend(f, x0 + x, y0 + y, color(x, y), alpha);
}

/**
 * Headline text with a 3D extrusion: the face, a darker slab `depth` pixels below it, a dark outline
 * around both and a warm glow behind everything.
 */
function extrudedText(f: FB, x0: number, y0: number, bm: Bitmap, face: (x: number, y: number) => RGB, depth: number, side: [RGB, RGB], glow: RGB): void {
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < bm.w && y < bm.h && bm.bits[y * bm.w + x] === 1;
  const depthAt = (x: number, y: number): number => {
    for (let d = 0; d <= depth; d++) if (on(x, y - d)) return d;
    return -1;
  };
  // Glow.
  const gx = 5;
  const gy = 4;
  for (let y = -gy; y < bm.h + depth + gy; y++)
    for (let x = -gx; x < bm.w + gx; x++) {
      const dx = x < 0 ? -x / gx : x >= bm.w ? (x - bm.w + 1) / gx : 0;
      const dy = y < 0 ? -y / gy : y >= bm.h + depth ? (y - bm.h - depth + 1) / gy : 0;
      const d = Math.min(1, Math.hypot(dx, dy));
      blend(f, x0 + x, y0 + y, glow, 0.28 * (1 - d) * (1 - d));
    }
  for (let y = -1; y <= bm.h + depth; y++)
    for (let x = -1; x <= bm.w; x++) {
      const d = depthAt(x, y);
      if (d === 0) set(f, x0 + x, y0 + y, face(x, y), M_PIP);
      else if (d > 0) set(f, x0 + x, y0 + y, lerp(side[0], side[1], d / depth), M_PIP);
      else if (depthAt(x - 1, y) >= 0 || depthAt(x + 1, y) >= 0 || depthAt(x, y - 1) >= 0 || depthAt(x, y + 1) >= 0)
        blend(f, x0 + x, y0 + y, 0x1a0a04, 0.85);
    }
}

const titleBig = (lay: Layout) => lay.gameCols >= 62 && lay.skyRows >= 17;
const titleRow = (lay: Layout) => (lay.skyRows >= 14 ? 1 : 0);
const calloutRow = (lay: Layout) => Math.max(4, Math.floor(lay.skyRows * 0.24));

// ── the frame ───────────────────────────────────────────────────────────────────

/** Day, sunset, night, dawn: geometric shapes, so they stay one column wide. */
const SKY_ICONS = ['●', '◒', '◐', '◓'];

export function buildFrame(sc: Scene, lay: Layout): Cell[][] {
  const s = sc.s;
  const t = s.t;
  const W = lay.gameCols;
  const f = fb(W, lay.totalPx);
  const pxH = lay.pxH;
  const sky = skyAt(sc.skyK);
  const pal = sky.pal;
  const scrollPx = s.scroll * lay.scale;

  paintSky(f, pxH, sky, t, scrollPx * 0.03);
  paintBodies(f, pxH, sc.skyK, sky);
  paintAurora(f, pxH, sky, t, scrollPx * 0.02);
  paintShootingStar(f, pxH, sky, t);
  paintClouds(f, pxH, { par: 0.12, drift: 1.2, slot: 0.95, yMin: 0.08, yMax: 0.4, sMin: 0.035, sMax: 0.06, seed: 31, alpha: 0.55, density: 0.75 }, scrollPx, t, pal);
  paintMountains(f, pxH, scrollPx, pal);
  paintClouds(f, pxH, { par: 0.45, drift: 2.5, slot: 1.35, yMin: 0.14, yMax: 0.58, sMin: 0.06, sMax: 0.1, seed: 47, alpha: 0.92, density: 0.62 }, scrollPx, t, pal);
  paintRays(f, pxH, sc.skyK, sky, t);
  paintHills(f, pxH, scrollPx, sky, t);
  for (const p of s.pillars) paintPillar(f, p, lay, sky, t);
  paintGround(f, lay, scrollPx, sky, t);

  // Pixel particles (embers, feathers, dust).
  for (const q of sc.particles) {
    if (q.kind === 'glyph') continue;
    const a = 1 - q.life / q.max;
    const x = Math.floor(q.x);
    const y = Math.floor(q.y);
    if (q.kind === 'streak') {
      // A thin wind line, faded in and out, only over open sky and scenery.
      const k = Math.min(1, (q.life / q.max) * 4, a * 3);
      const len = 5 + (Math.abs(Math.round(q.vx)) % 5);
      for (let i = 0; i < len; i++) {
        if (x + i < 0 || x + i >= W || y < 0 || y >= pxH) continue;
        if (f.mask[y * W + x + i]! > M_HILL) continue;
        blend(f, x + i, y, 0xffffff, 0.3 * k * (1 - i / len) * (1 - sky.night * 0.5));
      }
      continue;
    }
    if (q.kind === 'ember') blend(f, x, y, q.color, Math.min(1, a * 1.8));
    else if (q.kind === 'dust') blend(f, x, y, q.color, a * 0.7);
    else {
      blend(f, x, y, q.color, Math.min(1, a * 2));
      blend(f, x + (Math.sin(q.life * 7) > 0 ? 1 : -1), y, lerp(q.color, 0xffffff, 0.3), Math.min(1, a * 1.5));
    }
  }

  // Cinder.
  const r = pipRadius(lay.scale);
  const cx = s.pipX * lay.scale;
  const cy = s.y * lay.scale;
  let wing = 1;
  if (s.phase === 'ready') wing = [0, 1, 2, 1][Math.floor(t * 11) % 4]!;
  else if (s.phase === 'play') wing = s.flapAge < 0.3 ? [0, 1, 2, 1][Math.floor(s.flapAge / 0.075) % 4]! : s.vy > 55 ? 0 : 1;
  else wing = s.grounded ? 1 : 0;
  paintCinder(f, cx, cy, r, s.angle, wing, t, s.phase === 'dead', sky);

  // ── pixel-font overlays: title, score, callouts ──
  const pcenter = (w: number) => Math.floor((W - w) / 2);
  if (s.phase === 'ready') {
    const big = titleBig(lay);
    const str = 'CLOUD HOPPER';
    const bm = fontBitmap(str, !big);
    if (bm.w <= W - 2) {
      const shine = ((t * 26) % 110) - 20;
      const face = (x: number, y: number) => {
        let c = lerp(lerp(0xfff4c4, 0xffb347, y / bm.h), lerp(0xffd27a, 0xff6a2a, y / bm.h), x / bm.w);
        if (y === 0) c = lerp(c, 0xffffff, 0.45);
        const d = Math.abs(x - y - shine);
        if (d < 3) c = lerp(c, 0xffffff, (3 - d) / 3.5);
        return c;
      };
      extrudedText(f, pcenter(bm.w), titleRow(lay) * 2, bm, face, big ? 2 : 1, [0xc2401c, 0x6a1a0a], 0xff9a4d);
    }
  } else if (!sc.over) {
    const bm = fontBitmap(String(s.score), true, lay.skyRows >= 18 ? 2 : 1);
    const pop = sc.bump < 0.35 ? 1 - sc.bump / 0.35 : 0;
    pixelText(f, pcenter(bm.w), (lay.skyRows >= 14 ? 1 : 0) * 2 - Math.round(pop * 1), bm, (_x, y) => lerp(lerp(0xffffff, 0xffe0a0, y / bm.h), 0xffd34a, pop), 0x1a1020);
  }
  const callP = sc.callouts[0];
  if (callP && !sc.over && !sc.paused) {
    const a = callP.life / callP.max;
    const fade = a < 0.1 ? a / 0.1 : a > 0.82 ? (1 - a) / 0.18 : 1;
    const bm = fontBitmap(callP.text, true);
    if (bm.w <= W - 2) {
      const blink = a < 0.15 && Math.floor(callP.life * 20) % 2 === 0;
      const shine = ((callP.life * 50) % 80) - 10;
      const slide = Math.round((1 - smooth(a / 0.1)) * 4);
      pixelText(f, pcenter(bm.w), calloutRow(lay) * 2 - slide, bm, (x, y) => {
        let c = blink ? 0xffffff : lerp(lerp(callP.to, callP.color, 0.35 + 0.65 * (y / bm.h)), callP.color, x / bm.w / 2);
        const d = Math.abs(x - y - shine);
        if (d < 3) c = lerp(c, 0xffffff, (3 - d) / 3.5);
        return c;
      }, 0x1a1020, fade);
    }
  }

  // ── compose cells (with shake, flash and dimming) ──
  const shaking = sc.shake > 0 && !sc.paused;
  const amp = shaking ? sc.shakeAmp * (sc.shake / 0.42) : 0;
  const sx = shaking ? Math.round(Math.sin(t * 90) * amp) : 0;
  const sy = shaking ? Math.round(Math.cos(t * 70) * amp) : 0;
  const flash = sc.flash > 0 ? Math.min(1, sc.flash) * 0.85 : 0;
  const dim = sc.paused ? 0.55 : sc.over ? Math.min(0.62, sc.overT * 2) : 0;
  // Cinematic vignette: the edges and corners sink into a deep indigo.
  const vig = new Float32Array(W);
  for (let x = 0; x < W; x++) vig[x] = Math.pow(Math.abs(x / Math.max(1, W - 1) - 0.5) * 2, 2) * 0.55;
  const finish = (c: RGB, x: number, py: number): RGB => {
    const vy = Math.pow(Math.abs(py / Math.max(1, f.h - 1) - 0.5) * 2, 2) * 0.45;
    const v = vig[x]! + vy - 0.28;
    if (v > 0) c = lerp(c, 0x0b0818, Math.min(0.3, v * 0.42));
    if (flash > 0) c = lerp(c, 0xfff8ee, flash);
    if (dim > 0) c = lerp(c, 0x0b0912, dim);
    return c;
  };
  const read = (x: number, y: number): RGB => {
    const xx = Math.max(0, Math.min(W - 1, x - sx));
    const yy = Math.max(0, Math.min(f.h - 1, y - sy));
    return f.px[yy * W + xx]!;
  };
  const cells: Cell[][] = [];
  for (let row = 0; row < lay.rows; row++) {
    const line: Cell[] = new Array(lay.cols);
    for (let x = 0; x < W; x++) {
      const a = finish(read(x, row * 2), x, row * 2);
      const b2 = finish(read(x, row * 2 + 1), x, row * 2 + 1);
      line[x] = a === b2 ? { ch: ' ', bg: hex(a) } : { ch: '▀', fg: hex(a), bg: hex(b2) };
    }
    cells.push(line);
  }

  // Twinkling glyph stars in open sky at night.
  if (sky.night > 0.5 && !sc.over) {
    const so = Math.floor(scrollPx * 0.03);
    for (let row = 0; row < Math.floor(lay.skyRows * 0.6); row++)
      for (let x = 0; x < W; x++) {
        const hh = hash2(x + so, row + 900);
        if (hh % 71 !== 0) continue;
        const i0 = row * 2 * W + x;
        if (f.mask[i0] !== M_SKY || f.mask[i0 + W] !== M_SKY) continue;
        const tw = 0.5 + 0.5 * Math.sin(t * 2.2 + (hh % 40));
        const bg = cells[row]![x]!.bg!;
        cells[row]![x] = { ch: tw > 0.8 ? '✦' : tw > 0.4 ? '+' : '·', fg: hex(lerp(num(bg), 0xfff6d8, (sky.night - 0.3) * tw)), bg };
      }
  }

  // Glints that run up and down the crystal tips.
  if (!sc.over && !sc.paused)
    for (const p of s.pillars) {
      if (p.rise && t - p.born < 0.5) continue;
      const ph = (t * 0.55 + p.id * 0.37) % 1;
      if (ph > 0.14) continue;
      const w = Math.max(3, Math.round(PILLAR_W * lay.scale));
      const gx = Math.round(p.x * lay.scale) + Math.floor(w / 2) + sx;
      const rows = [Math.floor(((p.gapY - p.gap / 2) * lay.scale - 2) / 2), Math.floor(((p.gapY + p.gap / 2) * lay.scale + 1) / 2)];
      const row = rows[p.id % 2]! + sy;
      if (gx < 0 || gx >= W || row < 0 || row >= lay.skyRows) continue;
      const bg = cells[row]![gx]!.bg ?? cells[row]![gx]!.fg!;
      cells[row]![gx] = { ch: ph < 0.04 || ph > 0.1 ? '+' : '✦', fg: '#FFFFFF', bg, bold: true };
    }

  // Glyph particles: sparkles.
  for (const q of sc.particles) {
    if (q.kind !== 'glyph') continue;
    const x = Math.floor(q.x);
    const y = Math.floor(q.y / 2);
    if (x < 0 || x >= W || y < 0 || y >= lay.rows) continue;
    const bg = cells[y]![x]!.bg!;
    const a = 1 - q.life / q.max;
    cells[y]![x] = { ch: q.ch!, fg: hex(lerp(num(bg), q.color, Math.min(1, a * 1.6))), bg, bold: true };
  }

  // Dizzy stars over a grounded Cinder.
  if (s.phase === 'dead' && s.grounded && !sc.over) {
    const row = Math.floor(cy / 2) - Math.ceil(r / 2) - 1;
    for (let i = 0; i < 3; i++) {
      const a = t * 4 + (i * Math.PI * 2) / 3;
      const x = Math.round(cx + Math.cos(a) * (r + 1.5));
      const y = row + (Math.sin(a) > 0 ? 0 : -1);
      if (y >= 0 && x >= 0 && x < W) cells[y]![x] = { ch: '✦', fg: ['#FFE066', '#FF8FC8', '#9FF3FF'][i]!, bg: cells[y]![x]!.bg, bold: true };
    }
  }

  // Popups (+1).
  for (const p of sc.popups) {
    const a = 1 - p.life / p.max;
    const y = Math.round(p.y);
    const x = p.x;
    if (y < 0 || y >= lay.skyRows) continue;
    const k = Math.min(1, a * 2);
    [...p.text].forEach((ch, i) => {
      const bg = bgAt(cells, x + i, y);
      if (!bg) return;
      const back = lerp(num(bg), 0x1a1020, 0.5 * k);
      put(cells, x + i, y, { ch, fg: hex(lerp(back, p.color, k)), bg: hex(back), bold: true });
    });
  }

  const center = (w: number) => Math.floor((W - w) / 2);

  // Corner HUD when there is no side panel: next medal on the left, best on the right.
  if (lay.panelW === 0 && s.phase !== 'ready' && !sc.over && !sc.paused && W >= 56) {
    const nx = nextMedal(s.score);
    const m = medalFor(s.score);
    const left = nx ? `◆ ${s.score}/${nx.at} ${nx.name}` : `◆ ${m ? m.name : ''}`;
    const lc = nx ? nx.color : m ? m.color : colors.gold;
    chip(cells, 1, 0, left, '#1A1410', lc);
    const best = Math.max(sc.best, s.score);
    const beat = sc.best > 0 && s.score > sc.best;
    const right = beat ? `▲ NEW BEST ${best}` : `BEST ${best}`;
    chip(cells, W - [...right].length - 3, 0, right, beat ? '#1A1410' : colors.cream, beat ? (Math.floor(t * 4) % 2 ? '#FF8FC8' : '#FFC857') : '#2A2140');
  }

  // Callout sub-line (the big text is drawn in pixels above).
  const call = sc.callouts[0];
  if (call && call.sub && !sc.over && !sc.paused) {
    const a = call.life / call.max;
    if (a > 0.1 && a < 0.85) chip(cells, center(call.sub.length + 2), calloutRow(lay) + 4, call.sub, '#1A1410', hex(call.color));
  }

  // ── Get Ready screen ──
  if (s.phase === 'ready') {
    let y = titleRow(lay) + (titleBig(lay) ? 7 : 4);
    const tag = 'Fly Cinder the spark-bird through the crystal spires';
    if (tag.length + 4 <= W && lay.skyRows >= 16) {
      chip(cells, center(tag.length + 2), y, tag, colors.cream, '#1C1830', false);
      y += 2;
    }
    const pulseC = lerp(0xffc857, 0xfff6e0, 0.5 + 0.5 * Math.sin(t * 6));
    const gr = ' GET READY ';
    // Under Cinder's starting spot when there is room, else centered under the title.
    const pipRow = Math.floor(cy / 2);
    const below = Math.min(lay.skyRows - 2, pipRow + Math.ceil(r / 2) + 2);
    const hintY = Math.max(y + 1, below);
    chip(cells, center(gr.length + 2), y, gr, '#1A1410', hex(pulseC));
    // keycap hint: [space] / [↑] to flap
    // keycap hint: ▐ [space] / [↑] to flap ▌
    const CH = '#1C1830';
    const inner = 1 + 7 + 3 + 3 + 9;
    const hy = Math.min(lay.skyRows - 1, Math.max(y + 2, hintY));
    let hx = center(inner + 2);
    chip(cells, hx, hy, ' '.repeat(inner), colors.cream, CH);
    hx += 2;
    hx += keycap(cells, hx, hy, 'space');
    text(cells, hx, hy, ' / ', colors.soft, CH);
    hx += 3;
    hx += keycap(cells, hx, hy, '↑');
    text(cells, hx, hy, ' to flap', colors.cream, CH, true);
    // A little "tap" arrow pulsing above Cinder.
    const ay = Math.floor((cy - r) / 2) - 1 - (Math.floor(t * 3) % 2);
    if (ay >= 0 && ay > y - 1) text(cells, Math.round(cx), ay, '▲', hex(pulseC), undefined, true);
    let my = hy + 2;
    if (sc.best > 0 && hy + 2 < lay.skyRows) {
      const bs = `✦ BEST ${sc.best}`;
      chip(cells, center(bs.length + 2), hy + 2, bs, '#1A1410', '#FFC857');
      my += 2;
    }
    // The medal ladder, so the goals are clear from the start.
    const parts = MEDALS.map((m) => ` ◆ ${m.at} ${m.name.split(' ')[0]} `);
    const mw = parts.reduce((n, p) => n + p.length + 1, -1);
    if (my < lay.skyRows - 1 && mw + 2 <= W) {
      let mx = center(mw);
      MEDALS.forEach((m, i) => {
        const got = sc.best >= m.at;
        text(cells, mx, my, parts[i]!, got ? '#1A1410' : m.light, got ? m.color : '#1C1830', true);
        mx += parts[i]!.length + 1;
      });
    }
  }

  // ── Pause card ──
  if (sc.paused) {
    const cw = Math.min(W - 4, 38);
    const nx = nextMedal(s.score);
    const ch = nx && lay.rows >= 16 ? 11 : 9;
    const x0 = center(cw);
    const y0 = Math.max(0, Math.floor((lay.rows - ch) / 2));
    const edge = colors.claude;
    const bg = colors.surface;
    // Drop shadow to lift the card off the (dimmed) sky.
    for (let yy = 1; yy <= ch; yy++)
      for (let xx = 2; xx <= cw + 1; xx++) {
        if (yy < ch && xx < cw) continue;
        const c = cells[y0 + yy]?.[x0 + xx];
        if (!c) continue;
        const dk = (h?: string) => (h ? hex(lerp(num(h), 0x000000, 0.55)) : h);
        cells[y0 + yy]![x0 + xx] = { ...c, fg: dk(c.fg), bg: dk(c.bg) };
      }
    for (let yy = 0; yy < ch; yy++)
      for (let xx = 0; xx < cw; xx++) {
        const top = yy === 0;
        const bot = yy === ch - 1;
        const left = xx === 0;
        const right = xx === cw - 1;
        const chh = top ? (left ? '╭' : right ? '╮' : '─') : bot ? (left ? '╰' : right ? '╯' : '─') : left || right ? '│' : ' ';
        put(cells, x0 + xx, y0 + yy, { ch: chh, fg: edge, bg });
      }
    const pw = blockW('PAUSED', true);
    blockText(cells, x0 + Math.floor((cw - pw) / 2), y0 + 1, 'PAUSED', 0xff9a5c, 0xffe9a8, { mini: true, shadow: false });
    const info = `score ${s.score}  ·  best ${Math.max(sc.best, s.score)}`;
    text(cells, x0 + Math.floor((cw - info.length) / 2), y0 + 5, info, colors.text, bg);
    if (ch === 11 && nx) {
      const m = medalFor(s.score);
      const prev = m ? m.at : 0;
      const label = `${s.score}/${nx.at}`;
      const bw = Math.min(20, cw - 8 - label.length);
      const fill = Math.round(((s.score - prev) / (nx.at - prev)) * bw);
      const bx = x0 + Math.floor((cw - bw - 1 - label.length) / 2);
      for (let i = 0; i < bw; i++)
        put(cells, bx + i, y0 + 6, { ch: i < fill ? '█' : '░', fg: i < fill ? hex(lerp(num(nx.dark), num(nx.color), i / Math.max(1, bw - 1))) : colors.surfaceHi, bg });
      text(cells, bx + bw + 1, y0 + 6, label, colors.cream, bg, true);
      const nm = `next medal: ${nx.name}`;
      text(cells, x0 + Math.floor((cw - nm.length) / 2), y0 + 7, nm, nx.color, bg, true);
    }
    const keys: [string, string][] = [
      ['p', 'resume'],
      ['r', 'restart'],
      ['q', 'menu'],
    ];
    const kw = keys.reduce((n, [k, l]) => n + k.length + 2 + 1 + l.length, 0) + 4;
    let kx = x0 + Math.floor((cw - kw) / 2);
    for (const [k, l] of keys) {
      kx += keycap(cells, kx, y0 + ch - 2, k);
      text(cells, kx, y0 + ch - 2, ` ${l}  `, colors.soft, bg);
      kx += l.length + 3;
    }
  }

  if (lay.panelW > 0) drawPanel(cells, sc, lay, sky);
  return cells;
}

// ── side panel ──────────────────────────────────────────────────────────────────

function drawPanel(cells: Cell[][], sc: Scene, lay: Layout, sky: Sky): void {
  const s = sc.s;
  const x0 = lay.gameCols;
  const w = lay.panelW;
  const bg = colors.bg;
  const card = colors.surface;
  for (let y = 0; y < lay.rows; y++) {
    for (let x = 0; x < w; x++) cells[y]![x0 + x] = { ch: ' ', bg };
    cells[y]![x0] = { ch: '▐', fg: card, bg };
  }
  const L = x0 + 2;
  const inner = w - 3;
  let y = 1;
  const room = (n: number) => y + n <= lay.rows - 1;
  const label = (s2: string, yy = y) => text(cells, L, yy, s2, colors.dim, bg, true);
  const f = Math.floor(s.t * 8);

  // Score + best
  label('SCORE');
  const best = Math.max(sc.best, s.score);
  const beat = sc.best > 0 && s.score > sc.best;
  text(cells, L + 12, y, 'BEST', colors.dim, bg, true);
  y += 1;
  blockText(cells, L, y, String(s.score), 0xffd34a, 0xfff6e0, { mini: true, shadow: false });
  blockText(cells, L + 12, y, String(best), beat ? 0xff8fc8 : 0xede7dd, beat ? 0xffc857 : 0xfaf6ee, { mini: true, shadow: false });
  y += 3;
  if (beat) text(cells, L + 12, y, '▲ NEW!', colors.gold, bg, true);
  y += 2;

  // Medal + progress
  if (room(7)) {
    label('MEDAL');
    y += 1;
    const m = medalFor(s.score);
    const art = medalArt(m, f, bg);
    art.forEach((row, r) => row.forEach((c, i) => (cells[y + r]![L + i] = c)));
    const nm = m ? m.name : 'none yet';
    text(cells, L + 7, y + 1, nm.slice(0, inner - 7), m ? m.color : colors.soft, bg, true);
    text(cells, L + 7, y + 2, m ? `at ${m.at} spires` : 'fly 10 spires', colors.soft, bg);
    y += 5;
    const nx = nextMedal(s.score);
    if (nx) {
      const prev = m ? m.at : 0;
      const bw = inner - 8;
      const fill = Math.round(((s.score - prev) / (nx.at - prev)) * bw);
      for (let i = 0; i < bw; i++)
        put(cells, L + i, y, { ch: i < fill ? '█' : '░', fg: i < fill ? hex(lerp(num(nx.dark), num(nx.color), i / Math.max(1, bw - 1))) : colors.surfaceHi, bg });
      text(cells, L + bw + 1, y, `${s.score}/${nx.at}`, colors.text, bg, true);
      y += 1;
      text(cells, L, y, `next ${nx.name}`.slice(0, inner), colors.soft, bg);
    } else text(cells, L, y, '✦ all medals won! ✦', colors.gold, bg, true);
    y += 2;
  }

  // Sky phase + day-cycle strip
  if (room(5)) {
    label('SKY');
    y += 1;
    const ph = skyPhase(s.score);
    text(cells, L, y, `${SKY_ICONS[ph]} ${SKY_NAMES[ph]}`, hex(lerp(sky.pal.accent, 0xffffff, 0.15)), bg, true);
    y += 1;
    const bw = inner;
    const k = ((sc.skyK % 4) + 4) % 4;
    for (let i = 0; i < bw; i++) {
      const kk = (i / bw) * 4;
      const p = skyAt(kk).pal;
      put(cells, L + i, y, { ch: '▀', fg: hex(p.mid), bg: hex(p.hor) });
    }
    y += 1;
    const mx = L + Math.min(bw - 1, Math.floor((k / 4) * bw));
    put(cells, mx, y, { ch: '▲', fg: colors.cream, bg, bold: true });
    y += 1;
    const toNext = SKY_STEP - (s.score % SKY_STEP);
    text(cells, L, y, `${SKY_NAMES[(ph + 1) % 4]} in ${toNext}`.slice(0, inner), colors.soft, bg);
    y += 2;
  }

  // Speed
  if (room(2)) {
    label('SPEED');
    const sp = speedFor(s.score);
    const bw = inner - 7;
    const fill = Math.round(((sp - 32) / 14) * bw);
    for (let i = 0; i < bw; i++)
      put(cells, L + 6 + i, y, { ch: i <= fill ? '▰' : '▱', fg: i <= fill ? hex(lerp(0x5eb8ff, 0xff7a2e, i / Math.max(1, bw - 1))) : colors.surfaceHi, bg });
    y += 2;
  }

  // Medal ladder
  if (room(MEDALS.length + 1)) {
    label('LADDER');
    y += 1;
    for (const m of MEDALS) {
      const got = Math.max(s.score, sc.best) >= m.at;
      text(cells, L, y, got ? '●' : '○', got ? m.color : colors.faint, bg, true);
      text(cells, L + 2, y, m.name, got ? colors.text : colors.dim, bg, got);
      const n = String(m.at);
      text(cells, L + inner - n.length, y, n, got ? m.color : colors.dim, bg, true);
      y += 1;
    }
  }
}

export const H_UNITS = H;
