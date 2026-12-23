/**
 * Plays the jobs: story missions (missions.ts), bread rounds, taxi shifts and street races.
 *
 * One job runs at a time. A story job is a list of stages; the side jobs are a list of stops worked
 * out from the seed, so the same city always has the same rounds and a time can be beaten. A job
 * that fails is offered again: nothing is lost but the time.
 */

import { createRng } from '../../engine/contracts/index.js';
import { CAR } from './cars.js';
import { routeBetween } from './city-graph.js';
import type { City, Place } from './city-types.js';
import { T, TILE, CITY_H, CITY_W } from './city-types.js';
import { angleOf, clamp, dist, hash2 } from './math.js';
import { GIGS, MISSIONS, STAGE, gigIndex, type Mission, type Stage } from './missions.js';
import { ACH, award, progress } from './sim-awards.js';
import { moveCar, speedOf, wallCar, type Knock } from './sim-car.js';
import { driveTo } from './sim-driver.js';
import { cue, emit, fx } from './sim-events.js';
import { calm, geese, setHeat } from './sim-patrol.js';
import { populatePeds } from './sim-peds.js';
import { newCar, populateTraffic } from './sim-traffic.js';
import { earn } from './sim-trade.js';
import { HZ } from './sim-tuning.js';
import { FX, JOB, NOTE, WHO, type CaperState, type Car, type Job } from './sim-types.js';

/** Tags on the vehicles of a job. */
export const TAG = Object.freeze({ RIDE: 1, LIMO: 2, RIVAL: 3 });
/** Steps of "3, 2, 1" before a race. */
export const COUNTDOWN = 180;
/** How close is there. */
const RING = 11;
const GATE = 19;
/** The chauffeur is comfortable with a tail between these. */
export const TAIL_NEAR = 34;
export const TAIL_FAR = 165;

export function noJob(): Job {
  return { kind: JOB.NONE, id: 0, stage: 0, left: -1, t: 0, n: 0, bumps: 0, has: 0, x: 0, y: 0, hold: 0, pay: 0, car: -1 };
}

/** A named place; 'spa' is the nearer of the two. */
export function placeOf(state: CaperState, city: City, at: string): Place {
  if (at === 'spa') {
    const a = city.places['spa']!;
    const b = city.places['spa-2']!;
    const p = state.player;
    return dist(a.x, a.y, p.x, p.y) <= dist(b.x, b.y, p.x, p.y) ? a : b;
  }
  return city.places[at]!;
}

export function rideOf(state: CaperState): Car | undefined {
  return state.job.car < 0 ? undefined : state.cars.find((c) => c.id === state.job.car);
}

/** The stage of the story job in hand. */
export function stageOf(state: CaperState): Stage | undefined {
  return state.job.kind === JOB.MISSION ? MISSIONS[state.job.id]!.stages[state.job.stage] : undefined;
}

export function speak(state: CaperState, set: number): void {
  state.talk = { set, line: 0, t: 0 };
  cue(state, 'talk');
}

/** Moves the player somewhere on foot, with a street full of life round them. */
export function bringTo(state: CaperState, city: City, x: number, y: number): void {
  const p = state.player;
  const mine = state.cars.find((c) => c.id === p.car);
  if (mine !== undefined) mine.who = WHO.NONE;
  p.car = -1;
  p.x = x;
  p.y = y;
  p.vx = 0;
  p.vy = 0;
  p.swim = 0;
  p.carry = 0;
  p.a = 1024;
  state.camX = 0;
  state.camY = 0;
  state.gear = 0;
  state.goalA = -1;
  state.walk = -1;
  state.lock.car = -1;
  state.cars = state.cars.filter((c) => c.tag > 0 && c.wet === 0);
  state.peds = [];
  state.skids = [];
  state.fx = [];
  populateTraffic(state, city, true);
  populatePeds(state, city, true);
}

