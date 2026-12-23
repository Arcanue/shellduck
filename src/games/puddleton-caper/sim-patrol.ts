/**
 * Heat, and the Goose Patrol that answers it.
 *
 * Heat is a number from 0 to just under 6; what counts is how many whole geese it shows. Each goose
 * brings more: a cruiser that honks along behind, then two that try to get alongside, roadblocks
 * with cones from the third, the Honk-copter and its light from the fourth, a whole flock at five.
 *
 * Geese are lost by not being seen: behind buildings, in alleys, across water. Every few seconds
 * without a sighting takes one away. A cruiser in a canal or a wreck takes one at once, and so does
 * nobody else's business at the Pond Spa.
 */

import { createRng } from '../../engine/contracts/index.js';
import { CAR, CARS } from './cars.js';
import type { City } from './city-types.js';
import { CITY_H, CITY_W, T, TILE } from './city-types.js';
import { approach, clamp, cosA, dist, sinA } from './math.js';
import { ACH, COLD_TRAIL, award } from './sim-awards.js';
import { moveCar, speedOf, wallCar, type Knock } from './sim-car.js';
import { clearLine, driveTo, wetLine } from './sim-driver.js';
import { cue, fx } from './sim-events.js';
import { honk, newCar } from './sim-traffic.js';
import { BLOCKS_FROM, CHASE_PER, CHASE_SPEED, COPTER_FROM, COPTER_LIGHT, COPTER_SPEED, DT, LOSE_BASE, LOSE_PER, NAB_REACH, NAB_SPEED, SIGHT, SPAWN_FAR, SPAWN_NEAR } from './sim-tuning.js';
import { FX, NOTE, WHO, type CaperState, type Car } from './sim-types.js';

/** Cruisers on the player's tail, by geese. */
const FLOCK = [0, 1, 2, 2, 3, 4] as const;

export function geese(state: CaperState): number {
  return Math.min(5, Math.floor(state.heat.pts));
}

export function addHeat(state: CaperState, by: number): void {
  const before = geese(state);
  state.heat.pts = Math.min(5.9, state.heat.pts + by);
  const now = geese(state);
  if (now > before) {
    state.heat.unseen = 0;
    state.heat.lx = state.player.x;
    state.heat.ly = state.player.y;
    state.heat.peak = Math.max(state.heat.peak, now);
    if (before === 0) state.heat.wait = 20;
    cue(state, 'heatUp');
  }
}

/** At least this many geese, now. */
export function setHeat(state: CaperState, n: number): void {
  if (state.heat.pts < n) addHeat(state, n + 0.05 - state.heat.pts);
}

/** One goose fewer. */
export function loseGoose(state: CaperState): void {
  const n = geese(state);
  if (n === 0) return;
  state.heat.pts = n - 1;
  lost(state, 1);
  state.heat.unseen = Math.min(state.heat.unseen, 40);
  if (n - 1 === 0) calm(state);
  else cue(state, 'heatDown');
}

/** Counts geese shaken off in one chase. */
function lost(state: CaperState, n: number): void {
  state.heat.run += n;
  if (state.heat.run >= COLD_TRAIL) award(state, ACH.COLD);
}

/** All of them gone; `shaken` when the player got rid of them (the Pond Spa), not when a job is simply over. */
export function calm(state: CaperState, shaken = false): void {
  if (shaken) lost(state, geese(state));
  state.heat.run = 0;
  if (state.heat.peak > 0) {
    cue(state, 'heatClear');
    state.note = { k: NOTE.CLEAR, n: state.heat.peak, t: 0 };
  }
  state.heat.pts = 0;
  state.heat.peak = 0;
  state.heat.copter = 0;
  state.heat.nab = 0;
  state.cones = [];
  // The flock goes home: back into traffic.
  for (const c of state.cars) {
    if (c.who !== WHO.PATROL && c.who !== WHO.BLOCK) continue;
    c.who = WHO.LOOSE;
    c.t = 100;
    c.stuck = 0;
    c.rev = 0;
  }
}

