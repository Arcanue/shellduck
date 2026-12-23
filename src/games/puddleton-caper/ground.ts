/**
 * The ground: everything that lies flat and never moves, painted once per chunk and then copied.
 *
 * A chunk is CHUNK tiles square at some tile size (the renderer picks the tile size from the view,
 * so a small window shows as much city as a large one). Painting a chunk takes a fraction of a
 * millisecond; a view needs about a dozen, and a car reaches a new row of them every second or so.
 *
 * What is painted: the surface of each tile (with kerbs, lane marks, crossings and railings worked
 * out from its neighbours), flat props (benches, flowers, boats), the sun's shadows of buildings and
 * trees, and the pools of light under the lamps. Codes are palette.ts's: colour, shadow, lamplight.
 *
 * Textures are sparse on purpose. Every speck is a cell that changes when the view scrolls, so large
 * areas stay flat and the detail goes where the eye is: kerbs, crossings, quays, roofs.
 */

import { CITY_H, CITY_W, PROP, PROP_CHUNKS_X, PROP_CHUNKS_Y, STYLE, T, TILE, type City, type Prop } from './city-types.js';
import { hash2 } from './math.js';
import { C, HUE, LIGHT_SHIFT, SHADOW } from './palette.js';

/** Tiles along a side of a ground chunk. */
export const CHUNK = 8;

/** Where shadows fall: to the lower right, this many units per unit of height. */
export const SUN_X = 0.62;
export const SUN_Y = 0.42;

interface Cache {
  readonly city: City;
  readonly ts: number;
  readonly chunks: Map<number, Uint16Array>;
}

const caches: Cache[] = [];
const CACHES_KEPT = 3;
const CHUNKS_KEPT = 160;

/** The painted ground of one chunk (chunk coordinates may lie outside the city: open water). */
export function groundChunk(city: City, ts: number, cx: number, cy: number): Uint16Array {
  let cache = caches.find((c) => c.city === city && c.ts === ts);
  if (cache === undefined) {
    if (caches.length >= CACHES_KEPT) caches.shift();
    cache = { city, ts, chunks: new Map() };
    caches.push(cache);
  }
  const key = (cy + 64) * 1024 + cx + 64;
  let chunk = cache.chunks.get(key);
  if (chunk === undefined) {
    if (cache.chunks.size >= CHUNKS_KEPT) cache.chunks.delete(cache.chunks.keys().next().value!);
    chunk = paintChunk(city, ts, cx, cy);
    cache.chunks.set(key, chunk);
  }
  return chunk;
}

const kindOf = (city: City, x: number, y: number): number => (x < 0 || y < 0 || x >= CITY_W || y >= CITY_H ? T.WATER : city.kind[y * CITY_W + x]!);
const roadOf = (city: City, x: number, y: number): number => (x < 0 || y < 0 || x >= CITY_W || y >= CITY_H ? 0 : city.road[y * CITY_W + x]!);
const drives = (k: number): boolean => k === T.ROAD || k === T.BRIDGE;
const wet = (k: number): boolean => k === T.WATER;

function paintChunk(city: City, ts: number, cx: number, cy: number): Uint16Array {
  const size = CHUNK * ts;
  const out = new Uint16Array(size * size);
  for (let ty = 0; ty < CHUNK; ty++) for (let tx = 0; tx < CHUNK; tx++) paintTile(city, ts, out, size, tx * ts, ty * ts, cx * CHUNK + tx, cy * CHUNK + ty);
  paintProps(city, ts, out, size, cx, cy);
  paintShadows(city, ts, out, size, cx, cy);
  paintLamps(city, ts, out, size, cx, cy);
  return out;
}

/** Fills a rect of a chunk, clipped to it. */
function box(out: Uint16Array, size: number, x: number, y: number, w: number, h: number, c: number): void {
  const x0 = Math.max(0, x);
  const x1 = Math.min(size, x + w);
  const y1 = Math.min(size, y + h);
  for (let j = Math.max(0, y); j < y1; j++) for (let i = x0; i < x1; i++) out[j * size + i] = c;
}

