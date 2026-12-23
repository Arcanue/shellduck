/**
 * The city generator: Puddleton from a seed.
 *
 * The plan, coarse to fine:
 * 1. A lake with an island in it; a promenade and a wide ring road run round the island.
 * 2. Two canals cut it: one from shore to shore, one branching off it to the far side. A canal has a
 *    street on each bank, so water is never far away and bridges matter.
 * 3. The three banks become six districts (Harbor, Old Town, Downtown, Park, Mill, Suburbs), each
 *    split into blocks by streets that end at the street they meet, so there are T-junctions as well
 *    as crossings. Bridges continue the streets that reach a canal.
 * 4. Landmarks and services take their blocks first; the district's own rules fill the rest.
 * 5. Roads become a graph (traffic, patrols and the route line use it); parked cars, golden crumbs,
 *    trees and lamps are sprinkled last.
 *
 * Everything draws from one seeded generator in a fixed order, so a seed is a city.
 */

import type { Rng } from '../../engine/contracts/index.js';
import { createRng, hash32 } from '../../engine/contracts/index.js';
import { CITY_H, CITY_W, D, DISTRICTS, NO_DISTRICT, PROP, PROP_CHUNK, PROP_CHUNKS_X, PROP_CHUNKS_Y, STYLE, T, TILE, type Building, type City, type ParkedSpot, type Place, type Prop, type RoadEdge, type RoadNode } from './city-types.js';
import { CAR } from './cars.js';

export * from './city-types.js';

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
interface Band {
  readonly vertical: boolean;
  /** First tile across, width in tiles, extent along (end exclusive). */
  readonly pos: number;
  readonly w: number;
  readonly from: number;
  readonly to: number;
  readonly ring: boolean;
  readonly bridge: boolean;
}
interface Block extends Rect {
  readonly district: number;
  used: boolean;
}

/** First tile of land, first tile of the ring road, its width, and the first tile inside it. */
const LAND = 11;
const RING = 13;
const RING_W = 4;
const INNER = RING + RING_W;
/** Golden crumbs hidden in a city. */
export const CRUMB_COUNT = 50;

/** Block sizes per district: the largest side left alone, and the smallest side a split may leave. */
const BLOCKS: readonly (readonly [max: number, min: number])[] = Object.freeze([
  [27, 12], // Harbor
  [19, 9], // Old Town
  [20, 9], // Downtown
  [46, 20], // Park
  [28, 13], // Mill
  [22, 10], // Suburbs
] as const);

class Builder {
  readonly rng: Rng;
  readonly kind = new Uint8Array(CITY_W * CITY_H);
  readonly bldg = new Uint16Array(CITY_W * CITY_H);
  readonly district = new Uint8Array(CITY_W * CITY_H).fill(NO_DISTRICT);
  readonly road = new Uint8Array(CITY_W * CITY_H);
  readonly bands: Band[] = [];
  readonly blocks: Block[] = [];
  readonly buildings: Building[] = [];
  readonly props: Prop[] = [];
  readonly parked: ParkedSpot[] = [];
  readonly places: Record<string, Place> = {};

  constructor(seed: number) {
    this.rng = createRng(hash32(`puddleton/city/${seed >>> 0}`));
  }

  at(x: number, y: number): number {
    return x < 0 || y < 0 || x >= CITY_W || y >= CITY_H ? T.WATER : this.kind[y * CITY_W + x]!;
  }

  put(x: number, y: number, kind: number): void {
    if (x >= 0 && y >= 0 && x < CITY_W && y < CITY_H) this.kind[y * CITY_W + x] = kind;
  }

  fill(r: Rect, kind: number): void {
    for (let y = r.y0; y < r.y1; y++) for (let x = r.x0; x < r.x1; x++) this.put(x, y, kind);
  }

  /** Every tile of the rect is one of `kinds`. */
  only(x: number, y: number, w: number, h: number, kinds: readonly number[]): boolean {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (!kinds.includes(this.at(i, j))) return false;
    return true;
  }

  build(x: number, y: number, w: number, h: number, z: number, style: number, v: number, round = false): Building {
    const b: Building = { id: this.buildings.length, x, y, w, h, z, style, v, round };
    this.buildings.push(b);
    for (let j = y; j < y + h; j++) {
      for (let i = x; i < x + w; i++) {
        this.put(i, j, T.BUILD);
        this.bldg[j * CITY_W + i] = b.id + 1;
      }
    }
    return b;
  }

  prop(k: number, x: number, y: number, r: number, v = 0): void {
    this.props.push({ id: this.props.length, k, x, y, r, v });
  }

  band(vertical: boolean, pos: number, from: number, to: number, w = 3, ring = false, bridge = false): void {
    this.bands.push({ vertical, pos, w, from, to, ring, bridge });
  }
}

const inset = (r: Rect, n: number): Rect => ({ x0: r.x0 + n, y0: r.y0 + n, x1: r.x1 - n, y1: r.y1 - n });
const width = (r: Rect): number => r.x1 - r.x0;
const height = (r: Rect): number => r.y1 - r.y0;

/** Splits a rect of land into blocks with streets, down to the district's block size. */
function subdivide(b: Builder, r: Rect, district: number): void {
  const [max, min] = BLOCKS[district]!;
  const w = width(r);
  const h = height(r);
  const canX = w >= min * 2 + 3;
  const canY = h >= min * 2 + 3;
  if ((w <= max && h <= max) || (!canX && !canY)) {
    b.blocks.push({ ...r, district, used: false });
    return;
  }
  const vertical = canX && (!canY || w > h || (w === h && b.rng.chance(0.5)));
  const len = vertical ? w : h;
  const lo = min;
  const hi = len - min - 3;
  const mid = Math.floor((len - 3) / 2);
  const jitter = Math.floor(len / 7);
  const cut = Math.max(lo, Math.min(hi, mid + b.rng.range(-jitter, jitter)));
  if (vertical) {
    b.band(true, r.x0 + cut, r.y0, r.y1);
    subdivide(b, { ...r, x1: r.x0 + cut }, district);
    subdivide(b, { ...r, x0: r.x0 + cut + 3 }, district);
  } else {
    b.band(false, r.y0 + cut, r.x0, r.x1);
    subdivide(b, { ...r, y1: r.y0 + cut }, district);
    subdivide(b, { ...r, y0: r.y0 + cut + 3 }, district);
  }
}

