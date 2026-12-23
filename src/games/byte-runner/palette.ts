/**
 * Byte Runner's colours. Two families:
 * - **Art** (`levelArt`, `HERO`, `ART`): the game's own picture, one palette per level (the circuit
 *   green boot sector, the blue server farm, the red firewall, the violet cloud layer), converted
 *   once from levels.ts and memoized with everything the renderer derives from it (depth shades,
 *   bevels, sky gradients), so the cell loops only index.
 * - **Chrome** (`chromePalette`): the HUD and the cards, from the active theme's tokens and checked
 *   against the surface they sit on, so words reach 4.5:1 and marks 3:1 on every built-in theme.
 */

import type { Color, ThemeTokens } from '../../engine/contracts/index.js';
import { MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, hex, legibleOn, mix } from '../../engine/contracts/index.js';
import { THEMES, type Theme } from './levels.js';

const BLACK = hex('#000000');
const WHITE = hex('#FFFFFF');

/** The robot. */
export const HERO = Object.freeze({
  head: hex('#EAF2FF'),
  eye: hex('#4FF0FF'),
  body: hex('#5B8DEF'),
  bodyDark: hex('#3B63C4'),
  bodyLight: hex('#8FB4FF'),
  visor: hex('#0B2140'),
  antennaOn: hex('#FF6B7A'),
  antennaOff: hex('#9AA8C8'),
});

/** Everything else the world shows that no level restyles. */
export const ART = Object.freeze({
  black: BLACK,
  white: WHITE,
  bit: hex('#7CFFB2'),
  bitShine: hex('#E8FFF2'),
  bitEdge: hex('#56D791'),
  bitInk: hex('#08301B'),
  chip: hex('#F2D45C'),
  chipHi: hex('#FFE58A'),
  chipInk: hex('#3A2A00'),
  chipSpark: hex('#FFF3B0'),
  bug: hex('#FFA94D'),
  bugDark: hex('#9A4214'),
  bugShade: hex('#D99041'),
  bugAntenna: hex('#FFBA71'),
  fly: hex('#D68CFF'),
  flyDark: hex('#7A3FA8'),
  flyWing: hex('#E0A9FF'),
  spike: hex('#FF4D6A'),
  spikeHi: hex('#FF9AAE'),
  glitch: hex('#FF79F2'),
  fireHot: hex('#FFD04A'),
  fire: hex('#FF5A2E'),
  fireWarn: hex('#FF8A50'),
  fireGlow: hex('#FF3000'),
  spikeGlow: hex('#FF0040'),
  pole: hex('#D8DEE9'),
  poleOff: hex('#8A8A9C'),
  flagOff: hex('#84849A'),
  portalCore: hex('#1A0F2E'),
  portalGlow: hex('#B07CFF'),
  violet: hex('#C48DE0'),
  teal: hex('#5FC4C4'),
  dust: hex('#AFC4E8'),
  dustDark: hex('#7F8FB0'),
  stompHot: hex('#FFA94D'),
  stompPale: hex('#FFD3A8'),
  die: hex('#FF2D4A'),
  dieFire: hex('#FF7A1A'),
  rainbow: Object.freeze(['#FF6B6B', '#F2D45C', '#7CFFB2', '#5FC4C4', '#5B8DEF', '#C48DE0', '#F28FB4'].map(hex)),
});

/** One level's art palette, with everything derived from it. */
export interface LevelArt {
  readonly skyTop: Color;
  readonly skyBottom: Color;
  readonly star: Color;
  readonly starBright: Color;
  readonly starSpark: Color;
  readonly clouds: boolean;
  readonly embers: boolean;
  readonly farLit: readonly Color[];
  readonly cityCol: Color;
  readonly cityTop: Color;
  readonly cityLit: readonly Color[];
  readonly antennaOn: Color;
  readonly rackFace: Color;
  readonly rackRim: Color;
  readonly rackSide: Color;
  readonly rackLine: Color;
  readonly rackLit: readonly Color[];
  readonly rackLitOff: readonly Color[];
  readonly cloudA: Color;
  readonly cloudATop: Color;
  readonly cloudB: Color;
  readonly cloudBTop: Color;
  readonly rain: readonly Color[];
  readonly ember: Color;
  /** `#` by depth below the surface (0..6). */
  readonly groundBg: readonly Color[];
  readonly groundTrace: readonly Color[];
  readonly groundTop: Color;
  readonly groundTopWide: Color;
  readonly groundLipL: Color;
  readonly groundLipR: Color;
  readonly groundBevelL: Color;
  readonly groundBevelR: Color;
  readonly via: Color;
  readonly viaDim: Color;
  readonly rackBg: Color;
  readonly rackFg: Color;
  readonly rackTop: Color;
  readonly rackTopWide: Color;
  readonly rackBevel: Color;
  readonly rackDim: Color;
  readonly rackLed: readonly Color[];
  readonly rackLedOff: Color;
  readonly girderBg: Color;
  readonly girderFg: Color;
  readonly girderTop: Color;
  readonly girderTopWide: Color;
  readonly beltArrowBg: Color;
  /** The conveyor's direction arrows (at least 3:1 on their cell). */
  readonly beltArrow: Color;
  readonly beltTop: Color;
  readonly platform: Color;
  readonly platformEnd: Color;
  readonly liftBg: Color;
  readonly liftRail: Color;
  readonly accent: Color;
  readonly accent2: Color;
  readonly accentText: Color;
  /** The glowing line between the HUD and the sky. */
  readonly hudEdge: Color;
  readonly chipInk: Color;
}

