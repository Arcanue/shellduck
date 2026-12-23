/**
 * Hangman's colours.
 *
 * The picture is the game's own art (themes do not restyle it): a dusk sky from indigo through
 * violet to peach, a low sun, a dark far bank, an indigo pond with peach glints, seven bright
 * balloons, a wicker basket. The duckling wears the theme's brand yellow and beak, so it is the
 * same duck as everywhere else in the hub.
 *
 * Everything that is read (the word, the keys, the clue, the status, the scores) comes from theme
 * tokens, each checked against the cell it sits on: 4.5:1 for words, 3:1 for marks, on every
 * built-in theme.
 *
 * Below truecolor the art uses colours that sit exactly on the xterm 256-colour cube, or the
 * terminal's own 16 ANSI colours, and no gradients: a blended shade would be snapped to some
 * neighbouring palette entry by the presenter.
 */

import type { Color, ColorDepth, ThemeTokens } from '../../engine/contracts/index.js';
import { Ansi, MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, ansi, hex, legibleOn, mix } from '../../engine/contracts/index.js';

/** The picture's colours for one colour depth. */
export interface Art {
  /** Sky from the top to the horizon. */
  readonly skyTop: Color;
  readonly skyMid: Color;
  readonly skyLow: Color;
  readonly sun: Color;
  readonly cloud: Color;
  /** The far bank's silhouette. */
  readonly bank: Color;
  readonly water: Color;
  readonly waterDeep: Color;
  readonly glint: Color;
  readonly reed: Color;
  readonly pad: Color;
  /** The seven balloons, by slot. */
  readonly balloons: readonly Color[];
  readonly shine: Color;
  readonly string: Color;
  readonly basket: Color;
  readonly basketDark: Color;
  readonly basketRim: Color;
  readonly eye: Color;
  readonly splash: Color;
  /** No gradients or blended shades (below truecolor). */
  readonly flat: boolean;
}

/** Truecolor art. */
export const ART: Art = Object.freeze({
  skyTop: hex('#1C2A52'),
  skyMid: hex('#6B5B95'),
  skyLow: hex('#F2A977'),
  sun: hex('#FFE2A8'),
  cloud: hex('#8C7FB5'),
  bank: hex('#1A2140'),
  water: hex('#2B3F73'),
  waterDeep: hex('#141D3D'),
  glint: hex('#F7C59F'),
  reed: hex('#0F1530'),
  pad: hex('#2F7A62'),
  balloons: Object.freeze([hex('#FF5D5D'), hex('#FF9F43'), hex('#FFD93D'), hex('#6BCB77'), hex('#4DD0C8'), hex('#5AA9FF'), hex('#FF7EB6')]),
  shine: hex('#FFFFFF'),
  string: hex('#E4E0F0'),
  basket: hex('#B8793B'),
  basketDark: hex('#7E4E22'),
  basketRim: hex('#E0A866'),
  eye: hex('#1B1B2A'),
  splash: hex('#DDEBFF'),
  flat: false,
});

/** 256-colour art: every colour on the xterm cube or grey ramp. */
export const ART_256: Art = Object.freeze({
  skyTop: hex('#00005F'),
  skyMid: hex('#5F5F87'),
  skyLow: hex('#D7875F'),
  sun: hex('#FFD7AF'),
  cloud: hex('#8787AF'),
  bank: hex('#1C1C1C'),
  water: hex('#005F87'),
  waterDeep: hex('#00005F'),
  glint: hex('#FFAF87'),
  reed: hex('#080808'),
  pad: hex('#00875F'),
  balloons: Object.freeze([hex('#FF5F5F'), hex('#FFAF5F'), hex('#FFD75F'), hex('#5FD75F'), hex('#5FD7D7'), hex('#5FAFFF'), hex('#FF87AF')]),
  shine: hex('#FFFFFF'),
  string: hex('#E4E4E4'),
  basket: hex('#AF875F'),
  basketDark: hex('#875F00'),
  basketRim: hex('#D7AF87'),
  eye: hex('#121212'),
  splash: hex('#D7D7FF'),
  flat: true,
});

/** 16-colour art: the terminal's own ANSI colours (passed through as they are, never fitted). */
export const ART_16: Art = Object.freeze({
  skyTop: ansi(Ansi.Blue),
  skyMid: ansi(Ansi.Blue),
  skyLow: ansi(Ansi.Magenta),
  sun: ansi(Ansi.BrightYellow),
  cloud: ansi(Ansi.BrightBlack),
  bank: ansi(Ansi.Black),
  water: ansi(Ansi.Cyan),
  waterDeep: ansi(Ansi.Cyan),
  glint: ansi(Ansi.BrightCyan),
  reed: ansi(Ansi.Black),
  pad: ansi(Ansi.Green),
  balloons: Object.freeze([ansi(Ansi.BrightRed), ansi(Ansi.Yellow), ansi(Ansi.BrightYellow), ansi(Ansi.BrightGreen), ansi(Ansi.BrightCyan), ansi(Ansi.BrightBlue), ansi(Ansi.BrightMagenta)]),
  shine: ansi(Ansi.BrightWhite),
  string: ansi(Ansi.White),
  basket: ansi(Ansi.Yellow),
  basketDark: ansi(Ansi.Red),
  basketRim: ansi(Ansi.BrightYellow),
  eye: ansi(Ansi.Black),
  splash: ansi(Ansi.BrightWhite),
  flat: true,
});

