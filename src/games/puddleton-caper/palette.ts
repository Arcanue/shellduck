/**
 * Puddleton's colours, and the light on them.
 *
 * The painter never computes a colour per pixel. It writes **codes** into its framebuffer, and one
 * table lookup per pixel turns codes into what the terminal gets. A code is
 *
 *   bits 0–7   colour id (the ENTRIES below)
 *   bit  8     in the sun's shadow
 *   bits 9–10  how much lamplight falls there (0 none … 3 right under the lamp)
 *
 * The table is rebuilt when the light changes: the day runs through a fixed list of steps, so the
 * colours on screen stay put for many seconds and then all move a little at once, instead of
 * repainting the whole view every frame. Water shimmers by swapping table entries (palette cycling):
 * only the glints change, nothing is redrawn.
 *
 * Few colours, used in large flat areas, are also what keeps a scrolling city cheap to send.
 */

import type { Color } from '../../engine/contracts/index.js';
import { ansi, rgb } from '../../engine/contracts/index.js';

export const SHADOW = 0x100;
export const LIGHT_SHIFT = 9;
export const LIGHT_MASK = 0x600;
export const CODES = 0x800;
/** "Nothing here" in sprites. */
export const NONE = 0xffff;

/** What a colour is drawn with where there are no pixels to colour (16 colours, monochrome). */
interface Entry {
  readonly name: string;
  readonly rgb: number;
  /** Colour at night when it gives off light itself; `lampOnly` ones take the day colour by day. */
  readonly glow?: number;
  /** Part of the interface: day, night and shadow leave it alone. */
  readonly ui?: boolean;
  readonly ansi: number;
  readonly glyph: string;
}

const list: Entry[] = [];
const ids: Record<string, number> = {};

function add(name: string, hex: number, ansiColor: number, glyph: string, glow?: number): number {
  const id = list.length;
  if (id > 255) throw new Error('puddleton palette: more than 256 colours');
  list.push(Object.freeze({ name, rgb: hex, ansi: ansiColor, glyph, ...(glow !== undefined ? { glow } : {}) }));
  ids[name] = id;
  return id;
}

/** A colour of the interface: the same at any hour. */
function ui(name: string, hex: number, ansiColor: number, glyph = ' '): number {
  const id = add(name, hex, ansiColor, glyph);
  list[id] = Object.freeze({ ...list[id]!, ui: true });
  return id;
}

/** Three tones of one colour: base, lit, shaded. Returns the id of the base; +1 is lit, +2 shaded. */
function tones(name: string, base: number, light: number, dark: number, ansiColor: number, glyph: string): number {
  const id = add(name, base, ansiColor, glyph);
  add(`${name}+`, light, ansiColor, glyph);
  add(`${name}-`, dark, ansiColor, glyph);
  return id;
}

const K = 0;
const R = 1;
const G = 2;
const Y = 3;
const B = 4;
const M = 5;
const CY = 6;
const W = 7;
const GREY = 8;

