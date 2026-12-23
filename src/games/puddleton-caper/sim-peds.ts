/**
 * Townsfolk: ducks, frogs and turtles on the pavements. They stroll from tile to tile, hop out of
 * the way of anything fast (nobody is ever hurt), get up and shake a fist at it.
 */

import { createRng } from '../../engine/contracts/index.js';
import { CARS } from './cars.js';
import type { City } from './city-types.js';
import { CITY_H, CITY_W, T, TILE } from './city-types.js';
import { clamp, cosA, sinA } from './math.js';
import { speedOf } from './sim-car.js';
import { cue, fx } from './sim-events.js';
import { DT, FORGET, PEDS, SPAWN_FAR, SPAWN_NEAR } from './sim-tuning.js';
import { FOLK, FX, WHO, type CaperState, type Ped } from './sim-types.js';

const DX = [1, 0, -1, 0] as const;
const DY = [0, 1, 0, -1] as const;

/** Where folk like to walk. */
const STROLL = new Uint8Array(16);
for (const k of [T.WALK, T.PLAZA, T.QUAY, T.PATH]) STROLL[k] = 1;

const tile = (city: City, tx: number, ty: number): number => (tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H ? T.WATER : city.kind[ty * CITY_W + tx]!);
/** Nobody walks through a wall or into the water. */
const shut = (k: number): boolean => k === T.BUILD || k === T.WATER || k === T.POOL;

/** What they shout, by index (missions.ts BARKS). */
export const BARK = Object.freeze({ BRING_BACK: 0, WATCH: 1, FEATHERS: 2, MY_VAN: 3, HEY: 4, COUNT: 5 });

export function newPed(state: CaperState, kind: number, x: number, y: number): Ped {
  const p: Ped = { id: state.nextId++, kind, x, y, dir: 0, mode: FOLK.WALK, t: 0, vx: 0, vy: 0, say: -1 };
  state.peds.push(p);
  return p;
}

export function populatePeds(state: CaperState, city: City, near: boolean): void {
  const rng = createRng(state.rng);
  const me = state.player;
  for (let tries = near ? 400 : 4; tries > 0 && state.peds.length < PEDS; tries--) {
    const x = me.x + rng.range(-SPAWN_FAR, SPAWN_FAR);
    const y = me.y + rng.range(-SPAWN_FAR, SPAWN_FAR);
    const far = Math.max(Math.abs(x - me.x), Math.abs(y - me.y));
    if (near ? far < 20 : far < SPAWN_NEAR) continue;
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    if (STROLL[tile(city, tx, ty)] !== 1) continue;
    const p = newPed(state, rng.int(6), (tx + 0.5) * TILE, (ty + 0.5) * TILE);
    p.dir = rng.int(4);
  }
}

export function stepPeds(state: CaperState, city: City): void {
  const rng = createRng(state.rng);
  const me = state.player;
  let gone = false;
  for (const p of state.peds) {
    if (Math.max(Math.abs(p.x - me.x), Math.abs(p.y - me.y)) > FORGET) {
      p.t = -1;
      gone = true;
      continue;
    }
    if (p.mode === FOLK.DIVE) {
      p.t--;
      const nx = p.x + p.vx * DT;
      const ny = p.y + p.vy * DT;
      if (!shut(tile(city, Math.floor(nx / TILE), Math.floor(ny / TILE)))) {
        p.x = nx;
        p.y = ny;
      }
      p.vx *= 0.93;
      p.vy *= 0.93;
      if (p.t <= 0) {
        p.mode = FOLK.FIST;
        p.t = 90;
        p.say = rng.int(3) === 0 ? BARK.WATCH + rng.int(2) : -1;
      }
      continue;
    }
    if (p.mode === FOLK.FIST) {
      if (--p.t <= 0) {
        p.mode = FOLK.WALK;
        p.t = 0;
        p.say = -1;
      }
    } else if (p.mode === FOLK.WAIT) {
      if (--p.t <= 0) {
        p.mode = FOLK.WALK;
        p.t = 0;
      }
    } else {
      stroll(city, p, rng.int(400) === 0 ? 1 + rng.int(3) : 0);
      if (rng.int(900) === 0) {
        p.mode = FOLK.WAIT;
        p.t = 60 + rng.int(120);
      }
    }
    dodge(state, p);
  }
  if (gone) state.peds = state.peds.filter((p) => p.t >= 0);
}

/** Steps aside for a slow vehicle, and jumps for a fast one. Traffic in its lane stops by itself. */
function dodge(state: CaperState, p: Ped): void {
  for (const c of state.cars) {
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    if (dx > 26 || dx < -26 || dy > 26 || dy < -26 || c.wet > 0 || c.who === WHO.TRAFFIC) continue;
    const v = speedOf(c);
    const half = CARS[c.kind]!.len / 2;
    const side = CARS[c.kind]!.wid / 2 + 2.4;
    if (v < 16) {
      const cos = cosA(c.a);
      const sin = sinA(c.a);
      const f = dx * cos + dy * sin;
      const l = -dx * sin + dy * cos;
      if (Math.abs(f) < half + 1 && Math.abs(l) < side - 0.6) {
        p.x += -sin * (l < 0 ? -1 : 1) * 0.7;
        p.y += cos * (l < 0 ? -1 : 1) * 0.7;
      }
      continue;
    }
    const ux = c.vx / v;
    const uy = c.vy / v;
    const f = dx * ux + dy * uy;
    const l = -dx * uy + dy * ux;
    if (f < -half || f > half + v * 0.2 || Math.abs(l) > side + 1) continue;
    const way = l < 0 ? -1 : 1;
    p.mode = FOLK.DIVE;
    p.t = 34;
    p.vx = -uy * way * 62 + ux * 18;
    p.vy = ux * way * 62 + uy * 18;
    p.say = -1;
    for (let n = 0; n < 3; n++) fx(state, FX.FEATHER, p.x, p.y, -uy * way * 20 + n * 6 - 6, ux * way * 20 - n * 5, 40);
    cue(state, 'squeak', p.x, p.y);
    return;
  }
}

/** One step along the pavement: on to the next tile, round corners, now and then about face. */
function stroll(city: City, p: Ped, turn: number): void {
  const v = 11 * DT;
  if (turn !== 0) p.dir = (p.dir + turn) & 3;
  const nx = p.x + DX[p.dir]! * v;
  const ny = p.y + DY[p.dir]! * v;
  const ahead = tile(city, Math.floor((nx + DX[p.dir]! * 3) / TILE), Math.floor((ny + DY[p.dir]! * 3) / TILE));
  if (STROLL[ahead] === 1) {
    p.x = nx;
    p.y = ny;
    // Drift to the middle of the tile across.
    if (p.dir % 2 === 0) p.y += clamp((Math.floor(p.y / TILE) + 0.5) * TILE - p.y, -0.06, 0.06);
    else p.x += clamp((Math.floor(p.x / TILE) + 0.5) * TILE - p.x, -0.06, 0.06);
    return;
  }
  // Blocked: the first side that is open, in an order that depends on who it is.
  const first = (p.id & 1) === 0 ? 1 : 3;
  for (const q of [first, (first + 2) & 3, 2]) {
    const d = (p.dir + q) & 3;
    if (STROLL[tile(city, Math.floor(p.x / TILE) + DX[d]!, Math.floor(p.y / TILE) + DY[d]!)] === 1) {
      p.dir = d;
      return;
    }
  }
  // Knocked somewhere odd: walk straight on until there is a pavement again.
  if (!shut(ahead)) {
    p.x = nx;
    p.y = ny;
  } else p.dir = (p.dir + 2) & 3;
}
