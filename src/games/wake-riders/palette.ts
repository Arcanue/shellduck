/**
 * Wake Riders' colours for one frame.
 *
 * The pond is the game's own picture and keeps its own colours on every theme: daytime water, white
 * foam, grey rocks, green reeds, four hull colours that differ in hue and in brightness. What is
 * read rather than looked at (the HUD in the bank, the cards, the frame) comes from theme tokens,
 * checked against the surface it sits on, so text reaches 4.5:1 and marks 3:1 on every built-in
 * theme. Built once per theme and dim level, so the pixel loop only indexes arrays.
 */

import type { Color, ThemeTokens } from '../../engine/contracts/index.js';
import { MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, ansi, hex, legibleOn, mix } from '../../engine/contracts/index.js';
import { MAX_RIDERS } from './module-state.js';

/** Fixed art colours. */
export const ART = Object.freeze({
  water: hex('#3590CF'),
  ripple: hex('#4A9ED9'),
  foam: hex('#F5FBFF'),
  rock: hex('#7C7468'),
  rockHi: hex('#A59C8E'),
  rockLo: hex('#57514A'),
  reed: hex('#2C7A3A'),
  reedHi: hex('#5DAE5B'),
  sprout: hex('#8FCB7A'),
  reedLo: hex('#1F5F2E'),
  cattail: hex('#7B4B26'),
  bank: hex('#C9B37A'),
  bankLo: hex('#A48E58'),
  shore: hex('#86C8EC'),
  shade: hex('#2B78B4'),
  grass: hex('#5A9742'),
  grassHi: hex('#72B056'),
  grassLo: hex('#487F36'),
  duck: hex('#FFD23F'),
  duckLo: hex('#DDA21F'),
  beak: hex('#F2811D'),
  white: hex('#FFFFFF'),
  black: hex('#10151C'),
});

/** Hull colours of riders 0–3: crimson, violet, orange, pine. */
export const HULLS: readonly Color[] = Object.freeze([hex('#D62839'), hex('#6B2FD0'), hex('#F28C0F'), hex('#0F5A4E')]);

/** Steps of a wake's fade: fresh foam first, nearly gone last. */
export const FADE_LEVELS = 4;

export interface WakePalette {
  /** The view's background and the HUD's (never dimmed: the HUD is read). */
  readonly base: Color;
  readonly water: Color;
  readonly ripple: Color;
  readonly rock: Color;
  readonly rockHi: Color;
  readonly rockLo: Color;
  readonly reed: Color;
  readonly reedHi: Color;
  readonly sprout: Color;
  readonly reedLo: Color;
  readonly cattail: Color;
  /** The bank: sand at the water's edge, then grass; `shore` is the light line where water meets it, `shade` water in shadow. */
  readonly sand: Color;
  readonly sandLo: Color;
  readonly shore: Color;
  readonly shade: Color;
  readonly grass: Color;
  readonly grassHi: Color;
  readonly grassLo: Color;
  readonly foam: Color;
  readonly duck: Color;
  readonly duckLo: Color;
  readonly beak: Color;
  readonly eye: Color;
  /** Hull colour per rider, and its lit deck and its underside. */
  readonly hull: readonly Color[];
  readonly hullHi: readonly Color[];
  readonly hullLo: readonly Color[];
  /** A wake is a ribbon: the rider's colour between two lines of foam. Per rider and fade level. */
  readonly wake: readonly (readonly Color[])[];
  readonly wakeFoam: readonly (readonly Color[])[];
  /** Marks on water for the glyph renderer (3:1 on water). */
  readonly mark: Color;
  /** A digit on a rider's hull colour, per rider (4.5:1). */
  readonly onHull: readonly Color[];
  /** The frame around the pond. */
  readonly frame: Color;
  /** HUD on `base`: text, quiet text, an accent, a warning, and each rider's marker. */
  readonly text: Color;
  readonly muted: Color;
  readonly accent: Color;
  readonly warn: Color;
  readonly marker: readonly Color[];
  /** A rider's number on `base`, where riders are numbers and not colour blocks (text: 4.5:1). */
  readonly markerText: readonly Color[];
  /** Empty pips and the empty part of the tank, on the HUD strip. */
  readonly track: Color;
  /** Cards: surface, border and text levels; the selected chip; the focused row's marker. */
  readonly overlay: Color;
  readonly border: Color;
  readonly cardTitle: Color;
  readonly cardText: Color;
  readonly cardMuted: Color;
  readonly cardGood: Color;
  readonly cardWarn: Color;
  /** The one thing to press, and the titles in pixel letters (`goLow` is their lower half). */
  readonly goBg: Color;
  readonly goLow: Color;
  readonly goFg: Color;
  /** Words on `track`, and the dark band behind the winner. */
  readonly onTrack: Color;
  readonly night: Color;
  readonly chipBg: Color;
  readonly chipFg: Color;
  /** A rider's marker on the card surface, and its number there (text: 4.5:1). */
  readonly cardMarker: readonly Color[];
  readonly cardMarkerText: readonly Color[];
}