const artCache = new WeakMap<Theme, LevelArt>();

/** The art palette of a level theme (memoized). */
export function levelArt(th: Theme): LevelArt {
  const hit = artCache.get(th);
  if (hit !== undefined) return hit;
  const c = (s: string): Color => hex(s);
  const skyTop = c(th.skyTop);
  const skyBottom = c(th.skyBottom);
  const star = c(th.star);
  const far = c(th.far);
  const farLit = th.farLit.map(c);
  const cityCol = mix(far, skyBottom, 0.5);
  const groundBg0 = c(th.ground.bg);
  const groundFg = c(th.ground.fg);
  const groundTop = c(th.ground.top);
  const groundBg: Color[] = [];
  const groundTrace: Color[] = [];
  for (let d = 0; d <= 6; d++) {
    const base = mix(groundBg0, BLACK, Math.min(0.5, d * 0.08));
    groundBg.push(base);
    groundTrace.push(mix(groundFg, base, Math.min(0.5, d * 0.06)));
  }
  const rackBg = c(th.rack.bg);
  const rackFg = c(th.rack.fg);
  const girderBg = c(th.girder.bg);
  const girderTop = c(th.girder.top);
  const accent = c(th.accent);
  const accent2 = c(th.accent2);
  const via = c(th.ground.via);
  const rackFace = mix(far, WHITE, 0.025);
  const art: LevelArt = {
    skyTop,
    skyBottom,
    star,
    starBright: mix(star, WHITE, 0.35),
    starSpark: mix(star, WHITE, 0.2),
    clouds: th.backdrop === 'clouds',
    embers: th === THEMES.FIRE,
    farLit,
    cityCol,
    cityTop: mix(cityCol, farLit[0]!, 0.12),
    cityLit: farLit.map((l) => mix(l, cityCol, 0.6)),
    antennaOn: hex('#C45A5E'),
    rackFace,
    rackRim: mix(far, WHITE, 0.08),
    rackSide: mix(far, WHITE, 0.1),
    rackLine: mix(far, WHITE, 0.07),
    rackLit: farLit.map((l) => mix(l, far, 0.35)),
    rackLitOff: farLit.map((l) => mix(l, far, 0.85)),
    cloudA: far,
    cloudATop: mix(far, WHITE, 0.05),
    cloudB: mix(mix(far, skyBottom, 0.25), WHITE, 0.06),
    cloudBTop: mix(mix(mix(far, skyBottom, 0.25), WHITE, 0.06), WHITE, 0.05),
    rain: [0, 1, 2, 3, 4].map((d) => mix(farLit[0]!, mix(skyTop, skyBottom, 0.5), 0.55 + d * 0.09)),
    ember: mix(hex('#FFB36B'), skyBottom, 0.35),
    groundBg,
    groundTrace,
    groundTop,
    groundTopWide: mix(groundBg0, groundTop, 0.22),
    groundLipL: mix(groundTop, WHITE, 0.35),
    groundLipR: mix(groundTop, BLACK, 0.2),
    groundBevelL: mix(groundBg0, groundTop, 0.18),
    groundBevelR: mix(groundBg0, BLACK, 0.3),
    via,
    viaDim: mix(via, groundBg0, 0.4),
    rackBg,
    rackFg,
    rackTop: mix(rackFg, WHITE, 0.35),
    rackTopWide: mix(rackBg, rackFg, 0.3),
    rackBevel: mix(rackBg, rackFg, 0.5),
    rackDim: mix(rackFg, rackBg, 0.45),
    rackLed: th.rack.led.map(c),
    rackLedOff: mix(rackFg, rackBg, 0.5),
    girderBg,
    girderFg: c(th.girder.fg),
    girderTop,
    girderTopWide: mix(girderBg, girderTop, 0.2),
    beltArrowBg: mix(girderBg, accent2, 0.15),
    beltArrow: legibleOn(accent2, mix(girderBg, accent2, 0.15), MIN_GLYPH_CONTRAST, [WHITE]),
    beltTop: mix(girderTop, girderBg, 0.3),
    platform: c(th.platform),
    platformEnd: mix(c(th.platform), WHITE, 0.3),
    liftBg: mix(accent2, BLACK, 0.55),
    liftRail: mix(accent, skyBottom, 0.4),
    accent,
    accent2,
    accentText: mix(accent2, WHITE, 0.2),
    hudEdge: mix(accent, skyTop, 0.5),
    chipInk: hex('#10131C'),
  };
  artCache.set(th, art);
  return art;
}

