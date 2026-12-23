/**
 * The city as a map: the little one in the corner and the full one on M.
 *
 * Both draw streets from the city's list of streets, not from its tiles, so a street is never lost
 * between two pixels however small the map is.
 */

import { CITY_H, CITY_W, T, TILE, type City } from './city-types.js';
import { routeBetween } from './city-graph.js';
import { cosA, sinA } from './math.js';
import { GIGS } from './missions.js';
import { U } from './palette.js';
import { nextGiver } from './sim-jobs.js';
import { JOB, WHO, type CaperState } from './sim-types.js';

const DISTRICT_TINT = [U.M_HARBOR, U.M_OLDTOWN, U.M_DOWNTOWN, U.M_PARK, U.M_MILL, U.M_SUBURBS] as const;

/** Part of the city the full map shows: the island and a rim of lake, in tiles. */
export const MAP_X = 7;
export const MAP_Y = 7;
export const MAP_W = CITY_W - 14;
export const MAP_H = CITY_H - 14;

type Put = (x: number, y: number, c: number) => void;

/** What the goal is right now, in units: the job's, the player's own waypoint, or the next giver. */
export function goalPoint(state: CaperState, city: City): { x: number; y: number; own: boolean } | undefined {
  if (state.job.kind !== JOB.NONE) {
    if (state.job.has === 1) return { x: state.job.x, y: state.job.y, own: false };
    return state.way.on === 1 ? { x: state.way.x, y: state.way.y, own: true } : undefined;
  }
  if (state.way.on === 1) return { x: state.way.x, y: state.way.y, own: true };
  const giver = nextGiver(state, city);
  return giver === undefined ? undefined : { x: giver.x, y: giver.y, own: false };
}

/** The corner map: `w × h` pixels at (x0, y0), one pixel for `STEP` tiles, the player in the middle. */
const STEP = 3;
export function paintMini(state: CaperState, city: City, put: Put, x0: number, y0: number, w: number, h: number): void {
  const p = state.player;
  // Snapped to the grid, so it moves a whole pixel at a time.
  const cx = Math.floor(p.x / TILE / STEP);
  const cy = Math.floor(p.y / TILE / STEP);
  const left = cx - (w >> 1);
  const top = cy - (h >> 1);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const tx = (left + i) * STEP + 1;
      const ty = (top + j) * STEP + 1;
      const inside = tx >= 0 && ty >= 0 && tx < CITY_W && ty < CITY_H;
      const k = inside ? city.kind[ty * CITY_W + tx]! : T.WATER;
      const d = inside ? city.district[ty * CITY_W + tx]! : 255;
      put(x0 + i, y0 + j, k === T.WATER || k === T.POOL ? U.M_WATER : d < DISTRICT_TINT.length ? DISTRICT_TINT[d]! : U.M_LAND);
    }
  }
  const px = (x: number): number => Math.floor(x / TILE / STEP) - left;
  const py = (y: number): number => Math.floor(y / TILE / STEP) - top;
  const dot = (x: number, y: number, c: number): void => {
    if (x >= 0 && y >= 0 && x < w && y < h) put(x0 + x, y0 + y, c);
  };
  for (const e of city.edges) {
    const a = city.nodes[e.a]!;
    const b = city.nodes[e.b]!;
    const ax = px(a.x);
    const ay = py(a.y);
    const bx = px(b.x);
    const by = py(b.y);
    if (Math.max(ax, bx) < 0 || Math.min(ax, bx) >= w || Math.max(ay, by) < 0 || Math.min(ay, by) >= h) continue;
    if (e.vertical) for (let y = Math.max(0, ay); y <= Math.min(h - 1, by); y++) dot(ax, y, U.M_ROAD);
    else for (let x = Math.max(0, ax); x <= Math.min(w - 1, bx); x++) dot(x, ay, U.M_ROAD);
  }
  const goal = goalPoint(state, city);
  if (goal !== undefined) {
    // Off the map, it sits on the rim.
    const gx = Math.max(0, Math.min(w - 2, px(goal.x)));
    const gy = Math.max(0, Math.min(h - 2, py(goal.y)));
    const c = goal.own ? U.ROUTE : U.GOLD;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) dot(gx + i, gy + j, c);
  }
  for (const c of state.cars) if (c.who === WHO.PATROL && c.wet === 0) dot(px(c.x), py(c.y), (state.frame >> 4) & 1 ? U.RED : U.TEAL);
  const mx = w >> 1;
  const my = h >> 1;
  dot(mx, my, U.F_WHITE);
  dot(mx + Math.round(cosA(p.a)), my + Math.round(sinA(p.a)), U.RED);
}

/** Where the full map sits in a view of `w × h` pixels, and its scale (pixels a tile). */
export interface MapBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly scale: number;
}

/** `side`: pixels kept free to the right of the map, for the key. */
export function mapBox(w: number, h: number, side: number, foot: number): MapBox {
  const scale = Math.min((w - side - 2) / MAP_W, (h - foot) / MAP_H);
  const mw = Math.floor(MAP_W * scale);
  const mh = Math.floor(MAP_H * scale);
  return { x: Math.max(0, Math.floor((w - side - mw) / 2)), y: Math.max(0, Math.floor((h - foot - mh) / 2)), w: mw, h: mh, scale };
}

