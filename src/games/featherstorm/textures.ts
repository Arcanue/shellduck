/**
 * Wall textures: 32×32 maps of roles per material, painted here by small functions, plus smaller
 * versions of each for walls too far away to show every texel.
 *
 * A texel is a **role** (an index into the texture's own few colours), not a colour, and the shade is
 * added per column by distance and lamplight. So a texture costs one byte a texel and the same map
 * shades to any distance.
 *
 * The smaller versions (16×16, 8×8, 4×4 and a single flat role) are what keeps distant walls still.
 * A wall whose texels are narrower than a screen pixel would show a different texel in the same
 * pixel from one frame to the next as the player turns; the renderer picks the largest version whose
 * texels are at least a pixel wide (surface-world.ts), and these are their downsampled forms: each
 * cell takes the role that fills most of its block, by weight, so that mortar and the thing that
 * names a wall (a gauge, a handle, a lamp) survive a step or two of shrinking. The flat role is
 * chosen by hand so a door still reads as a door, and the hatch as the hatch, from across the basin.
 *
 * The art leans on horizontal features (brick courses, pipes, planks). They are cheaper to send to
 * a terminal than vertical ones: a row of equal cells is one style change, a column of them is one
 * per row.
 */

import { T_BRICK, T_DOOR, T_EXIT, T_GATE, T_MOSS, T_PIPES, T_REEDS, T_SECRET, T_TANK } from './level.js';
import { colorId } from './palette.js';

/** Texels per side at full detail. */
export const TEX = 32;
/** Sizes of the versions of a texture, by level of detail (0: full). */
export const TEX_SIZES: readonly number[] = Object.freeze([32, 16, 8, 4, 1]);
/** The coarsest level of detail (one flat role). */
export const LOD_FLAT = TEX_SIZES.length - 1;

export interface Texture {
  readonly name: string;
  /** Role maps by level of detail: `maps[lod][v * size + u]`, v down, u along the wall. */
  readonly maps: readonly Uint8Array[];
  /** Colour id × 8 (a code at shade 0) for each role. */
  readonly base: Uint16Array;
}

/** A role: the colour's name, and how much a texel of it counts when the texture is shrunk. */
type Role = readonly [color: string, weight: number];
/** The colour of texel (u, v), by name. */
type Paint = (u: number, v: number) => string;

/** Lines between bricks, blocks and stalks: they last one step of shrinking and then go, all at once. */
const GROOVES: ReadonlySet<string> = new Set(['brickMortar', 'mossCrack', 'steelSeam', 'panelGap', 'woodDark', 'reedDark']);
/** Colours that must survive shrinking: grooves a little, the thing a wall is known by a lot. */
const WEIGHT: Readonly<Record<string, number>> = Object.freeze({
  brickMortar: 1.6,
  mossCrack: 1.6,
  steelSeam: 1.4,
  panelGap: 1.3,
  woodDark: 1.5,
  gauge: 2,
  handle: 2.4,
  socket: 2,
  hatch: 1.6,
  hazard: 1.3,
  lamp: 2.2,
  lampCore: 3,
  slime: 1.8,
  reedDry: 1.6,
});

function shrink(full: Uint8Array, roles: readonly Role[], size: number, flat: number): Uint8Array {
  if (size === TEX) return full;
  if (size === 1) return Uint8Array.of(flat);
  const block = TEX / size;
  const out = new Uint8Array(size * size);
  const votes = new Float64Array(roles.length);
  for (let v = 0; v < size; v++) {
    for (let u = 0; u < size; u++) {
      votes.fill(0);
      for (let y = 0; y < block; y++) {
        for (let x = 0; x < block; x++) {
          const role = full[(v * block + y) * TEX + u * block + x]!;
          votes[role] = votes[role]! + (size < 16 && GROOVES.has(roles[role]![0]) ? 0.4 : roles[role]![1]);
        }
      }
      let best = 0;
      for (let r = 1; r < roles.length; r++) if (votes[r]! > votes[best]!) best = r;
      out[v * size + u] = best;
    }
  }
  return out;
}

