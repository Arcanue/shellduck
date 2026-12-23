/**
 * The duck at full size: the hub's main character (about 28×18 pixels grown, 18×15 as a duckling),
 * in the player's breed colours. The small header sprites in `../duck.ts` stay for tight places.
 */

import type { ThemeTokens } from '../../../engine/contracts/index.js';
import { bigDuckPalette, dressedDuck, type DuckLook, type DuckPose } from '../../../engine/util/index.js';
import { drawSprite, spriteWidth, type PixelPainter } from '../../../tui/pixel/index.js';

export { bigDuck, bigDuckPalette, dressedDuck, type DuckLook, type DuckPose } from '../../../engine/util/index.js';

export interface DrawDuckOptions extends DuckLook {
  /** Middle of the duck itself (a cape or a ring may reach further), and the row its feet (or the waterline) are on. */
  readonly x: number;
  readonly y: number;
  readonly pose?: DuckPose;
  readonly flip?: boolean;
  readonly scale?: number;
  /** On water: the bottom rows sink and the rest mirrors in it. */
  readonly swim?: boolean;
  readonly alpha?: number;
}

/** Rows of a swimming duck that are under water. */
const SUNK = 2;

/** Draws the duck with what it wears; returns the rect it covers, hat and all (pixels). */
export function drawDuck(p: PixelPainter, t: ThemeTokens, o: DrawDuckOptions): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  const { sprite: s, left, right } = dressedDuck(o, o.pose);
  const k = Math.max(1, Math.round(o.scale ?? 1));
  const pal = bigDuckPalette(t, o);
  const w = spriteWidth(s) * k;
  const sunk = o.swim === true ? SUNK : 0;
  const h = (s.length - sunk) * k;
  const x = Math.round(o.x - (w - (left + right) * k) / 2) - (o.flip === true ? right : left) * k;
  const y = Math.round(o.y - h);
  const alpha = o.alpha ?? 1;
  const flip = o.flip === true;
  if (o.swim === true) {
    // The reflection: the rows above the water, upside down, fading and broken every other line.
    const mirrored = s.slice(0, s.length - sunk).reverse();
    for (let row = 0; row < Math.min(mirrored.length, 9); row++) {
      if (row % 3 === 2) continue;
      drawSprite(p, [mirrored[row]!], pal, x + (row % 2 === 0 ? 0 : k), y + h + row * k, { flip, scale: k, alpha: alpha * 0.26 * (1 - row / 10) });
    }
  }
  drawSprite(p, s, pal, x, y, { flip, scale: k, alpha, rows: s.length - sunk });
  return { x, y, width: w, height: h };
}

/** How far a swimming duck reaches above the water with its hat on (pixels at scale 1). */
export function duckHeight(look: DuckLook): number {
  return dressedDuck(look).sprite.length - SUNK;
}

/** The duck in `room` pixels above the water: a hat that would be cut off, or cover what is above, stays at home. */
export function fitting(look: DuckLook, room: number): DuckLook {
  if (look.wear?.head === undefined || duckHeight(look) <= room) return look;
  const { head: _off, ...rest } = look.wear;
  return { ...look, wear: rest };
}

/** Rows a hat asks for above the duck itself, at most two: a little of it may reach into what is there. */
export function hatRows(look: DuckLook): number {
  return Math.min(2, Math.ceil(dressedDuck(look).rise / 2));
}

/** What a picture of the duck depends on besides its pose, as one short string (a canvas repaints when it changes). */
export function lookKey(look: DuckLook): string {
  const { head, eyes, neck, body } = look.wear ?? {};
  return [look.stage, look.breed, head, eyes, neck, body].join('/');
}

/** The idle life of a duck: mostly still, a blink now and then, a quack once in a while. */
export function idlePose(t: number, seed = 0): DuckPose {
  const s = (t / 1000 + seed) % 11;
  if (s > 3 && s < 3.16) return 'blink';
  if (s > 7.4 && s < 7.55) return 'blink';
  if (s > 9 && s < 9.3) return 'quack';
  return 'idle';
}