function paintTile(city: City, ts: number, out: Uint16Array, size: number, ox: number, oy: number, x: number, y: number): void {
  const k = kindOf(city, x, y);
  const up = kindOf(city, x, y - 1);
  const down = kindOf(city, x, y + 1);
  const left = kindOf(city, x - 1, y);
  const right = kindOf(city, x + 1, y);
  const h = hash2(x, y);
  const put = (i: number, j: number, c: number): void => {
    if (i >= 0 && j >= 0 && i < ts && j < ts) out[(oy + j) * size + ox + i] = c;
  };
  const fill = (c: number): void => box(out, size, ox, oy, ts, ts, c);
  const row = (j: number, c: number, i0 = 0, i1 = ts): void => {
    for (let i = i0; i < i1; i++) put(i, j, c);
  };
  const col = (i: number, c: number, j0 = 0, j1 = ts): void => {
    for (let j = j0; j < j1; j++) put(i, j, c);
  };
  const big = ts >= 7;
  switch (k) {
    case T.ROAD:
    case T.BRIDGE: {
      const base = k === T.BRIDGE ? C.BRIDGE : C.ROAD;
      fill(base);
      const r = roadOf(city, x, y);
      const dir = r & 3;
      const off = (r >> 2) & 7;
      const w = r >> 5;
      if (dir !== 3 && dir !== 0) {
        const flat = dir === 1;
        // Is the crossing box next along the road? Then stripes for walkers; none on the ring.
        const cross = (d: number): boolean => (roadOf(city, flat ? x + d : x, flat ? y : y + d) & 3) === 3;
        const zebra = w === 3 && k === T.ROAD && (cross(1) || cross(-1));
        if (zebra) {
          const bar = ts >= 8 ? 2 : 1;
          const step = bar * 2 + (ts % 2 === 0 ? 0 : 1);
          const near = cross(-1);
          const len = Math.max(2, Math.floor(ts * 0.55));
          const from = near ? 1 : ts - len - 1;
          for (let q = Math.floor(bar / 2); q < ts; q += step) for (let b = 0; b < bar; b++) for (let e = 0; e < len; e++) flat ? put(from + e, q + b, C.ZEBRA) : put(q + b, from + e, C.ZEBRA);
        } else if (w === 3 && off === 1 && ((flat ? x : y) & 1) === 0) {
          // The centre line, one tile on and one off.
          const m = Math.floor(ts / 2);
          if (flat) row(m, C.LANE);
          else col(m, C.LANE);
        } else if (w === 4 && off === 1) {
          // The ring road: a solid pair of lines down the middle.
          if (flat) row(ts - 1, C.LANE);
          else col(ts - 1, C.LANE);
        }
      }
      if (k === T.BRIDGE) {
        if (wet(up)) row(0, C.RAIL);
        if (wet(down)) row(ts - 1, C.RAIL);
        if (wet(left)) col(0, C.RAIL);
        if (wet(right)) col(ts - 1, C.RAIL);
      } else {
        // The gutter: a darker line along the kerb.
        if (!drives(up) && up !== T.ALLEY && up !== T.LOT) row(0, C.ROAD_EDGE);
        if (!drives(left) && left !== T.ALLEY && left !== T.LOT) col(0, C.ROAD_EDGE);
      }
      break;
    }
    case T.WALK: {
      fill(C.WALK);
      if (big && ((x ^ y) & 1) === 0) {
        if (drives(up) || drives(down)) col(0, C.WALK_SEAM);
        else if (drives(left) || drives(right)) row(0, C.WALK_SEAM);
      }
      if (drives(up)) row(0, C.WALK_EDGE);
      if (drives(down)) row(ts - 1, C.WALK_EDGE);
      if (drives(left)) col(0, C.WALK_EDGE);
      if (drives(right)) col(ts - 1, C.WALK_EDGE);
      break;
    }
    case T.QUAY: {
      fill(C.QUAY);
      if (wet(up)) row(0, C.QUAY_EDGE);
      if (wet(down)) row(ts - 1, C.QUAY_EDGE);
      if (wet(left)) col(0, C.QUAY_EDGE);
      if (wet(right)) col(ts - 1, C.QUAY_EDGE);
      break;
    }
    case T.WATER: {
      fill(C.WATER);
      // The bank is higher than the water: it shades what lies below and to the right of it.
      const deep = Math.max(2, Math.floor(ts * 0.45));
      if (!wet(up)) box(out, size, ox, oy, ts, deep, C.WATER_D);
      if (!wet(left)) box(out, size, ox, oy, Math.max(1, deep - 1), ts, C.WATER_D);
      if (h % 5 < 2) {
        const c = [C.WAVE_A, C.WAVE_B, C.WAVE_C][(h >> 8) % 3]!;
        const j = 1 + ((h >> 12) % Math.max(1, ts - 2));
        const i = (h >> 16) % Math.max(1, ts - 3);
        row(j, c, i, i + 3);
        if (big && (h & 0x100) !== 0) row(j + 1, c, i + 2, i + 5);
      }
      break;
    }
    case T.POOL: {
      fill(C.POOL);
      if (up !== T.POOL) row(0, C.POOL_EDGE);
      if (left !== T.POOL) col(0, C.POOL_EDGE);
      if (down !== T.POOL) row(ts - 1, C.POOL_EDGE);
      if (right !== T.POOL) col(ts - 1, C.POOL_EDGE);
      if (h % 7 === 0) row(ts >> 1, C.FOAM, 2, 4);
      break;
    }
    case T.GRASS:
    case T.GARDEN: {
      const g = k === T.GRASS ? C.GRASS : C.GARDEN;
      const d = k === T.GRASS ? C.GRASS_D : C.GARDEN_D;
      fill(g);
      // Mown patches of a few tiles, and a tuft here and there.
      if (hash2(x >> 2, y >> 2, 5) % 3 === 0) fill(d);
      if (h % 9 === 0) {
        const i = 1 + ((h >> 8) % Math.max(1, ts - 2));
        const j = 1 + ((h >> 12) % Math.max(1, ts - 2));
        put(i, j, C.GRASS_L);
        put(i, j - 1, C.GRASS_L);
      }
      break;
    }
    case T.PLAZA:
      fill(((x >> 1) + (y >> 1)) % 2 === 0 ? C.PLAZA : C.PLAZA_B);
      break;
    case T.DIRT:
      fill(hash2(x >> 1, y >> 1, 9) % 4 === 0 ? C.DIRT_D : C.DIRT);
      break;
    case T.DOCK:
      fill(C.DOCK);
      for (let i = 0; i < ts; i += Math.max(3, ts >> 1)) col(i, C.DOCK_SEAM);
      break;
    case T.ALLEY:
      fill(C.ALLEY);
      if (h % 3 === 0) {
        const i = (h >> 8) % ts;
        const j = (h >> 12) % ts;
        put(i, j, C.ALLEY_D);
        put(i + 1, j, C.ALLEY_D);
      }
      break;
    case T.PATH:
      fill(C.PATH);
      if (h % 6 === 0) put((h >> 8) % ts, (h >> 12) % ts, C.PATH_D);
      break;
    case T.LOT:
      fill(C.LOT);
      if (up !== T.LOT && up !== T.WALK && !drives(up) && (x & 1) === 0) col(0, C.LOT_LINE);
      break;
    default:
      // Under a building: the base shows when the roof leans away from it.
      fill(C.INK_2);
  }
}

