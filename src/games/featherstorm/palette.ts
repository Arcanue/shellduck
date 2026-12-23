/**
 * Featherstorm's fixed palette and its distance colour maps.
 *
 * The renderer never computes a colour per pixel. It writes **codes** into its framebuffer, a code
 * being `colour id × 8 + shade`, and one table lookup per pixel turns codes into what the terminal
 * gets. Eight shades run from 0 (at arm's length) to 7 (lost in the gloom). That keeps the set of
 * colours on screen small and fixed (about 60 × 8), which is what makes frames cheap to send: long
 * runs of one style, and a wall that looks the same next frame costs nothing.
 *
 * One table per colour depth:
 * - **truecolor**: each colour blended towards the fog by its shade (`RGB`).
 * - **256 colours**: the same colours matched to the xterm cube and grey ramp here, with a fixed
 *   integer rule, so the result does not depend on how a terminal or the presenter would round
 *   (`INDEXED`). Also used for the attract preview on any terminal: an indexed colour costs half the
 *   bytes of an RGB one.
 * - **16 colours and no colour**: no table of colours can shade eight steps there, so those depths
 *   draw glyphs instead: a density ramp says how far a wall is, the ANSI colour (when there is one)
 *   says what it is (`GLYPHS`).
 */

import type { Color } from '../../engine/contracts/index.js';
import { ansi, indexed, rgb } from '../../engine/contracts/index.js';

/** Shades per colour. */
export const SHADES = 8;
/** The farthest shade. */
export const SHADE_MAX = SHADES - 1;

/** What the glyph renderer does with a colour (16 colours and no colour). */
export type GlyphKind =
  /** A wall: the density ramp by shade. */
  | 'wall'
  /** A darker part of a wall (mortar, seams): one step thinner than the wall around it. */
  | 'groove'
  /** Stone floor: a sparse dot near the player, nothing farther out. */
  | 'floor'
  /** Water: wavy lines. */
  | 'water'
  /** The ceiling: left empty. */
  | 'void'
  /** Part of a sprite: one fixed character, whatever the distance. */
  | 'mark';

interface Entry {
  readonly name: string;
  readonly rgb: number;
  /** ANSI colour 0–15 for the 16-colour depth. */
  readonly ansi: number;
  readonly kind: GlyphKind;
  /** Sprites in no-colour mode: the character that fills this colour's pixels. */
  readonly mark?: string;
  /** Glows: it keeps most of its brightness at a distance (lamps, eyes, pickups). */
  readonly lit?: boolean;
}

const e = (name: string, hex: number, ansiColor: number, kind: GlyphKind, mark?: string, lit?: boolean): Entry =>
  Object.freeze({ name, rgb: hex, ansi: ansiColor, kind, ...(mark !== undefined ? { mark } : {}), ...(lit === true ? { lit } : {}) });

// ANSI indexes, for readability below.
const BLACK = 0;
const RED = 1;
const GREEN = 2;
const YELLOW = 3;
const BLUE = 4;
const MAGENTA = 5;
const CYAN = 6;
const WHITE = 7;
const GREY = 8;
const B_RED = 9;
const B_GREEN = 10;
const B_YELLOW = 11;
const B_BLUE = 12;
const B_MAGENTA = 13;
const B_CYAN = 14;
const B_WHITE = 15;

