/**
 * Bread Lobbers' colours for one frame. The pond, the banks and the bread are the game's own art
 * (themes do not repaint sand); what is read rather than looked at (the controls, duck tags, banners,
 * cards) comes from theme tokens checked against the surface it sits on, so text reaches 4.5:1 and
 * marks 3:1 on every built-in theme. Ducks wear the theme's seat colours, as seats do everywhere.
 * With 16 colours the picture has a palette of its own, chosen by hand.
 *
 * Built once per theme and memoized: the pixel loop only reads fields.
 */

import type { Color, ColorDepth, ThemeTokens } from '../../engine/contracts/index.js';
import { ColorKind, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, ansi, colorKind, hex, legibleOn, mix } from '../../engine/contracts/index.js';
import { MAX_DUCKS } from './rules.js';

/** Fixed art colours. */
export const ART = Object.freeze({
  /** The sky from the top down, in flat bands. */
  sky: Object.freeze([hex('#62B4E2'), hex('#6CBCEA'), hex('#8FD0F2'), hex('#A9DCF7'), hex('#BFE9F9')] as const),
  /** Hills far away: hardly darker than the sky, so no one takes them for a bank. */
  hill: hex('#A5D3DD'),
  hillNear: hex('#93C7CB'),
  cloud: hex('#F4FBFF'),
  sun: hex('#FFF1B0'),
  sunGlow: hex('#A9D9E4'),
  /** Streaks of wind, laid thinly over the sky. */
  gust: hex('#FFFFFF'),
  sand: hex('#E2C27C'),
  sandTop: hex('#F3E0A6'),
  sandSpeck: hex('#CDAA62'),
  clay: hex('#A86C44'),
  clayTop: hex('#C28654'),
  claySpeck: hex('#8E5836'),
  wet: hex('#7C90A8'),
  wetTop: hex('#A9C6DE'),
  /** Ground under the waterline. */
  dampSand: hex('#A9A981'),
  dampClay: hex('#806D5A'),
  reed: hex('#3F8F4E'),
  reedTip: hex('#7A4A2A'),
  water: hex('#2E93A6'),
  waterTop: hex('#8ADBE2'),
  waterDeep: hex('#236F8C'),
  glint: hex('#D6F6F8'),
  beak: hex('#F08A24'),
  eye: hex('#1B1B22'),
  white: hex('#FFFFFF'),
  black: hex('#000000'),
  crumb: hex('#FFF3C4'),
  crust: hex('#B9763A'),
  seed: hex('#5B4326'),
  acorn: hex('#B5651D'),
  drop: hex('#3F7FD9'),
  loaf: hex('#7A4A1E'),
  feather: hex('#FFFFFF'),
  puff: hex('#FFE08A'),
  puffHot: hex('#FF9F43'),
  spray: hex('#DDF7FF'),
  band: hex('#6B3F1D'),
  edge: hex('#5FA8CC'),
  gold: hex('#FFD43B'),
  goldLow: hex('#F58220'),
  /** The dark behind cards and large letters. */
  night: hex('#14313F'),
});

/** What the picture is painted with. */
export type LobArt = { readonly [K in keyof typeof ART]: K extends 'sky' ? readonly Color[] : Color };

/** The picture in the terminal's 16 colours, chosen by hand. */
const BASIC: LobArt = Object.freeze({
  sky: Object.freeze([ansi(12)]),
  hill: ansi(12),
  hillNear: ansi(12),
  cloud: ansi(15),
  sun: ansi(11),
  sunGlow: ansi(12),
  gust: ansi(14),
  sand: ansi(3),
  sandTop: ansi(11),
  sandSpeck: ansi(3),
  clay: ansi(1),
  clayTop: ansi(3),
  claySpeck: ansi(1),
  wet: ansi(8),
  wetTop: ansi(7),
  dampSand: ansi(8),
  dampClay: ansi(8),
  reed: ansi(2),
  reedTip: ansi(1),
  water: ansi(4),
  waterTop: ansi(14),
  waterDeep: ansi(4),
  glint: ansi(15),
  beak: ansi(9),
  eye: ansi(0),
  white: ansi(15),
  black: ansi(0),
  crumb: ansi(15),
  crust: ansi(1),
  seed: ansi(0),
  acorn: ansi(1),
  drop: ansi(12),
  loaf: ansi(1),
  feather: ansi(15),
  puff: ansi(11),
  puffHot: ansi(9),
  spray: ansi(15),
  band: ansi(0),
  edge: ansi(14),
  gold: ansi(11),
  goldLow: ansi(3),
  night: ansi(0),
});

/** The picture's palette for a view of this colour depth. */
export const lobArt = (depth: ColorDepth): LobArt => (depth === '16' ? BASIC : ART);