/** Where a vehicle waits at a place: on the pavement, along the kerb. */
function parkAt(city: City, p: Place): { x: number; y: number; a: number } {
  const upright = Math.abs(p.ax - p.x) > Math.abs(p.ay - p.y);
  const k = city.kind[Math.floor(p.y / TILE) * CITY_W + Math.floor(p.x / TILE)]!;
  if (k !== T.ROAD) return { x: p.x + 14, y: p.y + 6, a: 3072 };
  // A little along from the door, so that the ring stays free.
  return upright ? { x: p.ax, y: p.ay + 17, a: 3072 } : { x: p.ax + 17, y: p.ay, a: 0 };
}

/** Where a job that failed in `stage` is taken up again: where the stage before it ended. */
function resumePlace(m: Mission, stage: number): string {
  const before = m.stages[stage - 1]!;
  return before.at ?? (before.k === STAGE.RIDE ? m.ride?.at : undefined) ?? m.at;
}

/** Takes a failed job up again where it went wrong, at the wheel of what it needs. */
function resumeMission(state: CaperState, city: City, id: number, stage: number): void {
  const m = MISSIONS[id]!;
  const at = city.places[resumePlace(m, stage)]!;
  dropJob(state);
  calm(state);
  bringTo(state, city, at.x, at.y);
  state.job = { ...noJob(), kind: JOB.MISSION, id, stage };
  state.note = { k: NOTE.MISSION, n: id, t: 0 };
  state.retry.t = 0;
  if (m.clock !== undefined) state.clock = m.clock;
  if (m.ride !== undefined) {
    const spot = parkAt(city, at);
    state.cars = state.cars.filter((c) => dist(c.x, c.y, spot.x, spot.y) > 44);
    const car = newCar(state, m.ride.kind, m.ride.paint, spot.x, spot.y, spot.a, WHO.PLAYER);
    car.tag = TAG.RIDE;
    state.job.car = car.id;
    state.player.car = car.id;
    state.player.x = car.x;
    state.player.y = car.y;
  }
  cue(state, 'accept');
  beginStage(state, city);
}

export function startMission(state: CaperState, city: City, id: number, again: boolean, stage = 0): void {
  const m = MISSIONS[id]!;
  if (again && stage > 0) {
    resumeMission(state, city, id, stage);
    return;
  }
  const giver = city.places[m.at]!;
  dropJob(state);
  if (again) {
    calm(state);
    bringTo(state, city, giver.ax, giver.ay);
  }
  state.job = { ...noJob(), kind: JOB.MISSION, id };
  state.note = { k: NOTE.MISSION, n: id, t: 0 };
  state.retry.t = 0;
  if (m.clock !== undefined) state.clock = m.clock;
  const mine = state.cars.find((c) => c.id === state.player.car);
  if (m.ride !== undefined && mine !== undefined && mine.kind === m.ride.kind && !m.ride.locked) {
    // Already sitting in the right thing.
    mine.tag = TAG.RIDE;
    state.job.car = mine.id;
  } else if (m.ride !== undefined) {
    const at = parkAt(city, city.places[m.ride.at]!);
    // Whoever is parked there makes room.
    state.cars = state.cars.filter((c) => c.id === state.player.car || c.who === WHO.TRAFFIC || dist(c.x, c.y, at.x, at.y) > 44);
    const car = newCar(state, m.ride.kind, m.ride.paint, at.x, at.y, at.a, WHO.NONE);
    car.tag = TAG.RIDE;
    car.locked = m.ride.locked ? 1 : 0;
    state.job.car = car.id;
  }
  cue(state, 'accept');
  beginStage(state, city);
  speak(state, m.intro);
}

