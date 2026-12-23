/**
 * The pictures of the quick chat: a duck's round face from the front, 10×8 pixels, and a heart.
 * Letters: Y the face, y its shade, E the eyes, O the bill, o its open mouth, B tears, R red, W light, Z the snore.
 */

import type { Color, EmoteId, ThemeTokens } from '../contracts/index.js';
import { rgb } from '../contracts/index.js';
import { blend, type Pix } from './pixkit.js';

export const EMOTE_SIZE = Object.freeze({ width: 10, height: 8 });

const EMOTES: Readonly<Record<EmoteId, readonly string[]>> = {
  heart: [
    '.RRR..RRR.',
    'RRWRRRRRRR',
    'RWRRRRRRRR',
    'RRRRRRRRRR',
    '.RRRRRRRR.',
    '..RRRRRR..',
    '...RRRR...',
    '....RR....',
  ],
  laugh: [
    '..YYYYYY..',
    '.YYYYYYYY.',
    'YYEYYYYEYY',
    'YEYEYYEYEY',
    'BYYOOOOYYB',
    'BYOooooOYB',
    '.YYOooOYY.',
    '..yyOOyy..',
  ],
  wow: [
    '..YYYYYY..',
    '.YWWYYWWY.',
    'YYWEYYEWYY',
    'YYWEYYEWYY',
    'YYYOOOOYYY',
    'YYYOooOYYY',
    '.YYOooOYY.',
    '..yyOOyy..',
  ],
  cry: [
    '..YYYYYY..',
    '.YYYYYYYY.',
    'YEEYYYYEEY',
    'YYEYYYYEYY',
    'YYBOOOOBYY',
    'YYBYYYYBYY',
    '.YBYYYYBY.',
    '..ByyyyB..',
  ],
  angry: [
    '..RRRRRR..',
    '.EERRRREE.',
    'RREERREERR',
    'RRWERREWRR',
    'RRROOOORRR',
    'RROOOOOORR',
    '.RRRRRRRR.',
    '..RRRRRR..',
  ],
  sleep: [
    '..YYYY.ZZZ',
    '.YYYYYY.Z.',
    'YYYYYYYZZZ',
    'YEEYYEEYY.',
    'YYYOOOYYY.',
    'YYYOOOYYY.',
    '.YYYYYYY..',
    '..yyyyy...',
  ],
};

function emotePalette(t: ThemeTokens, ink: Color, snore: Color): Readonly<Record<string, Color>> {
  return {
    Y: t.brand.duckYellow,
    y: blend(t.brand.duckYellow, t.brand.beak, 0.45),
    E: ink,
    O: t.brand.beak,
    o: blend(t.status.danger, t.surface.sunken, 0.45),
    B: t.status.info,
    R: t.status.danger,
    W: rgb(255, 255, 255),
    Z: snore,
  };
}

/** Draws an emote with its top left at pixel (`x`, `y`); `ink` is for the eyes, `snore` for what stands beside the face. */
export function drawEmote(art: Pix, id: EmoteId, x: number, y: number, t: ThemeTokens, ink: Color, snore: Color = ink): void {
  const pal = emotePalette(t, ink, snore);
  EMOTES[id].forEach((row, dy) =>
    [...row].forEach((ch, dx) => {
      const color = pal[ch];
      if (color !== undefined) art.set(x + dx, y + dy, color);
    }),
  );
}