const cache = new WeakMap<ThemeTokens, Map<number, WakePalette>>();

/**
 * The palette for `theme`, with the pond dimmed towards a dark blue by `dim` (0 or 1: under a card).
 * `basic`: the terminal has 16 colours, so the pond is painted in those, chosen by hand (the nearest
 * of the 16 to daytime water is a grey, the same as the rocks').
 */
export function wakePalette(theme: ThemeTokens, dim = 0, basic = false): WakePalette {
  let byDim = cache.get(theme);
  if (byDim === undefined) {
    byDim = new Map();
    cache.set(theme, byDim);
  }
  const key = basic ? dim + 2 : dim;
  let pal = byDim.get(key);
  if (pal === undefined) {
    pal = basic ? { ...build(theme, dim), ...BASIC } : build(theme, dim);
    byDim.set(key, pal);
  }
  return pal;
}

const four = (...of: readonly number[]): readonly Color[] => Object.freeze(of.map((n) => ansi(n)));
/** The picture in the terminal's 16 colours. Cards do not dim it: there is nothing darker to go to. */
const BASIC: Partial<WakePalette> = Object.freeze({
  water: ansi(4),
  ripple: ansi(12),
  shore: ansi(12),
  shade: ansi(4),
  rock: ansi(8),
  rockHi: ansi(7),
  rockLo: ansi(8),
  reed: ansi(2),
  reedHi: ansi(10),
  reedLo: ansi(2),
  cattail: ansi(3),
  sprout: ansi(10),
  sand: ansi(7),
  sandLo: ansi(7),
  grass: ansi(2),
  grassHi: ansi(10),
  grassLo: ansi(2),
  foam: ansi(15),
  duck: ansi(11),
  duckLo: ansi(3),
  beak: ansi(3),
  eye: ansi(0),
  hull: four(9, 13, 3, 14),
  hullHi: four(9, 13, 3, 14),
  hullLo: four(1, 5, 3, 6),
  wake: Object.freeze([1, 5, 3, 6].map((n) => four(n, n, n, 12))),
  wakeFoam: Object.freeze([9, 13, 11, 14].map((n) => four(n, n, n, 12))),
  goBg: ansi(11),
  goLow: ansi(3),
  goFg: ansi(0),
  night: ansi(0),
});