function beginStage(state: CaperState, city: City): void {
  const s = stageOf(state);
  const j = state.job;
  j.t = 0;
  j.hold = 0;
  j.n = 0;
  j.has = 0;
  if (s === undefined) return;
  j.left = s.secs !== undefined ? s.secs * HZ : -1;
  if (s.secs !== undefined && s.k === STAGE.GO) {
    // Cities differ: the clock is fair to the way there is to go.
    const at = placeOf(state, city, s.at!);
    j.left = Math.max(35, Math.round(routeBetween(city, state.player.x, state.player.y, at.x, at.y).length / 34 + 22)) * HZ;
  }
  if (s.say !== undefined) speak(state, s.say);
  if (s.heat !== undefined) {
    // Who failed here before is chased by one goose fewer each time, down to a single one.
    const r = state.retry;
    const tries = r.kind === j.kind && r.id === j.id && r.stage === j.stage ? r.tries : 0;
    setHeat(state, Math.max(1, s.heat - tries));
    // A head start: they have only just heard. Until they are here, nobody is shaken off either.
    state.heat.wait = Math.max(state.heat.wait, HEAD_START);
    state.heat.unseen = -HEAD_START;
  }
  if (s.k === STAGE.TAIL) {
    // The limousine is a street ahead on the way to its house.
    const to = city.places[farthest(city, city.places['lighthouse']!, city.places[s.at!]!)]!;
    const p = state.player;
    const way = routeBetween(city, p.x, p.y, to.x, to.y);
    let x = way.points[0]!.x;
    let y = way.points[0]!.y;
    let left = 86;
    for (let i = 1; i < way.points.length && left > 0; i++) {
      const b = way.points[i]!;
      const d = Math.abs(b.x - x) + Math.abs(b.y - y);
      const f = d < 1e-6 ? 1 : Math.min(1, left / d);
      x += (b.x - x) * f;
      y += (b.y - y) * f;
      left -= d;
    }
    limo(state, x, y, angleOf(to.x - x, to.y - y));
  } else if (s.k === STAGE.RAM) {
    const n = nodeRound(city, state.player.x, state.player.y, 210, hash2(state.seed, 7) % 8);
    limo(state, city.nodes[n]!.x, city.nodes[n]!.y, 0);
  }
}

/** Of a few stops, the one that makes the longest detour but not a tour of the island. */
function farthest(city: City, a: Place, b: Place): string {
  let best = 'hq';
  let score = -1;
  for (const id of ['hq', 'windmill', 'lookout', 'market-1', 'market-2']) {
    const p = city.places[id]!;
    const d = Math.abs(p.x - a.x) + Math.abs(p.y - a.y) + Math.abs(p.x - b.x) + Math.abs(p.y - b.y);
    const worth = d > 2600 ? 5200 - d : d;
    if (worth > score) {
      score = worth;
      best = id;
    }
  }
  return best;
}

function limo(state: CaperState, x: number, y: number, a: number): void {
  state.cars = state.cars.filter((c) => c.id === state.player.car || c.tag > 0 || dist(c.x, c.y, x, y) > 20);
  const c = newCar(state, CAR.LIMO, 0, x, y, a, WHO.LIMO);
  c.tag = TAG.LIMO;
}

/** The crossing nearest to a point `r` away in one of eight directions. */
function nodeRound(city: City, x: number, y: number, r: number, eighth: number): number {
  const tx = clamp(x + [1, 0.7, 0, -0.7, -1, -0.7, 0, 0.7][eighth & 7]! * r, 130, CITY_W * TILE - 130);
  const ty = clamp(y + [0, 0.7, 1, 0.7, 0, -0.7, -1, -0.7][eighth & 7]! * r, 130, CITY_H * TILE - 130);
  let best = 0;
  let far = Infinity;
  city.nodes.forEach((n, i) => {
    const d = Math.abs(n.x - tx) + Math.abs(n.y - ty);
    if (d < far) {
      far = d;
      best = i;
    }
  });
  return best;
}

export interface Stop {
  readonly x: number;
  readonly y: number;
}

const roundMemo = new WeakMap<City, Map<number, readonly Stop[]>>();