/** Ground and small things. */
export const C = Object.freeze({
  VOID: add('void', 0x2b8a98, B, '~'),
  ROAD: add('road', 0x5a5468, K, ' '),
  ROAD_EDGE: add('road-edge', 0x4a455a, K, ' '),
  LANE: add('lane', 0xdac99c, Y, '-'),
  ZEBRA: add('zebra', 0xc9bda8, W, '='),
  WALK: add('walk', 0xc4b294, GREY, '.'),
  WALK_EDGE: add('walk-edge', 0xdfd0b2, GREY, '.'),
  WALK_SEAM: add('walk-seam', 0xb6a488, GREY, '.'),
  GRASS: add('grass', 0x79aa55, G, ','),
  GRASS_D: add('grass-d', 0x6c9c4b, G, ','),
  GRASS_L: add('grass-l', 0x8cbb62, G, ','),
  WATER: add('water', 0x2b8a98, B, '~'),
  WATER_D: add('water-d', 0x1f6d7f, B, '~'),
  WAVE_A: add('wave-a', 0x2b8a98, B, '~'),
  WAVE_B: add('wave-b', 0x2b8a98, B, '~'),
  WAVE_C: add('wave-c', 0x2b8a98, B, '~'),
  QUAY: add('quay', 0xada291, GREY, '.'),
  QUAY_EDGE: add('quay-edge', 0xd6ccb8, W, '.'),
  PLAZA: add('plaza', 0xb9ab9d, GREY, '.'),
  PLAZA_B: add('plaza-b', 0xafa193, GREY, '.'),
  DIRT: add('dirt', 0xab8a63, Y, '.'),
  DIRT_D: add('dirt-d', 0x9c7b55, Y, '.'),
  DOCK: add('dock', 0xad8053, Y, '='),
  DOCK_SEAM: add('dock-seam', 0x8f673f, Y, '='),
  ALLEY: add('alley', 0x74697a, GREY, ' '),
  ALLEY_D: add('alley-d', 0x695f70, GREY, ' '),
  PATH: add('path', 0xdac492, Y, '.'),
  PATH_D: add('path-d', 0xccb480, Y, '.'),
  LOT: add('lot', 0x68627a, K, ' '),
  LOT_LINE: add('lot-line', 0xb9b0a4, W, '|'),
  BRIDGE: add('bridge', 0x7d6f72, K, ' '),
  RAIL: add('rail', 0xe0d0ac, W, '#'),
  GARDEN: add('garden', 0x8fc266, G, ','),
  GARDEN_D: add('garden-d', 0x82b45b, G, ','),
  POOL: add('pool', 0x57c5d3, CY, '~'),
  POOL_EDGE: add('pool-edge', 0xe9dfc8, W, '.'),
  SKID: add('skid', 0x403b4e, K, ' '),
  WOOD: add('wood', 0x9a6a3e, Y, '%'),
  WOOD_D: add('wood-d', 0x70492a, Y, '%'),
  FLOWER_A: add('flower-a', 0xf27a8c, M, '*'),
  FLOWER_B: add('flower-b', 0xf6d24a, Y, '*'),
  FLOWER_C: add('flower-c', 0xe9e2f4, W, '*'),
  STONE: add('stone', 0xd2c8b6, W, 'o'),
  LEAF: add('leaf', 0x4d8a4a, G, '&'),
  LEAF_L: add('leaf-l', 0x6fab58, G, '&'),
  LEAF_D: add('leaf-d', 0x386b3f, G, '&'),
  PINE: add('pine', 0x3f7a5a, G, '&'),
  PINE_L: add('pine-l', 0x5b9a70, G, '&'),
  PINE_D: add('pine-d', 0x2d5c47, G, '&'),
  BLOSSOM: add('blossom', 0xee9cae, M, '&'),
  BLOSSOM_L: add('blossom-l', 0xffc2cb, M, '&'),
  BLOSSOM_D: add('blossom-d', 0xc97a92, M, '&'),
  AMBER: add('amber', 0xe39a3c, Y, '&'),
  AMBER_L: add('amber-l', 0xf6ba5c, Y, '&'),
  AMBER_D: add('amber-d', 0xb87430, Y, '&'),
  POST: add('post', 0x3c3a4c, GREY, '!'),
  LAMP: add('lamp', 0xf3e7c4, Y, '!', 0xffe9a8),
  // Walls: the sunny side and the shaded one.
  PLASTER: add('plaster', 0xf0dfbf, W, '#'),
  PLASTER_D: add('plaster-d', 0xbda88c, GREY, '#'),
  BRICKW: add('brickw', 0xc47a62, R, '#'),
  BRICKW_D: add('brickw-d', 0x935546, R, '#'),
  METAL: add('metal', 0xb9c0c6, W, '#'),
  METAL_D: add('metal-d', 0x868e98, GREY, '#'),
  GLASS: add('glass', 0x9cc0d0, CY, '#'),
  GLASS_D: add('glass-d', 0x67889f, CY, '#'),
  WIN: add('win', 0x466078, B, '#', 0x26324e),
  WIN_LIT: add('win-lit', 0x4d6880, Y, '#', 0xffcf76),
  DOOR: add('door', 0x7b4a34, Y, '#'),
  INK: add('ink', 0x2a2636, K, '#'),
  INK_2: add('ink-2', 0x423d52, GREY, '#'),
  WHITE: add('white', 0xf6f1e6, W, 'o'),
  CREAM: add('cream', 0xf0ddb0, W, 'o'),
  LOAF: add('loaf', 0xc98840, Y, '@'),
  LOAF_L: add('loaf-l', 0xe9b566, Y, '@'),
  LOAF_D: add('loaf-d', 0x98602c, Y, '@'),
  // Vehicles: what is the same on all of them.
  SCREEN: add('screen', 0x33445a, K, '='),
  SCREEN_L: add('screen-l', 0x6f8ea6, W, '='),
  TYRE: add('tyre', 0x2b2835, K, '='),
  HEAD: add('head', 0xfff2c4, Y, '*', 0xfff6d0),
  TAIL: add('tail', 0xc23a34, R, '*', 0xff5a48),
  BEACON_A: add('beacon-a', 0xffa02e, Y, '*', 0xffb03e),
  BEACON_B: add('beacon-b', 0x38d0c8, CY, '*', 0x58f0e4),
  CHROME: add('chrome', 0xd8d8d4, W, '='),
  // Ducks, frogs, turtles, geese.
  DUCK: add('duck', 0xf8d048, Y, 'd'),
  DUCK_D: add('duck-d', 0xd8a636, Y, 'd'),
  BEAK: add('beak', 0xf28a2c, R, '>'),
  FROG: add('frog', 0x74c257, G, 'f'),
  FROG_D: add('frog-d', 0x4d9440, G, 'f'),
  SHELL: add('shell', 0x8a6a42, Y, 't'),
  SHELL_D: add('shell-d', 0x65492c, Y, 't'),
  GOOSE: add('goose', 0xf2efe8, W, 'G'),
  CAP: add('cap', 0xe2483e, R, 'o'),
  BAG: add('bag', 0x7a4f30, Y, 'o'),
  // Effects and signs.
  DUST: add('dust', 0xd8ccb8, GREY, '.'),
  DUST_D: add('dust-d', 0xb0a698, GREY, '.'),
  SMOKE: add('smoke', 0x5e5a66, GREY, '.'),
  SPARK: add('spark', 0xffe27a, Y, '*', 0xffe27a),
  FOAM: add('foam', 0xe6f6f4, W, '~'),
  GOLD: add('gold', 0xffcc3e, Y, '$', 0xffcc3e),
  GOLD_L: add('gold-l', 0xfff0a4, W, '$', 0xfff0a4),
  RING: add('ring', 0xffd23e, Y, 'O', 0xffd23e),
  RING_D: add('ring-d', 0xd89a26, Y, 'o', 0xd89a26),
  ROUTE: add('route', 0x8ce0ff, CY, '+', 0x8ce0ff),
  GO: add('go', 0x6ff08a, G, '*', 0x6ff08a),
  STOP: add('stop', 0xff5a50, R, '*', 0xff5a50),
  CONE: add('cone', 0xff7a2a, R, '^', 0xff8a3a),
  FLAG: add('flag', 0xf6f1e6, W, '#'),
});

