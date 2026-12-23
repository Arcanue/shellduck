/** A rival drawn whole into a scene of the hub: on land or on water, awake or asleep. The characters: engine/util/rival-art.ts. */

import type { BotLevel, ThemeTokens } from '../../../engine/contracts/index.js';
import { characterOf, posedRival, rivalPalette } from '../../../engine/util/index.js';
import { blend, drawSprite, spriteWidth, type PixelPainter, type Sprite, type SpritePalette } from '../../../tui/pixel/index.js';

export { RIVAL_SIZE, characterOf, pickBy, rivalColor } from '../../../engine/util/index.js';

export interface DrawRivalOptions {
  readonly id: string;
  /** Middle of the character, and the row it stands on (or the waterline). */
  readonly x: number;
  readonly y: number;
  readonly scale?: number;
  /** Look left. */
  readonly flip?: boolean;
  /** On water: its lowest rows sink and the rest mirrors in it. */
  readonly swim?: boolean;
  /** Not there to play: eyes shut, colours washed out, z's over its head. */
  readonly asleep?: boolean;
  /** The bot's strength: its lamp is green, yellow or red. */
  readonly level?: BotLevel;
  /** Ms on the scene clock (0: a still picture). */
  readonly t?: number;
  readonly alpha?: number;
}

const ZED: Sprite = ['zzzz', '..z.', '.z..', 'zzzz'];

/** Draws a rival; returns the rect it covers (pixels). */
export function drawRival(p: PixelPainter, theme: ThemeTokens, o: DrawRivalOptions): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  const who = characterOf(o.id);
  const t = o.t ?? 0;
  const asleep = o.asleep === true;
  const k = Math.max(1, Math.round(o.scale ?? 1));
  const s = posedRival(who, t, asleep);
  const raw = { ...rivalPalette(theme, o.id), ...(who === 'bot' && o.level !== undefined ? { a: { easy: theme.status.success, normal: theme.brand.duckYellow, hard: theme.status.danger }[o.level] } : {}) };
  // The bot's lamp blinks while it is awake.
  const lamp = who === 'bot' && !asleep && Math.floor(t / 700) % 3 === 2 ? { a: blend(raw['a']!, theme.surface.sunken, 0.5) } : {};
  const pal: SpritePalette = asleep ? Object.fromEntries(Object.entries(raw).map(([key, c]) => [key, blend(c, theme.surface.base, 0.38)])) : { ...raw, ...lamp };
  const w = spriteWidth(s) * k;
  const sunk = o.swim === true ? 3 : 0;
  const h = (s.length - sunk) * k;
  const x = Math.round(o.x - w / 2);
  const y = Math.round(o.y - h);
  const alpha = o.alpha ?? 1;
  const flip = o.flip === true;
  if (o.swim === true) {
    const mirrored = s.slice(0, s.length - sunk).reverse();
    for (let row = 0; row < Math.min(mirrored.length, 9); row++) {
      if (row % 3 === 2) continue;
      drawSprite(p, [mirrored[row]!], pal, x + (row % 2 === 0 ? 0 : k), y + h + row * k, { flip, scale: k, alpha: alpha * 0.26 * (1 - row / 10) });
    }
  }
  // Headphones on: the night duck nods along, head only.
  const nod = who === 'night' && !asleep && t > 0 && Math.floor(t / 480) % 2 === 1;
  if (nod) {
    drawSprite(p, s.slice(13, s.length - sunk), pal, x, y + 13 * k, { flip, scale: k, alpha });
    drawSprite(p, s.slice(0, 13), pal, x, y + k, { flip, scale: k, alpha });
  } else drawSprite(p, s, pal, x, y, { flip, scale: k, alpha, rows: s.length - sunk });
  if (asleep) {
    const head = s.findIndex((r) => r.includes('C'));
    for (let i = 0; i < 2; i++) {
      const age = ((t / 2600 + i * 0.5) % 1 + 1) % 1;
      const rise = t === 0 ? 2 + i * 5 : 1 + age * 9;
      drawSprite(p, ZED, { z: theme.text.primary }, x + (flip ? 4 * k : w - 10 * k) + (flip ? -1 : 1) * Math.round(rise * 0.7) * k, y + (head - 1) * k - Math.round(rise) * k, { scale: k > 1 && i === 0 ? k : Math.max(1, k - 1), alpha: alpha * (t === 0 ? 0.7 : Math.sin(age * Math.PI) * 0.9) });
    }
  }
  return { x, y, width: w, height: h };
}
