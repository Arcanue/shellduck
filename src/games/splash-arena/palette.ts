/**
 * Splash Arena's colours for one frame. The pond's art (water, reeds, stones, seeds, splashes) is the
 * game's own; the ducks wear the theme's seat colours where those stand out in a pond (`seatColours`),
 * so "you are yellow" means the same here as in the hub; everything that is read rather than looked
 * at (HUD, cards, labels) comes from theme tokens
 * checked against the surface it sits on, so text reaches 4.5:1 and marks 3:1 on every built-in
 * theme. Built once per theme and dim level, so the pixel loops only index it.
 */

import type { Color, ThemeTokens } from '../../engine/contracts/index.js';
import { MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, ansi, blue, green, hex, legibleOn, mix, red, resolveRgb, rgb } from '../../engine/contracts/index.js';
import { ITEM_KINDS, MAX_DUCKS } from './rules.js';

/** Fixed art colours. */
export const ART = Object.freeze({
  water: hex('#2B8CA0'),
  waterDark: hex('#1F7388'),
  deep: hex('#103652'),
  deepHi: hex('#1E5578'),
  bank: hex('#6F9440'),
  bankHi: hex('#9DBE5A'),
  bankLo: hex('#4B6B2B'),
  stone: hex('#8A919C'),
  stoneHi: hex('#C3C9D2'),
  stoneLo: hex('#565C68'),
  reed: hex('#4A9A46'),
  reedHi: hex('#A5E08A'),
  reedLo: hex('#1F5A36'),
  cattail: hex('#8A5A2B'),
  splash: hex('#8FE9F8'),
  foam: hex('#FFFFFF'),
  seed: hex('#B07A32'),
  seedHi: hex('#E6C27A'),
  seedFill: hex('#7FE3F5'),
  sprout: hex('#8BE06A'),
  pad: hex('#F4FBFF'),
  padLo: hex('#C9E4EC'),
  ring: hex('#FFD84D'),
  goldLow: hex('#F58220'),
  night: hex('#0B2836'),
  ground: hex('#2C4A24'),
  tuft: hex('#3C6130'),
  white: hex('#FFFFFF'),
  black: hex('#000000'),
  eye: hex('#101820'),
});

/** The colour of each power-up's shape on its pale pad (index = Item, 0 unused). Dark enough to read on the pad. */
const ITEM_ART: readonly Color[] = Object.freeze([ART.black, hex('#1877C9'), hex('#9A5A14'), hex('#D4501A'), hex('#B82C74'), hex('#A87A00')]);

export interface SplashPalette {
  /** The view behind everything, and HUD text levels on it. */
  readonly base: Color;
  readonly text: Color;
  readonly muted: Color;
  readonly accent: Color;
  readonly danger: Color;
  readonly good: Color;
  readonly warn: Color;
  /** Cards: surface, border, text levels and the highlighted row. */
  readonly overlay: Color;
  readonly border: Color;
  readonly cardTitle: Color;
  readonly cardText: Color;
  readonly cardMuted: Color;
  readonly cardGood: Color;
  readonly cardDanger: Color;
  readonly selBg: Color;
  readonly selFg: Color;
  /** An empty place in a row of marks on a card, a line across it. */
  readonly track: Color;
  /** Large digits on a card. */
  readonly digit: Color;
  /** The one thing to press, a key on its chip. */
  readonly go: Color;
  readonly onGo: Color;
  readonly chip: Color;
  readonly onChip: Color;
  /** Large letters: their upper and lower half, their shadow, and the band they stand on over the pond. */
  readonly gold: Color;
  readonly goldLow: Color;
  readonly shade: Color;
  readonly night: Color;
  /** The meadow around the pond, and its tufts. */
  readonly ground: Color;
  readonly tuft: Color;
  /** The pond. */
  readonly waterA: Color;
  readonly waterB: Color;
  readonly bank: Color;
  readonly bankHi: Color;
  readonly bankLo: Color;
  readonly stone: Color;
  readonly stoneHi: Color;
  readonly stoneLo: Color;
  readonly reed: Color;
  readonly reedHi: Color;
  readonly reedLo: Color;
  readonly cattail: Color;
  readonly deep: Color;
  readonly deepHi: Color;
  /** A cell the tide takes next. */
  readonly tideWarn: Color;
  /** A burst, from its first tick (index 0) to its last. */
  readonly splash: readonly Color[];
  /** The water beside a burst's band, same index. */
  readonly spray: readonly Color[];
  readonly seed: Color;
  readonly seedHi: Color;
  readonly seedFill: Color;
  readonly seedHot: Color;
  readonly sprout: Color;
  readonly pad: Color;
  readonly padLo: Color;
  readonly items: readonly Color[];
  readonly ring: Color;
  readonly beak: Color;
  readonly eye: Color;
  /** Ducks: body, head (lighter) and wing (darker), by seat. */
  readonly duck: readonly Color[];
  readonly duckHi: readonly Color[];
  readonly duckLo: readonly Color[];
  // Glyph cells (ASCII terminals, tiny views): marks on the pond's own backgrounds.
  readonly onWater: Color;
  readonly onStone: Color;
  readonly onReed: Color;
  readonly onDeep: Color;
  /** On a cell the tide takes next. */
  readonly onWarn: Color;
  /** On a burst, by tick (index as `splash`). */
  readonly onSplash: readonly Color[];
  /** A duck's number on its seat colour (and on the paler one it blinks in), a seed's count on the seed, a power-up's mark on the pad. */
  readonly onDuck: readonly Color[];
  readonly onDuckHi: readonly Color[];
  readonly onSeed: Color;
  readonly onSeedHot: Color;
  readonly onPad: readonly Color[];
  /** The frame around a glyph pond, on the base. */
  readonly frame: Color;
}