/** Roof and paint colours, three tones each. */
export const HUE = Object.freeze({
  TERRACOTTA: tones('terracotta', 0xcf6d45, 0xe58a5c, 0xa65136, R, '^'),
  MUSTARD: tones('mustard', 0xdca442, 0xefc064, 0xb48131, Y, '^'),
  BRICK: tones('brick', 0xb04f42, 0xca6a57, 0x893b33, R, '^'),
  PLUM: tones('plum', 0x7f5d86, 0x9b78a1, 0x624668, M, '^'),
  MOSS: tones('moss', 0x748f5c, 0x8ea973, 0x5a7147, G, '^'),
  TEALM: tones('tealm', 0x4d9b9a, 0x6cb9b4, 0x3a7a7b, CY, '^'),
  RUST: tones('rust', 0xb96d3d, 0xd38a55, 0x8f522d, Y, '^'),
  STEEL: tones('steel', 0x909ba5, 0xadb7be, 0x707b85, W, '^'),
  NAVY: tones('navy', 0x465c88, 0x6078a6, 0x34466b, B, '^'),
  SLATE: tones('slate', 0x718aa6, 0x8fa7bf, 0x586d85, B, '^'),
  CREAMR: tones('creamr', 0xe4d2aa, 0xf5e8c8, 0xc2af89, W, '^'),
  SAGE: tones('sage', 0xa1b897, 0xbbcfb0, 0x82977a, G, '^'),
  SALMON: tones('salmon', 0xe2967d, 0xf3b29b, 0xbb765f, R, '^'),
  PINK: tones('pink', 0xeba6a6, 0xfac3c1, 0xc48486, M, '^'),
  SKY: tones('sky', 0x90bcd4, 0xafd5e8, 0x6f9ab3, CY, '^'),
  STRAW: tones('straw', 0xe6c86e, 0xf5de92, 0xbfa14e, Y, '^'),
  GOLDR: tones('goldr', 0xf2b83e, 0xffd66c, 0xc38d26, Y, '^'),
  WHITER: tones('whiter', 0xefe9de, 0xfffbf2, 0xc6bfb3, W, '^'),
  RED: tones('red', 0xdc483e, 0xf46c5e, 0xa8342e, R, '^'),
  BLUE: tones('blue', 0x3f82d6, 0x68a4ee, 0x2d62a6, B, '^'),
  MINT: tones('mint', 0x5cc49a, 0x86dcb8, 0x449a78, G, '^'),
  ORANGE: tones('orange', 0xf28c34, 0xffae60, 0xbe6a26, R, '^'),
});