/** The land, the canals, the streets and the blocks. */
function layOut(b: Builder): void {
  const { rng } = b;
  const right = CITY_W - INNER;
  const bottom = CITY_H - INNER;
  b.fill({ x0: LAND, y0: LAND, x1: CITY_W - LAND, y1: CITY_H - LAND }, T.QUAY);

  // The long canal, a third of the way in from one side; the short one branches across the rest.
  const branchRight = rng.chance(0.5);
  const vx = branchRight ? INNER + rng.range(66, 80) : right - 12 - rng.range(66, 80);
  const hy = INNER + rng.range(54, 72);
  b.fill({ x0: vx + 4, y0: 0, x1: vx + 8, y1: CITY_H }, T.WATER);
  if (branchRight) b.fill({ x0: vx + 4, y0: hy + 4, x1: CITY_W, y1: hy + 8 }, T.WATER);
  else b.fill({ x0: 0, y0: hy + 4, x1: vx + 8, y1: hy + 8 }, T.WATER);

  b.band(false, RING, RING, CITY_W - RING, RING_W, true);
  b.band(false, CITY_H - RING - RING_W, RING, CITY_W - RING, RING_W, true);
  b.band(true, RING, RING, CITY_H - RING, RING_W, true);
  b.band(true, CITY_W - RING - RING_W, RING, CITY_H - RING, RING_W, true);
  b.band(true, vx, INNER, bottom);
  b.band(true, vx + 9, INNER, bottom);
  const hx0 = branchRight ? vx + 12 : INNER;
  const hx1 = branchRight ? right : vx;
  b.band(false, hy, hx0, hx1);
  b.band(false, hy + 9, hx0, hx1);

  // Six districts: the long bank is two, the other two banks two each.
  const big: Rect = branchRight ? { x0: INNER, y0: INNER, x1: vx, y1: bottom } : { x0: vx + 12, y0: INNER, x1: right, y1: bottom };
  const north: Rect = { x0: hx0, y0: INNER, x1: hx1, y1: hy };
  const south: Rect = { x0: hx0, y0: hy + 12, x1: hx1, y1: bottom };
  const inner = rng.shuffle<number>([D.DOWNTOWN, D.OLDTOWN]);
  const outer = rng.shuffle<number>([D.HARBOR, D.PARK, D.MILL, D.SUBURBS]);
  const splitAcross = (r: Rect, near: number, far: number): void => {
    // `near` is the half beside the long canal.
    const cut = r.x0 + Math.floor((width(r) - 3) / 2) + rng.range(-4, 4);
    b.band(true, cut, r.y0, r.y1);
    const west: Rect = { ...r, x1: cut };
    const east: Rect = { ...r, x0: cut + 3 };
    subdivide(b, west, branchRight ? near : far);
    subdivide(b, east, branchRight ? far : near);
  };
  const bigCut = big.y0 + Math.floor((height(big) - 3) / 2) + rng.range(-6, 6);
  b.band(false, bigCut, big.x0, big.x1);
  subdivide(b, { ...big, y1: bigCut }, outer[0]!);
  subdivide(b, { ...big, y0: bigCut + 3 }, outer[1]!);
  splitAcross(north, inner[0]!, outer[2]!);
  splitAcross(south, inner[1]!, outer[3]!);

  // Bridges carry on the streets that reach a canal, well apart from each other.
  const reach = (vertical: boolean, at: number): number[] =>
    b.bands.filter((s) => s.vertical !== vertical && !s.ring && !s.bridge && s.w === 3 && (s.from === at + 3 || s.to === at || s.from === at + 12 || s.to === at + 9)).map((s) => s.pos);
  const choose = (cands: number[], gap: number, ok: (p: number) => boolean): number[] => {
    const out: number[] = [];
    for (const p of [...new Set(cands)].sort((p, q) => p - q)) if (ok(p) && (out.length === 0 || p - out[out.length - 1]! >= gap)) out.push(p);
    return out;
  };
  for (const y of choose(reach(true, vx), 17, (p) => p < hy - 3 || p > hy + 12)) b.band(false, y, vx + 3, vx + 9, 3, false, true);
  for (const x of choose(reach(false, hy), 17, (p) => Math.abs(p - vx) > 14)) b.band(true, x, hy + 3, hy + 9, 3, false, true);

  // Paint the roads. Where one covers water it is a bridge.
  for (const s of b.bands) {
    for (let along = s.from; along < s.to; along++) {
      for (let k = 0; k < s.w; k++) {
        const x = s.vertical ? s.pos + k : along;
        const y = s.vertical ? along : s.pos + k;
        const i = y * CITY_W + x;
        const wet = b.kind[i] === T.WATER || b.kind[i] === T.BRIDGE;
        b.kind[i] = wet ? T.BRIDGE : T.ROAD;
        const old = b.road[i]!;
        b.road[i] = (old & 3) !== 0 ? 3 : (s.vertical ? 2 : 1) | (k << 2) | (s.w << 5);
      }
    }
  }
  for (const r of b.blocks) {
    b.fill(r, T.WALK);
    for (let y = r.y0; y < r.y1; y++) for (let x = r.x0; x < r.x1; x++) b.district[y * CITY_W + x] = r.district;
  }
}