function texture(name: string, flat: string, paint: Paint): Texture {
  const roles: Role[] = [];
  const roleOf = (color: string): number => {
    const at = roles.findIndex(([c]) => c === color);
    if (at >= 0) return at;
    roles.push([color, WEIGHT[color] ?? 1]);
    return roles.length - 1;
  };
  const full = new Uint8Array(TEX * TEX);
  const flatRole = roleOf(flat);
  for (let v = 0; v < TEX; v++) for (let u = 0; u < TEX; u++) full[v * TEX + u] = roleOf(paint(u, v));
  return Object.freeze({
    name,
    maps: Object.freeze(TEX_SIZES.map((size) => shrink(full, roles, size, flatRole))),
    base: Uint16Array.from(roles, ([color]) => colorId(color) * 8),
  });
}

/** A fixed scatter in 0..1 for texel art (never the game's own random numbers). */
const speck = (a: number, b: number): number => ((Math.imul(a * 73 + 11, 0x9e3779b1) ^ Math.imul(b * 37 + 5, 0x85ebca6b)) >>> 12) / 0xfffff;
const inDisc = (u: number, v: number, cu: number, cv: number, r: number): boolean => (u + 0.5 - cu) ** 2 + (v + 0.5 - cv) ** 2 <= r * r;

// ─── Materials ───────────────────────────────────────────────────────────────────────────────────

/** Four courses of worn bricks: some lighter, some darker, a lit top edge and a shaded foot. */
const brick: Paint = (u, v) => {
  const course = v >> 3;
  const row = v & 7;
  const along = (u + (course % 2) * 8) & 31;
  if (row === 7 || (along & 15) === 15) return 'brickMortar';
  const tone = speck(course + 3, along >> 4);
  if (row === 0) return tone < 0.3 ? 'brick' : 'brickLight';
  if (row === 6) return 'brickDark';
  if (speck(u >> 1, v) > 0.965) return 'brickDark';
  return tone < 0.3 ? 'brickDark' : 'brick';
};

/** Big damp blocks with moss creeping out of the joints. */
const moss: Paint = (u, v) => {
  const course = v >> 4;
  const row = v & 15;
  const along = (u + course * 11) & 31;
  const joint = row >= 14 || (along & 15) === 0;
  // It hangs from the joint above, in beards of different length.
  const beard = 2 + Math.floor(speck(u >> 1, course + 7) * 5);
  if (row < beard && speck(u >> 2, course) > 0.35) return row === beard - 1 ? 'mossLight' : 'moss';
  if (joint) return 'mossCrack';
  if (row === 13) return 'mossDark';
  return speck(along >> 4, course + 2) < 0.4 ? 'mossDark' : 'mossStone';
};

/** Plates with two fat pipes across them, held by clamps. */
const pipes: Paint = (u, v) => {
  const clamp = u >= 13 && u <= 16;
  for (const top of [4, 20]) {
    const at = v - top;
    if (at >= -1 && at <= 8 && clamp) return at === -1 || at === 8 ? 'panelGap' : at < 2 ? 'rivet' : 'steel';
    if (at === 0) return 'pipe';
    if (at === 1 || at === 2) return 'pipeShine';
    if (at >= 3 && at <= 5) return 'pipe';
    if (at === 6 || at === 7) return 'pipeDark';
    if (at === 8) return 'panelGap';
  }
  if (v === 15 || v === 31) return 'panelGap';
  if (v === 0 || v === 16) return 'panelLight';
  return 'panel';
};

/** A riveted tank plate with a sight glass. */
const tank: Paint = (u, v) => {
  if (v === 0 || v === 31 || u === 31) return 'steelSeam';
  if (v === 1) return 'steelLight';
  if ((v === 4 || v === 27) && u % 7 === 3) return 'rivet';
  if (v === 5 || v === 28) return 'steelSeam';
  if (u >= 12 && u <= 19 && v >= 9 && v <= 23) {
    if (u === 12 || u === 19 || v === 9 || v === 23) return 'rivet';
    if (u === 13 || u === 18 || v === 10 || v === 22) return 'steelSeam';
    return v < 14 ? 'pit' : u === 14 ? 'canLight' : 'gauge';
  }
  return v > 28 ? 'steelSeam' : 'steel';
};

