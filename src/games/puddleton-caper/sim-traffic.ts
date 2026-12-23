/**
 * Traffic. A car in its lane is not simulated as a body: it runs along the lane like a bead, turns
 * at crossings on a curve, stops for red, for whoever is in front and for ducks. That is cheap, it
 * never gets stuck, and it looks like driving. The moment something hits it, it becomes a body with
 * a cross driver (LOOSE), and finds its way back to a lane when it can.
 */

import { createRng } from '../../engine/contracts/index.js';
import { CAR, CARS } from './cars.js';
import { nearestRoad } from './city-graph.js';
import type { City, RoadEdge } from './city-types.js';
import { angleOf, approach, clamp, cosA, sinA, turnTo } from './math.js';
import { forward, moveCar, speedOf, wallCar, type Knock } from './sim-car.js';
import { cue, fx } from './sim-events.js';
import { CRUISE_SPEED, DT, FORGET, LIGHT_CLEAR, LIGHT_STEPS, MAX_CARS, SPAWN_FAR, SPAWN_NEAR, TRAFFIC } from './sim-tuning.js';
import { FX, WHO, type CaperState, type Car } from './sim-types.js';

/** Steps a driver waits behind another before losing patience. */
const PATIENCE = 170;

export function newCar(state: CaperState, kind: number, paint: number, x: number, y: number, a: number, who: number): Car {
  const car: Car = { id: state.nextId++, kind, paint, x, y, vx: 0, vy: 0, a, hp: CARS[kind]!.hp, who, locked: 0, tag: 0, spot: -1, edge: 0, dir: 0, s: 0, next: -1, turn: 0, pass: 0, out: 0, sp: 0, rev: 0, stuck: 0, t: 0, role: 0, wet: 0, honk: 0, slip: 0 };
  state.cars.push(car);
  return car;
}

/** Which way a crossing is green: 0 for streets that run across, 1 for those that run up and down, 2 for neither. */
export function greenAt(frame: number, node: number): number {
  const t = frame + node * 173;
  if (t % LIGHT_STEPS > LIGHT_STEPS - LIGHT_CLEAR) return 2;
  return Math.floor(t / LIGHT_STEPS) & 1;
}

/** A point on a lane, `s` along the edge from its `a` end. `dir` picks the lane: always the right-hand one. */
function laneX(city: City, e: RoadEdge, dir: number, s: number): number {
  const a = city.nodes[e.a]!;
  return e.vertical ? a.x + (dir === 0 ? -e.lane : e.lane) : a.x + s;
}
function laneY(city: City, e: RoadEdge, dir: number, s: number): number {
  const a = city.nodes[e.a]!;
  return e.vertical ? a.y + s : a.y + (dir === 0 ? e.lane : -e.lane);
}
/** Angle of travel along an edge. */
function along(e: RoadEdge, dir: number): number {
  return (e.vertical ? 1024 : 0) + (dir === 0 ? 0 : 2048);
}
/** Half the box of a crossing, along the edge that meets it. */
function boxAt(city: City, e: RoadEdge, node: number): number {
  const n = city.nodes[node]!;
  return e.vertical ? n.hh : n.hw;
}

/** Puts a car on its lane. */
export function placeOnLane(city: City, c: Car): void {
  const e = city.edges[c.edge]!;
  const s = c.dir === 0 ? c.s : e.len - c.s;
  c.a = along(e, c.dir);
  // `out` moves it to its left, towards the other lane.
  c.x = laneX(city, e, c.dir, s) + sinA(c.a) * c.out;
  c.y = laneY(city, e, c.dir, s) - cosA(c.a) * c.out;
}

/**
 * How far the way ahead of a car is free, and who is there (a car's id, or a negative number).
 * A pushy driver does not wait for other traffic; `aside` looks along a strip that far to its right.
 */