/** Streets as a graph: a node where two bands meet, edges between neighbours along a band. */
function graph(b: Builder): { nodes: RoadNode[]; edges: RoadEdge[] } {
  const nodes: RoadNode[] = [];
  const edges: RoadEdge[] = [];
  const along: { at: number; node: number }[][] = b.bands.map(() => []);
  b.bands.forEach((v, vi) => {
    if (!v.vertical) return;
    b.bands.forEach((h, hi) => {
      if (h.vertical) return;
      if (v.pos > h.to || v.pos + v.w < h.from || h.pos > v.to || h.pos + h.w < v.from) return;
      const x = (v.pos + v.w / 2) * TILE;
      const y = (h.pos + h.w / 2) * TILE;
      let id = nodes.findIndex((n) => n.x === x && n.y === y);
      if (id < 0) {
        id = nodes.length;
        nodes.push({ x, y, hw: (v.w * TILE) / 2, hh: (h.w * TILE) / 2, edges: [], lights: false });
      }
      along[vi]!.push({ at: y, node: id });
      along[hi]!.push({ at: x, node: id });
    });
  });
  b.bands.forEach((s, i) => {
    const list = along[i]!.sort((p, q) => p.at - q.at);
    for (let k = 1; k < list.length; k++) {
      const p = list[k - 1]!;
      const q = list[k]!;
      if (p.node === q.node || q.at - p.at < TILE) continue;
      const id = edges.length;
      edges.push({ a: p.node, b: q.node, vertical: s.vertical, half: (s.w * TILE) / 2, lane: (s.w * TILE) / 4, len: q.at - p.at, ring: s.ring, bridge: s.bridge });
      nodes[p.node]!.edges.push(id);
      nodes[q.node]!.edges.push(id);
    }
  });
  for (const n of nodes) n.lights = n.edges.length >= 4;
  return { nodes, edges };
}

// ─── Places ──────────────────────────────────────────────────────────────────────────────────────

interface Spot {
  readonly block: Block;
  /** 0 top, 1 right, 2 bottom, 3 left. */
  readonly side: number;
  readonly x: number;
  readonly y: number;
  readonly ax: number;
  readonly ay: number;
}

/** The kerb beside the middle of a block's side, and the lane in front of it. */
function kerb(block: Block, side: number): Spot {
  const mx = ((block.x0 + block.x1) / 2) * TILE;
  const my = ((block.y0 + block.y1) / 2) * TILE;
  const out = 5;
  const back = 4;
  switch (side) {
    case 0:
      return { block, side, x: mx, y: block.y0 * TILE - out, ax: mx, ay: block.y0 * TILE + back };
    case 1:
      return { block, side, x: block.x1 * TILE + out, y: my, ax: block.x1 * TILE - back, ay: my };
    case 2:
      return { block, side, x: mx, y: block.y1 * TILE + out, ax: mx, ay: block.y1 * TILE - back };
    default:
      return { block, side, x: block.x0 * TILE - out, y: my, ax: block.x0 * TILE + back, ay: my };
  }
}

/** Puts a building of `w × h` tiles against the pavement at the middle of `side`. */
function against(b: Builder, spot: Spot, w: number, h: number, z: number, style: number, v = 0): Building {
  const r = spot.block;
  const cx = Math.floor((r.x0 + r.x1 - w) / 2);
  const cy = Math.floor((r.y0 + r.y1 - h) / 2);
  const x = spot.side === 1 ? r.x1 - 1 - w : spot.side === 3 ? r.x0 + 1 : cx;
  const y = spot.side === 0 ? r.y0 + 1 : spot.side === 2 ? r.y1 - 1 - h : cy;
  return b.build(x, y, w, h, z, style, v);
}