/** Visits the pixels of a disc, clipped to the chunk. */
function disc(size: number, x: number, y: number, r: number, paint: (i: number, d2: number) => void): void {
  const x0 = Math.max(0, Math.ceil(x - r));
  const x1 = Math.min(size - 1, Math.floor(x + r));
  const y0 = Math.max(0, Math.ceil(y - r));
  const y1 = Math.min(size - 1, Math.floor(y + r));
  for (let j = y0; j <= y1; j++) {
    for (let i = x0; i <= x1; i++) {
      const d2 = (i - x) * (i - x) + (j - y) * (j - y);
      if (d2 <= r * r) paint(j * size + i, d2);
    }
  }
}

/** Props in and around a chunk (shadows, light and boats reach over its edge). */
function propsNear(city: City, cx: number, cy: number): Prop[] {
  const out: Prop[] = [];
  // Ground chunks and prop chunks are the same size.
  for (let y = cy - 1; y <= cy + 1; y++) {
    for (let x = cx - 1; x <= cx + 1; x++) {
      if (x < 0 || y < 0 || x >= PROP_CHUNKS_X || y >= PROP_CHUNKS_Y) continue;
      for (const id of city.propsAt[y * PROP_CHUNKS_X + x]!) out.push(city.props[id]!);
    }
  }
  return out;
}