function build(theme: ThemeTokens, dim: number): WakePalette {
  const base = theme.surface.base;
  const overlay = theme.surface.overlay;
  const t = theme.text;
  // Under a card the pond steps back: every art colour moves towards a dark blue.
  const d = (c: Color): Color => (dim > 0 ? mix(c, hex('#12324A'), 0.5) : c);
  const textOn = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_TEXT_CONTRAST, [t.primary, t.secondary, ART.white, ART.black]);
  const markOn = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_GLYPH_CONTRAST, [mix(c, ART.white, 0.45), mix(c, ART.black, 0.45), t.primary]);
  // A digit is text: the hull colour, pushed towards white or black until it reads, else the theme's text.
  const numberOn = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_TEXT_CONTRAST, [mix(c, ART.white, 0.45), mix(c, ART.black, 0.45), mix(c, ART.white, 0.7), mix(c, ART.black, 0.7), t.primary]);
  const water = d(ART.water);
  const track = mix(overlay, t.muted, 0.35);
  const hull = HULLS.slice(0, MAX_RIDERS).map(d);
  // Fresh foam first, nearly gone last: every level is a step towards the water.
  const fading = (fresh: Color): Color[] => Array.from({ length: FADE_LEVELS }, (_, l) => d(mix(fresh, ART.water, (l * 0.8) / FADE_LEVELS)));
  return {
    base,
    water,
    ripple: d(ART.ripple),
    rock: d(ART.rock),
    rockHi: d(ART.rockHi),
    rockLo: d(ART.rockLo),
    reed: d(ART.reed),
    reedHi: d(ART.reedHi),
    sprout: d(ART.sprout),
    reedLo: d(ART.reedLo),
    cattail: d(ART.cattail),
    sand: d(ART.bank),
    sandLo: d(ART.bankLo),
    shore: d(ART.shore),
    shade: d(ART.shade),
    grass: d(ART.grass),
    grassHi: d(ART.grassHi),
    grassLo: d(ART.grassLo),
    foam: d(ART.foam),
    duck: d(ART.duck),
    duckLo: d(ART.duckLo),
    beak: d(ART.beak),
    eye: d(ART.black),
    hull,
    hullHi: HULLS.slice(0, MAX_RIDERS).map((h) => d(mix(h, ART.white, 0.4))),
    hullLo: HULLS.slice(0, MAX_RIDERS).map((h) => d(mix(h, ART.black, 0.4))),
    wake: HULLS.slice(0, MAX_RIDERS).map((h) => fading(mix(h, ART.foam, 0.28))),
    wakeFoam: HULLS.slice(0, MAX_RIDERS).map((h) => fading(mix(ART.foam, h, 0.1))),
    mark: legibleOn(d(ART.foam), water, MIN_GLYPH_CONTRAST, [ART.white, ART.black]),
    onHull: hull.map((h) => legibleOn(ART.white, h, MIN_TEXT_CONTRAST, [ART.black])),
    frame: legibleOn(mix(theme.border.strong, ART.bank, 0.6), base, MIN_GLYPH_CONTRAST, [ART.bank, theme.border.strong, t.muted, t.secondary, t.primary]),
    text: textOn(t.primary, base),
    muted: textOn(t.muted, base),
    accent: textOn(theme.accent.primary, base),
    warn: textOn(theme.status.warning, base),
    marker: HULLS.slice(0, MAX_RIDERS).map((h) => markOn(h, base)),
    markerText: HULLS.slice(0, MAX_RIDERS).map((h) => numberOn(h, base)),
    track,
    onTrack: textOn(t.primary, track),
    night: hex('#12324A'),
    overlay,
    border: legibleOn(theme.border.strong, overlay, MIN_GLYPH_CONTRAST, [t.muted, t.secondary, t.primary]),
    cardTitle: textOn(theme.accent.primary, overlay),
    cardText: textOn(t.primary, overlay),
    cardMuted: textOn(t.muted, overlay),
    cardGood: textOn(theme.status.success, overlay),
    cardWarn: textOn(theme.status.warning, overlay),
    goBg: ART.duck,
    goLow: ART.beak,
    goFg: ART.black,
    chipBg: theme.chip.keyBg,
    chipFg: legibleOn(theme.chip.keyFg, theme.chip.keyBg, MIN_TEXT_CONTRAST, [t.primary, base, ART.black, ART.white]),
    cardMarker: HULLS.slice(0, MAX_RIDERS).map((h) => markOn(h, overlay)),
    cardMarkerText: HULLS.slice(0, MAX_RIDERS).map((h) => numberOn(h, overlay)),
  };
}