/** The stops of a side job, in order: a pure function of the city and the job. */
export function roundOf(city: City, kind: number, id: number): readonly Stop[] {
  let all = roundMemo.get(city);
  if (all === undefined) {
    all = new Map();
    roundMemo.set(city, all);
  }
  const key = kind * 16 + id;
  const hit = all.get(key);
  if (hit !== undefined) return hit;
  const start = city.places[GIGS[gigIndex(kind, id)]!.at]!;
  const out: Stop[] = [];
  if (kind === JOB.RACE) {
    // A loop: out in one direction, round, and home.
    const turn = hash2(city.seed, id, 5) & 7;
    const side = (hash2(city.seed, id, 6) & 1) === 0 ? 1 : 7;
    let last = -1;
    for (let k = 0; k < 4; k++) {
      const n = nodeRound(city, start.x, start.y, 250 + id * 45, turn + side * k);
      if (n !== last) out.push({ x: city.nodes[n]!.x, y: city.nodes[n]!.y });
      last = n;
    }
    out.push({ x: start.x, y: start.y });
  } else {
    // Doors at a fair distance from each other.
    const doors = Object.values(city.places).filter((p) => p.id !== 'lighthouse' && p.id !== 'bandstand' && p.id !== 'factory' && !p.id.startsWith('photo'));
    let x = start.x;
    let y = start.y;
    const used = new Set<string>([start.id]);
    for (let k = 0; k < (kind === JOB.COURIER ? 4 + id : 6); k++) {
      const next = doors
        .filter((p) => !used.has(p.id))
        .map((p) => {
          const d = Math.abs(p.x - x) + Math.abs(p.y - y);
          return { p, d: Math.abs(d - (kind === JOB.COURIER ? 260 + id * 50 : 380)) + (hash2(city.seed + k, id * 40 + p.id.length * 3 + Math.floor(p.x), 8) % 90) };
        })
        .sort((a, b) => a.d - b.d)[0]!.p;
      used.add(next.id);
      out.push({ x: next.x, y: next.y });
      x = next.x;
      y = next.y;
    }
  }
  all.set(key, out);
  return out;
}

/** Seconds a round is given. */
export function parOf(city: City, kind: number, id: number): number {
  const start = city.places[GIGS[gigIndex(kind, id)]!.at]!;
  let x = start.x;
  let y = start.y;
  let len = 0;
  const stops = roundOf(city, kind, id);
  for (const s of stops) {
    len += routeBetween(city, x, y, s.x, s.y).length;
    x = s.x;
    y = s.y;
  }
  return kind === JOB.TAXI ? 0 : Math.round(len / 40 + stops.length * 4 + 8);
}

export function startGig(state: CaperState, city: City, index: number, again: boolean): void {
  const g = GIGS[index]!;
  const at = city.places[g.at]!;
  dropJob(state);
  if (again) {
    calm(state);
    bringTo(state, city, at.ax, at.ay);
  }
  state.job = { ...noJob(), kind: g.kind, id: g.id };
  state.retry.t = 0;
  state.note = { k: NOTE.GO, n: index, t: 0 };
  const mine = state.cars.find((c) => c.id === state.player.car);
  const kind = g.kind === JOB.TAXI ? CAR.TAXI : g.kind === JOB.RACE ? CAR.COUPE : CAR.SCOOTER;
  if (mine === undefined || (g.kind === JOB.TAXI && mine.kind !== CAR.TAXI)) {
    const spot = parkAt(city, at);
    state.cars = state.cars.filter((c) => c.id === state.player.car || c.who === WHO.TRAFFIC || dist(c.x, c.y, spot.x, spot.y) > 16);
    const car = newCar(state, kind, 1, spot.x, spot.y, spot.a, WHO.NONE);
    car.tag = TAG.RIDE;
    state.job.car = car.id;
    if (g.kind === JOB.RACE || again) {
      // Straight into the seat.
      car.who = WHO.PLAYER;
      state.player.car = car.id;
      if (mine !== undefined) mine.who = WHO.NONE;
    }
  }
  if (g.kind === JOB.RACE) {
    const stops = roundOf(city, g.kind, g.id);
    const first = stops[0]!;
    const way = routeBetween(city, at.x, at.y, first.x, first.y);
    const p1 = way.points[1] ?? first;
    const p0 = way.points[0]!;
    const a = Math.abs(p1.x - p0.x) > Math.abs(p1.y - p0.y) ? (p1.x > p0.x ? 0 : 2048) : p1.y > p0.y ? 1024 : 3072;
    const ux = a === 0 ? 1 : a === 2048 ? -1 : 0;
    const uy = a === 1024 ? 1 : a === 3072 ? -1 : 0;
    const me = state.cars.find((c) => c.id === state.player.car)!;
    // The grid: two by two behind the line, the player at the back.
    state.cars = state.cars.filter((c) => c.id === me.id || dist(c.x, c.y, p0.x, p0.y) > 60);
    const grid = (k: number, c: Car): void => {
      const back = 6 + Math.floor(k / 2) * 19;
      const side = k % 2 === 0 ? -5.5 : 5.5;
      c.x = p0.x - ux * back - uy * side;
      c.y = p0.y - uy * back + ux * side;
      c.a = a;
      c.vx = 0;
      c.vy = 0;
    };
    for (let k = 0; k < 3; k++) {
      const r = newCar(state, CAR.COUPE, [1, 3, 6][k]!, 0, 0, a, WHO.RACER);
      r.tag = TAG.RIVAL;
      grid(k, r);
    }
    grid(3, me);
    state.player.x = me.x;
    state.player.y = me.y;
    calm(state);
  } else state.job.left = g.kind === JOB.TAXI ? -1 : parOf(city, g.kind, g.id) * HZ;
  cue(state, 'accept');
}