/** Everything with a name: landmarks first (they need whole blocks), then the spots along the kerbs. */
function placeNames(b: Builder): void {
  const { rng } = b;
  const byDistrict: Block[][] = Array.from({ length: DISTRICTS }, () => []);
  for (const block of b.blocks) byDistrict[block.district]!.push(block);
  const area = (r: Rect): number => width(r) * height(r);
  const roomiest = (district: number): Block => {
    const list = byDistrict[district]!.filter((r) => !r.used).sort((p, q) => area(q) - area(p) || p.x0 - q.x0 || p.y0 - q.y0);
    return list[0] ?? byDistrict[district]![0]!;
  };
  const taken: { x: number; y: number }[] = [];
  const name = (id: string, s: { x: number; y: number; ax: number; ay: number }, district: number): void => {
    b.places[id] = { id, x: s.x, y: s.y, ax: s.ax, ay: s.ay, district };
    taken.push({ x: s.x, y: s.y });
  };

  // The Bread Factory: the biggest block of the Mill district, with a yard to load in.
  {
    const r = roomiest(D.MILL);
    r.used = true;
    const i = inset(r, 1);
    b.fill(i, T.LOT);
    const w = Math.min(15, width(i) - 4);
    const h = Math.min(9, height(i) - 7);
    const x = i.x0 + Math.floor((width(i) - w) / 2);
    // The yard lies between the works and the street below: six tiles, whatever the block is like.
    const y = Math.max(i.y0 + 1, i.y1 - h - 6);
    b.build(x, y, w, h, 24, STYLE.FACTORY, 0);
    b.build(i.x0, y, 2, 2, 34, STYLE.CHIMNEY, 0, true);
    b.build(i.x1 - 2, y, 2, 2, 34, STYLE.CHIMNEY, 0, true);
    const mx = (x + w / 2) * TILE;
    const by = (y + h) * TILE;
    name('factory', { x: mx, y: by + 14, ax: mx, ay: by + 3 }, D.MILL);
    name('photo-a', { x: (i.x0 + 1) * TILE, y: by + 6, ax: x * TILE, ay: by - 8 }, D.MILL);
    name('photo-b', { x: (i.x1 - 1) * TILE, y: by + 6, ax: (x + w) * TILE, ay: by - 8 }, D.MILL);
    for (let k = 0; k < 3; k++) b.prop(PROP.CRATE, (x + 2 + k * 2) * TILE, by + 5, 3, k);
  }
  // The bandstand, in the middle of the Park, with paths to every side and a pond beside it.
  {
    const r = roomiest(D.PARK);
    r.used = true;
    park(b, r, true);
  }
  // The windmill on its green, in Old Town.
  {
    const r = roomiest(D.OLDTOWN);
    r.used = true;
    const i = inset(r, 1);
    b.fill(i, T.GRASS);
    const cx = Math.floor((i.x0 + i.x1) / 2);
    const cy = Math.floor((i.y0 + i.y1) / 2);
    b.build(cx - 2, cy - 2, 4, 4, 30, STYLE.WINDMILL, 0, true);
    for (let x = i.x0; x < i.x1; x++) if (b.at(x, cy) !== T.BUILD) b.put(x, cy, T.PATH);
    for (let y = i.y0; y < i.y1; y++) if (b.at(cx, y) !== T.BUILD) b.put(cx, y, T.PATH);
    for (const [dx, dy] of [[-5, -4], [5, -4], [-5, 4], [5, 4], [-6, 0], [6, 1]] as const) if (b.at(cx + dx, cy + dy) === T.GRASS) b.prop(PROP.TREE, (cx + dx) * TILE, (cy + dy) * TILE, 6, rng.int(8));
    const s = kerb(r, rng.int(4));
    name('windmill', s, D.OLDTOWN);
  }

  // Spots along the kerbs. A place with a style gets its own building behind the pavement.
  const spot = (id: string, district: number, special?: readonly [w: number, h: number, z: number, style: number], v = 0): void => {
    let best: Spot | undefined;
    let bestScore = -Infinity;
    for (const block of byDistrict[district]!) {
      for (let side = 0; side < 4; side++) {
        const along = side % 2 === 0 ? width(block) : height(block);
        const deep = side % 2 === 0 ? height(block) : width(block);
        if (along < 9) continue;
        if (special !== undefined && (block.used || along < special[side % 2 === 0 ? 0 : 1] + 2 || deep < special[side % 2 === 0 ? 1 : 0] + 2)) continue;
        const s = kerb(block, side);
        let near = 1e9;
        for (const t of taken) near = Math.min(near, Math.abs(t.x - s.x) + Math.abs(t.y - s.y));
        // Apart from the other places, with a little chance so that seeds differ.
        const score = Math.min(near, 200) + rng.int(60);
        if (score > bestScore) {
          bestScore = score;
          best = s;
        }
      }
    }
    if (best === undefined) best = kerb(byDistrict[district]![0]!, 0);
    if (special !== undefined && !best.block.used) {
      best.block.used = true;
      const [w, h, z, style] = special;
      fillBlock(b, best.block, against(b, best, w, h, z, style, v));
    }
    name(id, best, district);
  };
  spot('bakery', D.OLDTOWN, [6, 5, 14, STYLE.BAKERY]);
  spot('garage', D.HARBOR, [8, 6, 12, STYLE.GARAGE]);
  spot('hq', D.DOWNTOWN, [8, 6, 20, STYLE.HQ]);
  spot('spa', D.DOWNTOWN, [6, 5, 11, STYLE.SPA], 0);
  spot('spa-2', D.SUBURBS, [6, 5, 11, STYLE.SPA], 1);
  spot('mansion', D.SUBURBS, [8, 6, 14, STYLE.MANSION]);
  for (let d = 0; d < DISTRICTS; d++) spot(`market-${d}`, d);
  spot('home-1', D.OLDTOWN);
  spot('home-2', D.DOWNTOWN);
  spot('home-3', D.OLDTOWN);
  spot('lookout', D.PARK);
  spot('van', D.MILL);
  spot('courier-1', D.OLDTOWN);
  spot('courier-2', D.SUBURBS);
  spot('courier-3', D.HARBOR);
  spot('taxi', D.DOWNTOWN);
  spot('race-1', D.DOWNTOWN);
  spot('race-2', D.MILL);
  spot('race-3', D.HARBOR);

  // The lighthouse stands at the end of a pier off the Harbor's shore.
  {
    let west = 0;
    let count = 0;
    let y0 = CITY_H;
    let y1 = 0;
    for (const r of byDistrict[D.HARBOR]!) {
      west += r.x0 < CITY_W / 2 ? 1 : -1;
      count++;
      y0 = Math.min(y0, r.y0);
      y1 = Math.max(y1, r.y1);
    }
    const left = count > 0 && west > 0;
    const y = Math.floor((y0 + y1) / 2) - 2;
    const px = left ? 2 : CITY_W - LAND;
    b.fill({ x0: px, y0: y, x1: px + 9, y1: y + 4 }, T.DOCK);
    b.build(left ? 2 : CITY_W - 5, y, 3, 4, 36, STYLE.LIGHTHOUSE, 0, true);
    const mx = (left ? LAND + 0.5 : CITY_W - LAND - 0.5) * TILE;
    const my = (y + 2) * TILE;
    name('lighthouse', { x: mx, y: my, ax: left ? 6 * TILE : (CITY_W - 6) * TILE, ay: my }, D.HARBOR);
    // Two short piers beside it, with boats.
    for (const dy of [-14, 14]) {
      const qy = y + dy;
      if (qy < LAND + 4 || qy > CITY_H - LAND - 4) continue;
      b.fill({ x0: left ? 5 : CITY_W - LAND, y0: qy, x1: left ? LAND : CITY_W - 5, y1: qy + 2 }, T.DOCK);
      b.prop(PROP.BOAT, (left ? 7 : CITY_W - 7) * TILE, (qy - 1.4) * TILE, 9, 0);
      b.prop(PROP.BOAT, (left ? 8 : CITY_W - 8) * TILE, (qy + 3.4) * TILE, 9, 2);
    }
  }
}

