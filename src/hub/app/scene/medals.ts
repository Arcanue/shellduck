/** Medals: a disc on a ribbon, in three metals, or the empty place where one will hang. */

import type { Color, ThemeTokens } from '../../../engine/contracts/index.js';
import type { Medal } from '../../contracts/index.js';
import { blend, type PixelPainter } from '../../../tui/pixel/index.js';

/** A metal's colour, taken from the theme so every theme has its own three. */
export function medalColor(t: ThemeTokens, medal: Medal): Color {
  switch (medal) {
    case 'gold':
      return t.brand.duckYellow;
    case 'silver':
      return blend(t.text.primary, t.status.info, 0.22);
    case 'bronze':
      return blend(t.brand.beak, t.surface.sunken, 0.3);
  }
}

export interface MedalOptions {
  readonly medal: Medal;
  readonly won: boolean;
  /** Radius of the disc (pixels); the ribbon adds about as much on top. */
  readonly r: number;
  /** 0..1: where a glint is on its way across the disc (absent: none). */
  readonly glint?: number;
  readonly alpha?: number;
}

/** Rows (pixels) above the disc's middle that the ribbon takes. */
export const ribbonHeight = (r: number): number => Math.round(r * 1.9);

/** Draws a medal with the middle of its disc at (`x`, `y`). */
export function drawMedal(p: PixelPainter, t: ThemeTokens, x: number, y: number, o: MedalOptions): void {
  const { r } = o;
  const a = o.alpha ?? 1;
  const metal = medalColor(t, o.medal);
  // A small one needs more to be made out at all.
  const empty = blend(t.surface.sunken, t.text.muted, r <= 4 ? 0.6 : 0.4);
  const body = o.won ? metal : empty;
  const deep = blend(body, t.surface.scrim, 0.45);
  const top = y - ribbonHeight(r);
  // Two bands of ribbon that cross behind the disc.
  const band = Math.max(2, Math.round(r * 0.5));
  for (let i = 0; i <= ribbonHeight(r) - Math.round(r * 0.4); i++) {
    const k = i / ribbonHeight(r);
    const spread = (1 - k) * r * 0.85;
    const left = o.won ? t.brand.pondTeal : empty;
    const right = o.won ? blend(t.brand.pondTeal, t.text.primary, 0.3) : empty;
    p.rect(x - spread - band / 2, top + i, band, 1, left, a * (o.won ? 1 : 0.6));
    p.rect(x + spread - band / 2, top + i, band, 1, right, a * (o.won ? 1 : 0.6));
  }
  p.disc(x + 0.5, y + 1, r, t.surface.scrim, 0.35 * a);
  p.disc(x, y, r, deep, a);
  p.disc(x, y, r - 1, body, a);
  if (!o.won) {
    p.disc(x, y, Math.max(1, r - 2.2), blend(empty, t.surface.scrim, 0.35), a);
    return;
  }
  // A raised rim and light from the upper left.
  if (r >= 4) {
    p.disc(x, y, r - 2.2, blend(metal, t.surface.scrim, 0.18), a);
    p.disc(x - r * 0.12, y - r * 0.12, r - 3, metal, a);
  }
  p.set(x - Math.round(r * 0.45), y - Math.round(r * 0.45), t.text.primary, 0.85 * a);
  if (r >= 5) {
    p.set(x - Math.round(r * 0.45) + 1, y - Math.round(r * 0.45), t.text.primary, 0.6 * a);
    star(p, x, y, blend(metal, t.surface.scrim, 0.5), a);
  }
  if (o.glint !== undefined && o.glint > 0 && o.glint < 1) {
    const gx = x - r * 1.6 + o.glint * r * 3.2;
    for (let dy = -Math.ceil(r); dy <= r; dy++) {
      for (let w = 0; w < 2; w++) {
        const px = Math.round(gx - dy * 0.6) + w;
        if ((px - x) ** 2 + dy * dy <= (r - 0.6) ** 2) p.set(px, y + dy, t.text.primary, 0.7 * a);
      }
    }
  }
}

/** The mark struck into a big medal: a duck's footprint. */
function star(p: PixelPainter, x: number, y: number, c: Color, a: number): void {
  for (const [dx, dy] of [[0, 1], [0, 0], [0, -1], [-1, 0], [-2, -1], [1, 0], [2, -1], [0, -2]] as const) p.set(Math.round(x) + dx, Math.round(y) + dy + 1, c, 0.8 * a);
}
