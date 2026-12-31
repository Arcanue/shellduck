/**
 * Beamcatcher's colours. The night is a painted scene with colours of its own, one set a chapter; the
 * HUD sits on a solid strip and the cards take the theme's own surfaces, so words read everywhere.
 */

import type { Color } from '../../engine/contracts/index.js';
import { c } from '../../engine/util/pixkit.js';

export interface Sky {
  /** From the top of the sky to the horizon. */
  readonly bands: readonly Color[];
  readonly hill: Color;
  readonly hillFar: Color;
  readonly water: Color;
  readonly waterLow: Color;
  readonly moon: Color;
  readonly moonShade: Color;
  readonly star: Color;
}

const cs = (...n: number[]): readonly Color[] => Object.freeze(n.map(c));

/** Dusk, Midnight, Storm, the Long Night. */
export const SKIES: readonly Sky[] = Object.freeze([
  { bands: cs(0x15143a, 0x1d1845, 0x2a1d50, 0x3a2358, 0x4e2a5c, 0x68345a, 0x853f55), hill: c(0x1a1233), hillFar: c(0x3a1f4a), water: c(0x3a2452), waterLow: c(0x1c1638), moon: c(0xffe7b0), moonShade: c(0xe8bf86), star: c(0x9d8fd0) },
  { bands: cs(0x070b22, 0x09102c, 0x0c1636, 0x0f1d42, 0x13264e, 0x18305a, 0x1e3c68), hill: c(0x060a1c), hillFar: c(0x10203f), water: c(0x14304f), waterLow: c(0x091730), moon: c(0xe9f2ff), moonShade: c(0xb4c6e6), star: c(0x8fa6da) },
  { bands: cs(0x0b1016, 0x0f171d, 0x141f26, 0x1a2930, 0x21343a, 0x294145, 0x324f50), hill: c(0x080c10), hillFar: c(0x182428), water: c(0x1d3a3e), waterLow: c(0x0c1c22), moon: c(0xd8ead8), moonShade: c(0x9fbcab), star: c(0x5f7f80) },
  { bands: cs(0x05040f, 0x090616, 0x0e081f, 0x140a29, 0x1b0c33, 0x230f3d, 0x2d1247), hill: c(0x050309), hillFar: c(0x160a26), water: c(0x1f1038), waterLow: c(0x0c061a), moon: c(0xffd9ec), moonShade: c(0xd29cc4), star: c(0x9a78c8) },
]);

/**
 * The same four skies for terminals with 256 colours (macOS Terminal before version 26). Dark mixed colours
 * all turn grey there, so these are colours the terminal really has: fewer bands, but still a dusk.
 */
export const SKIES_256: readonly Sky[] = Object.freeze([
  { ...SKIES[0]!, bands: cs(0x00005f, 0x00005f, 0x5f005f, 0x5f005f, 0x5f005f, 0x87005f, 0x875f5f), hill: c(0x121212), hillFar: c(0x262626), water: c(0x5f005f), waterLow: c(0x00005f), star: c(0x8787d7) },
  { ...SKIES[1]!, bands: cs(0x080808, 0x121212, 0x00005f, 0x00005f, 0x00005f, 0x00005f, 0x005f87), hill: c(0x080808), hillFar: c(0x1c1c1c), water: c(0x005f87), waterLow: c(0x00005f), star: c(0x87afd7) },
  { ...SKIES[2]!, bands: cs(0x080808, 0x121212, 0x1c1c1c, 0x262626, 0x303030, 0x3a3a3a, 0x005f5f), hill: c(0x080808), hillFar: c(0x1c1c1c), water: c(0x005f5f), waterLow: c(0x1c1c1c), star: c(0x5f8787) },
  { ...SKIES[3]!, bands: cs(0x080808, 0x080808, 0x121212, 0x121212, 0x1c1c1c, 0x5f005f, 0x5f005f), hill: c(0x080808), hillFar: c(0x1c1c1c), water: c(0x5f005f), waterLow: c(0x121212), star: c(0xaf87d7) },
]);

export const INK = Object.freeze({
  white: c(0xffffff),
  /** What can be caught, and what throws it back. */
  beam: c(0x5ce1e6),
  beamLow: c(0x1f8fa8),
  beamCore: c(0xe8ffff),
  /** What cannot. */
  thorn: c(0xff4d6d),
  thornLow: c(0x9c1f45),
  warn: c(0xf2b84b),
  shot: c(0xffe27a),
  flame: c(0xff9a3d),
  flameHot: c(0xfff0b0),
  gold: c(0xffcf4a),
  feather: c(0x54617f),
  featherLight: c(0xeef3ff),
  splash: c(0x9fd8e8),
  strip: c(0x0b0f1e),
  stripText: c(0xe6ecff),
  stripDim: c(0x93a0c4),
  track: c(0x27304c),
  heart: c(0xff6b81),
});

/** Letters of the sprites (sprites.ts). */
export const SPRITE: Readonly<Record<string, Color>> = Object.freeze({
  // The rocket and its pilot.
  R: c(0xe8504f),
  S: c(0xc3ccdb),
  s: c(0x8590a8),
  Y: c(0xffd84a),
  O: c(0xff8f2e),
  e: c(0x14121f),
  // Magpies and their ships.
  K: c(0x3d4a70),
  k: c(0x28324f),
  W: c(0xf3f6ff),
  B: c(0x4f8fe0),
  G: c(0x3fc7a6),
  g: c(0xffd36b),
  L: c(0xfff3c4),
  T: c(0x8a5a3c),
  t: c(0x5f3b28),
  M: c(0xd7e9f7),
  m: c(0x86a9c9),
  P: c(0xb58cff),
  D: c(0xff7a59),
  Q: c(0xc9ff8a),
});

/** Words that rise from something: praise in the beam's colour, a loss in the thorns', points in gold. */
export const popupStyle = (text: string): Color => (text === 'Perfect' ? INK.beamCore : text.startsWith('Splash') ? INK.thorn : text.startsWith('New') ? INK.white : INK.gold);