const BOAT_HUES = [HUE.RED, HUE.CREAMR, HUE.BLUE, HUE.MUSTARD] as const;

function paintProps(city: City, ts: number, out: Uint16Array, size: number, cx: number, cy: number): void {
  const s = ts / TILE;
  const ox = cx * CHUNK * ts;
  const oy = cy * CHUNK * ts;
  for (const p of propsNear(city, cx, cy)) {
    const x = Math.round(p.x * s) - ox;
    const y = Math.round(p.y * s) - oy;
    switch (p.k) {
      case PROP.BENCH: {
        const n = Math.max(3, Math.round(6 * s));
        if (p.v === 0) {
          box(out, size, x - (n >> 1), y, n, 1, C.WOOD);
          box(out, size, x - (n >> 1), y + 1, n, 1, C.WOOD_D);
        } else {
          box(out, size, x, y - (n >> 1), 1, n, C.WOOD);
          box(out, size, x + 1, y - (n >> 1), 1, n, C.WOOD_D);
        }
        break;
      }
      case PROP.FLOWERS: {
        const c = [C.FLOWER_A, C.FLOWER_B, C.FLOWER_C][p.v % 3]!;
        for (const [dx, dy] of [[0, 0], [2, 1], [-2, 1], [1, -2], [-1, 3], [3, 3]] as const) box(out, size, x + Math.round(dx * s), y + Math.round(dy * s), 1, 1, c);
        break;
      }
      case PROP.BOAT: {
        // A little boat, moored along the bank: hull, deck, cabin.
        const long = Math.max(7, Math.round(17 * s));
        const wide = Math.max(3, Math.round(6 * s));
        const hue = BOAT_HUES[p.v & 3]!;
        const up = p.v >= 4;
        for (let a = 0; a < long; a++) {
          const end = Math.min(a, long - 1 - a);
          const half = end === 0 ? (wide >> 1) - 1 : end === 1 ? wide >> 1 : (wide + 1) >> 1;
          for (let b = -half; b <= half; b++) {
            const edge = Math.abs(b) === half || end === 0;
            const cabin = a > long * 0.3 && a < long * 0.62 && Math.abs(b) < half - 0.5;
            const c = edge ? hue + 2 : cabin ? (b < 0 ? C.WHITE : C.CREAM) : C.DOCK;
            if (up) box(out, size, x + b, y - (long >> 1) + a, 1, 1, c);
            else box(out, size, x - (long >> 1) + a, y + b, 1, 1, c);
          }
        }
        break;
      }
      case PROP.FOUNTAIN:
        disc(size, x, y, p.r * s, (i, d2) => {
          out[i] = d2 > (p.r * s - 1.2) * (p.r * s - 1.2) ? C.STONE : C.POOL;
        });
        break;
      default:
    }
  }
}