/** Ends whatever job is on, without a word. */
export function dropJob(state: CaperState): void {
  for (const c of state.cars) {
    if (c.tag === 0) continue;
    c.tag = 0;
    if (c.who === WHO.RACER || c.who === WHO.LIMO) {
      c.who = WHO.LOOSE;
      c.t = 100;
    }
    c.locked = 0;
  }
  state.player.carry = 0;
  state.job = noJob();
}

export function failJob(state: CaperState): void {
  const j = state.job;
  if (j.kind === JOB.NONE) return;
  const stage = j.kind === JOB.MISSION ? j.stage : 0;
  const r = state.retry;
  const again = r.kind === j.kind && r.id === j.id && r.stage === stage;
  state.retry = { kind: j.kind, id: j.id, stage, t: 1500, tries: again ? r.tries + 1 : 1 };
  state.note = { k: NOTE.FAILED, n: 0, t: 0 };
  state.talk.set = -1;
  cue(state, 'fail');
  dropJob(state);
}

/** What a finished job is worth in XP; also the `stats.xp` of its result. */
function report(state: CaperState, xp: number): void {
  emit(state, { type: 'result', outcome: 'win', continues: true, scores: [state.earned], stats: { xp, story: state.story, golden: state.goldenFound } });
}

function finishMission(state: CaperState): void {
  const j = state.job;
  const m = MISSIONS[j.id]!;
  const clean = j.bumps === 0;
  if (clean) award(state, ACH.CLEAN);
  if (j.id === 0) award(state, ACH.FIRST);
  if (j.id === state.story) state.story++;
  progress(state, ACH.STORY, state.story / MISSIONS.length);
  earn(state, m.pay * (clean ? 1.25 : 1));
  state.note = { k: NOTE.DONE, n: Math.round(m.pay * (clean ? 1.25 : 1)), t: 0 };
  cue(state, 'done');
  const outro = m.outro;
  const last = j.id === MISSIONS.length - 1;
  dropJob(state);
  if (last || geese(state) > 0) calm(state);
  if (last) state.note = { k: NOTE.DONE, n: -1, t: 0 };
  speak(state, outro);
  report(state, last ? 200 : 60);
}

/** Ends a side job with a medal: 1 bronze, 2 silver, 3 gold. */
function finishGig(state: CaperState, medal: number, time: number, tips: number): void {
  const j = state.job;
  const i = gigIndex(j.kind, j.id);
  const g = GIGS[i]!;
  state.medals[i] = Math.max(state.medals[i]!, medal);
  if (state.times[i] === 0 || time < state.times[i]!) state.times[i] = time;
  earn(state, g.pay[(medal - 1) as 0 | 1 | 2] + tips);
  state.note = { k: NOTE.MEDAL, n: medal, t: 0 };
  cue(state, 'medal');
  dropJob(state);
  report(state, 10 + medal * 10);
}

function nextStage(state: CaperState, city: City): void {
  state.job.stage++;
  if (stageOf(state) === undefined) finishMission(state);
  else {
    cue(state, 'step');
    beginStage(state, city);
  }
}

