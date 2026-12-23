/**
 * Cloud Hopper colors. The framebuffer works on packed 0xRRGGBB numbers (cheap to blend) and only
 * turns them into "#rrggbb" strings once per cell when the frame is composed.
 */

export type RGB = number;

export function lerp(a: RGB, b: RGB, t: number): RGB {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const r = ar + ((((b >> 16) & 255) - ar) * t) | 0;
  const g = ag + ((((b >> 8) & 255) - ag) * t) | 0;
  const bl = ab + (((b & 255) - ab) * t) | 0;
  return (r << 16) | (g << 8) | bl;
}

const HEX = new Map<number, string>();
export function hex(c: RGB): string {
  let s = HEX.get(c);
  if (s === undefined) {
    s = `#${c.toString(16).padStart(6, '0')}`;
    if (HEX.size > 60000) HEX.clear();
    HEX.set(c, s);
  }
  return s;
}

export const num = (h: string): RGB => parseInt(h.slice(1), 16);

export function hash2(x: number, y: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

export const h01 = (i: number, seed: number): number => (hash2(i, seed) % 10007) / 10007;

/** Smooth 1D value noise in 0..1. */
export function noise(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return h01(i, seed) * (1 - u) + h01(i + 1, seed) * u;
}

export const smooth = (t: number): number => {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
};

// ── sky palettes: one per phase of the day cycle ─────────────────────────────────

export interface Pal {
  top: RGB;
  mid: RGB;
  hor: RGB;
  mount: RGB;
  mountLit: RGB;
  snow: RGB;
  hill: RGB;
  hillLit: RGB;
  hillDark: RGB;
  tree: RGB;
  cloud: RGB;
  cloudShade: RGB;
  moss: RGB;
  mossLit: RGB;
  rock: RGB;
  rockLit: RGB;
  rockDark: RGB;
  mortar: RGB;
  sun: RGB;
  sunGlow: RGB;
  ambient: RGB;
  /** UI accent that suits this sky (callouts, panel). */
  accent: RGB;
}

export interface Sky {
  pal: Pal;
  /** How much the palette tints sprites toward `ambient` (0..1). */
  tint: number;
  /** 0 = broad day, 1 = deep night (stars, glows). */
  night: number;
}

const DAY: Sky = {
  tint: 0,
  night: 0,
  pal: {
    top: 0x2a74e0, mid: 0x5eaaff, hor: 0xc2e8ff,
    mount: 0x7fa3d8, mountLit: 0xa6c4ef, snow: 0xf4faff,
    hill: 0x3c9f7c, hillLit: 0x7fd69c, hillDark: 0x2a7660, tree: 0x1f5f4b,
    cloud: 0xffffff, cloudShade: 0xc9def6,
    moss: 0x4fc27a, mossLit: 0xb4f07c, rock: 0x7a5378, rockLit: 0x9c7096, rockDark: 0x573a59, mortar: 0x3a2540,
    sun: 0xfff3b8, sunGlow: 0xffe48a, ambient: 0xffffff, accent: 0x5eb8ff,
  },
};

const SUNSET: Sky = {
  tint: 0.2,
  night: 0.12,
  pal: {
    top: 0x2c2160, mid: 0xb24c7c, hor: 0xffa95e,
    mount: 0x6c4985, mountLit: 0x9a5e95, snow: 0xffc0a2,
    hill: 0x472e62, hillLit: 0x8c4c7c, hillDark: 0x311f48, tree: 0x26183a,
    cloud: 0xffc595, cloudShade: 0xc2668c,
    moss: 0x5a9a6c, mossLit: 0xeccb6c, rock: 0x5e3a5e, rockLit: 0x82506e, rockDark: 0x3e2442, mortar: 0x2a1830,
    sun: 0xffc85e, sunGlow: 0xff7a48, ambient: 0xff9466, accent: 0xff9a5c,
  },
};

const NIGHT: Sky = {
  tint: 0.42,
  night: 1,
  pal: {
    top: 0x04071a, mid: 0x0d153e, hor: 0x252f69,
    mount: 0x1c2451, mountLit: 0x2b366d, snow: 0x8c9ad6,
    hill: 0x111737, hillLit: 0x222d5d, hillDark: 0x0a0f27, tree: 0x070b1f,
    cloud: 0x3a4684, cloudShade: 0x20285a,
    moss: 0x2b6767, mossLit: 0x6ccfae, rock: 0x2e2448, rockLit: 0x413568, rockDark: 0x1d1733, mortar: 0x130e23,
    sun: 0xf6f2da, sunGlow: 0x8fa8ff, ambient: 0x2c3a9a, accent: 0x9fb4ff,
  },
};

const DAWN: Sky = {
  tint: 0.12,
  night: 0.3,
  pal: {
    top: 0x4257ab, mid: 0xc494cf, hor: 0xffd4ae,
    mount: 0x8a83b8, mountLit: 0xb2a5d0, snow: 0xfff0f2,
    hill: 0x588a95, hillLit: 0x9acab6, hillDark: 0x3c6878, tree: 0x2c5462,
    cloud: 0xfff1e8, cloudShade: 0xe3a9c9,
    moss: 0x56b688, mossLit: 0xd8f0a0, rock: 0x6e5280, rockLit: 0x8e6e9e, rockDark: 0x4e3862, mortar: 0x34244a,
    sun: 0xffe2a0, sunGlow: 0xffa894, ambient: 0xffc0c8, accent: 0xffb3c8,
  },
};

export const SKIES = [DAY, SUNSET, NIGHT, DAWN];

/** The sky for a continuous stage value `k` (0 day, 1 sunset, 2 night, 3 dawn, 4 day …). */
/**
 * Palette changes per sky transition when drawing. A fade repaints every cell of the world each
 * time the palette moves; done per frame, the 1.7 s Day→Sunset fade cost 100+ KB a frame at 120x40
 * and pushed 200x60 over the frame byte cap, which then made the quality ladder step down. Ten
 * steps still read as a fade and cost a tenth of the bytes. Cosmetic only: the simulation's `skyK`
 * stays continuous.
 */
export const SKY_FADE_STEPS = 10;

/** `skyK` snapped to the nearest of SKY_FADE_STEPS steps within its transition (for drawing). */
export function steppedSkyK(k: number): number {
  const i = Math.floor(k);
  return i + Math.round((k - i) * SKY_FADE_STEPS) / SKY_FADE_STEPS;
}

export function skyAt(k: number): Sky {
  const kk = ((k % 4) + 4) % 4;
  const i = Math.floor(kk);
  const f = smooth(kk - i);
  const a = SKIES[i]!;
  const b = SKIES[(i + 1) % 4]!;
  if (f <= 0.001) return a;
  const pal = {} as Pal;
  for (const key of Object.keys(a.pal) as (keyof Pal)[]) pal[key] = lerp(a.pal[key], b.pal[key], f);
  return { pal, tint: a.tint + (b.tint - a.tint) * f, night: a.night + (b.night - a.night) * f };
}

export interface Body {
  x: number;
  y: number;
  r: number;
}

const SUN_KEYS: Body[] = [
  { x: 0.76, y: 0.2, r: 0.085 },
  { x: 0.68, y: 0.6, r: 0.13 },
  { x: 0.62, y: 1.4, r: 0.12 },
  { x: 0.3, y: 0.64, r: 0.11 },
];
const MOON_KEYS: Body[] = [
  { x: 0.2, y: 1.4, r: 0.075 },
  { x: 0.24, y: 1.4, r: 0.075 },
  { x: 0.26, y: 0.22, r: 0.08 },
  { x: 0.18, y: 1.4, r: 0.075 },
];

function bodyAt(keys: Body[], k: number): Body {
  const kk = ((k % 4) + 4) % 4;
  const i = Math.floor(kk);
  const f = smooth(kk - i);
  const a = keys[i]!;
  const b = keys[(i + 1) % 4]!;
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, r: a.r + (b.r - a.r) * f };
}