// ─── Filling blocks ──────────────────────────────────────────────────────────────────────────────

function park(b: Builder, r: Block, bandstand: boolean): void {
  const { rng } = b;
  const i = inset(r, 1);
  b.fill(i, T.GRASS);
  const cx = Math.floor((i.x0 + i.x1) / 2);
  const cy = Math.floor((i.y0 + i.y1) / 2);
  for (let x = i.x0; x < i.x1; x++) for (let k = 0; k < 2; k++) b.put(x, cy + k, T.PATH);
  for (let y = i.y0; y < i.y1; y++) for (let k = 0; k < 2; k++) b.put(cx + k, y, T.PATH);
  if (bandstand) {
    for (let y = -5; y <= 5; y++) for (let x = -5; x <= 5; x++) if (x * x + y * y <= 26) b.put(cx + x, cy + y, T.PLAZA);
    b.build(cx - 1, cy - 1, 4, 4, 9, STYLE.BANDSTAND, 0, true);
    const mx = (cx + 1) * TILE;
    b.places['bandstand'] = { id: 'bandstand', x: mx, y: (cy + 4.4) * TILE, ax: mx, ay: (cy + 3) * TILE, district: r.district };
    for (const [dx, dy] of [[-4, -4], [6, -4], [-4, 6], [6, 6]] as const) b.prop(PROP.LAMP, (cx + dx) * TILE, (cy + dy) * TILE, 2);
  }
  // A pond in one quarter.
  const qx = rng.chance(0.5) ? -1 : 1;
  const qy = rng.chance(0.5) ? -1 : 1;
  const px = cx + qx * Math.floor(width(i) / 4);
  const py = cy + qy * Math.floor(height(i) / 4);
  const rx = Math.max(2, Math.floor(width(i) / 7));
  const ry = Math.max(2, Math.floor(height(i) / 8));
  for (let y = -ry; y <= ry; y++) {
    for (let x = -rx; x <= rx; x++) {
      if (x * x * ry * ry + y * y * rx * rx <= rx * rx * ry * ry && b.at(px + x, py + y) === T.GRASS && px + x > i.x0 && px + x < i.x1 - 1 && py + y > i.y0 && py + y < i.y1 - 1) b.put(px + x, py + y, T.POOL);
    }
  }
  for (let n = Math.floor((width(i) * height(i)) / 16); n > 0; n--) {
    const x = rng.range(i.x0, i.x1 - 1);
    const y = rng.range(i.y0, i.y1 - 1);
    if (!b.only(x - 1, y - 1, 3, 3, [T.GRASS, T.WALK])) continue;
    const u = (x + 0.5) * TILE;
    const w = (y + 0.5) * TILE;
    if (b.props.some((p) => p.k === PROP.TREE && Math.abs(p.x - u) < 11 && Math.abs(p.y - w) < 11)) continue;
    if (rng.chance(0.78)) b.prop(PROP.TREE, u, w, rng.range(5, 8), rng.int(8));
    else b.prop(PROP.FLOWERS, u, w, 4, rng.int(3));
  }
  for (let k = 0; k < 4; k++) b.prop(PROP.BENCH, (cx + rng.range(-8, 8)) * TILE, (cy - 0.6) * TILE, 3, 0);
}

/** Ground of a district inside its pavements. */
const GROUND: readonly number[] = Object.freeze([T.PLAZA, T.ALLEY, T.PLAZA, T.GRASS, T.DIRT, T.GARDEN]);