function paintShadows(city: City, ts: number, out: Uint16Array, size: number, cx: number, cy: number): void {
  const s = ts / TILE;
  const ox = cx * CHUNK * ts;
  const oy = cy * CHUNK * ts;
  const seen = new Set<number>();
  // Shadows fall right and down: look at buildings up to the longest shadow away, up and to the left.
  for (let ty = cy * CHUNK - 4; ty < (cy + 1) * CHUNK; ty++) {
    for (let tx = cx * CHUNK - 5; tx < (cx + 1) * CHUNK; tx++) {
      if (tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H) continue;
      const id = city.bldg[ty * CITY_W + tx]!;
      if (id === 0 || seen.has(id)) continue;
      seen.add(id);
      const b = city.buildings[id - 1]!;
      const sx = b.z * SUN_X * s;
      const sy = b.z * SUN_Y * s;
      const pad = b.round ? 0.5 * ts : 0;
      const x0 = b.x * ts - ox + pad;
      const y0 = b.y * ts - oy + pad;
      const x1 = (b.x + b.w) * ts - ox - pad;
      const y1 = (b.y + b.h) * ts - oy - pad;
      const i1 = Math.min(size, Math.ceil(x1 + sx));
      const j1 = Math.min(size, Math.ceil(y1 + sy));
      for (let j = Math.max(0, Math.floor(y0)); j < j1; j++) {
        // The stretch of the shadow's sweep (0 at the wall's foot, 1 at the tip) covering this row.
        const v0 = Math.max(0, (j + 0.5 - y1) / sy);
        const v1 = Math.min(1, (j + 0.5 - y0) / sy);
        if (v0 > v1) continue;
        const from = Math.max(0, Math.ceil(x0 + v0 * sx - 0.5));
        const to = Math.min(i1, Math.ceil(x1 + v1 * sx - 0.5));
        for (let i = from; i < to; i++) out[j * size + i]! |= SHADOW;
      }
    }
  }
  for (const p of propsNear(city, cx, cy)) {
    if (p.k !== PROP.TREE && p.k !== PROP.PARASOL && p.k !== PROP.STALL && p.k !== PROP.CRATE && p.k !== PROP.BUSH) continue;
    const r = (p.k === PROP.CRATE || p.k === PROP.BUSH ? p.r * 0.9 : p.r) * s;
    const lift = p.k === PROP.TREE ? p.r * 1.1 : 3;
    disc(size, p.x * s - ox + lift * SUN_X * s, p.y * s - oy + lift * SUN_Y * s, r, (i) => {
      out[i]! |= SHADOW;
    });
  }
}

/** How far a street lamp reaches, in units, brightest first. */
const LAMP_REACH = [22, 15, 8] as const;

function paintLamps(city: City, ts: number, out: Uint16Array, size: number, cx: number, cy: number): void {
  const s = ts / TILE;
  const ox = cx * CHUNK * ts;
  const oy = cy * CHUNK * ts;
  const light = (x: number, y: number, scale: number): void => {
    LAMP_REACH.forEach((reach, l) => {
      disc(size, x * s - ox, y * s - oy, reach * scale * s, (i) => {
        const c = out[i]!;
        if (c >> LIGHT_SHIFT < l + 1) out[i] = (c & 0x1ff) | ((l + 1) << LIGHT_SHIFT);
      });
    });
  };
  for (const p of propsNear(city, cx, cy)) {
    if (p.k === PROP.LAMP) light(p.x, p.y, 1);
    else if (p.k === PROP.STALL) light(p.x, p.y, 0.7);
  }
  for (const b of city.buildings) {
    if (b.style !== STYLE.BAKERY && b.style !== STYLE.SPA && b.style !== STYLE.HQ && b.style !== STYLE.BANDSTAND) continue;
    const x = (b.x + b.w / 2) * TILE;
    const y = (b.y + b.h / 2) * TILE;
    if (Math.abs(x * s - ox - size / 2) > size * 1.4 || Math.abs(y * s - oy - size / 2) > size * 1.4) continue;
    light(x, y, 1.9);
  }
}