/**
 * Colours a duck wears when its seat colour will not do, in the order they are tried: none is near
 * the water, and they are far from each other.
 */
const SPARE_SEATS: readonly Color[] = Object.freeze([hex('#F08A4B'), hex('#F4F1E8'), hex('#B48CFF'), hex('#E86A9A'), hex('#FFD84D'), hex('#1B1F2A'), hex('#D43C3C')]);

/** How far apart two colours must be (in RGB, of 441) for two ducks, or a duck and the water, to be told apart at a glance. */
export const SEAT_APART = 75;

/** The distance between two colours in RGB; 0 when either has no RGB to measure. */
export function colourDistance(a: Color, b: Color): number {
  const ra = resolveRgb(a);
  const rb = resolveRgb(b);
  if (ra === undefined || rb === undefined) return 0;
  const ca = rgb((ra >> 16) & 0xff, (ra >> 8) & 0xff, ra & 0xff);
  const cb = rgb((rb >> 16) & 0xff, (rb >> 8) & 0xff, rb & 0xff);
  const dr = red(ca) - red(cb);
  const dg = green(ca) - green(cb);
  const db = blue(ca) - blue(cb);
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * The four ducks' colours: the theme's seat colours where they work in a pond, so "you are yellow"
 * means the same here as in the hub. A seat colour that is close to the water (a teal duck on teal
 * water) or to an earlier duck's (a theme with two seat colours for four seats) is swapped for a
 * spare, so the four ducks are always four colours and none is the pond's.
 */
export function seatColours(theme: ThemeTokens): Color[] {
  const out: Color[] = [];
  const fits = (c: Color): boolean => {
    if (colourDistance(c, ART.water) < SEAT_APART || colourDistance(c, ART.waterDark) < SEAT_APART) return false;
    for (const taken of out) if (colourDistance(c, taken) < SEAT_APART) return false;
    return true;
  };
  for (let i = 0; i < MAX_DUCKS; i++) {
    const seat = theme.players[i];
    let pick = seat !== undefined && fits(seat) ? seat : undefined;
    for (let k = 0; pick === undefined && k < SPARE_SEATS.length; k++) if (fits(SPARE_SEATS[k]!)) pick = SPARE_SEATS[k]!;
    out.push(pick ?? SPARE_SEATS[i % SPARE_SEATS.length]!);
  }
  return out;
}

/**
 * The picture in the terminal's 16 colours, chosen by hand: rounding the art above to them leaves
 * reeds, stones and water one grey. The words keep the theme's own 16-colour tokens.
 */
const BASIC: Partial<SplashPalette> = Object.freeze({
  track: ansi(8),
  digit: ansi(15),
  go: ansi(11),
  onGo: ansi(0),
  gold: ansi(11),
  goldLow: ansi(3),
  shade: ansi(0),
  night: ansi(0),
  ground: ansi(0),
  tuft: ansi(2),
  waterA: ansi(6),
  waterB: ansi(6),
  bank: ansi(2),
  bankHi: ansi(10),
  bankLo: ansi(2),
  stone: ansi(7),
  stoneHi: ansi(15),
  stoneLo: ansi(8),
  reed: ansi(10),
  reedHi: ansi(11),
  reedLo: ansi(2),
  cattail: ansi(3),
  deep: ansi(4),
  deepHi: ansi(12),
  tideWarn: ansi(12),
  splash: Object.freeze([ansi(15), ansi(15), ansi(14), ansi(14), ansi(14), ansi(14)]),
  spray: Object.freeze([ansi(14), ansi(14), ansi(6), ansi(6), ansi(6), ansi(6)]),
  seed: ansi(3),
  seedHi: ansi(11),
  seedFill: ansi(14),
  seedHot: ansi(15),
  sprout: ansi(10),
  pad: ansi(15),
  padLo: ansi(7),
  items: Object.freeze([ansi(0), ansi(4), ansi(3), ansi(9), ansi(5), ansi(1)]),
  ring: ansi(11),
  beak: ansi(9),
  eye: ansi(0),
  duck: Object.freeze([ansi(11), ansi(15), ansi(13), ansi(9)]),
  duckHi: Object.freeze([ansi(15), ansi(7), ansi(15), ansi(15)]),
  duckLo: Object.freeze([ansi(3), ansi(8), ansi(5), ansi(1)]),
  onDuck: Object.freeze([ansi(0), ansi(0), ansi(0), ansi(0)]),
  onDuckHi: Object.freeze([ansi(0), ansi(0), ansi(0), ansi(0)]),
});

const cache = new WeakMap<ThemeTokens, Map<number, SplashPalette>>();

/**
 * The palette for `theme`; `dim` (0 or 1) darkens the pond under a card, `basic` is for a picture in
 * the terminal's 16 colours (which cannot be darkened). Memoized (a pure function).
 */
export function splashPalette(theme: ThemeTokens, dim = 0, basic = false): SplashPalette {
  let made = cache.get(theme);
  if (made === undefined) {
    made = new Map();
    cache.set(theme, made);
  }
  const key = basic ? 2 : dim !== 0 ? 1 : 0;
  const hit = made.get(key);
  if (hit !== undefined) return hit;
  const pal = basic ? { ...build(theme, false), ...BASIC } : build(theme, dim !== 0);
  made.set(key, pal);
  return pal;
}

function build(theme: ThemeTokens, dim: boolean): SplashPalette {
  const base = theme.surface.base;
  const overlay = theme.surface.overlay;
  const t = theme.text;
  // Under a card the pond steps back: towards the theme's base, so light themes stay light.
  const d = (c: Color): Color => (dim ? mix(c, base, 0.55) : c);
  const textOn = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_TEXT_CONTRAST, [t.primary, t.secondary, ART.white, ART.black]);
  const markOn = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_GLYPH_CONTRAST, [t.primary, ART.white, ART.black]);
  const waterA = d(ART.water);
  const waterB = d(ART.waterDark);
  const splash: Color[] = [];
  const spray: Color[] = [];
  // Six ticks in three looks (white, bright, fading): a burst repaints its cells three times, not
  // six, which is what keeps a chain inside the frame budget.
  const steps = [0, 0, 0.65, 0.65, 1, 1];
  for (let k = 0; k < steps.length; k++) {
    const body = mix(ART.foam, ART.splash, steps[k]!);
    splash.push(d(k >= 4 ? mix(body, ART.water, 0.35) : body));
    spray.push(d(mix(ART.splash, ART.water, 0.5)));
  }
  const duck: Color[] = [];
  const duckHi: Color[] = [];
  const duckLo: Color[] = [];
  const onDuck: Color[] = [];
  const onDuckHi: Color[] = [];
  const seats = seatColours(theme);
  for (let i = 0; i < MAX_DUCKS; i++) {
    const seat = seats[i]!;
    duck.push(d(seat));
    duckHi.push(d(mix(seat, ART.white, 0.45)));
    duckLo.push(d(mix(seat, ART.black, 0.28)));
    onDuck.push(legibleOn(ART.black, duck[i]!, MIN_TEXT_CONTRAST, [ART.white, ART.eye]));
    onDuckHi.push(legibleOn(ART.black, duckHi[i]!, MIN_TEXT_CONTRAST, [ART.white, ART.eye]));
  }
  const items: Color[] = [];
  const onPad: Color[] = [];
  for (let k = 0; k <= ITEM_KINDS; k++) {
    items.push(d(ITEM_ART[k]!));
    onPad.push(legibleOn(d(ITEM_ART[k]!), d(ART.pad), MIN_TEXT_CONTRAST, [ART.black, ART.white]));
  }
  const onSplash = splash.map((c) => legibleOn(ART.deep, c, MIN_TEXT_CONTRAST, [ART.black, ART.white]));
  return {
    base,
    text: textOn(t.primary, base),
    muted: textOn(t.muted, base),
    accent: textOn(theme.accent.primary, base),
    danger: textOn(theme.status.danger, base),
    good: textOn(theme.status.success, base),
    warn: textOn(theme.status.warning, base),
    overlay,
    border: legibleOn(theme.border.strong, overlay, MIN_GLYPH_CONTRAST, [t.muted, t.secondary, t.primary]),
    cardTitle: textOn(theme.accent.primary, overlay),
    cardText: textOn(t.primary, overlay),
    cardMuted: textOn(t.muted, overlay),
    cardGood: textOn(theme.status.success, overlay),
    cardDanger: legibleOn(theme.status.danger, overlay, MIN_TEXT_CONTRAST, [mix(theme.status.danger, ART.white, 0.3), mix(theme.status.danger, ART.black, 0.3), mix(theme.status.danger, ART.white, 0.5), t.primary]),
    selBg: theme.focus.selectionBg,
    selFg: legibleOn(theme.focus.selectionFg, theme.focus.selectionBg, MIN_TEXT_CONTRAST, [t.primary, t.onAccent, ART.white, ART.black]),
    track: legibleOn(mix(overlay, t.muted, 0.35), overlay, 1.4, [t.muted]),
    digit: textOn(t.primary, overlay),
    go: ART.ring,
    onGo: ART.black,
    chip: theme.chip.keyBg,
    onChip: textOn(theme.chip.keyFg, theme.chip.keyBg),
    gold: ART.ring,
    goldLow: ART.goldLow,
    shade: ART.eye,
    night: ART.night,
    ground: d(ART.ground),
    tuft: d(ART.tuft),
    waterA,
    waterB,
    bank: d(ART.bank),
    bankHi: d(ART.bankHi),
    bankLo: d(ART.bankLo),
    stone: d(ART.stone),
    stoneHi: d(ART.stoneHi),
    stoneLo: d(ART.stoneLo),
    reed: d(ART.reed),
    reedHi: d(ART.reedHi),
    reedLo: d(ART.reedLo),
    cattail: d(ART.cattail),
    deep: d(ART.deep),
    deepHi: d(ART.deepHi),
    tideWarn: d(mix(ART.water, ART.deep, 0.6)),
    splash,
    spray,
    seed: d(ART.seed),
    seedHi: d(ART.seedHi),
    seedFill: d(ART.seedFill),
    seedHot: d(ART.foam),
    sprout: d(ART.sprout),
    pad: d(ART.pad),
    padLo: d(ART.padLo),
    items,
    ring: d(ART.ring),
    beak: d(theme.brand.beak),
    eye: ART.eye,
    duck,
    duckHi,
    duckLo,
    onWater: markOn(ART.white, waterB),
    onStone: markOn(ART.black, d(ART.stone)),
    onReed: markOn(ART.reedHi, d(ART.reedLo)),
    onDeep: markOn(ART.splash, d(ART.deep)),
    onWarn: markOn(ART.splash, d(mix(ART.water, ART.deep, 0.6))),
    onSplash,
    onDuck,
    onDuckHi,
    onSeed: legibleOn(ART.black, d(ART.seed), MIN_TEXT_CONTRAST, [ART.white]),
    onSeedHot: legibleOn(ART.black, d(ART.foam), MIN_TEXT_CONTRAST, [ART.white]),
    onPad,
    frame: legibleOn(mix(ART.bank, theme.border.strong, 0.3), base, MIN_GLYPH_CONTRAST, [ART.bank, theme.border.strong, t.muted, t.primary]),
  };
}