const skyCache = new WeakMap<LevelArt, Map<number, readonly Color[]>>();

/** The sky gradient for a world window `h` rows tall (top to bottom, a faint accent glow low down). */
export function skyRows(art: LevelArt, h: number): readonly Color[] {
  let byH = skyCache.get(art);
  if (byH === undefined) {
    byH = new Map();
    skyCache.set(art, byH);
  }
  const hit = byH.get(h);
  if (hit !== undefined) return hit;
  const rows: Color[] = [];
  for (let y = 0; y < h; y++) {
    const t = h > 1 ? y / (h - 1) : 0;
    const base = mix(art.skyTop, art.skyBottom, t);
    rows.push(t > 0.55 ? mix(base, art.accent, (t - 0.55) * 0.12) : base);
  }
  if (byH.size > 16) byH.clear();
  byH.set(h, rows);
  return rows;
}

/** The HUD's and the cards' colours, from the theme. */
export interface ChromePalette {
  readonly hudBg: Color;
  readonly hudText: Color;
  readonly hudMuted: Color;
  readonly hudAccent: Color;
  readonly hudGold: Color;
  readonly hudGood: Color;
  readonly hudDanger: Color;
  readonly hudBit: Color;
  readonly trackDone: Color;
  readonly trackTodo: Color;
  readonly lifeOn: Color;
  readonly lifeOff: Color;
  readonly overlay: Color;
  readonly border: Color;
  readonly cardTitle: Color;
  readonly cardGood: Color;
  readonly cardGold: Color;
  readonly cardDanger: Color;
  readonly cardText: Color;
  readonly cardMuted: Color;
  readonly chipBg: Color;
  readonly chipFg: Color;
  readonly accentBg: Color;
  readonly accentFg: Color;
  /** Floating labels pick from these by what they say. */
  readonly popGold: Color;
  readonly popAccent: Color;
  readonly popDanger: Color;
}

const chromeCache = new WeakMap<ThemeTokens, ChromePalette>();

/** The chrome palette for `theme` (memoized). */
export function chromePalette(theme: ThemeTokens): ChromePalette {
  const hit = chromeCache.get(theme);
  if (hit !== undefined) return hit;
  const base = theme.surface.base;
  const overlay = theme.surface.overlay;
  const t = theme.text;
  const text = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_TEXT_CONTRAST, [t.secondary, t.primary, WHITE, BLACK]);
  const mark = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_GLYPH_CONTRAST, [t.muted, t.secondary, t.primary, WHITE, BLACK]);
  const pal: ChromePalette = {
    hudBg: base,
    hudText: text(t.primary, base),
    hudMuted: text(t.muted, base),
    hudAccent: text(theme.accent.primary, base),
    hudGold: text(ART.chip, base),
    hudGood: text(theme.status.success, base),
    hudDanger: text(theme.status.danger, base),
    hudBit: text(ART.bit, base),
    trackDone: mark(theme.accent.primary, base),
    trackTodo: mark(theme.border.strong, base),
    lifeOn: mark(HERO.eye, base),
    lifeOff: mark(theme.border.normal, base),
    overlay,
    border: mark(theme.border.strong, overlay),
    cardTitle: text(theme.accent.primary, overlay),
    cardGood: text(theme.status.success, overlay),
    cardGold: text(ART.chip, overlay),
    cardDanger: text(theme.status.danger, overlay),
    cardText: text(t.primary, overlay),
    cardMuted: text(t.muted, overlay),
    chipBg: theme.chip.keyBg,
    chipFg: legibleOn(theme.chip.keyFg, theme.chip.keyBg, MIN_TEXT_CONTRAST, [t.primary, base, BLACK, WHITE]),
    accentBg: theme.accent.primary,
    accentFg: legibleOn(t.onAccent, theme.accent.primary, MIN_TEXT_CONTRAST, [base, t.primary, BLACK, WHITE]),
    popGold: ART.chip,
    popAccent: theme.accent.primary,
    popDanger: theme.status.danger,
  };
  chromeCache.set(theme, pal);
  return pal;
}