const inAlley = (city: City, x: number, y: number): boolean => {
  const tx = Math.floor(x / TILE);
  const ty = Math.floor(y / TILE);
  return tx >= 0 && ty >= 0 && tx < CITY_W && ty < CITY_H && city.kind[ty * CITY_W + tx] === T.ALLEY;
};

export function stepHeat(state: CaperState, city: City, mine: Car | undefined): void {
  const h = state.heat;
  const p = state.player;
  const level = geese(state);
  if (level === 0) {
    // Small mischief is forgotten in a while.
    h.pts = Math.max(0, h.pts - 0.0006);
    h.copter = 0;
    h.nab = 0;
    return;
  }
  const alley = inAlley(city, p.x, p.y);
  let seen = false;
  let close = false;
  const speed = mine !== undefined ? speedOf(mine) : Math.sqrt(p.vx * p.vx + p.vy * p.vy);
  for (const c of state.cars) {
    if ((c.who !== WHO.PATROL && c.who !== WHO.BLOCK) || c.wet > 0) continue;
    const d = dist(c.x, c.y, p.x, p.y);
    if (d < (alley ? 46 : SIGHT) && clearLine(city, c.x, c.y, p.x, p.y)) seen = true;
    if (c.who === WHO.PATROL && d < NAB_REACH && p.swim === 0 && (speed < NAB_SPEED || (mine === undefined && d < 13))) close = true;
  }

  // ── The copter: slower than a fast car, but walls do not stop it ──
  if (level >= COPTER_FROM) {
    if (h.copter === 0) {
      h.copter = 1;
      h.cx = p.x + 190;
      h.cy = p.y - 150;
      cue(state, 'siren');
    }
    const t = state.frame * 9;
    const gx = h.unseen < 60 ? p.x : h.lx + cosA(t) * 52;
    const gy = h.unseen < 60 ? p.y : h.ly + sinA(t) * 52;
    const d = dist(h.cx, h.cy, gx, gy);
    if (d > 1) {
      const v = Math.min(d, COPTER_SPEED * (d > 160 ? 1.8 : 1) * DT);
      h.cx += ((gx - h.cx) / d) * v;
      h.cy += ((gy - h.cy) / d) * v;
    }
    if (dist(h.cx, h.cy, p.x, p.y) < COPTER_LIGHT + 2) seen = true;
  } else h.copter = 0;

  if (seen) {
    h.unseen = 0;
    h.lx = p.x;
    h.ly = p.y;
  } else {
    h.unseen += alley || p.swim > 0 ? 2 : 1;
    if (h.unseen > LOSE_BASE + LOSE_PER * level) {
      h.unseen = 60;
      loseGoose(state);
    }
  }
  h.nab = close ? h.nab + 1 : Math.max(0, h.nab - 3);
  if (state.frame % 96 === 0 && h.unseen < 60) cue(state, 'siren', h.lx + 20, h.ly);
}