/** The art for a colour depth (mono draws the text picture and uses no art colours at all). */
export function artFor(depth: ColorDepth): Art {
  return depth === 'truecolor' || depth === 'mono' ? ART : depth === '256' ? ART_256 : ART_16;
}

/** Everything one frame draws with. */
export interface HmPalette {
  readonly art: Art;
  /** The duckling, in the theme's brand colours. */
  readonly duck: Color;
  readonly duckShade: Color;
  readonly beak: Color;
  /** The window, and words on it. */
  readonly base: Color;
  readonly text: Color;
  readonly soft: Color;
  readonly muted: Color;
  readonly accent: Color;
  readonly good: Color;
  readonly bad: Color;
  /** Marks on the window: borders, bars, dots. */
  readonly line: Color;
  readonly faint: Color;
  /** A live key: its face, the darker edge under it, the letter on it. */
  readonly key: Color;
  readonly keyEdge: Color;
  readonly keyText: Color;
  /** A key (or offer, or button) under the pointer or the cursor. */
  readonly hover: Color;
  readonly hoverText: Color;
  /** A key whose letter is in the word. */
  readonly hit: Color;
  readonly hitEdge: Color;
  readonly hitText: Color;
  /** A found letter's tile, a hidden one, and what is written on them. */
  readonly tile: Color;
  readonly tileEdge: Color;
  readonly tileText: Color;
  readonly tileFlash: Color;
  readonly slot: Color;
  readonly slotMark: Color;
  /** A letter the guesser never found (shown when the round is over), and the setter's own view of a hidden one. */
  readonly missedText: Color;
  readonly ghostText: Color;
  /** A key legend chip (the action buttons, the offers' numbers). */
  readonly chip: Color;
  readonly chipText: Color;
  /** Balloon colours as marks on the window (the balloons line, the text picture). */
  readonly balloonMarks: readonly Color[];
  readonly white: Color;
  readonly black: Color;
  /** The text picture's water and duckling. */
  readonly waterMark: Color;
  readonly duckMark: Color;
}

const WHITE = hex('#FFFFFF');
const BLACK = hex('#000000');

/** The palette for a theme and colour depth. */
export function paletteFor(theme: ThemeTokens, depth: ColorDepth): HmPalette {
  const art = artFor(depth);
  const base = theme.surface.base;
  const word = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_TEXT_CONTRAST, [theme.text.secondary, theme.text.primary, WHITE, BLACK]);
  const mark = (c: Color, bg: Color): Color => legibleOn(c, bg, MIN_GLYPH_CONTRAST, [theme.text.muted, theme.text.secondary, theme.text.primary, WHITE, BLACK]);
  const key = theme.surface.raised;
  const hover = theme.focus.selectionBg;
  // A tint of the theme's "good" colour for found letters; flat depths take the colour itself.
  const hit = art.flat ? theme.status.success : mix(base, theme.status.success, 0.42);
  const tile = theme.surface.raised;
  const slot = theme.surface.sunken;
  return Object.freeze({
    art,
    duck: theme.brand.duckYellow,
    duckShade: art.flat ? theme.brand.duckYellow : mix(theme.brand.duckYellow, theme.brand.beak, 0.35),
    beak: theme.brand.beak,
    base,
    text: word(theme.text.primary, base),
    soft: word(theme.text.secondary, base),
    muted: word(theme.text.muted, base),
    accent: word(theme.accent.primary, base),
    good: word(theme.status.success, base),
    bad: word(theme.status.danger, base),
    line: mark(theme.border.strong, base),
    faint: mark(theme.border.normal, base),
    key,
    keyEdge: art.flat ? key : mix(key, BLACK, 0.35),
    keyText: word(theme.text.primary, key),
    hover,
    hoverText: word(theme.focus.selectionFg, hover),
    hit,
    hitEdge: art.flat ? hit : mix(hit, BLACK, 0.35),
    hitText: word(theme.text.primary, hit),
    tile,
    tileEdge: art.flat ? tile : mix(tile, BLACK, 0.35),
    tileText: word(theme.text.primary, tile),
    tileFlash: art.flat ? tile : mix(tile, theme.accent.primary, 0.55),
    slot,
    slotMark: mark(theme.border.normal, slot),
    missedText: word(theme.status.danger, slot),
    ghostText: word(theme.text.muted, slot),
    chip: theme.chip.keyBg,
    chipText: word(theme.chip.keyFg, theme.chip.keyBg),
    balloonMarks: Object.freeze(art.balloons.map((c) => word(c, base))),
    white: WHITE,
    black: BLACK,
    waterMark: mark(theme.brand.pondTeal, base),
    duckMark: word(theme.brand.duckYellow, base),
  });
}