/** Fills a block by its district's rules, round a building that already stands in it (if any). */
function fillBlock(b: Builder, r: Block, special?: Building): void {
  const { rng } = b;
  const d = r.district;
  if (d === D.PARK) {
    park(b, r, false);
    return;
  }
  const i = inset(r, 1);
  const w = width(i);
  const h = height(i);
  for (let y = i.y0; y < i.y1; y++) for (let x = i.x0; x < i.x1; x++) if (b.at(x, y) !== T.BUILD) b.put(x, y, GROUND[d]!);
  const ground = GROUND[d]!;
  const free = (x: number, y: number, bw: number, bh: number): boolean => x >= i.x0 && y >= i.y0 && x + bw <= i.x1 && y + bh <= i.y1 && b.only(x, y, bw, bh, [ground]);

  // An alley through the middle of long blocks: a way out for the player, too tight for comfort.
  const alleyAcross = w >= h;
  let alley = -1;
  const long = alleyAcross ? h : w;
  if (long >= 10 && special === undefined && (d === D.OLDTOWN || d === D.DOWNTOWN || rng.chance(0.5))) {
    alley = (alleyAcross ? i.y0 : i.x0) + Math.floor(long / 2) - 1;
    for (let k = 0; k < 2; k++) {
      if (alleyAcross) for (let x = r.x0; x < r.x1; x++) mark(b, x, alley + k, 1);
      else for (let y = r.y0; y < r.y1; y++) mark(b, alley + k, y, 2);
    }
  }

  // A few bays to park in, off the street.
  if (d !== D.OLDTOWN && d !== D.SUBURBS && rng.chance(0.62)) {
    const lw = 6;
    const lh = 3;
    const corner = rng.int(4);
    const x = corner % 2 === 0 ? i.x0 : i.x1 - lw;
    const y = corner < 2 ? i.y0 : i.y1 - lh;
    if (free(x, y, lw, lh)) {
      b.fill({ x0: x, y0: y, x1: x + lw, y1: y + lh }, T.LOT);
      const kinds = d === D.DOWNTOWN ? [CAR.TAXI, CAR.COUPE, CAR.TAXI, CAR.VAN] : d === D.HARBOR ? [CAR.VAN, CAR.TRUCK, CAR.COUPE] : [CAR.TRACTOR, CAR.VAN, CAR.TRUCK];
      for (let k = 0; k < 3; k++) if (rng.chance(0.62)) b.parked.push({ x: (x + 1 + k * 2) * TILE, y: (y + 1.5) * TILE, a: corner < 2 ? 3072 : 1024, kind: rng.pick(kinds), paint: rng.int(8) });
    }
  }

  switch (d) {
    case D.OLDTOWN:
      rows(b, i, free, () => rng.range(3, 5), (row) => Math.min(row, rng.range(4, 6)), () => b.rng.range(12, 19), STYLE.RIDGE, 5, 0.08, alley, alleyAcross);
      break;
    case D.DOWNTOWN:
      rows(b, i, free, () => rng.range(5, 8), (row) => Math.min(row, rng.range(5, 8)), () => b.rng.range(20, 36), STYLE.TOWER, 5, 0.12, alley, alleyAcross);
      break;
    case D.HARBOR:
      rows(b, i, free, () => rng.range(6, 9), (row) => Math.min(row, rng.range(4, 6)), () => b.rng.range(10, 15), STYLE.SHED, 4, 0.25, alley, alleyAcross);
      for (let k = 0; k < 10; k++) {
        const x = rng.range(i.x0, i.x1 - 3);
        const y = rng.range(i.y0, i.y1 - 1);
        if (free(x, y, 3, 1)) b.build(x, y, 3, 1, rng.pick([5, 5, 9]), STYLE.CONTAINER, rng.int(6));
      }
      break;
    case D.MILL:
      if (free(i.x0 + 1, i.y0 + 1, 2, 2) && rng.chance(0.6)) b.build(i.x0 + 1, i.y0 + 1, 2, 2, 24, STYLE.SILO, rng.int(2), true);
      if (free(i.x1 - 3, i.y1 - 3, 2, 2) && rng.chance(0.6)) b.build(i.x1 - 3, i.y1 - 3, 2, 2, 24, STYLE.SILO, rng.int(2), true);
      rows(b, i, free, () => rng.range(6, 10), (row) => Math.min(row, rng.range(5, 7)), () => b.rng.range(13, 19), STYLE.HALL, 3, 0.2, alley, alleyAcross);
      break;
    default:
      suburb(b, i, free);
  }

  // Odds and ends on what is left.
  const n = Math.floor((w * h) / 26);
  for (let k = 0; k < n; k++) {
    const x = rng.range(i.x0, i.x1 - 1);
    const y = rng.range(i.y0, i.y1 - 1);
    if (b.at(x, y) !== ground) continue;
    const u = (x + 0.5) * TILE;
    const v = (y + 0.5) * TILE;
    if (d === D.HARBOR || d === D.MILL) b.prop(PROP.CRATE, u, v, 3, rng.int(3));
    else if (d === D.DOWNTOWN) b.prop(rng.chance(0.5) ? PROP.PARASOL : PROP.BUSH, u, v, 4, rng.int(4));
    else if (d === D.SUBURBS) b.prop(rng.chance(0.5) ? PROP.BUSH : PROP.FLOWERS, u, v, 3, rng.int(3));
  }
}

/** A tile of alley; it runs across the pavement too, so cars can turn in. */
function mark(b: Builder, x: number, y: number, dir: number): void {
  const at = b.at(x, y);
  if (at === T.BUILD || at === T.LOT) return;
  b.put(x, y, T.ALLEY);
  b.road[y * CITY_W + x] = dir;
}

/** Packs buildings along the block's two long sides (or in rows, when it is deep). */
function rows(
  b: Builder,
  i: Rect,
  free: (x: number, y: number, w: number, h: number) => boolean,
  size: () => number,
  depth: (row: number) => number,
  tall: () => number,
  style: number,
  variants: number,
  gap: number,
  alley: number,
  across: boolean,
): void {
  const { rng } = b;
  // Work in a frame where the alley (if any) runs along `s`.
  const len = across ? width(i) : height(i);
  const deep = across ? height(i) : width(i);
  const s0 = across ? i.x0 : i.y0;
  const t0 = across ? i.y0 : i.x0;
  const lanes: { t: number; d: number; up: boolean }[] = [];
  if (alley >= 0) {
    lanes.push({ t: t0, d: alley - t0, up: true });
    lanes.push({ t: alley + 2, d: t0 + deep - alley - 2, up: false });
  } else {
    for (let t = 0; t + 4 <= deep; t += 9) lanes.push({ t: t0 + t, d: Math.min(8, deep - t), up: true });
  }
  for (const lane of lanes) {
    let s = s0;
    while (s < s0 + len) {
      const want = size();
      let bw = Math.min(want, s0 + len - s);
      const rest = s0 + len - s - bw;
      if (rest > 0 && rest < 3) bw += rest;
      let bd = depth(lane.d);
      if (lane.d - bd < 2) bd = lane.d;
      if (bw < 2 || bd < 2) break;
      const t = lane.up ? lane.t : lane.t + lane.d - bd;
      const x = across ? s : t;
      const y = across ? t : s;
      const ww = across ? bw : bd;
      const hh = across ? bd : bw;
      if (!rng.chance(gap) && free(x, y, ww, hh)) {
        b.build(x, y, ww, hh, tall(), style, rng.int(variants));
        s += bw;
        if (rng.chance(0.3)) s += 1;
      } else s += 1;
    }
  }
}