function clearAhead(state: CaperState, c: Car, look: number, pushy: boolean, aside = 0): { gap: number; who: number } {
  const cos = cosA(c.a);
  const sin = sinA(c.a);
  const half = CARS[c.kind]!.len / 2;
  let gap = look;
  let who = -9;
  const test = (x: number, y: number, r: number, wide: number, id: number): void => {
    const dx = x - c.x;
    const dy = y - c.y;
    if (Math.abs(dx) > look + 20 || Math.abs(dy) > look + 20) return;
    const f = dx * cos + dy * sin - half - r;
    if (f < -r - 2 || f > gap) return;
    if (Math.abs(-dx * sin + dy * cos - aside) > wide) return;
    gap = Math.max(0, f);
    who = id;
  };
  for (const o of state.cars) {
    if (o.id === c.id || o.wet > 40 || (pushy && o.who === WHO.TRAFFIC)) continue;
    const spec = CARS[o.kind]!;
    // Seen end on it is as long as it is; from the side, as wide.
    const across = Math.abs(cosA(o.a) * cos + sinA(o.a) * sin);
    test(o.x, o.y, across > 0.7 ? spec.len / 2 : spec.wid / 2, across > 0.7 ? 5.2 : spec.len / 2 + 2, o.id);
  }
  if (state.player.car < 0) test(state.player.x, state.player.y, 2, 5, -1);
  for (const p of state.peds) test(p.x, p.y, 1.5, 4, -2);
  for (const k of state.cones) if (k.hit === 0) test(k.x, k.y, 1, 4, -3);
  return { gap, who };
}

/** Whether what is in the way stands there for good: an empty or broken vehicle, a cone, a duck in the road. */
function standing(state: CaperState, who: number): boolean {
  if (who === -1 || who === -3) return true;
  const c = state.cars.find((k) => k.id === who);
  return c !== undefined && c.who !== WHO.TRAFFIC && c.who !== WHO.LOOSE && speedOf(c) < 3;
}

/** One step of a car in its lane. */
function onLane(state: CaperState, city: City, c: Car): void {
  const rng = createRng(state.rng);
  const e = city.edges[c.edge]!;
  const to = c.dir === 0 ? e.b : e.a;
  const half = CARS[c.kind]!.len / 2;
  // Four cars at a crossing can wait for each other for ever. After a few seconds one squeezes through.
  const stop = e.len - boxAt(city, e, to) - half - 3;
  const pushy = c.t > PATIENCE + (c.id % 7) * 20 && (c.turn > 0 || c.s > stop - 8);
  const ahead = clearAhead(state, c, 12 + c.sp * 0.55, pushy);
  // Something that will not move: round it, when nobody is coming.
  if (c.pass === 0 && c.t > 50 && c.turn === 0 && c.s < stop - 52 && ahead.gap < 12 && standing(state, ahead.who) && clearAhead(state, c, 84, false, -2 * e.lane).gap > 80) c.pass = 44;
  let want = Math.min(c.role === 1 ? CRUISE_SPEED * 1.25 : CRUISE_SPEED, CARS[c.kind]!.top * 0.8);
  if (ahead.gap < 12 + c.sp * 0.5) want = ahead.gap < 5 ? 0 : want * clamp((ahead.gap - 4) / 22, 0, 1);

  if (c.turn === 0) {
    if (c.next < 0 && c.s > stop - 60) {
      const ways = city.nodes[to]!.edges.filter((i) => i !== c.edge);
      if (ways.length === 0) c.next = c.edge;
      else {
        // Straight on twice as often as round a corner.
        const pool = ways.flatMap((i) => (city.edges[i]!.vertical === e.vertical ? [i, i] : [i]));
        c.next = pool[rng.int(pool.length)]!;
      }
    }
    if (city.nodes[to]!.lights && c.s < stop + 2 && c.s > stop - 40) {
      if (greenAt(state.frame, to) !== (e.vertical ? 1 : 0)) want = Math.min(want, Math.max(0, (stop - c.s) * 1.6));
    }
    // Slower into a corner.
    if (c.next >= 0 && city.edges[c.next]!.vertical !== e.vertical && c.s > stop - 26) want = Math.min(want, 26);
  } else want = Math.min(want, 28);
  if (c.pass > 0) want = Math.max(16, Math.min(want, 26));

  c.sp = want > c.sp ? Math.min(want, c.sp + 48 * DT) : Math.max(want, c.sp - 130 * DT);
  if (c.sp < 0.3) c.sp = want > 0 ? 0.6 : 0;
  if (pushy) c.t = c.t > PATIENCE + 300 ? 0 : c.t + 1;
  else c.t = c.sp < 3 && ahead.gap < 10 ? c.t + 1 : Math.max(0, c.t - 2);
  // The player in the way for a while: say so.
  if (c.sp < 4 && ahead.gap < 8 && ahead.who === state.player.car) {
    c.stuck++;
    if (c.stuck > 80 && c.stuck % 150 === 81) honk(state, c);
  } else c.stuck = Math.max(0, c.stuck - 2);

  const step = c.sp * DT;
  c.pass = Math.max(0, c.pass - step);
  c.out = approach(c.out, c.pass > 0 ? 2 * e.lane : 0, (c.turn > 0 ? 40 : 22) * DT);
  if (c.turn === 0) {
    c.s += step;
    if (c.s >= e.len - boxAt(city, e, to) && c.next >= 0) c.turn = 1e-6;
    else placeOnLane(city, c);
  }
  if (c.turn > 0) {
    const n = city.edges[c.next]!;
    const nd = n.a === to ? 0 : 1;
    const sEnd = c.dir === 0 ? e.len - boxAt(city, e, to) : boxAt(city, e, to);
    const x0 = laneX(city, e, c.dir, sEnd);
    const y0 = laneY(city, e, c.dir, sEnd);
    const nStart = nd === 0 ? boxAt(city, n, to) : n.len - boxAt(city, n, to);
    const x2 = laneX(city, n, nd, nStart);
    const y2 = laneY(city, n, nd, nStart);
    const same = n.vertical === e.vertical;
    const x1 = same ? (x0 + x2) / 2 : e.vertical ? x0 : x2;
    const y1 = same ? (y0 + y2) / 2 : e.vertical ? y2 : y0;
    const len = Math.max(6, Math.abs(x1 - x0) + Math.abs(y1 - y0) + Math.abs(x2 - x1) + Math.abs(y2 - y1));
    c.turn += step / (same ? len : len * 0.82);
    if (c.turn >= 1) {
      c.edge = c.next;
      c.dir = nd;
      c.s = boxAt(city, n, to);
      c.next = -1;
      c.turn = 0;
      placeOnLane(city, c);
    } else {
      const u = c.turn;
      const v = 1 - u;
      c.x = v * v * x0 + 2 * v * u * x1 + u * u * x2;
      c.y = v * v * y0 + 2 * v * u * y1 + u * u * y2;
      const tx = v * (x1 - x0) + u * (x2 - x1);
      const ty = v * (y1 - y0) + u * (y2 - y1);
      if (tx !== 0 || ty !== 0) c.a = angleOf(tx, ty);
    }
  }
  c.vx = cosA(c.a) * c.sp;
  c.vy = sinA(c.a) * c.sp;
}

