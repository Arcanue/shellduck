/**
 * The egg in its nest: drawn, not a sprite, so it can shake, crack a little more with each tap and
 * come apart. The shell's shading is three flat bands, like the rest of the pond.
 */

import type { ThemeTokens } from '../../../engine/contracts/index.js';
import { blend, noise, type PixelPainter } from '../../../tui/pixel/index.js';

export interface EggOptions {
  /** Middle of the egg, and its half-width in pixels (it is about 1.28 times as high). */
  readonly x: number;
  readonly y: number;
  readonly r: number;
  /** Lean in radians. */
  readonly tilt?: number;
  /** How cracked it is, 0..3. */
  readonly cracks?: number;
  /** 0 closed .. 1 the top half gone (it lifts and turns away). */
  readonly open?: number;
  /** Light from the cracks, 0..1. */
  readonly glow?: number;
}

/** The zigzag of the main crack, as offsets from the egg's middle row (in units of `r`). */
const ZIGZAG = [0.05, -0.16, 0.1, -0.12, 0.16, -0.08, 0.14, -0.15, 0.06, -0.1, 0.04];

const crackAt = (u: number): number => {
  const k = ((u + 1) / 2) * (ZIGZAG.length - 1);
  const i = Math.max(0, Math.min(ZIGZAG.length - 2, Math.floor(k)));
  return ZIGZAG[i]! + (ZIGZAG[i + 1]! - ZIGZAG[i]!) * (k - i);
};

/** Draws the egg. */
export function drawEgg(p: PixelPainter, t: ThemeTokens, o: EggOptions): void {
  const r = o.r;
  const cos = Math.cos(o.tilt ?? 0);
  const sin = Math.sin(o.tilt ?? 0);
  const cracks = o.cracks ?? 0;
  const open = o.open ?? 0;
  const shell = blend(t.text.primary, t.brand.duckYellow, 0.22);
  const light = blend(shell, t.text.primary, 0.75);
  const mid = blend(shell, t.surface.sunken, 0.12);
  const dark = blend(shell, t.surface.sunken, 0.32);
  const spot = blend(t.brand.beak, shell, 0.45);
  const line = blend(t.surface.sunken, t.brand.beak, 0.12);
  const hot = blend(t.brand.duckYellow, t.text.primary, 0.35);
  const reach = Math.ceil(r * 1.7 + open * r * 2);
  const lift = open * r * 1.5;
  const top = open * 1.1;
  const tc = Math.cos(top);
  const ts = Math.sin(top);
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const u = (dx * cos + dy * sin) / r;
      const v = (dy * cos - dx * sin) / r;
      // The lower half (all of it while closed), then the top half where it has moved to.
      const hit = inside(u, v) && (open === 0 || v > crackAt(u)) ? ([u, v] as const) : open > 0 ? topHalf(u - (open * r * 1.1) / r, v + lift / r, tc, ts) : undefined;
      if (hit === undefined) continue;
      const [a, b] = hit;
      const lit = -a * 0.55 - b * 0.5;
      let c = lit > 0.42 ? light : lit > -0.12 ? shell : lit > -0.5 ? mid : dark;
      const cell = noise(Math.floor((a + 2) * 3.4), Math.floor((b + 2) * 3.4) + 90);
      const inSpot = Math.hypot(((a + 2) * 3.4) % 1 - 0.5, ((b + 2) * 3.4) % 1 - 0.5) < 0.34;
      if (cell > 0.72 && inSpot) c = blend(c, spot, 0.55);
      if (cracks > 0 && open === 0) {
        const d = Math.abs(b - crackAt(a)) * r;
        const span = cracks >= 3 ? 1.1 : cracks === 2 ? 0.62 : 0.3;
        const branch = cracks >= 2 && a > 0.1 && a < 0.6 && Math.abs(b + 0.1 - (0.2 - a) * 1.3) * r < 0.6 && b < 0;
        if ((d < 0.62 && Math.abs(a - 0.05) < span) || branch) c = blend(line, hot, o.glow ?? 0);
      }
      p.set(o.x + dx, o.y + dy, c);
    }
  }
}

/** An egg: an ellipse that narrows towards the top. */
function inside(u: number, v: number): boolean {
  if (v < -1.36 || v > 1.14) return false;
  const half = v < 0 ? Math.sqrt(Math.max(0, 1 - (v / 1.36) ** 2)) * (1 + v * 0.06) : Math.sqrt(Math.max(0, 1 - (v / 1.14) ** 2));
  return Math.abs(u) <= half * 0.965;
}

function topHalf(u: number, v: number, c: number, s: number): readonly [number, number] | undefined {
  const a = u * c + v * s;
  const b = v * c - u * s;
  return inside(a, b) && b <= crackAt(a) ? [a, b] : undefined;
}

/** The nest; `front` draws the rim that covers the bottom of the egg. */
export function drawNest(p: PixelPainter, t: ThemeTokens, x: number, y: number, r: number, front: boolean): void {
  const twig = blend(t.brand.beak, t.surface.base, 0.5);
  const dark = blend(t.brand.beak, t.surface.sunken, 0.74);
  const pale = blend(t.brand.duckYellow, t.surface.base, 0.4);
  if (!front) {
    p.ellipse(x, y, r, r * 0.32, dark);
    return;
  }
  for (let i = 0; i < r * 5; i++) {
    const a = noise(i, 81) * 2 - 1;
    const cx = x + a * r;
    const sag = Math.sqrt(1 - a * a);
    const cy = y + sag * r * 0.34 * (0.25 + 0.85 * noise(i, 82));
    const len = 3 + noise(i, 83) * 5;
    const slope = (noise(i, 84) - 0.5) * 0.9;
    p.line(cx - len / 2, cy - (slope * len) / 2, cx + len / 2, cy + (slope * len) / 2, noise(i, 85) > 0.75 ? pale : noise(i, 85) > 0.3 ? twig : dark);
  }
}

/** Shell pieces and sparks flying out, `age` 0..1 after the burst. */
export function drawBurst(p: PixelPainter, t: ThemeTokens, x: number, y: number, r: number, age: number): void {
  if (age <= 0 || age >= 1) return;
  const shell = blend(t.text.primary, t.brand.duckYellow, 0.25);
  const colors = [shell, t.brand.duckYellow, blend(t.brand.pondTeal, t.text.primary, 0.3), t.brand.beak];
  for (let i = 0; i < 34; i++) {
    const a = noise(i, 91) * Math.PI * 2;
    const speed = r * (1.4 + noise(i, 92) * 2.6);
    const px = x + Math.cos(a) * speed * age;
    const py = y + Math.sin(a) * speed * age * 0.8 - r * 0.9 * age + r * 3.2 * age * age;
    const size = noise(i, 93) > 0.6 && age < 0.6 ? 2 : 1;
    p.rect(px, py, size, size, colors[i % colors.length]!, 1 - age ** 3);
  }
}