/** Sends cruisers, sets roadblocks. */
export function dispatch(state: CaperState, city: City, mine: Car | undefined): void {
  const level = geese(state);
  if (level === 0) return;
  const h = state.heat;
  const p = state.player;
  let count = 0;
  for (const c of state.cars) if (c.who === WHO.PATROL && c.wet === 0) count++;
  // A cruiser out on its rounds joins in, when there is room in the flock.
  for (const c of state.cars) {
    if (count >= FLOCK[level]!) break;
    if (c.kind !== CAR.CRUISER || c.who !== WHO.TRAFFIC || dist(c.x, c.y, p.x, p.y) > 150) continue;
    c.who = WHO.PATROL;
    c.stuck = 0;
    c.rev = 0;
    count++;
  }
  if (h.wait > 0) h.wait--;
  if (h.blockWait > 0) h.blockWait--;
  const rng = createRng(state.rng);
  if (count < FLOCK[level]! && h.wait === 0) {
    const vx = mine?.vx ?? 0;
    const vy = mine?.vy ?? 0;
    let best = -1;
    let bestScore = -Infinity;
    let bx = 0;
    let by = 0;
    for (let i = 0; i < city.edges.length; i++) {
      const e = city.edges[i]!;
      const a = city.nodes[e.a]!;
      const x = e.vertical ? a.x : a.x + e.len / 2;
      const y = e.vertical ? a.y + e.len / 2 : a.y;
      const far = Math.max(Math.abs(x - p.x), Math.abs(y - p.y));
      if (far < SPAWN_NEAR || far > SPAWN_FAR + 30) continue;
      // Rather ahead than behind.
      const score = ((x - p.x) * vx + (y - p.y) * vy) / 60 + rng.int(160);
      if (score > bestScore && !state.cars.some((c) => Math.abs(c.x - x) < 16 && Math.abs(c.y - y) < 16)) {
        bestScore = score;
        best = i;
        bx = x;
        by = y;
      }
    }
    if (best >= 0) {
      const e = city.edges[best]!;
      const a = e.vertical ? (p.y > by ? 1024 : 3072) : p.x > bx ? 0 : 2048;
      const c = newCar(state, CAR.CRUISER, 0, bx, by, a, WHO.PATROL);
      c.role = count;
      c.edge = best;
      c.vx = cosA(a) * 40;
      c.vy = sinA(a) * 40;
    }
    h.wait = level >= 5 ? 70 : level >= 3 ? 130 : 200;
  }
  if (level >= BLOCKS_FROM && h.blockWait === 0 && mine !== undefined && speedOf(mine) > 44) roadblock(state, city, mine);
}