/** The interface: panels, the map, portraits, big letters. */
export const U = Object.freeze({
  INK: ui('u-ink', 0x1d1a29, K),
  PANEL: ui('u-panel', 0x2a2639, K),
  LINE: ui('u-line', 0x4b4562, GREY, '-'),
  CREAM: ui('u-cream', 0xf6f0e2, W, '#'),
  GOLD: ui('u-gold', 0xffc93c, Y, '*'),
  GOLD_D: ui('u-gold-d', 0xc98a1e, Y, '*'),
  RED: ui('u-red', 0xff6152, R, '*'),
  TEAL: ui('u-teal', 0x46d6cb, CY, '*'),
  GREEN: ui('u-green', 0x7be08a, G, '*'),
  ROUTE: ui('u-route', 0x8ce0ff, CY, '+'),
  // The map.
  M_WATER: ui('m-water', 0x24596b, B, '~'),
  M_ROAD: ui('m-road', 0xd9cfb8, W, '.'),
  M_LAND: ui('m-land', 0x8d8477, GREY, ' '),
  M_HARBOR: ui('m-harbor', 0x567a80, CY, ' '),
  M_OLDTOWN: ui('m-oldtown', 0xa5694c, R, ' '),
  M_DOWNTOWN: ui('m-downtown', 0x646c8c, B, ' '),
  M_PARK: ui('m-park', 0x5f8a4c, G, ' '),
  M_MILL: ui('m-mill', 0x8f5a4a, R, ' '),
  M_SUBURBS: ui('m-suburbs', 0x86a25c, G, ' '),
  // Faces.
  F_YELLOW: ui('f-yellow', 0xf8d048, Y),
  F_GREY: ui('f-grey', 0xc9c4d2, W),
  F_BLUE: ui('f-blue', 0x8ba6c4, B),
  F_NAVY: ui('f-navy', 0x35456e, B),
  F_GREEN: ui('f-green', 0x79bf5c, G),
  F_GREEN_D: ui('f-green-d', 0x4d8a40, G),
  F_SHELL: ui('f-shell', 0x9a7446, Y),
  F_SHELL_D: ui('f-shell-d', 0x6b4c2c, Y),
  F_WHITE: ui('f-white', 0xf6f3ec, W),
  F_BLACK: ui('f-black', 0x221d2b, K),
  F_ORANGE: ui('f-orange', 0xf28a2c, R),
  F_PLUM: ui('f-plum', 0x8d4a86, M),
  F_PINK: ui('f-pink', 0xe88fa6, M),
  F_TEAL: ui('f-teal', 0x2f8f8c, CY),
});

/** Every colour, by id. */
export const ENTRIES: readonly Entry[] = Object.freeze(list);
/** Ids by name (tests and tools). */
export const COLOR_IDS: Readonly<Record<string, number>> = Object.freeze({ ...ids });

// ─── The light ───────────────────────────────────────────────────────────────────────────────────

/** One key of the day: ambient tint, how hard the sun's shadows are, how bright the lamps. */
interface LightKey {
  /** Minutes after midnight. */
  readonly at: number;
  readonly tint: readonly [r: number, g: number, b: number];
  readonly sun: number;
  readonly lamp: number;
}

const KEYS: readonly LightKey[] = Object.freeze([
  { at: 0, tint: [0.31, 0.37, 0.62], sun: 0, lamp: 1 },
  { at: 300, tint: [0.33, 0.38, 0.62], sun: 0, lamp: 1 },
  { at: 375, tint: [0.78, 0.68, 0.78], sun: 0.4, lamp: 0.45 },
  { at: 440, tint: [1.0, 0.92, 0.84], sun: 0.85, lamp: 0 },
  { at: 600, tint: [1.0, 1.0, 0.98], sun: 1, lamp: 0 },
  { at: 960, tint: [1.0, 1.0, 0.96], sun: 1, lamp: 0 },
  { at: 1080, tint: [1.04, 0.9, 0.72], sun: 0.95, lamp: 0 },
  { at: 1160, tint: [0.92, 0.66, 0.62], sun: 0.6, lamp: 0.4 },
  { at: 1230, tint: [0.56, 0.47, 0.66], sun: 0.15, lamp: 0.85 },
  { at: 1300, tint: [0.33, 0.38, 0.62], sun: 0, lamp: 1 },
  { at: 1440, tint: [0.31, 0.37, 0.62], sun: 0, lamp: 1 },
]);