export function honk(state: CaperState, c: Car): void {
  c.honk = 20;
  fx(state, FX.HONK, c.x + cosA(c.a) * 6, c.y + sinA(c.a) * 6, 0, 0, 18);
  cue(state, 'honk', c.x, c.y);
}

/** A bumped car: slides to a stop, sulks, then drives back to its lane. */
function loose(state: CaperState, city: City, c: Car, knock: Knock): void {
  c.t++;
  if (c.t < 100) {
    moveCar(state, city, c, { go: forward(c) > 4 ? -0.6 : 0, steer: 0, slide: c.t < 24, boost: false, align: false });
    if (c.t === 60) honk(state, c);
  } else {
    // Aim a little ahead on the lane that runs its way.
    const at = nearestRoad(city, c.x, c.y);
    const e = city.edges[at.edge]!;
    const dir = Math.abs(turnTo(c.a, along(e, 0))) < 1024 ? 0 : 1;
    const s = clamp(dir === 0 ? at.s + 16 : at.s - 16, 0, e.len);
    const tx = laneX(city, e, dir, s);
    const ty = laneY(city, e, dir, s);
    const off = turnTo(c.a, angleOf(tx - c.x, ty - c.y));
    if (c.rev > 0) c.rev--;
    else if (Math.abs(forward(c)) < 3 && c.t > 140) {
      c.stuck++;
      if (c.stuck > 40) {
        c.rev = 50;
        c.stuck = 0;
      }
    }
    moveCar(
      state,
      city,
      c,
      c.rev > 0
        ? { go: -0.7, steer: clamp(-off / 300, -1, 1), slide: false, boost: false, align: false }
        : { go: forward(c) < 24 ? 0.6 : 0, steer: clamp(off / 260, -1, 1), slide: false, boost: false, align: false },
    );
    // In the lane and straight again: back on rails.
    const aside = e.vertical ? Math.abs(c.x - tx) : Math.abs(c.y - ty);
    const inside = at.s > boxAt(city, e, e.a) + 6 && at.s < e.len - boxAt(city, e, e.b) - 12;
    if (aside < 2.4 && Math.abs(turnTo(c.a, along(e, dir))) < 160 && inside) {
      c.who = WHO.TRAFFIC;
      c.edge = at.edge;
      c.dir = dir;
      c.s = dir === 0 ? at.s : e.len - at.s;
      c.next = -1;
      c.turn = 0;
      c.sp = Math.max(4, forward(c));
      c.stuck = 0;
      c.t = 0;
      placeOnLane(city, c);
      return;
    }
  }
  wallCar(state, city, c, knock);
}