/** Sun and moon positions as fractions of the sky (x of width, y and r of height). */
export const sunAt = (k: number): Body => bodyAt(SUN_KEYS, k);
export const moonAt = (k: number): Body => bodyAt(MOON_KEYS, k);

// ── sprites ─────────────────────────────────────────────────────────────────────

export const PIP = {
  body: 0xff7a2e,
  light: 0xffa552,
  hilite: 0xffe3a8,
  shadow: 0xcc4a1e,
  outline: 0x7a2610,
  belly: 0xffd9a6,
  wing: 0xd8401c,
  wingLit: 0xff9a5c,
  beak: 0xffd34a,
  beakDark: 0xd99a1e,
  eye: 0xffffff,
  pupil: 0x24110a,
  flameA: 0xffe27a,
  flameB: 0xff5a24,
};

export interface Crystal {
  lit: RGB;
  light: RGB;
  mid: RGB;
  shadow: RGB;
  edge: RGB;
  core: RGB;
}

export const CRYSTALS: Crystal[] = [
  { lit: 0xd2fcff, light: 0x86e6ff, mid: 0x3cb0e6, shadow: 0x22669e, edge: 0x123c66, core: 0xf2ffff },
  { lit: 0xeedcff, light: 0xc39eff, mid: 0x8d62f0, shadow: 0x553399, edge: 0x2c1a5a, core: 0xfbf4ff },
  { lit: 0xffe2f0, light: 0xff9fcd, mid: 0xe45c9e, shadow: 0x962f66, edge: 0x541538, core: 0xfff2f8 },
];

export const BRASS = { light: 0xffe49c, mid: 0xe0a445, dark: 0x8f5a1e };

export const EMBER_RAMP: RGB[] = [0xfff4b0, 0xffc45a, 0xff8a3a, 0xe0461e, 0x9a2a14];

export function ramp(stops: RGB[], t: number): RGB {
  const x = Math.max(0, Math.min(0.9999, t)) * (stops.length - 1);
  const i = Math.floor(x);
  return lerp(stops[i]!, stops[i + 1]!, x - i);
}