/** Minutes in a day. */
export const DAY = 1440;
/** The light moves in steps of this many minutes. */
export const LIGHT_STEP = 15;

/** The light at a time of day (minutes after midnight). */
export function lightAt(minutes: number): { readonly r: number; readonly g: number; readonly b: number; readonly sun: number; readonly lamp: number } {
  const m = ((minutes % DAY) + DAY) % DAY;
  let i = 0;
  while (i < KEYS.length - 2 && KEYS[i + 1]!.at <= m) i++;
  const p = KEYS[i]!;
  const q = KEYS[i + 1]!;
  const t = (m - p.at) / (q.at - p.at);
  const f = (u: number, v: number): number => u + (v - u) * t;
  return { r: f(p.tint[0], q.tint[0]), g: f(p.tint[1], q.tint[1]), b: f(p.tint[2], q.tint[2]), sun: f(p.sun, q.sun), lamp: f(p.lamp, q.lamp) };
}

/** Lamplight: warm, and how much of the day colour it brings back at each level. */
const LAMP_TINT = [1.08, 0.9, 0.62] as const;
const LAMP_GAIN = [0, 0.34, 0.62, 0.92] as const;
/** What the sun's shadow leaves, tinted towards the sky. */
const SHADE = [0.6, 0.6, 0.72] as const;

const byte = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/** Water glints: colours of the three wave ids through the shimmer's four phases. */
const GLINT = [0x2b8a98, 0x3f9ea9, 0x6fc2c4, 0x3f9ea9] as const;
export const SHIMMER_PHASES = 4;

function buildTable(minutes: number, phase: number): Uint32Array {
  const light = lightAt(minutes);
  const out = new Uint32Array(CODES);
  for (let id = 0; id < list.length; id++) {
    const e = list[id]!;
    let base = e.rgb;
    if (id === C.WAVE_A) base = GLINT[phase % 4]!;
    else if (id === C.WAVE_B) base = GLINT[(phase + 1) % 4]!;
    else if (id === C.WAVE_C) base = GLINT[(phase + 3) % 4]!;
    if (e.ui === true) {
      for (let k = 0; k < 8; k++) out[id | (k << 8)] = rgb((base >> 16) & 255, (base >> 8) & 255, base & 255);
      continue;
    }
    const br = (base >> 16) & 255;
    const bg = (base >> 8) & 255;
    const bb = base & 255;
    for (let shade = 0; shade < 2; shade++) {
      const k = shade === 1 ? light.sun : 0;
      const ar = br * light.r * (1 - k * (1 - SHADE[0]));
      const ag = bg * light.g * (1 - k * (1 - SHADE[1]));
      const ab = bb * light.b * (1 - k * (1 - SHADE[2]));
      for (let l = 0; l < 4; l++) {
        const g = LAMP_GAIN[l]! * light.lamp;
        let r2 = Math.max(ar, ar + (br * LAMP_TINT[0] - ar) * g);
        let g2 = Math.max(ag, ag + (bg * LAMP_TINT[1] - ag) * g);
        let b2 = Math.max(ab, ab + (bb * LAMP_TINT[2] - ab) * g);
        if (e.glow !== undefined) {
          const n = light.lamp;
          r2 += (((e.glow >> 16) & 255) - r2) * n;
          g2 += (((e.glow >> 8) & 255) - g2) * n;
          b2 += ((e.glow & 255) - b2) * n;
        }
        out[id | (shade << 8) | (l << LIGHT_SHIFT)] = rgb(byte(r2), byte(g2), byte(b2));
      }
    }
  }
  return out;
}

const tables = new Map<number, Uint32Array>();
const TABLES_KEPT = 24;

/** Code → packed colour, at a time of day and a phase of the water's shimmer. A pure memo. */
export function colorTable(minutes: number, phase: number): Uint32Array {
  const step = Math.floor((((minutes % DAY) + DAY) % DAY) / LIGHT_STEP);
  const p = ((phase % SHIMMER_PHASES) + SHIMMER_PHASES) % SHIMMER_PHASES;
  const key = step * SHIMMER_PHASES + p;
  let table = tables.get(key);
  if (table === undefined) {
    if (tables.size >= TABLES_KEPT) tables.delete(tables.keys().next().value!);
    table = buildTable(step * LIGHT_STEP, p);
    tables.set(key, table);
  }
  return table;
}

/** ANSI colours by id, for 16-colour terminals. */
export const ANSI_OF: readonly Color[] = Object.freeze(list.map((e) => ansi(e.ansi)));
/** The character of each colour id where there are no pixels. */
export const GLYPH_OF: readonly string[] = Object.freeze(list.map((e) => e.glyph));
