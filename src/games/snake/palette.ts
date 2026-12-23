/**
 * Snake's colours for one frame, derived from the active theme where the hub's look should reach
 * into the game (the snake wears seat 1's colour, the garden floor leans on the theme's base, text
 * and cards use theme tokens) and from the game's own art palette elsewhere (apples, stones, the
 * hedge). Built once per render, so the pixel loop only indexes arrays.
 *
 * Everything that is read rather than looked at (the HUD in the hedge, card text, the frame and card
 * borders) comes from theme tokens checked against the surface it sits on: text reaches 4.5:1 and
 * borders 3:1 on every built-in theme, falling back to stronger tokens where a theme's own muted or
 * accent colour would not (the Game Boy screen's muted green on its light green, for one).
 */

import type { Color, ThemeTokens } from '../../engine/contracts/index.js';
import { MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, hex, legibleOn, mix } from '../../engine/contracts/index.js';

/** Fixed art colours (the game's own; themes do not restyle fruit). */
export const ART = Object.freeze({
  moss: hex('#2E6B3A'),
  hedge: hex('#4FA35F'),
  apple: hex('#FF4D5E'),
  appleHi: hex('#FFB3BA'),
  appleLo: hex('#B8283A'),
  leaf: hex('#5FD27A'),
  gold: hex('#FFD34D'),
  goldHi: hex('#FFF6C8'),
  goldLo: hex('#B88A1B'),
  stone: hex('#6E7480'),
  stoneHi: hex('#A2A8B3'),
  stoneLo: hex('#454A54'),
  eye: hex('#0B1410'),
  dead: hex('#5C6660'),
  white: hex('#FFFFFF'),
  black: hex('#000000'),
  crash: hex('#FF6A3D'),
  amber: hex('#D9762B'),
});

/** Most body shades precomputed (longer snakes reuse the last). */
export const BODY_SHADES = 48;

/** Everything one frame draws with. */
export interface SnakePalette {
  readonly floorA: Color;
  readonly floorB: Color;
  /** The frame around the garden (never dimmed: the HUD lives in it). */
  readonly hedge: Color;
  readonly base: Color;
  readonly head: Color;
  /** Body shades from just behind the head to the tail end. */
  readonly body: readonly Color[];
  /** The same shades, a touch darker, for every third segment (reads as scales and shows motion). */
  readonly bodyStripe: readonly Color[];
  readonly apple: Color;
  readonly appleHi: Color;
  readonly appleLo: Color;
  readonly leaf: Color;
  readonly gold: Color;
  readonly goldHi: Color;
  readonly goldLo: Color;
  readonly stone: Color;
  readonly stoneHi: Color;
  readonly stoneLo: Color;
  readonly eye: Color;
  readonly dead: Color;
  /** HUD text on `base`: the score, the quieter counters, the title and the golden countdown. */
  readonly text: Color;
  readonly muted: Color;
  readonly accent: Color;
  readonly hudGold: Color;
  readonly danger: Color;
  readonly success: Color;
  /** Cards: their surface, border and text levels (title, good news, body, quiet). */
  readonly overlay: Color;
  readonly border: Color;
  readonly cardTitle: Color;
  readonly cardGood: Color;
  readonly cardText: Color;
  readonly cardMuted: Color;
  readonly chipBg: Color;
  readonly chipFg: Color;
  /** The accent banner's text (on `accent`). */
  readonly bannerFg: Color;
}

const cache = new WeakMap<ThemeTokens, Map<string, SnakePalette>>();

/**
 * The palette for `theme`, dimmed towards black by `dim` (0..1) when a card covers the garden, with
 * the floor washed towards crash red by `flash` (0..1). Memoized per theme (a pure function).
 */
export function snakePalette(theme: ThemeTokens, dim = 0, flash = 0): SnakePalette {
  const f = Math.round(Math.max(0, Math.min(1, flash)) * 10) / 10;
  const key = `${dim}|${f}`;
  let byKey = cache.get(theme);
  if (byKey === undefined) {
    byKey = new Map();
    cache.set(theme, byKey);
  }
  const hit = byKey.get(key);
  if (hit !== undefined) return hit;
  if (byKey.size > 32) byKey.clear();
  const pal = buildPalette(theme, dim, f);
  byKey.set(key, pal);
  return pal;
}

/** How far the floor goes towards crash red at most: a blush. At 0.55 the whole board flashed (docs/architecture/ui.md). */
export const CRASH_WASH = 0.18;

function buildPalette(theme: ThemeTokens, dim: number, flash: number): SnakePalette {
  const d = (c: Color): Color => (dim > 0 ? mix(c, ART.black, dim) : c);
  const fl = (c: Color): Color => (flash > 0 ? mix(c, ART.crash, flash * CRASH_WASH) : c);
  const seat = theme.players[0];
  const head = mix(seat, ART.white, 0.3);
  const tailEnd = mix(mix(seat, ART.amber, 0.75), ART.black, 0.2);
  const body: Color[] = [];
  const stripe: Color[] = [];
  for (let i = 0; i < BODY_SHADES; i++) {
    const c = mix(seat, tailEnd, i / (BODY_SHADES - 1));
    body.push(d(c));
    stripe.push(d(mix(c, ART.black, 0.16)));
  }
  const base = theme.surface.base;
  const overlay = theme.surface.overlay;
  const t = theme.text;
  const textOn = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_TEXT_CONTRAST, [t.secondary, t.primary]);
  return {
    floorA: fl(d(mix(theme.surface.base, ART.moss, 0.3))),
    floorB: fl(d(mix(theme.surface.base, ART.moss, 0.38))),
    hedge: legibleOn(mix(theme.border.strong, ART.hedge, 0.6), base, MIN_GLYPH_CONTRAST, [ART.hedge, theme.border.strong, t.muted, t.secondary, t.primary]),
    base,
    head: d(head),
    body,
    bodyStripe: stripe,
    apple: d(ART.apple),
    appleHi: d(ART.appleHi),
    appleLo: d(ART.appleLo),
    leaf: d(ART.leaf),
    gold: d(ART.gold),
    goldHi: d(ART.goldHi),
    goldLo: d(ART.goldLo),
    stone: d(ART.stone),
    stoneHi: d(ART.stoneHi),
    stoneLo: d(ART.stoneLo),
    eye: ART.eye,
    dead: d(ART.dead),
    text: textOn(t.primary, base),
    muted: textOn(t.muted, base),
    accent: textOn(theme.accent.primary, base),
    hudGold: textOn(ART.gold, base),
    danger: theme.status.danger,
    success: theme.status.success,
    overlay,
    border: legibleOn(theme.border.strong, overlay, MIN_GLYPH_CONTRAST, [t.muted, t.secondary, t.primary]),
    cardTitle: textOn(theme.accent.primary, overlay),
    cardGood: textOn(theme.status.success, overlay),
    cardText: textOn(t.primary, overlay),
    cardMuted: textOn(t.muted, overlay),
    chipBg: theme.chip.keyBg,
    chipFg: legibleOn(theme.chip.keyFg, theme.chip.keyBg, MIN_TEXT_CONTRAST, [t.primary, base, ART.black, ART.white]),
    bannerFg: legibleOn(t.onAccent, theme.accent.primary, MIN_TEXT_CONTRAST, [base, t.primary, ART.black, ART.white]),
  };
}