/** World units under a pixel of the map, or undefined outside it. */
export function mapPoint(box: MapBox, x: number, y: number): { x: number; y: number } | undefined {
  if (x < box.x || y < box.y || x >= box.x + box.w || y >= box.y + box.h) return undefined;
  return { x: ((x - box.x) / box.scale + MAP_X) * TILE, y: ((y - box.y) / box.scale + MAP_Y) * TILE };
}

export function mapPixel(box: MapBox, x: number, y: number): { x: number; y: number } {
  return { x: Math.round(box.x + (x / TILE - MAP_X) * box.scale), y: Math.round(box.y + (y / TILE - MAP_Y) * box.scale) };
}

/** Kinds of mark on the full map, for its key. */
export const MARKS = Object.freeze([
  { name: 'Story', c: U.GOLD },
  { name: 'Side job', c: U.GREEN },
  { name: 'Market', c: U.F_ORANGE },
  { name: 'Pond Spa', c: U.TEAL },
] as const);

/** The full map. The route to the goal runs along the streets in dashes. */
export function paintMap(state: CaperState, city: City, put: Put, box: MapBox): void {
  const { x: x0, y: y0, w, h, scale } = box;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const tx = Math.min(CITY_W - 1, Math.floor(i / scale) + MAP_X);
      const ty = Math.min(CITY_H - 1, Math.floor(j / scale) + MAP_Y);
      const k = city.kind[ty * CITY_W + tx]!;
      const d = city.district[ty * CITY_W + tx]!;
      put(x0 + i, y0 + j, k === T.WATER || k === T.POOL ? U.M_WATER : d < DISTRICT_TINT.length ? DISTRICT_TINT[d]! : U.M_LAND);
    }
  }
  const wide = Math.max(1, Math.round(scale * 1.6));
  for (const e of city.edges) {
    const a = mapPixel(box, city.nodes[e.a]!.x, city.nodes[e.a]!.y);
    const b = mapPixel(box, city.nodes[e.b]!.x, city.nodes[e.b]!.y);
    for (let k = 0; k < wide; k++) {
      if (e.vertical) for (let y = a.y; y <= b.y; y++) put(a.x + k, y, U.M_ROAD);
      else for (let x = a.x; x <= b.x; x++) put(x, a.y + k, U.M_ROAD);
    }
  }
  const p = state.player;
  const goal = goalPoint(state, city);
  if (goal !== undefined) {
    const route = routeBetween(city, p.x, p.y, goal.x, goal.y);
    let at = -(state.frame >> 3);
    let last: { x: number; y: number } | undefined;
    for (const q of route.points) {
      const m = mapPixel(box, q.x, q.y);
      if (last !== undefined) {
        const n = Math.max(Math.abs(m.x - last.x), Math.abs(m.y - last.y));
        for (let i = 0; i < n; i++, at++) if ((at & 3) < 3) put(Math.round(last.x + ((m.x - last.x) * i) / n), Math.round(last.y + ((m.y - last.y) * i) / n), goal.own ? U.F_NAVY : U.RED);
      }
      last = m;
    }
  }
  const mark = (x: number, y: number, c: number, r = 1): void => {
    const m = mapPixel(box, x, y);
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) put(m.x + i, m.y + j, Math.abs(i) === r || Math.abs(j) === r ? U.INK : c);
  };
  const r = scale > 0.4 ? 2 : 1;
  const flat = (x: number, y: number, c: number): void => {
    if (r > 1) mark(x, y, c, r);
    else {
      const m = mapPixel(box, x, y);
      put(m.x, m.y, c);
      put(m.x + 1, m.y, c);
    }
  };
  for (let d = 0; d < 6; d++) flat(city.places[`market-${d}`]!.x, city.places[`market-${d}`]!.y, U.F_ORANGE);
  for (const id of ['spa', 'spa-2']) flat(city.places[id]!.x, city.places[id]!.y, U.TEAL);
  if (state.story > 0) for (const g of GIGS) flat(city.places[g.at]!.x, city.places[g.at]!.y, U.GREEN);
  const giver = state.job.kind === JOB.NONE ? nextGiver(state, city) : undefined;
  if (giver !== undefined) mark(giver.x, giver.y, U.GOLD, r);
  if (goal !== undefined && ((state.frame >> 4) & 1) === 0) mark(goal.x, goal.y, goal.own ? U.ROUTE : U.GOLD, r + 1);
  // The player: a white dot with a red nose. The cursor: a cross.
  const m = mapPixel(box, p.x, p.y);
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) put(m.x + i, m.y + j, U.INK);
  put(m.x, m.y, U.F_WHITE);
  put(m.x + Math.round(cosA(p.a)), m.y + Math.round(sinA(p.a)), U.RED);
  const c = mapPixel(box, state.mapX, state.mapY);
  for (const [i, j] of [[-3, 0], [-2, 0], [2, 0], [3, 0], [0, -3], [0, -2], [0, 2], [0, 3]] as const) put(c.x + i, c.y + j, U.F_WHITE);
}