/** Steps before the first cruiser comes, when a job calls them. */
const HEAD_START = 200;

/** Points the way: to the ride first when the stage needs it. */
function aim(state: CaperState, x: number, y: number): void {
  state.job.has = 1;
  state.job.x = x;
  state.job.y = y;
}

/** The place in the race, 1 to 4. */
export function racePlace(state: CaperState, city: City): number {
  const stops = roundOf(city, state.job.kind, state.job.id);
  const worth = (at: number, x: number, y: number): number => {
    const s = stops[Math.min(at, stops.length - 1)]!;
    return at * 10_000 - Math.abs(s.x - x) - Math.abs(s.y - y);
  };
  const me = worth(state.job.stage, state.player.x, state.player.y);
  let place = 1;
  for (const c of state.cars) if (c.tag === TAG.RIVAL && (c.role >= stops.length || worth(c.role, c.x, c.y) > me)) place++;
  return place;
}

export function stepJob(state: CaperState, city: City, mine: Car | undefined, knock: Knock): void {
  const j = state.job;
  if (state.retry.t > 0) state.retry.t--;
  if (j.kind === JOB.NONE) return;
  j.t++;
  const p = state.player;
  const speed = mine !== undefined ? speedOf(mine) : Math.sqrt(p.vx * p.vx + p.vy * p.vy);
  if (j.left > 0 && !(j.kind === JOB.RACE && j.t < COUNTDOWN)) {
    j.left--;
    if (j.left <= 600 && j.left % 60 === 0) cue(state, 'tick');
    if (j.left === 0) {
      failJob(state);
      return;
    }
  }
  if (j.kind === JOB.MISSION) stepMission(state, city, mine, speed, knock);
  else if (j.kind === JOB.RACE) stepRace(state, city, mine, knock);
  else stepRound(state, city, mine, speed);
}