/** Two cruisers across the street the player is driving down, and a row of cones before them. */
function roadblock(state: CaperState, city: City, mine: Car): void {
  const v = speedOf(mine);
  const ux = mine.vx / v;
  const uy = mine.vy / v;
  let best = -1;
  let bestScore = 70;
  for (let i = 0; i < city.edges.length; i++) {
    const e = city.edges[i]!;
    if (e.len < 60 || e.bridge) continue;
    // Only streets that run the player's way.
    if (Math.abs(e.vertical ? uy : ux) < 0.8) continue;
    const a = city.nodes[e.a]!;
    const dx = (e.vertical ? a.x : a.x + e.len / 2) - mine.x;
    const dy = (e.vertical ? a.y + e.len / 2 : a.y) - mine.y;
    const f = dx * ux + dy * uy;
    const l = Math.abs(-dx * uy + dy * ux);
    if (f < SPAWN_NEAR || f > SPAWN_FAR + 60 || l > 60) continue;
    const score = Math.abs(l) + 1;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  if (best < 0) {
    state.heat.blockWait = 90;
    return;
  }
  const e = city.edges[best]!;
  const a = city.nodes[e.a]!;
  const x = e.vertical ? a.x : a.x + e.len / 2;
  const y = e.vertical ? a.y + e.len / 2 : a.y;
  if (state.cars.some((c) => Math.abs(c.x - x) < 24 && Math.abs(c.y - y) < 24)) {
    state.heat.blockWait = 60;
    return;
  }
  // A gap on one side: a good driver gets through.
  const gap = (state.nextId & 1) === 0 ? 1 : -1;
  for (const k of e.ring ? [-1, 0] : [0]) {
    const off = (k * 13 + 4) * gap;
    newCar(state, CAR.CRUISER, 0, e.vertical ? x + off : x, e.vertical ? y : y + off, e.vertical ? 0 : 1024, WHO.BLOCK);
  }
  const way = e.vertical ? (uy > 0 ? -1 : 1) : ux > 0 ? -1 : 1;
  for (let k = -e.half + 3; k < e.half; k += 5) {
    const o = way * 17;
    state.cones.push({ x: e.vertical ? x + k : x + o, y: e.vertical ? y + o : y + k, vx: 0, vy: 0, hit: 0 });
  }
  if (state.cones.length > 40) state.cones.splice(0, state.cones.length - 40);
  state.heat.blockWait = geese(state) >= 5 ? 420 : 700;
}

/** One step of every cruiser. */
export function stepPatrol(state: CaperState, city: City, mine: Car | undefined, knock: Knock): void {
  const p = state.player;
  const h = state.heat;
  const rng = createRng(state.rng);
  const pvx = mine?.vx ?? p.vx;
  const pvy = mine?.vy ?? p.vy;
  const ps = Math.sqrt(pvx * pvx + pvy * pvy);
  let rank = 0;
  for (const c of state.cars) {
    if (c.who === WHO.BLOCK) {
      // Passed: up and after them.
      if (dist(c.x, c.y, p.x, p.y) < 40) c.t = 1;
      else if (c.t > 0 && c.t++ > 50) c.who = WHO.PATROL;
      continue;
    }
    if (c.who !== WHO.PATROL) continue;
    const role = rank++;
    if (c.wet > 0) {
      moveCar(state, city, c, { go: 0, steer: 0, slide: false, boost: false, align: false });
      continue;
    }
    const d = dist(c.x, c.y, p.x, p.y);
    const spec = CARS[c.kind]!;
    let tx: number;
    let ty: number;
    let speed = Math.min(spec.top, CHASE_SPEED + CHASE_PER * (geese(state) - 1));
    let direct = false;
    if (h.unseen < 40) {
      // Aim where the player will be; the second and third come up on either side.
      const lead = clamp(d / 100, 0, 0.7);
      tx = p.x + pvx * lead;
      ty = p.y + pvy * lead;
      const ux = ps > 6 ? pvx / ps : cosA(p.a);
      const uy = ps > 6 ? pvy / ps : sinA(p.a);
      if (role === 1 || role === 2) {
        const side = role === 1 ? 1 : -1;
        tx += ux * 12 - uy * 8 * side;
        ty += uy * 12 + ux * 8 * side;
      } else if (role === 3) {
        tx += ux * 26;
        ty += uy * 26;
      }
      direct = d < 150 && clearLine(city, c.x, c.y, tx, ty) && (!wetLine(city, c.x, c.y, tx, ty) || d < 34);
      // Close behind, no faster than it takes to stay there.
      if (d < 22) speed = Math.min(speed, ps + 10);
      if (d < 15 && ps < NAB_SPEED) speed = 0;
      if (d < 60 && state.frame % 130 === (role * 40) % 130) honk(state, c);
    } else {
      // Lost them: to where they were last seen, then from street to street round about.
      const e = city.edges[c.edge]!;
      const a = city.nodes[e.a]!;
      tx = c.t > 0 ? (e.vertical ? a.x : a.x + e.len / 2) : h.lx;
      ty = c.t > 0 ? (e.vertical ? a.y + e.len / 2 : a.y) : h.ly;
      speed *= 0.72;
      if (Math.abs(c.x - tx) + Math.abs(c.y - ty) < 26) {
        c.t = 1;
        for (let k = 0; k < 12; k++) {
          const i = rng.int(city.edges.length);
          const n = city.nodes[city.edges[i]!.a]!;
          if (Math.abs(n.x - h.lx) < 190 && Math.abs(n.y - h.ly) < 190) {
            c.edge = i;
            break;
          }
        }
      }
    }
    if (h.unseen === 0) c.t = 0;
    moveCar(state, city, c, driveTo(city, c, tx, ty, { speed, direct, bold: true }));
    wallCar(state, city, c, knock);
    if (c.wet === 1) loseGoose(state);
  }
}

/** Cones that were hit roll and stop. */
export function stepCones(state: CaperState): void {
  for (const k of state.cones) {
    if (k.hit > 0) {
      k.x += k.vx * DT;
      k.y += k.vy * DT;
      k.vx = approach(k.vx, 0, 1.6);
      k.vy = approach(k.vy, 0, 1.6);
      continue;
    }
    for (const c of state.cars) {
      const dx = k.x - c.x;
      const dy = k.y - c.y;
      if (dx * dx + dy * dy > 60 || speedOf(c) < 6) continue;
      k.hit = 1;
      k.vx = c.vx * 0.9 + dx * 6;
      k.vy = c.vy * 0.9 + dy * 6;
      cue(state, 'clatter', k.x, k.y);
      fx(state, FX.SPARK, k.x, k.y, dx * 4, dy * 4, 10);
      break;
    }
  }
}