/** Every colour of the game. The order is the colour id; add at the end. */
const ENTRIES: readonly Entry[] = Object.freeze([
  // The room itself.
  e('ceiling', 0x262d36, BLACK, 'void'),
  e('stone', 0x5e584e, YELLOW, 'floor'),
  e('water', 0x2a7896, BLUE, 'water'),
  // Brick.
  e('brick', 0x9a5440, RED, 'wall'),
  e('brickMortar', 0x5c4038, RED, 'groove'),
  e('brickLight', 0xb46a4c, RED, 'wall'),
  // Pipe wall.
  e('panel', 0x4a6068, CYAN, 'wall'),
  e('panelGap', 0x2c3a40, CYAN, 'groove'),
  e('pipeShine', 0xe0aa68, YELLOW, 'wall'),
  e('pipe', 0xb87a40, YELLOW, 'wall'),
  // Mossy stone.
  e('mossStone', 0x6c7468, GREEN, 'wall'),
  e('mossCrack', 0x3e4640, GREEN, 'groove'),
  e('moss', 0x4e8442, GREEN, 'wall'),
  e('mossLight', 0x6ea054, GREEN, 'wall'),
  // Tank plates.
  e('steel', 0x6a7e96, BLUE, 'wall'),
  e('steelSeam', 0x404e64, BLUE, 'groove'),
  e('rivet', 0xa2b4c8, BLUE, 'wall'),
  e('gauge', 0x48ccd6, B_CYAN, 'wall', undefined, true),
  // Reeds.
  e('reed', 0x628e48, GREEN, 'wall'),
  e('reedDark', 0x385a34, GREEN, 'groove'),
  e('reedLight', 0x8eb25e, GREEN, 'wall'),
  e('reedDry', 0xc4b060, YELLOW, 'wall'),
  // The outflow hatch.
  e('hatchFrame', 0x3c4048, WHITE, 'groove'),
  e('hazardDark', 0x202024, WHITE, 'groove'),
  e('hazard', 0xecc434, B_YELLOW, 'wall', undefined, true),
  e('hatch', 0x5ad282, B_GREEN, 'wall', undefined, true),
  // Doors.
  e('wood', 0x966e42, YELLOW, 'wall'),
  e('woodDark', 0x62462c, YELLOW, 'groove'),
  e('band', 0xaaaaa0, WHITE, 'wall'),
  e('handle', 0xf0d25a, B_YELLOW, 'wall', undefined, true),
  // The sluice gate.
  e('gate', 0x505864, WHITE, 'wall'),
  e('gateGap', 0x2a3038, WHITE, 'groove'),
  e('gateBar', 0x8c96a4, WHITE, 'wall'),
  e('socket', 0xf0c83c, B_YELLOW, 'wall', undefined, true),
  // Sprites.
  e('outline', 0x18161e, GREY, 'mark', '#'),
  e('white', 0xf0f0e8, B_WHITE, 'mark', 'o', true),
  e('plum', 0x78468c, MAGENTA, 'mark', 'G'),
  e('plumLight', 0xa46eb8, B_MAGENTA, 'mark', 'G'),
  e('wing', 0xbedceb, B_CYAN, 'mark', '~'),
  e('eye', 0xf05a46, B_RED, 'mark', '*', true),
  e('brass', 0xc4a046, YELLOW, 'mark', 'S'),
  e('brassDark', 0x826432, YELLOW, 'mark', 'S'),
  e('olive', 0x6e8246, GREEN, 'mark', 'S'),
  e('tin', 0x96a0aa, WHITE, 'mark', 'H'),
  e('tinDark', 0x606874, GREY, 'mark', 'H'),
  e('beak', 0xf0be3c, B_YELLOW, 'mark', '>', true),
  e('mud', 0x785432, YELLOW, 'mark', '@'),
  e('mudDark', 0x543a26, YELLOW, 'mark', '@'),
  e('bread', 0xd6a460, B_YELLOW, 'mark', '+', true),
  e('breadDark', 0xa06e3c, YELLOW, 'mark', '+'),
  e('can', 0x3c82dc, B_BLUE, 'mark', 'U', true),
  e('canLight', 0x96c8fa, B_CYAN, 'mark', 'U', true),
  e('gold', 0xffd650, B_YELLOW, 'mark', '$', true),
  e('teal', 0x28aaa0, CYAN, 'mark', '='),
  e('orange', 0xf08c32, B_RED, 'mark', '='),
  e('drop', 0x78c8ff, B_CYAN, 'mark', "'", true),
  e('pink', 0xfa78aa, B_MAGENTA, 'mark', '*', true),
  e('lime', 0x78e678, B_GREEN, 'mark', '*', true),
  e('crumb', 0xecd6a0, B_YELLOW, 'mark', '.', true),
  // The map overlay.
  e('mapWall', 0x8a94a0, WHITE, 'wall'),
  e('mapFloor', 0x303840, GREY, 'floor'),
  e('mapYou', 0xfff07a, B_YELLOW, 'mark', '@', true),
  e('mapBack', 0x10141a, BLACK, 'void'),
  // The room, up close: seams between the flags, ribs of the vault, light on the water.
  e('stoneSeam', 0x36322e, YELLOW, 'floor'),
  e('rib', 0x3c464f, BLACK, 'void'),
  e('waterLight', 0x58b0c4, B_CYAN, 'water'),
  // Wall details.
  e('brickDark', 0x7a4234, RED, 'wall'),
  e('panelLight', 0x5e7880, CYAN, 'wall'),
  e('pipeDark', 0x7c4e2a, YELLOW, 'groove'),
  e('steelLight', 0x8296ae, BLUE, 'wall'),
  e('woodLight', 0xb08450, YELLOW, 'wall'),
  e('mossDark', 0x565e54, GREEN, 'wall'),
  e('lampIron', 0x343840, WHITE, 'groove'),
  e('lamp', 0xffd27a, B_YELLOW, 'wall', undefined, true),
  e('lampCore', 0xfff6d0, B_WHITE, 'wall', undefined, true),
  e('pit', 0x14181c, WHITE, 'groove'),
  e('slime', 0x86c84a, B_GREEN, 'wall'),
  // The duck's own wing, and what is made of glass.
  e('down', 0xffcf3a, B_YELLOW, 'mark', 'D', true),
  e('downDark', 0xd89a24, YELLOW, 'mark', 'D'),
  e('glass', 0x7fb0b8, CYAN, 'mark', 'o'),
  e('brassLight', 0xecd07a, B_YELLOW, 'mark', 'S'),
  e('tinLight', 0xd2dade, B_WHITE, 'mark', 'H'),
  e('tealDark', 0x1b6f74, CYAN, 'mark', '='),
  e('orangeDark', 0xb45f1e, RED, 'mark', '='),
  e('oliveLight', 0x96ac5c, B_GREEN, 'mark', 'S'),
  e('ouch', 0xe03a30, B_RED, 'mark', '!', true),
]);

