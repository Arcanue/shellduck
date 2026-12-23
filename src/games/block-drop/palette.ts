/**
 * Block Drop's colours for one frame: the game's own pond palette (water, sediment, the seven
 * pebbles, frost) plus theme tokens for everything that is read (HUD, panel, cards), each checked
 * against the surface it sits on: text reaches 4.5:1 and marks 3:1 on every built-in theme.
 *
 * The look is ours (synthesis §6.1, risk R9): no black well with a grid, no fixed "one bright colour
 * per shape" guideline scheme. The falling pebble is the only bright thing in the pond; once it
 * settles it sinks into sediment, sand tinted by its colour and darker with depth.
 */

import type { Color, ColorDepth, ThemeTokens } from '../../engine/contracts/index.js';
import { MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, hex, legibleOn, mix, rgb } from '../../engine/contracts/index.js';
import { KIND_COUNT, POND_H } from './rules.js';

/** Fixed art colours (the game's own; themes do not restyle the pond). */
export const ART = Object.freeze({
  waterTop: hex('#24576B'),
  waterDeep: hex('#0D2533'),
  ripple: hex('#3B7F95'),
  silt: hex('#9C8A69'),
  siltDeep: hex('#5A4C3B'),
  speck: hex('#463A2C'),
  marks: hex('#BFEFFA'),
  foam: hex('#F2FBFF'),
  ice: hex('#D8F3FA'),
  iceDeep: hex('#86B9CC'),
  frozen: hex('#3F6678'),
  reed: hex('#6E9E52'),
  white: hex('#FFFFFF'),
  black: hex('#000000'),
});

/**
 * The seven pebbles' colours, by kind (the long one, the square, the tee, the two steps, the two
 * hooks). Chosen as a pond palette and deliberately not the classic per-shape scheme: the long one
 * is coral, the square lilac, the tee mint, the steps amber and sky, the hooks moss and rose.
 */
export const KIND_COLORS: readonly Color[] = Object.freeze([
  hex('#F07C6C'),
  hex('#A493E6'),
  hex('#4CC9B0'),
  hex('#E9A23B'),
  hex('#72B8F2'),
  hex('#93C653'),
  hex('#DE6FA1'),
]);

/** ASCII marks of each kind for glyph terminals (two columns a cell), so shapes differ without colour. */
export const KIND_MARKS: readonly string[] = Object.freeze(['==', '##', '%%', '&&', '@@', '++', '**']);

/** Everything one frame draws with. */
export interface BlockDropPalette {
  /** Water colour by pixel depth fraction is `water[i]` for i in 0..WATER_STEPS-1. */
  readonly water: readonly Color[];
  readonly ripple: Color;
  /** The falling pebble: body, sheen (top edge) and shade (bottom edge), by kind. */
  readonly kind: readonly Color[];
  readonly sheen: readonly Color[];
  readonly shade: readonly Color[];
  /** Sediment by kind and depth row: `silt[kind][row]`. */
  readonly silt: readonly (readonly Color[])[];
  readonly speck: Color;
  /** The landing marks under the pebble. */
  readonly marks: Color;
  readonly foam: Color;
  readonly ice: Color;
  readonly iceDeep: Color;
  readonly frozen: Color;
  /** The bank around the pond (never dimmed: the title lives in it). */
  readonly bank: Color;
  readonly base: Color;
  /** HUD and panel text on `base`. */
  readonly text: Color;
  readonly muted: Color;
  readonly accent: Color;
  /** Cards. */
  readonly overlay: Color;
  readonly border: Color;
  readonly cardTitle: Color;
  readonly cardGood: Color;
  readonly cardText: Color;
  readonly cardMuted: Color;
  /** Buttons in the panel. */
  readonly chipBg: Color;
  readonly chipFg: Color;
  /** The accent banner's text (on `accent`). */
  readonly bannerFg: Color;
  /** Dark marks on a pebble (glyph terminals). */
  readonly ink: readonly Color[];
}

export const WATER_STEPS = 12;

const cache = new WeakMap<ThemeTokens, Map<number, BlockDropPalette>>();

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;
/** The water's bands on a 256-colour terminal (exact cube entries), top to bottom. */
const WATER_256 = [hex('#005F87'), hex('#005F5F'), hex('#00005F')] as const;
/** The coloured entries of the xterm 6×6×6 cube (its greys left out), as [r, g, b]. */
const CUBE_HUES: readonly (readonly [number, number, number])[] = (() => {
  const out: [number, number, number][] = [];
  for (const r of CUBE_LEVELS) for (const g of CUBE_LEVELS) for (const b of CUBE_LEVELS) if (!(r === g && g === b)) out.push([r, g, b]);
  return out;
})();

/**
 * The coloured xterm-cube entry nearest to `c` (plain RGB distance). On a 256-colour terminal the
 * pond's dark, muted water and sediment would otherwise land on the grey ramp (CR-07: Terminal.app
 * showed a grey pond); snapped here first, they stay teal, navy and sand. Exact cube colours pass
 * through the terminal's own quantizer unchanged.
 */