function stepMission(state: CaperState, city: City, mine: Car | undefined, speed: number, knock: Knock): void {
  const j = state.job;
  const p = state.player;
  const s = stageOf(state)!;
  const ride = rideOf(state);
  const lost = ride === undefined || ride.wet > 0 || ride.who === WHO.WRECK;
  if (j.car >= 0 && s.k !== STAGE.SHAKE && lost && (s.own === true || s.k === STAGE.RIDE || s.k === STAGE.LOAD)) {
    failJob(state);
    return;
  }
  // The wrong wheels, or none: the way leads back to the right ones.
  // (In an escape any others will do, once those are lost.)
  if (s.own === true && ride !== undefined && !lost && p.car !== ride.id) {
    aim(state, ride.x, ride.y);
    return;
  }
  switch (s.k) {
    case STAGE.RIDE:
      if (ride !== undefined) aim(state, ride.x, ride.y);
      if (ride !== undefined && p.car === ride.id) nextStage(state, city);
      return;
    case STAGE.GO: {
      const at = placeOf(state, city, s.at!);
      aim(state, at.x, at.y);
      if (dist(p.x, p.y, at.x, at.y) < RING && speed < 30) {
        for (let n = 0; n < 5; n++) fx(state, FX.CRUMB, p.x, p.y, (at.ax - p.x) * 2 + n * 4 - 8, (at.ay - p.y) * 2 - n * 3, 30);
        fx(state, FX.RING, at.x, at.y, 0, 0, 24);
        nextStage(state, city);
      }
      return;
    }
    case STAGE.SNAP: {
      const at = placeOf(state, city, s.at!);
      aim(state, at.x, at.y);
      if (dist(p.x, p.y, at.x, at.y) < RING + 2 && speed < 9) {
        j.hold = Math.min(1, j.hold + 1 / 66);
        if (j.hold >= 1) {
          cue(state, 'camera');
          fx(state, FX.RING, at.ax, at.ay, 0, 0, 30);
          nextStage(state, city);
        }
      } else j.hold = Math.max(0, j.hold - 0.03);
      return;
    }
    case STAGE.SHAKE: {
      j.has = 0;
      if (geese(state) === 0) nextStage(state, city);
      return;
    }
    case STAGE.PAINT: {
      const at = placeOf(state, city, 'spa');
      aim(state, at.x, at.y);
      // The spa itself reports (sim-player.ts): `n` is set there.
      if (j.n > 0) nextStage(state, city);
      return;
    }
    case STAGE.LOAD: {
      const at = placeOf(state, city, s.at!);
      if (ride === undefined) return;
      if (p.carry === 0) {
        aim(state, at.ax, at.ay);
        if (mine === undefined && dist(p.x, p.y, at.ax, at.ay) < 9) {
          p.carry = 1;
          cue(state, 'step');
        }
      } else {
        aim(state, ride.x, ride.y);
        if (mine === undefined && dist(p.x, p.y, ride.x, ride.y) < 13) {
          p.carry = 0;
          j.n++;
          for (let n = 0; n < 6; n++) fx(state, FX.CRUMB, ride.x, ride.y, n * 9 - 24, -20 + n * 3, 26);
          cue(state, 'step');
          if (j.n >= s.n!) nextStage(state, city);
        }
      }
      return;
    }
    case STAGE.TAIL: {
      const car = state.cars.find((c) => c.tag === TAG.LIMO);
      const to = placeOf(state, city, s.at!);
      if (car === undefined || car.wet > 0) {
        failJob(state);
        return;
      }
      aim(state, car.x, car.y);
      // Not the shortest way: she looks in at the far end of town first.
      const via = city.places[farthest(city, city.places['lighthouse']!, to)]!;
      const at = car.role === 0 ? via : to;
      if (car.role === 0 && dist(car.x, car.y, via.x, via.y) < 40) car.role = 1;
      moveCar(state, city, car, driveTo(city, car, at.x, at.y, { speed: 50, keep: 5 }));
      wallCar(state, city, car, knock);
      const d = dist(car.x, car.y, p.x, p.y);
      const wrong = j.t > 240 && (d < TAIL_NEAR || d > TAIL_FAR);
      j.hold = clamp(j.hold + (wrong ? 1 / 210 : -1 / 160), 0, 1);
      if (wrong && state.frame % 40 === 0) cue(state, 'tick');
      if (j.hold >= 1) failJob(state);
      else if (car.role === 1 && dist(car.x, car.y, to.x, to.y) < 24) {
        car.who = WHO.NONE;
        car.tag = 0;
        car.vx = 0;
        car.vy = 0;
        nextStage(state, city);
      }
      return;
    }
    default: {
      const car = state.cars.find((c) => c.tag === TAG.LIMO);
      if (car === undefined || car.wet > 0) {
        // It went for a swim: that will do.
        nextStage(state, city);
        return;
      }
      aim(state, car.x, car.y);
      const goal = city.nodes[car.role % city.nodes.length]!;
      if (car.role === 0 || dist(car.x, car.y, goal.x, goal.y) < 30) {
        const rng = createRng(state.rng);
        car.role = 1 + rng.int(city.nodes.length - 1);
      }
      const to = city.nodes[car.role % city.nodes.length]!;
      if (car.t > 0) car.t--;
      const near = dist(car.x, car.y, p.x, p.y);
      moveCar(state, city, car, driveTo(city, car, to.x, to.y, { speed: near < 90 ? 64 + j.n * 5 : 44, keep: 4 }));
      wallCar(state, city, car, knock);
      if (j.n >= s.n!) {
        car.who = WHO.NONE;
        car.tag = 0;
        nextStage(state, city);
      }
    }
  }
}