/**
 * Fat reed stalks, side by side, with a knot now and then. `loose`: one of them has gone dry and
 * yellow. That is the tell. (Few and wide: upright edges are what a terminal pays most for.)
 */
const reeds =
  (loose: boolean): Paint =>
  (u, v) => {
    const stalk = u >> 3;
    const across = u & 7;
    if (across === 7) return 'reedDark';
    const knot = (v + stalk * 9 + 3) % 16;
    if (knot === 0) return 'reedDark';
    if (loose && stalk === 1) return 'reedDry';
    if (knot === 1) return 'reedLight';
    return across < 3 ? 'reedLight' : 'reed';
  };

/** The outflow hatch: a green wheel in a striped frame. */
const hatch: Paint = (u, v) => {
  if (v < 4 || v >= 28) return ((u + v) >> 2) % 2 === 0 ? 'hazard' : 'hazardDark';
  if (v === 4 || v === 27) return 'pit';
  if (inDisc(u, v, 16, 16, 11)) {
    if (!inDisc(u, v, 16, 16, 8.4)) return inDisc(u, v, 14.6, 14.2, 10.6) ? 'lime' : 'hatch';
    if (inDisc(u, v, 16, 16, 2.6)) return 'lime';
    const spoke = Math.abs(u - 15.5) < 1.2 || Math.abs((u - 15.5) * 0.5 - (v - 15.5) * 0.87) < 1.2 || Math.abs((u - 15.5) * 0.5 + (v - 15.5) * 0.87) < 1.2;
    return spoke ? 'hatch' : 'pit';
  }
  if ((u === 2 || u === 29) && (v === 8 || v === 23)) return 'rivet';
  return v === 5 ? 'gateBar' : 'hatchFrame';
};

/** Planks with iron bands and a brass handle. */
const door: Paint = (u, v) => {
  if (v === 0 || v === 31 || u === 0 || u === 31) return 'woodDark';
  for (const top of [4, 24]) {
    if (v === top) return 'tinLight';
    if (v > top && v < top + 3) return u % 9 === 4 && v === top + 1 ? 'hatchFrame' : 'band';
    if (v === top + 3) return 'woodDark';
  }
  if (u >= 24 && u <= 27 && v >= 13 && v <= 19) return u === 24 || v === 13 ? 'handle' : v === 19 ? 'hazardDark' : 'handle';
  const plank = Math.floor(v / 5);
  if (v % 5 === 4) return 'woodDark';
  if (v % 5 === 0) return 'woodLight';
  return speck(plank, u >> 3) > 0.86 ? 'woodDark' : 'wood';
};

/** Heavy bars with a round socket, the shape of the valve wheel, in the middle. */
const gate: Paint = (u, v) => {
  if (inDisc(u, v, 16, 16, 7)) {
    if (!inDisc(u, v, 16, 16, 5)) return 'socket';
    return inDisc(u, v, 16, 16, 1.8) ? 'socket' : 'pit';
  }
  if (inDisc(u, v, 16, 16, 8.6)) return 'gateGap';
  const row = v % 8;
  if (row === 0) return 'steelLight';
  if (row < 3) return 'gateBar';
  if (row < 5) return u % 8 === 3 && row === 3 ? 'gateGap' : 'gate';
  return 'gateGap';
};

// ─── What hangs on some walls ────────────────────────────────────────────────────────────────────