export function cubeHue(c: Color): Color {
  const v = c & 0xffffff;
  const r = (v >>> 16) & 0xff;
  const g = (v >>> 8) & 0xff;
  const b = v & 0xff;
  let best = CUBE_HUES[0]!;
  let bestD = Infinity;
  for (const e of CUBE_HUES) {
    const d = (e[0] - r) ** 2 + (e[1] - g) ** 2 + (e[2] - b) ** 2;
    if (d < bestD) {
      bestD = d;
      best = e;
    }
  }
  return rgb(best[0], best[1], best[2]);
}

/**
 * The palette for `theme`, with the pond dimmed towards black by `dim` (0..1) while a card is up.
 * At `depth` '256' the pond's own colours (water, ripples, sediment, frozen water) are snapped to
 * coloured cube entries (cubeHue).
 */
export function blockDropPalette(theme: ThemeTokens, dim = 0, depth: ColorDepth = 'truecolor'): BlockDropPalette {
  const key = Math.round(Math.max(0, Math.min(1, dim)) * 20) + (depth === '256' ? 100 : 0);
  let byKey = cache.get(theme);
  if (byKey === undefined) {
    byKey = new Map();
    cache.set(theme, byKey);
  }
  const hit = byKey.get(key);
  if (hit !== undefined) return hit;
  const pal = buildPalette(theme, (key % 100) / 20, depth === '256');
  byKey.set(key, pal);
  return pal;
}

function buildPalette(theme: ThemeTokens, dim: number, cube: boolean): BlockDropPalette {
  const dimmed = (c: Color): Color => (dim > 0 ? mix(c, ART.black, dim) : c);
  const d = dimmed;
  /** The pond's own muted colours: on the cube's coloured entries at 256 colours. */
  const pond = (c: Color): Color => (cube ? cubeHue(dimmed(c)) : dimmed(c));
  const base = theme.surface.base;
  const overlay = theme.surface.overlay;
  const t = theme.text;
  const textOn = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_TEXT_CONTRAST, [t.secondary, t.primary]);
  // The water leans a little towards the theme's own base, so the pond sits in every theme.
  const water: Color[] = [];
  for (let i = 0; i < WATER_STEPS; i++) {
    // At 256 colours the cube has three dark water hues: blue-teal near the top, teal, navy deep down.
    const t = i / (WATER_STEPS - 1);
    water.push(cube ? pond(t < 0.3 ? WATER_256[0] : t < 0.8 ? WATER_256[1] : WATER_256[2]) : pond(mix(mix(ART.waterTop, ART.waterDeep, t), base, 0.12)));
  }
  const silt: Color[][] = [];
  for (let k = 0; k < KIND_COUNT; k++) {
    const row: Color[] = [];
    for (let y = 0; y < POND_H; y++) row.push(pond(mix(mix(ART.silt, ART.siltDeep, y / (POND_H - 1)), KIND_COLORS[k]!, 0.3)));
    silt.push(row);
  }
  return {
    water,
    ripple: pond(ART.ripple),
    kind: KIND_COLORS.map(d),
    sheen: KIND_COLORS.map((c) => d(mix(c, ART.white, 0.4))),
    shade: KIND_COLORS.map((c) => d(mix(c, ART.black, 0.3))),
    silt,
    speck: d(ART.speck),
    marks: d(ART.marks),
    foam: d(ART.foam),
    ice: d(ART.ice),
    iceDeep: d(ART.iceDeep),
    frozen: pond(ART.frozen),
    bank: legibleOn(mix(theme.border.strong, ART.reed, 0.6), base, MIN_GLYPH_CONTRAST, [ART.reed, theme.border.strong, t.muted, t.secondary, t.primary]),
    base,
    text: textOn(t.primary, base),
    muted: textOn(t.muted, base),
    accent: textOn(theme.accent.primary, base),
    overlay,
    border: legibleOn(theme.border.strong, overlay, MIN_GLYPH_CONTRAST, [t.muted, t.secondary, t.primary]),
    cardTitle: textOn(theme.accent.primary, overlay),
    cardGood: textOn(theme.status.success, overlay),
    cardText: textOn(t.primary, overlay),
    cardMuted: textOn(t.muted, overlay),
    chipBg: theme.chip.keyBg,
    chipFg: legibleOn(theme.chip.keyFg, theme.chip.keyBg, MIN_TEXT_CONTRAST, [t.primary, base, ART.black, ART.white]),
    bannerFg: legibleOn(t.onAccent, theme.accent.primary, MIN_TEXT_CONTRAST, [base, t.primary, ART.black, ART.white]),
    ink: KIND_COLORS.map((c) => legibleOn(mix(d(c), ART.black, 0.7), d(c), MIN_GLYPH_CONTRAST, [ART.black, ART.white])),
  };
}