/** Bread rounds and taxi shifts. */
function stepRound(state: CaperState, city: City, mine: Car | undefined, speed: number): void {
  const j = state.job;
  const p = state.player;
  const stops = roundOf(city, j.kind, j.id);
  const ride = rideOf(state);
  if (j.kind === JOB.TAXI && (mine === undefined || mine.kind !== CAR.TAXI)) {
    if (ride === undefined || ride.wet > 0 || ride.who === WHO.WRECK) failJob(state);
    else aim(state, ride.x, ride.y);
    return;
  }
  const at = stops[j.stage]!;
  aim(state, at.x, at.y);
  if (mine === undefined || dist(p.x, p.y, at.x, at.y) > RING + 1 || speed > (j.kind === JOB.TAXI ? 8 : 34)) return;
  fx(state, FX.RING, at.x, at.y, 0, 0, 24);
  cue(state, 'step');
  if (j.kind === JOB.TAXI) {
    if (j.stage % 2 === 0) {
      // A fare gets in and names a place; the sooner, the better the tip.
      const to = stops[j.stage + 1]!;
      j.left = Math.round((routeBetween(city, at.x, at.y, to.x, to.y).length / 34 + 9) * HZ);
      j.hold = j.left;
    } else {
      const share = j.hold > 0 ? j.left / j.hold : 0;
      j.pay += Math.round(8 + share * 42);
      j.n += share > 0.34 ? 3 : share > 0.16 ? 2 : 1;
      j.left = -1;
    }
    j.stage++;
    if (j.stage >= stops.length) finishGig(state, j.n >= 8 ? 3 : j.n >= 5 ? 2 : 1, j.t, j.pay);
    return;
  }
  for (let n = 0; n < 6; n++) fx(state, FX.CRUMB, p.x, p.y, n * 8 - 20, -26 + n * 4, 26);
  j.stage++;
  if (j.stage < stops.length) return;
  const par = parOf(city, j.kind, j.id) * HZ;
  const share = j.left / par;
  finishGig(state, share > 0.3 ? 3 : share > 0.15 ? 2 : 1, j.t, 0);
}

function stepRace(state: CaperState, city: City, mine: Car | undefined, knock: Knock): void {
  const j = state.job;
  const p = state.player;
  const stops = roundOf(city, j.kind, j.id);
  if (j.t <= COUNTDOWN) {
    if (j.t % 60 === 0) cue(state, j.t === COUNTDOWN ? 'accept' : 'tick');
    const first = stops[0]!;
    aim(state, first.x, first.y);
    if (j.t < COUNTDOWN) return;
  }
  const place = racePlace(state, city);
  let k = 0;
  for (const c of state.cars) {
    if (c.tag !== TAG.RIVAL) continue;
    k++;
    if (c.wet > 0 || c.role >= stops.length) {
      moveCar(state, city, c, { go: -0.5, steer: 0, slide: false, boost: false, align: true });
      wallCar(state, city, c, knock);
      if (c.role >= stops.length && speedOf(c) < 4) {
        c.vx = 0;
        c.vy = 0;
      }
      continue;
    }
    const to = stops[c.role]!;
    // They wait a little for a player who is behind, and hurry when they are.
    const lead = (c.role - j.stage) * 260 + (dist(p.x, p.y, to.x, to.y) - dist(c.x, c.y, to.x, to.y));
    const speed = clamp(86 + k * 3 - lead * 0.05, 62, 104);
    moveCar(state, city, c, driveTo(city, c, to.x, to.y, { speed, keep: (k - 2) * 4, bold: true }));
    wallCar(state, city, c, knock);
    if (dist(c.x, c.y, to.x, to.y) < GATE + 4) c.role++;
  }
  if (mine === undefined) {
    const ride = rideOf(state);
    if (ride !== undefined && ride.wet === 0 && ride.who !== WHO.WRECK) aim(state, ride.x, ride.y);
    else if (j.t > COUNTDOWN + 240) failJob(state);
    return;
  }
  const at = stops[j.stage]!;
  aim(state, at.x, at.y);
  if (dist(p.x, p.y, at.x, at.y) < GATE) {
    fx(state, FX.RING, at.x, at.y, 0, 0, 24);
    cue(state, 'step');
    j.stage++;
    if (j.stage >= stops.length) {
      if (place > 3) failJob(state);
      else finishGig(state, 4 - place, j.t - COUNTDOWN, 0);
    }
  }
}

/** Where the story goes on when no job is in hand. */
export function nextGiver(state: CaperState, city: City): Place | undefined {
  return state.story < MISSIONS.length ? city.places[MISSIONS[state.story]!.at]! : undefined;
}

