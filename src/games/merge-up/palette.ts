/**
 * Merge Up's colours: the first version's board and tile ladder (the game's own art: cream and sand, a
 * hot ember ramp, molten gold, then pink, violet and gold at the top, on a dark wooden tray), and
 * everything else derived from the active theme, so the panel and the cards sit in the hub's look.
 *
 * Everything that is read rather than looked at (tile numbers, the panel, card text, button labels)
 * is checked against what it sits on: text reaches 4.5:1 and marks 3:1 on every built-in theme,
 * falling back to stronger tokens where a theme's own colour would not.
 */

import type { Color, ThemeTokens } from '../../engine/contracts/index.js';
import { MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, hex, legibleOn, mix } from '../../engine/contracts/index.js';

export const WHITE = hex('#FFFFFF');
export const INK = hex('#2B1808');

/** Tile faces by value (the game's own ladder; themes do not restyle tiles). */
const TILE_FACE: ReadonlyMap<number, Color> = new Map([
  [2, hex('#F6EEE0')],
  [4, hex('#F3DCAE')],
  [8, hex('#FFAD66')],
  [16, hex('#FF8C42')],
  [32, hex('#FF6A4A')],
  [64, hex('#D93A2C')],
  [128, hex('#F5C84C')],
  [256, hex('#FFB21F')],
  [512, hex('#FF4F9A')],
  [1024, hex('#A45CFF')],
  [2048, hex('#FFD84A')],
  [4096, hex('#3FD9CC')],
  [8192, hex('#5B8CFF')],
]);
const BEYOND = hex('#7FE0FF');

/** The tray under the tiles, its empty wells and the arrows on its rim. */
const TRAY = hex('#4A382E');
const WELL = hex('#251B16');
const RIM = hex('#F4B392');

/** The face colour of a tile. */
export function tileFace(value: number): Color {
  return TILE_FACE.get(value) ?? BEYOND;
}

/** One tile's colours: face, shadow edge and the number's ink (4.5:1 on the face). */
export interface TileLook {
  readonly face: Color;
  readonly edge: Color;
  readonly ink: Color;
}

const tileCache = new Map<number, TileLook>();

/** Colours for a tile of `value`. */
export function tileLook(value: number): TileLook {
  let t = tileCache.get(value);
  if (t === undefined) {
    const face = tileFace(value);
    t = { face, edge: mix(face, INK, 0.28), ink: legibleOn(INK, face, MIN_TEXT_CONTRAST, [WHITE, hex('#000000')]) };
    tileCache.set(value, t);
  }
  return t;
}

/** Everything else one frame draws with, from the theme. */
export interface MergePalette {
  readonly base: Color;
  /** The tray under the tiles, and the empty wells. */
  readonly pond: Color;
  readonly well: Color;
  /** Edge arrows on the tray's rim (3:1 on the tray). */
  readonly arrow: Color;
  /** Text on the base: primary, quiet, accent, good news and warnings. */
  readonly text: Color;
  readonly muted: Color;
  readonly accent: Color;
  readonly good: Color;
  readonly warn: Color;
  readonly danger: Color;
  /** Cards: their surface, border and text levels. */
  readonly overlay: Color;
  readonly border: Color;
  readonly cardTitle: Color;
  readonly cardGood: Color;
  readonly cardText: Color;
  readonly cardMuted: Color;
  /** Key chips on the base and on cards. */
  readonly chipBg: Color;
  readonly chipFg: Color;
}

const cache = new WeakMap<ThemeTokens, MergePalette>();

/** The palette for `theme` (memoized: a pure function of the tokens). */
export function mergePalette(theme: ThemeTokens): MergePalette {
  let pal = cache.get(theme);
  if (pal === undefined) {
    pal = build(theme);
    cache.set(theme, pal);
  }
  return pal;
}

function build(theme: ThemeTokens): MergePalette {
  const t = theme.text;
  const base = theme.surface.base;
  const overlay = theme.surface.overlay;
  const textOn = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_TEXT_CONTRAST, [t.secondary, t.primary]);
  return {
    base,
    pond: TRAY,
    well: WELL,
    arrow: RIM,
    text: textOn(t.primary, base),
    muted: textOn(t.muted, base),
    accent: textOn(theme.accent.primary, base),
    good: textOn(theme.status.success, base),
    warn: textOn(theme.status.warning, base),
    danger: textOn(theme.status.danger, base),
    overlay,
    border: legibleOn(theme.border.strong, overlay, MIN_GLYPH_CONTRAST, [t.muted, t.secondary, t.primary]),
    cardTitle: textOn(theme.accent.primary, overlay),
    cardGood: textOn(theme.status.success, overlay),
    cardText: textOn(t.primary, overlay),
    cardMuted: textOn(t.muted, overlay),
    chipBg: theme.chip.keyBg,
    chipFg: legibleOn(theme.chip.keyFg, theme.chip.keyBg, MIN_TEXT_CONTRAST, [t.primary, base, INK, WHITE]),
  };
}