/** Houses on lots, with gardens, drives, pools and hedges. */
function suburb(b: Builder, i: Rect, free: (x: number, y: number, w: number, h: number) => boolean): void {
  const { rng } = b;
  const lw = 7;
  const lh = 7;
  const nx = Math.max(1, Math.floor(width(i) / lw));
  const ny = Math.max(1, Math.floor(height(i) / lh));
  for (let gy = 0; gy < ny; gy++) {
    for (let gx = 0; gx < nx; gx++) {
      const x0 = i.x0 + Math.floor((gx * width(i)) / nx);
      const y0 = i.y0 + Math.floor((gy * height(i)) / ny);
      const w = rng.range(4, 5);
      const h = rng.range(3, 4);
      const x = x0 + 1;
      const y = y0 + (gy === 0 ? 1 : 2);
      if (!free(x, y, w, h)) continue;
      b.build(x, y, w, h, rng.range(8, 11), STYLE.HOUSE, rng.int(5));
      const dy = gy === 0 ? y - 1 : y + h;
      if (rng.chance(0.4) && free(x + w - 2, dy, 2, 1) && (gy === 0 || gy === ny - 1)) {
        // A drive to the street, with a car on it now and then.
        const to = gy === 0 ? i.y0 - 1 : i.y1;
        for (let yy = Math.min(dy, to); yy <= Math.max(dy, to); yy++) for (let k = 0; k < 2; k++) if (b.at(x + w - 2 + k, yy) !== T.BUILD) b.put(x + w - 2 + k, yy, T.LOT);
        if (rng.chance(0.7)) b.parked.push({ x: (x + w - 1) * TILE, y: ((dy + to) / 2 + 0.5) * TILE, a: gy === 0 ? 3072 : 1024, kind: rng.pick([CAR.COUPE, CAR.SCOOTER, CAR.VAN, CAR.COUPE]), paint: rng.int(8) });
      } else if (rng.chance(0.35) && free(x, y + h, 3, 2)) {
        b.fill({ x0: x, y0: y + h, x1: x + 3, y1: y + h + 2 }, T.POOL);
      }
      if (b.at(x0, y0) === T.GARDEN) b.prop(PROP.TREE, (x0 + 0.5) * TILE, (y0 + 0.5) * TILE, 5, rng.int(8));
    }
  }
}

// ─── Street furniture, parked cars, crumbs ───────────────────────────────────────────────────────

function furnish(b: Builder): void {
  const { rng } = b;
  // Lamps along the pavements, a tree between them in the greener districts.
  for (const r of b.blocks) {
    const green = r.district === D.SUBURBS || r.district === D.PARK || r.district === D.OLDTOWN || r.district === D.DOWNTOWN;
    const put = (x: number, y: number, k: number): void => {
      if (b.at(x, y) !== T.WALK) return;
      const u = (x + 0.5) * TILE;
      const v = (y + 0.5) * TILE;
      if (k % 2 === 0) b.prop(PROP.LAMP, u, v, 2);
      else if (green) b.prop(PROP.TREE, u, v, 4, (r.district === D.DOWNTOWN ? 2 : 0) + rng.int(3));
      else if (rng.chance(0.4)) b.prop(PROP.BIN, u, v, 2);
    };
    let k = 0;
    for (let x = r.x0 + 2; x < r.x1 - 2; x += 5) put(x, r.y0, k++);
    for (let y = r.y0 + 2; y < r.y1 - 2; y += 5) put(r.x1 - 1, y, k++);
    for (let x = r.x1 - 3; x > r.x0 + 1; x -= 5) put(x, r.y1 - 1, k++);
    for (let y = r.y1 - 3; y > r.y0 + 1; y -= 5) put(r.x0, y, k++);
    // A scooter or two against the wall in Old Town.
    if (r.district === D.OLDTOWN && rng.chance(0.75)) b.parked.push({ x: (r.x0 + 1.2) * TILE, y: (r.y0 + 0.6) * TILE, a: 0, kind: CAR.SCOOTER, paint: rng.int(8) });
    if (r.district === D.PARK) b.parked.push({ x: (r.x0 + 4) * TILE, y: (r.y0 + 0.6) * TILE, a: 0, kind: CAR.ICECREAM, paint: 0 });
  }
  // Lamps along the promenade and the canals, boats on the water.
  for (let y = LAND; y < CITY_H - LAND; y++) {
    for (let x = LAND; x < CITY_W - LAND; x++) {
      if (b.at(x, y) !== T.QUAY) continue;
      if ((x * 7 + y * 7) % 63 === 0) b.prop(PROP.LAMP, (x + 0.5) * TILE, (y + 0.5) * TILE, 2);
      else if ((x * 5 + y * 3) % 67 === 0) b.prop(PROP.BENCH, (x + 0.5) * TILE, (y + 0.5) * TILE, 3, 1);
    }
  }
  for (let n = 0; n < 240; n++) {
    const x = rng.range(LAND + 6, CITY_W - LAND - 7);
    const y = rng.range(LAND + 6, CITY_H - LAND - 7);
    if (b.at(x, y) !== T.WATER) continue;
    const up = b.only(x, y - 3, 1, 7, [T.WATER]);
    const flat = b.only(x - 3, y, 7, 1, [T.WATER]);
    if (up === flat) continue;
    const bank = up ? (b.at(x - 1, y) === T.QUAY ? -1 : b.at(x + 1, y) === T.QUAY ? 1 : 0) : b.at(x, y - 1) === T.QUAY ? -1 : b.at(x, y + 1) === T.QUAY ? 1 : 0;
    if (bank === 0) continue;
    const u = (x + 0.5) * TILE;
    const v = (y + 0.5) * TILE;
    if (b.props.some((p) => p.k === PROP.BOAT && Math.abs(p.x - u) + Math.abs(p.y - v) < 44)) continue;
    b.prop(PROP.BOAT, u, v, 8, (up ? 4 : 0) + rng.int(4));
  }
  // Every market has its stalls behind the kerb.
  for (let d = 0; d < DISTRICTS; d++) {
    const p = b.places[`market-${d}`]!;
    const vertical = Math.abs(p.ax - p.x) > Math.abs(p.ay - p.y);
    for (let k = -1; k <= 1; k++) b.prop(PROP.STALL, p.ax + (vertical ? 0 : k * 13), p.ay + (vertical ? k * 13 : 0), 5, d + k + 1);
  }
}

