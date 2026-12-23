/**
 * Pond Push's colours. The pond is painted in its own (ice is white in every theme), the ducks in the
 * theme's seat colours, and the words on the theme's panels, each made to read on what is under it.
 */

import type { Color, DrawCtx, Surface } from '../../engine/contracts/index.js';
import { MIN_GLYPH_CONTRAST, MIN_TEXT_CONTRAST, ansi, hex, legibleOn, mix } from '../../engine/contracts/index.js';

const WHITE = hex('#FFFFFF');
const BLACK = hex('#000000');

/** What the picture of the pond is painted with. */
export interface PondArt {
  readonly deep: Color;
  readonly water: Color;
  readonly ripple: Color;
  readonly shore: Color;
  readonly ice: Color;
  readonly iceShade: Color;
  readonly snow: Color;
  readonly rim: Color;
  /** The side of the floe, and its foot in the water. */
  readonly wall: Color;
  readonly wallLow: Color;
  readonly crack: Color;
  readonly shadow: Color;
  readonly splash: Color;
  readonly eye: Color;
  readonly beak: Color;
  readonly mark: Color;
  readonly danger: Color;
  /** Bodies per seat, in light and in shade, their hats, and the colour of their arrows on the ice. */
  readonly body: readonly Color[];
  readonly bodyHi: readonly Color[];
  readonly bodyLo: readonly Color[];
  readonly hat: readonly Color[];
  readonly arrow: readonly Color[];
  /** The line round a duck. */
  readonly edge: readonly Color[];
  readonly gold: Color;
  readonly goldLow: Color;
  readonly night: Color;
}

/** Everything the renderer needs of a view and a theme. */
export interface Look {
  readonly mono: boolean;
  /** Half blocks and colour: the pond is a picture. */
  readonly pixels: boolean;
  readonly g1: boolean;
  readonly art: PondArt;
  readonly seat: readonly Color[];
  /** The panels' ground, and what is written on it. */
  readonly panel: Color;
  readonly text: Color;
  readonly muted: Color;
  readonly title: Color;
  readonly warn: Color;
  readonly good: Color;
  readonly seatText: readonly Color[];
  readonly seatMark: readonly Color[];
  readonly border: Color;
  /** Empty places in a row of pips, a button that cannot be pressed now, and words on it. */
  readonly track: Color;
  readonly onTrack: Color;
  readonly go: Color;
  readonly onGo: Color;
  readonly chip: Color;
  readonly onChip: Color;
  readonly sel: Color;
  readonly onSel: Color;
}

const cool = hex('#16425A');

function artOf(ctx: DrawCtx): PondArt {
  const t = ctx.theme;
  return {
    deep: hex('#0C3A4C'),
    water: hex('#145A72'),
    ripple: hex('#2B7F98'),
    shore: hex('#6FC3D6'),
    ice: hex('#DDF2F8'),
    iceShade: hex('#C2E3EE'),
    snow: hex('#F4FBFD'),
    rim: hex('#FFFFFF'),
    wall: hex('#8CC3D8'),
    wallLow: hex('#5C9CB8'),
    crack: hex('#4F8CA6'),
    shadow: hex('#A3CCDB'),
    splash: hex('#E4F9FD'),
    eye: hex('#14202A'),
    beak: t.brand.beak,
    mark: hex('#0E3444'),
    danger: hex('#D9302C'),
    body: t.players,
    bodyHi: t.players.map((c) => mix(c, WHITE, 0.55)),
    bodyLo: t.players.map((c) => mix(c, cool, 0.42)),
    // Four hats, of which seat 1 wears none.
    hat: ['#FFFFFF', '#D8483E', '#2F6FD0', '#7A4FD0'].map((c) => hex(c)),
    arrow: t.players.map((c) => mix(c, hex('#101828'), 0.38)),
    edge: t.players.map((c) => mix(c, hex('#101828'), 0.62)),
    gold: hex('#FFD43B'),
    goldLow: hex('#F58220'),
    night: hex('#0C3A4C'),
  };
}

/** The picture in the terminal's 16 colours, chosen by hand. */
const BASIC: PondArt = Object.freeze({
  deep: ansi(4),
  water: ansi(4),
  ripple: ansi(12),
  shore: ansi(14),
  ice: ansi(15),
  iceShade: ansi(7),
  snow: ansi(15),
  rim: ansi(15),
  wall: ansi(14),
  wallLow: ansi(6),
  crack: ansi(8),
  shadow: ansi(7),
  splash: ansi(15),
  eye: ansi(0),
  beak: ansi(1),
  mark: ansi(0),
  danger: ansi(9),
  body: Object.freeze([ansi(11), ansi(6), ansi(9), ansi(13)]),
  bodyHi: Object.freeze([ansi(15), ansi(14), ansi(15), ansi(15)]),
  bodyLo: Object.freeze([ansi(3), ansi(4), ansi(1), ansi(5)]),
  hat: Object.freeze([ansi(15), ansi(9), ansi(12), ansi(5)]),
  arrow: Object.freeze([ansi(3), ansi(6), ansi(1), ansi(5)]),
  edge: Object.freeze([ansi(8), ansi(4), ansi(8), ansi(8)]),
  gold: ansi(11),
  goldLow: ansi(3),
  night: ansi(0),
});

export function lookFor(view: Surface, ctx: DrawCtx): Look {
  const t = ctx.theme;
  const depth = view.caps.colorDepth;
  const mono = depth === 'mono';
  const panel = t.surface.overlay;
  const on = (c: Color, bg: Color, least = MIN_TEXT_CONTRAST): Color => legibleOn(c, bg, least, [mix(c, WHITE, 0.45), mix(c, BLACK, 0.45), t.text.primary, t.text.secondary, WHITE, BLACK]);
  const track = mix(panel, t.text.muted, 0.35);
  const go = hex('#FFD43B');
  return {
    mono,
    pixels: !mono && view.caps.glyphTier >= 1 && view.caps.pixelModes.includes('half'),
    g1: view.caps.glyphTier >= 1,
    art: depth === '16' ? BASIC : artOf(ctx),
    seat: t.players,
    panel,
    text: on(t.text.primary, panel),
    muted: on(t.text.muted, panel),
    title: on(t.accent.primary, panel),
    warn: on(t.status.danger, panel),
    good: on(t.status.success, panel),
    seatText: t.players.map((c) => on(c, panel)),
    seatMark: t.players.map((c) => on(c, panel, MIN_GLYPH_CONTRAST)),
    border: on(t.border.strong, panel, MIN_GLYPH_CONTRAST),
    track,
    onTrack: on(t.text.primary, track),
    go,
    onGo: BLACK,
    chip: t.chip.keyBg,
    onChip: on(t.chip.keyFg, t.chip.keyBg),
    sel: t.focus.selectionBg,
    onSel: on(t.focus.selectionFg, t.focus.selectionBg),
  };
}