/** Everything one frame draws with. */
export interface LobPalette {
  /** The controls under the picture: their ground and text levels. */
  readonly hudBg: Color;
  readonly hudText: Color;
  /** `hudText` as a colour that can be painted (a theme's text may be the terminal's own default). */
  readonly digit: Color;
  readonly hudMuted: Color;
  readonly hudAccent: Color;
  /** The turn timer's chip in its last seconds. */
  readonly urgentBg: Color;
  readonly urgentFg: Color;
  /** The bread in hand. */
  readonly pickBg: Color;
  readonly pickFg: Color;
  /** A slot for a kind of bread, the one in hand, and the empty part of a gauge; what is written on a gauge. */
  readonly tile: Color;
  readonly onTile: Color;
  readonly tileMuted: Color;
  readonly tileOn: Color;
  readonly track: Color;
  readonly onTrack: Color;
  /** Fuel and power on their gauges, and what is written on them. */
  readonly fuel: Color;
  readonly onFuel: Color;
  readonly power: Color;
  readonly onPower: Color;
  /** The one thing to press. */
  readonly go: Color;
  readonly onGo: Color;
  /** Seat colours and the text that reads on them. */
  readonly seat: readonly Color[];
  readonly seatFg: readonly Color[];
  /** A seat's colour as text on a card. */
  readonly seatText: readonly Color[];
  /** Cards. */
  readonly overlay: Color;
  readonly border: Color;
  readonly cardTitle: Color;
  readonly cardGood: Color;
  readonly cardText: Color;
  readonly cardMuted: Color;
  /** What is chosen on a card. */
  readonly sel: Color;
  readonly onSel: Color;
  /** A key on its chip. */
  readonly chip: Color;
  readonly onChip: Color;
}

const cache = new WeakMap<ThemeTokens, LobPalette>();

/** The palette for `theme` (memoized: a pure function of the tokens). */
export function lobPalette(theme: ThemeTokens): LobPalette {
  const hit = cache.get(theme);
  if (hit !== undefined) return hit;
  const t = theme.text;
  const hudBg = theme.surface.raised;
  const overlay = theme.surface.overlay;
  const on = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_TEXT_CONTRAST, [t.primary, t.secondary, ART.black, ART.white]);
  // A theme of the terminal's own colours has nothing to mix: its empty parts are its dark grey.
  const mixed = (c: Color, by: number): Color => (colorKind(hudBg) === ColorKind.Rgb && colorKind(c) === ColorKind.Rgb ? mix(hudBg, c, by) : ansi(8));
  const tile = colorKind(hudBg) === ColorKind.Rgb ? mixed(t.muted, 0.22) : hudBg;
  const track = mixed(t.muted, 0.4);
  const text = on(t.primary, hudBg);
  const go = ART.gold;
  const seat: Color[] = [];
  const seatFg: Color[] = [];
  const seatText: Color[] = [];
  for (let i = 0; i < MAX_DUCKS; i++) {
    const c = theme.players[i]!;
    seat.push(c);
    seatFg.push(on(t.onAccent, c));
    seatText.push(on(c, overlay));
  }
  const pal: LobPalette = {
    hudBg,
    hudText: text,
    digit: colorKind(text) === ColorKind.Rgb ? text : ansi(15),
    hudMuted: on(t.muted, hudBg),
    hudAccent: on(theme.accent.primary, hudBg),
    urgentBg: theme.status.danger,
    urgentFg: on(ART.white, theme.status.danger),
    pickBg: theme.accent.primary,
    pickFg: on(t.onAccent, theme.accent.primary),
    tile,
    onTile: on(t.primary, tile),
    tileMuted: legibleOn(t.muted, tile, MIN_TEXT_CONTRAST, [mix(t.muted, ART.white, 0.2), mix(t.muted, ART.white, 0.4), mix(t.muted, ART.black, 0.3), t.secondary, t.primary, ART.black, ART.white]),
    tileOn: mixed(t.primary, 0.3),
    track,
    onTrack: on(t.primary, track),
    fuel: theme.status.success,
    onFuel: on(t.onAccent, theme.status.success),
    power: theme.accent.primary,
    onPower: on(t.onAccent, theme.accent.primary),
    go,
    onGo: ART.black,
    seat,
    seatFg,
    seatText,
    overlay,
    border: legibleOn(theme.border.strong, overlay, MIN_GLYPH_CONTRAST, [t.muted, t.secondary, t.primary]),
    cardTitle: on(theme.accent.primary, overlay),
    cardGood: on(theme.status.success, overlay),
    cardText: on(t.primary, overlay),
    cardMuted: on(t.muted, overlay),
    sel: theme.focus.selectionBg,
    onSel: on(theme.focus.selectionFg, theme.focus.selectionBg),
    chip: theme.chip.keyBg,
    onChip: on(theme.chip.keyFg, theme.chip.keyBg),
  };
  cache.set(theme, pal);
  return pal;
}