/** Tiles a duck can walk to from the ring road. */
function reachable(b: Builder): Uint8Array {
  const seen = new Uint8Array(CITY_W * CITY_H);
  const stack = [RING * CITY_W + RING];
  seen[stack[0]!] = 1;
  while (stack.length > 0) {
    const i = stack.pop()!;
    const x = i % CITY_W;
    for (const j of [x > 0 ? i - 1 : -1, x < CITY_W - 1 ? i + 1 : -1, i - CITY_W, i + CITY_W]) {
      if (j < 0 || j >= seen.length || seen[j] === 1) continue;
      const k = b.kind[j]!;
      if (k === T.WATER || k === T.BUILD || k === T.POOL) continue;
      seen[j] = 1;
      stack.push(j);
    }
  }
  return seen;
}

function hideCrumbs(b: Builder): { x: number; y: number }[] {
  const { rng } = b;
  const seen = reachable(b);
  const out: { x: number; y: number }[] = [];
  let apart = 14;
  for (let n = 0; out.length < CRUMB_COUNT && n < 60_000; n++) {
    if (n % 6000 === 5999) apart = Math.max(2, apart - 2);
    const x = rng.range(LAND, CITY_W - LAND - 1);
    const y = rng.range(LAND, CITY_H - LAND - 1);
    const i = y * CITY_W + x;
    const k = b.kind[i]!;
    if (seen[i] !== 1 || k === T.ROAD || k === T.BRIDGE || k === T.WALK) continue;
    // Quays are easy to spot: only one in six may be there.
    if (k === T.QUAY && !rng.chance(0.16)) continue;
    const u = (x + 0.5) * TILE;
    const v = (y + 0.5) * TILE;
    if (out.some((c) => Math.abs(c.x - u) + Math.abs(c.y - v) < apart * TILE)) continue;
    out.push({ x: u, y: v });
  }
  return out;
}

/** Generates the city of `seed`. Use `cityOf`, which remembers the last few. */
export function generateCity(seed: number): City {
  const b = new Builder(seed);
  layOut(b);
  const { nodes, edges } = graph(b);
  placeNames(b);
  for (const block of b.blocks) if (!block.used) fillBlock(b, block);
  furnish(b);
  const crumbs = hideCrumbs(b);
  const solid = Uint8Array.from(b.kind, (k) => (k === T.BUILD ? 1 : k === T.WATER || k === T.POOL ? 2 : 0));
  const propsAt: number[][] = Array.from({ length: PROP_CHUNKS_X * PROP_CHUNKS_Y }, () => []);
  for (const p of b.props) propsAt[Math.floor(p.y / (TILE * PROP_CHUNK)) * PROP_CHUNKS_X + Math.floor(p.x / (TILE * PROP_CHUNK))]?.push(p.id);
  const sums = Array.from({ length: DISTRICTS }, () => [0, 0, 0]);
  for (const r of b.blocks) {
    const s = sums[r.district]!;
    const a = width(r) * height(r);
    s[0]! += ((r.x0 + r.x1) / 2) * TILE * a;
    s[1]! += ((r.y0 + r.y1) / 2) * TILE * a;
    s[2]! += a;
  }
  return {
    seed,
    w: CITY_W,
    h: CITY_H,
    kind: b.kind,
    solid,
    bldg: b.bldg,
    district: b.district,
    road: b.road,
    buildings: b.buildings,
    props: b.props,
    propsAt,
    nodes,
    edges,
    places: b.places,
    parked: b.parked,
    crumbs,
    centres: sums.map((s) => ({ x: s[0]! / Math.max(1, s[2]!), y: s[1]! / Math.max(1, s[2]!) })),
  };
}

/** The last few cities asked for: a pure memo (a seed always gives the same city). */
const cities = new Map<number, City>();
const CITIES_KEPT = 4;

/** The city of `seed`. */
export function cityOf(seed: number): City {
  const key = seed >>> 0;
  let city = cities.get(key);
  if (city === undefined) {
    if (cities.size >= CITIES_KEPT) cities.delete(cities.keys().next().value!);
    city = generateCity(key);
    cities.set(key, city);
  }
  return city;
}

/** The tile kind under a point in units. */
export function kindAt(city: City, x: number, y: number): number {
  const tx = Math.floor(x / TILE);
  const ty = Math.floor(y / TILE);
  return tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H ? T.WATER : city.kind[ty * CITY_W + tx]!;
}

/** What stops things at a point in units: 0 nothing, 1 a building, 2 water. */
export function solidAt(city: City, x: number, y: number): number {
  const tx = Math.floor(x / TILE);
  const ty = Math.floor(y / TILE);
  return tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H ? 2 : city.solid[ty * CITY_W + tx]!;
}

/** The district at a point in units (NO_DISTRICT on the ring, the canals and the lake). */
export function districtAt(city: City, x: number, y: number): number {
  const tx = Math.floor(x / TILE);
  const ty = Math.floor(y / TILE);
  return tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H ? NO_DISTRICT : city.district[ty * CITY_W + tx]!;
}
