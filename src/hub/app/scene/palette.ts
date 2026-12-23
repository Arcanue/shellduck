/**
 * The pond's colours at an hour of the day, mixed from the theme's own tokens, so every theme has
 * its pond: the picture stays close enough to the base surface that text over it keeps reading.
 */

import { ColorKind, colorKind, resolveRgb, rgb, type Color, type ColorDepth, type ThemeTokens } from '../../../engine/contracts/index.js';
import { isDarkTheme } from '../../../engine/util/index.js';
import { blend, fit256 } from '../../../tui/pixel/index.js';

export type DayPhase = 'night' | 'dawn' | 'day' | 'dusk';

/** The part of the day a pond clock shows. */
export function dayPhase(hour: number): DayPhase {
  if (hour >= 21 || hour < 5) return 'night';
  if (hour < 8) return 'dawn';
  return hour < 17 ? 'day' : 'dusk';
}

export interface PondPalette {
  readonly phase: DayPhase;
  readonly dark: boolean;
  /** Top of the sky to the horizon. */
  readonly sky: readonly Color[];
  /** The horizon to the near shore. */
  readonly water: readonly Color[];
  readonly glint: Color;
  readonly hillFar: Color;
  readonly hillNear: Color;
  readonly star: Color;
  readonly orb: Color;
  readonly orbShade: Color;
  readonly cloud: Color;
  readonly reed: Color;
  readonly reedDark: Color;
  readonly head: Color;
  readonly pad: Color;
  readonly padDark: Color;
  readonly flower: Color;
  readonly firefly: Color;
  /** What dims and shades: the theme's deepest surface. */
  readonly deep: Color;
  /** Fits the colour of a thing that stands on the scene (a card) to what the terminal can show. */
  readonly fit: (c: Color) => Color;
  /** Only 256 colours: mixing two of them mostly gives a grey, so nothing is laid over the scene. */
  readonly few: boolean;
}

/** A theme colour as RGB (terminal defaults have none). */
const solid = (c: Color, fallback: number): Color => (colorKind(c) === ColorKind.Rgb ? c : rgb(((resolveRgb(c) ?? fallback) >> 16) & 255, ((resolveRgb(c) ?? fallback) >> 8) & 255, (resolveRgb(c) ?? fallback) & 255));

const cache = new WeakMap<ThemeTokens, Map<string, PondPalette>>();

export function pondPalette(t: ThemeTokens, phase: DayPhase, depth: ColorDepth = 'truecolor'): PondPalette {
  let known = cache.get(t);
  if (known === undefined) cache.set(t, (known = new Map()));
  const key = depth === '256' ? `${phase}/256` : phase;
  let p = known.get(key);
  if (p === undefined) known.set(key, (p = depth === '256' ? fitted(build(t, phase)) : build(t, phase)));
  return p;
}

/** Steps a gradient is cut into before each is fitted: between two fitted stops lie greys. */
const STEPS = 10;

/** The palette for a terminal with 256 colours. */
function fitted(p: PondPalette): PondPalette {
  const ramp = (stops: readonly Color[]): readonly Color[] =>
    Array.from({ length: STEPS }, (_, i) => {
      const at = (i / (STEPS - 1)) * (stops.length - 1);
      const k = Math.min(stops.length - 2, Math.floor(at));
      return fit256(blend(stops[k]!, stops[k + 1]!, at - k));
    });
  const colors = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'number' ? fit256(v as Color) : v])) as unknown as PondPalette;
  return { ...colors, sky: ramp(p.sky), water: ramp(p.water), deep: p.deep, fit: (c) => fit256(c, 0.1), few: true };
}

function build(t: ThemeTokens, phase: DayPhase): PondPalette {
  const base = solid(t.surface.base, 0x0e1a1f);
  const deep = solid(t.surface.sunken, 0x0a1317);
  const ink = solid(t.text.primary, 0xeef3ef);
  const teal = solid(t.brand.pondTeal, 0x2bb3a6);
  const yellow = solid(t.brand.duckYellow, 0xf6c744);
  const orange = solid(t.brand.beak, 0xf28c28);
  const blue = solid(t.status.info, 0x5ab8f0);
  const pink = solid(t.players[2] ?? t.status.danger, 0xe0679a);
  const green = solid(t.status.success, 0x5fd27a);
  const at = (c: Color, k: number): Color => blend(base, c, k);
  const sky: Record<DayPhase, readonly Color[]> = {
    night: [blend(deep, blue, 0.05), at(blue, 0.1), at(teal, 0.2), at(teal, 0.34)],
    dawn: [at(blue, 0.16), at(blue, 0.24), at(pink, 0.32), at(yellow, 0.42)],
    day: [at(blue, 0.3), at(blue, 0.36), at(blue, 0.42), blend(at(blue, 0.48), ink, 0.1)],
    dusk: [at(blue, 0.1), blend(at(blue, 0.16), pink, 0.16), at(pink, 0.38), at(orange, 0.52)],
  };
  const horizon = sky[phase][3]!;
  return {
    phase,
    dark: isDarkTheme(t),
    sky: sky[phase],
    water: [blend(horizon, teal, 0.35), at(teal, 0.27), blend(deep, teal, 0.17), blend(deep, teal, 0.08)],
    glint: blend(horizon, ink, phase === 'day' ? 0.4 : 0.28),
    hillFar: blend(horizon, base, 0.5),
    hillNear: blend(base, blend(deep, green, 0.18), 0.75),
    star: blend(base, ink, 0.75),
    orb: phase === 'night' ? blend(ink, yellow, 0.22) : phase === 'day' ? blend(yellow, ink, 0.35) : blend(yellow, orange, 0.4),
    orbShade: phase === 'night' ? blend(blend(ink, yellow, 0.22), base, 0.25) : blend(yellow, orange, 0.35),
    cloud: blend(horizon, ink, phase === 'night' ? 0.1 : 0.22),
    reed: blend(base, green, 0.42),
    reedDark: blend(deep, green, 0.22),
    head: blend(orange, base, 0.45),
    pad: blend(base, green, 0.5),
    padDark: blend(base, green, 0.32),
    flower: blend(pink, ink, 0.3),
    firefly: blend(yellow, ink, 0.2),
    deep,
    fit: (c) => c,
    few: false,
  };
}