/** A caged lamp high on the wall, with its glow on the wall around it. */
const lampOn =
  (wall: Paint, glow: Readonly<Record<string, string>>): Paint =>
  (u, v) => {
    if (u >= 13 && u <= 18 && v >= 6 && v <= 14) {
      if (v === 6 || v === 14 || (v === 10 && u % 5 !== 0)) return 'lampIron';
      return u >= 15 && u <= 16 ? 'lampCore' : 'lamp';
    }
    if (u >= 14 && u <= 17 && v >= 3 && v < 6) return 'lampIron';
    const color = wall(u, v);
    return inDisc(u, v, 16, 11, 9) ? (glow[color] ?? color) : color;
  };

/** The mouth of a drain, with something green running down from it. */
const drainOn =
  (wall: Paint): Paint =>
  (u, v) => {
    if (inDisc(u, v, 16, 10, 5)) return inDisc(u, v, 16, 10, 3.6) ? 'pit' : inDisc(u, v, 14.6, 8.4, 5) ? 'steelLight' : 'steel';
    const long = [9, 17, 14, 7][u - 14];
    if (long !== undefined && v >= 13 && v < 14 + long) return u === 15 ? 'slime' : 'mossLight';
    return wall(u, v);
  };

/** A barred grate at the foot of the wall. */
const grateOn =
  (wall: Paint): Paint =>
  (u, v) => {
    if (u < 7 || u > 24 || v < 18 || v > 28) return wall(u, v);
    if (u === 7 || u === 24 || v === 18 || v === 28) return 'steel';
    return (v - 18) % 3 === 0 ? 'steelLight' : 'pit';
  };

const BRICK = texture('brick', 'brick', brick);
const PIPES = texture('pipes', 'panel', pipes);
const MOSS = texture('moss', 'mossStone', moss);

/** Textures by tile id (level.ts). Unused ids hold brick, so a bad tile still draws. */
export const TEXTURES: readonly Texture[] = (() => {
  const out: Texture[] = [];
  for (let i = 0; i <= T_SECRET; i++) out.push(BRICK);
  out[T_BRICK] = BRICK;
  out[T_PIPES] = PIPES;
  out[T_MOSS] = MOSS;
  out[T_TANK] = texture('tank', 'steel', tank);
  out[T_REEDS] = texture('reeds', 'reed', reeds(false));
  out[T_EXIT] = texture('hatch', 'hatch', hatch);
  out[T_DOOR] = texture('door', 'wood', door);
  out[T_GATE] = texture('gate', 'gateBar', gate);
  out[T_SECRET] = texture('loose-reeds', 'reed', reeds(true));
  return Object.freeze(out);
})();

const LIT = Object.freeze({ brick: 'brickLight', brickDark: 'brick', brickMortar: 'brickDark', mossStone: 'rivet', mossDark: 'mossStone', mossCrack: 'mossDark', moss: 'mossLight', panel: 'panelLight', panelGap: 'panel', pipe: 'pipeShine', pipeDark: 'pipe', steel: 'steelLight', steelSeam: 'steel' });

/** What hangs on a face, by `Decor` value: the wall's own texture with something on it. */
export const DECOR = Object.freeze({ NONE: 0, LAMP: 1, DRAIN: 2, GRATE: 3 });
/** `HUNG[decor][tile]`: the texture of a wall tile with `decor` on it, where there is one. */
export const HUNG: readonly (readonly (Texture | undefined)[])[] = (() => {
  const walls: readonly (readonly [number, string, string, Paint])[] = [
    [T_BRICK, 'brick', 'brick', brick],
    [T_PIPES, 'pipes', 'panel', pipes],
    [T_MOSS, 'moss', 'mossStone', moss],
    [T_TANK, 'tank', 'steel', tank],
  ];
  const row = (what: string, on: (wall: Paint) => Paint): readonly (Texture | undefined)[] => {
    const out: (Texture | undefined)[] = [];
    for (const [tile, name, flat, paint] of walls) out[tile] = texture(`${name}-${what}`, flat, on(paint));
    return Object.freeze(out);
  };
  return Object.freeze([Object.freeze([]), row('lamp', (wall) => lampOn(wall, LIT)), row('drain', drainOn), row('grate', grateOn)]);
})();