type Names = (typeof ENTRIES)[number]['name'];

/** Colour ids by name. */
export const C: Readonly<Record<string, number>> = Object.freeze(Object.fromEntries(ENTRIES.map((entry, i) => [entry.name, i])));

/** The id of a colour by name; throws on a typo, at load. */
export function colorId(name: Names | (string & {})): number {
  const id = C[name];
  if (id === undefined) throw new Error(`featherstorm palette: no colour "${name}"`);
  return id;
}

/** Number of colours. */
export const COLORS = ENTRIES.length;
/** Marks "nothing here" in sprite pixels. */
export const NONE = 255;

/** Where everything fades to. */
const FOG = 0x080e15;
/** Share of the fog in each shade (out of 256): plain colours, then colours that glow. */
const FOG_SHARE: readonly number[] = Object.freeze([0, 34, 66, 98, 128, 156, 184, 210]);
const FOG_SHARE_LIT: readonly number[] = Object.freeze([0, 12, 24, 38, 52, 68, 86, 104]);

function shadeRgb(hex: number, shade: number, lit: boolean): number {
  const k = (lit ? FOG_SHARE_LIT : FOG_SHARE)[shade]!;
  const ch = (shift: number): number => {
    const a = (hex >> shift) & 255;
    const b = (FOG >> shift) & 255;
    return (a * (256 - k) + b * k + 128) >> 8;
  };
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** The six levels of the xterm colour cube. */
const CUBE: readonly number[] = Object.freeze([0, 95, 135, 175, 215, 255]);

/**
 * The xterm-256 index nearest to 0xRRGGBB: the best of the 6×6×6 cube and the 24-step grey ramp by
 * squared distance, with integer arithmetic only. Ties go to the cube.
 */
export function nearestIndexed(hex: number): number {
  const r = (hex >> 16) & 255;
  const g = (hex >> 8) & 255;
  const b = hex & 255;
  const level = (v: number): number => {
    let best = 0;
    for (let i = 1; i < 6; i++) if (Math.abs(CUBE[i]! - v) < Math.abs(CUBE[best]! - v)) best = i;
    return best;
  };
  const ri = level(r);
  const gi = level(g);
  const bi = level(b);
  const dist = (cr: number, cg: number, cb: number): number => (cr - r) * (cr - r) + (cg - g) * (cg - g) + (cb - b) * (cb - b);
  const cubeDist = dist(CUBE[ri]!, CUBE[gi]!, CUBE[bi]!);
  const mean = Math.floor((r + g + b) / 3);
  const gi24 = Math.max(0, Math.min(23, Math.round((mean - 8) / 10)));
  const grey = 8 + gi24 * 10;
  return dist(grey, grey, grey) < cubeDist ? 232 + gi24 : 16 + 36 * ri + 6 * gi + bi;
}

/** Shaded 0xRRGGBB values by code (tests read these; the tables below are built from them). */
export const SHADED: Int32Array = (() => {
  const out = new Int32Array(COLORS * SHADES);
  ENTRIES.forEach((entry, id) => {
    for (let s = 0; s < SHADES; s++) out[id * SHADES + s] = shadeRgb(entry.rgb, s, entry.lit === true);
  });
  return out;
})();

/** Code → packed engine colour, truecolor. */
export const RGB: Uint32Array = Uint32Array.from(SHADED, (hex) => rgb((hex >> 16) & 255, (hex >> 8) & 255, hex & 255));

/** How far the picture is lifted for 256-colour terminals, out of 256 (see `indexedFor`). */
const LIFT = 44;
/** Weight of the hue term against plain distance in `indexedFor`. */
const HUE_WEIGHT = 2;

/**
 * The xterm-256 index that shows 0xRRGGBB best in this game's picture.
 *
 * The waterworks is dark, and the colour cube has no dark colours with a hue: its levels are 0, 95,
 * 135, …, so by plain distance a dim brick, a dim reed and dim water all land on the same greys and
 * the rooms lose what tells them apart. Two things keep them apart: the colour is lifted a little
 * first (0 → LIFT, 255 → 255), which brings mid shades up to where the cube has hues, and the match
 * also counts how far a candidate is from the colour's hue (the differences between its channels),
 * so a grey only wins for colours that are grey. Integer arithmetic only.
 */
export function indexedFor(hex: number): number {
  const lift = (v: number): number => LIFT + ((v * (255 - LIFT) + 127) / 255) | 0;
  const r = lift((hex >> 16) & 255);
  const g = lift((hex >> 8) & 255);
  const b = lift(hex & 255);
  const cost = (cr: number, cg: number, cb: number): number => {
    const dr = cr - r;
    const dg = cg - g;
    const db = cb - b;
    const h1 = dr - dg;
    const h2 = dg - db;
    const h3 = db - dr;
    return dr * dr + dg * dg + db * db + HUE_WEIGHT * (h1 * h1 + h2 * h2 + h3 * h3);
  };
  let best = 16;
  let bestCost = cost(0, 0, 0);
  for (let ri = 0; ri < 6; ri++) {
    for (let gi = 0; gi < 6; gi++) {
      for (let bi = 0; bi < 6; bi++) {
        const c = cost(CUBE[ri]!, CUBE[gi]!, CUBE[bi]!);
        if (c < bestCost) {
          bestCost = c;
          best = 16 + 36 * ri + 6 * gi + bi;
        }
      }
    }
  }
  for (let k = 0; k < 24; k++) {
    const v = 8 + k * 10;
    const c = cost(v, v, v);
    if (c < bestCost) {
      bestCost = c;
      best = 232 + k;
    }
  }
  return best;
}

/** Code → packed engine colour, xterm-256 indexes. */
export const INDEXED: Uint32Array = Uint32Array.from(SHADED, (hex) => indexed(indexedFor(hex)));

/** The code of colour `id` at `shade`. */
export function code(id: number, shade = 0): number {
  return id * SHADES + shade;
}

// ─── Glyph depths ────────────────────────────────────────────────────────────────────────────────

/** Density ramps by shade: block shades where the font has them, ASCII otherwise. */
const WALL_RAMP_G1 = ['█', '█', '▓', '▓', '▒', '▒', '░', '░'];
const WALL_RAMP_G0 = ['#', '#', '%', '%', '=', '=', ':', ':'];
const GROOVE_RAMP_G1 = ['▓', '▓', '▒', '▒', '░', '░', '░', ' '];
const GROOVE_RAMP_G0 = ['%', '%', '=', '=', ':', ':', '.', ' '];
const FLOOR_RAMP = [':', '.', '.', '.', ' ', ' ', ' ', ' '];
const WATER_RAMP_G1 = ['≈', '≈', '~', '~', '~', '-', '-', ' '];
const WATER_RAMP_G0 = ['~', '~', '~', '~', '-', '-', '-', ' '];

/** What the glyph renderer puts in a cell for one code. */
export interface GlyphCell {
  readonly glyph: string;
  /** ANSI foreground (ignored without colour). */
  readonly fg: Color;
  /** True for sprite marks: drawn bold so they stand out from the walls. */
  readonly bold: boolean;
}

function glyphTable(g1: boolean): readonly GlyphCell[] {
  const out: GlyphCell[] = [];
  ENTRIES.forEach((entry) => {
    for (let s = 0; s < SHADES; s++) {
      let glyph: string;
      switch (entry.kind) {
        case 'wall':
          glyph = (g1 ? WALL_RAMP_G1 : WALL_RAMP_G0)[s]!;
          break;
        case 'groove':
          glyph = (g1 ? GROOVE_RAMP_G1 : GROOVE_RAMP_G0)[s]!;
          break;
        case 'floor':
          glyph = FLOOR_RAMP[s]!;
          break;
        case 'water':
          glyph = (g1 ? WATER_RAMP_G1 : WATER_RAMP_G0)[s]!;
          break;
        case 'void':
          glyph = ' ';
          break;
        case 'mark':
          glyph = entry.mark ?? '*';
          break;
      }
      // Near things take the bright variant of their colour, so 16 colours still say "close".
      const bright = entry.kind !== 'mark' && entry.ansi < 8 && entry.ansi !== BLACK && s <= 1 ? entry.ansi + 8 : entry.ansi;
      out.push(Object.freeze({ glyph, fg: ansi(bright === BLACK ? GREY : bright), bold: entry.kind === 'mark' }));
    }
  });
  return Object.freeze(out);
}

/** Code → cell, for fonts with block shades and for ASCII-only fonts. */
export const GLYPHS_G1: readonly GlyphCell[] = glyphTable(true);
export const GLYPHS_G0: readonly GlyphCell[] = glyphTable(false);

/** The colour entry of an id (tests and the map legend). */
export function colorInfo(id: number): { readonly name: string; readonly rgb: number; readonly kind: GlyphKind; readonly lit: boolean } {
  const entry = ENTRIES[id]!;
  return { name: entry.name, rgb: entry.rgb, kind: entry.kind, lit: entry.lit === true };
}