/** Shoved off its lane: from here on it is a body. */
export function setLoose(c: Car): void {
  c.who = WHO.LOOSE;
  c.pass = 0;
  c.out = 0;
  c.t = 0;
  c.stuck = 0;
  c.rev = 0;
}

/** Kinds seen in the streets: mostly coupes and vans, now and then a goose on its rounds. */
const MIX = [CAR.COUPE, CAR.COUPE, CAR.VAN, CAR.TAXI, CAR.COUPE, CAR.SCOOTER, CAR.TAXI, CAR.VAN, CAR.TRUCK, CAR.COUPE, CAR.ICECREAM, CAR.TRACTOR, CAR.COUPE, CAR.VAN, CAR.TAXI, CAR.CRUISER] as const;

/** Adds cars just out of sight. `near`: fills the whole bubble at once (a new run, a new place). */
export function populateTraffic(state: CaperState, city: City, near: boolean): void {
  const p = state.player;
  let count = 0;
  for (const c of state.cars) if (c.who === WHO.TRAFFIC || c.who === WHO.LOOSE) count++;
  // The streets empty at night.
  const night = state.clock < 330 || state.clock > 1320;
  const want = (night ? Math.floor(TRAFFIC * 0.55) : TRAFFIC) - Math.max(0, state.cars.length - MAX_CARS + 10);
  if (count >= want) return;
  const rng = createRng(state.rng);
  for (let tries = near ? 900 : 60; tries > 0 && count < want; tries--) {
    const i = rng.int(city.edges.length);
    const e = city.edges[i]!;
    if (e.len < 48) continue;
    const dir = rng.int(2);
    const a = city.nodes[e.a]!;
    // Far streets are dropped before anything is drawn for them.
    if (Math.abs(a.x - p.x) > SPAWN_FAR + e.len || Math.abs(a.y - p.y) > SPAWN_FAR + e.len) continue;
    const s = rng.range(Math.ceil(boxAt(city, e, e.a)) + 8, Math.floor(e.len - boxAt(city, e, e.b)) - 12);
    const x = e.vertical ? a.x : a.x + s;
    const y = e.vertical ? a.y + s : a.y;
    const far = Math.max(Math.abs(x - p.x), Math.abs(y - p.y));
    if (far > SPAWN_FAR || (near ? far < 34 : far < SPAWN_NEAR)) continue;
    if (state.cars.some((c) => Math.abs(c.x - x) < 26 && Math.abs(c.y - y) < 26)) continue;
    const kind = MIX[rng.int(MIX.length)]!;
    const car = newCar(state, kind, rng.int(8), x, y, 0, WHO.TRAFFIC);
    car.edge = i;
    car.dir = dir;
    car.s = dir === 0 ? s : e.len - s;
    car.sp = CRUISE_SPEED * 0.8;
    car.role = rng.int(4) === 0 ? 1 : 0;
    placeOnLane(city, car);
    count++;
  }
}

/** Every car that traffic drives, one step. */
export function stepTraffic(state: CaperState, city: City, knock: Knock): void {
  for (const c of state.cars) {
    if (c.honk > 0) c.honk--;
    if (c.who === WHO.TRAFFIC) onLane(state, city, c);
    else if (c.who === WHO.LOOSE) loose(state, city, c, knock);
  }
}

/** Forgets vehicles far from the player, and those that have gone under. */
export function forget(state: CaperState): void {
  const p = state.player;
  const keep = (c: Car): boolean => {
    if (c.id === p.car) return true;
    if (c.wet > 100) return false;
    if (c.tag > 0) return true;
    return Math.max(Math.abs(c.x - p.x), Math.abs(c.y - p.y)) < FORGET;
  };
  if (!state.cars.every(keep)) state.cars = state.cars.filter(keep);
}
