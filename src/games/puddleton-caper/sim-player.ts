/**
 * The player: at the wheel, on foot, in the water, at a lock.
 *
 * Two ways to drive (module-keymap.ts):
 * - **Hold**: Up goes, Down brakes and then backs up, Left and Right turn while held.
 * - **Cruise**, for terminals that never say when a key comes up: Up and Down pick a gear that stays,
 *   Left and Right turn an eighth per tap. Holding one for longer keeps turning.
 * Both straighten the wheels along the street when nobody steers. On foot, Hold walks while a key is
 * down and Cruise walks on until told otherwise.
 */

import { createRng } from '../../engine/contracts/index.js';
import { CAR, CARS } from './cars.js';
import type { City } from './city-types.js';
import { CITY_H, CITY_W, DISTRICTS, T, TILE } from './city-types.js';
import { angleOf, approach, clamp, cosA, dist, sinA, turnTo, wrap } from './math.js';
import { GIGS, MISSIONS, STAGE } from './missions.js';
import { ACH, HALF_LOAF, LONG_DRIFT, award, progress } from './sim-awards.js';
import { forward, moveCar, runOver, speedOf, wallCar, type Drive, type Knock } from './sim-car.js';
import { cue, fx } from './sim-events.js';
import { COUNTDOWN, stageOf, startGig, startMission } from './sim-jobs.js';
import { addHeat, calm, geese } from './sim-patrol.js';
import { BARK, newPed } from './sim-peds.js';
import { honk } from './sim-traffic.js';
import { earn } from './sim-trade.js';
import { BOOST_REFILL, BOOST_SECONDS, CARJACK_SPEED, DT, DUCK_R, HZ, REACH, SWIM_SPEED, WALK_SPEED } from './sim-tuning.js';
import { BTN, FOLK, FX, JOB, NOTE, PANEL, WHO, type CaperState, type Car } from './sim-types.js';

/** What the use key does right now. */
export const ACT = Object.freeze({ NONE: 0, LOCK: 1, TALK: 2, GIG: 3, MARKET: 4, SPA: 5, GET_IN: 6, GET_OUT: 7 });
export interface Action {
  readonly k: number;
  /** A gig, a district, a car's id; for the spa 1 while a goose is looking. */
  readonly id: number;
}
const NOTHING: Action = Object.freeze({ k: ACT.NONE, id: 0 });

/** What a wash and a new colour cost, and how long nobody may have been looking. */
export const SPA_PRICE = 25;
export const SPA_UNSEEN = 50;
const SPEEDS = [0, 0.36, 0.66, 1] as const;
export const TOP_GEAR = 3;

const near = (p: { x: number; y: number; ax: number; ay: number }, x: number, y: number): boolean => dist(p.x, p.y, x, y) < 13 || dist(p.ax, p.ay, x, y) < 9;

/** What the use key would do. The HUD asks the same question to show the prompt. */
export function actionAt(state: CaperState, city: City): Action {
  if (state.lock.car >= 0) return { k: ACT.LOCK, id: state.lock.car };
  const p = state.player;
  const mine = state.cars.find((c) => c.id === p.car);
  const speed = mine !== undefined ? speedOf(mine) : 0;
  if (p.swim > 0) return NOTHING;
  const free = state.job.kind === JOB.NONE && geese(state) === 0;
  if (speed < 30) {
    if (free && state.story < MISSIONS.length && near(city.places[MISSIONS[state.story]!.at]!, p.x, p.y)) return { k: ACT.TALK, id: state.story };
    if (free && state.story > 0) for (let i = 0; i < GIGS.length; i++) if (near(city.places[GIGS[i]!.at]!, p.x, p.y)) return { k: ACT.GIG, id: i };
    if (mine !== undefined) for (const id of ['spa', 'spa-2']) if (near(city.places[id]!, p.x, p.y)) return { k: ACT.SPA, id: geese(state) > 0 && state.heat.unseen < SPA_UNSEEN ? 1 : 0 };
    if (geese(state) === 0 && (state.job.kind === JOB.NONE || state.job.kind === JOB.MISSION)) for (let d = 0; d < DISTRICTS; d++) if (near(city.places[`market-${d}`]!, p.x, p.y)) return { k: ACT.MARKET, id: d };
  }
  if (mine === undefined) {
    const c = carInReach(state);
    return c === undefined ? NOTHING : { k: ACT.GET_IN, id: c.id };
  }
  return speed < 44 ? { k: ACT.GET_OUT, id: mine.id } : NOTHING;
}

/** The nearest vehicle a duck could get into; the job's own goes first. */
export function carInReach(state: CaperState): Car | undefined {
  const p = state.player;
  let best: Car | undefined;
  let far = Infinity;
  for (const c of state.cars) {
    if (c.wet > 0 || c.who === WHO.WRECK || c.who === WHO.PLAYER || c.who === WHO.LIMO || c.who === WHO.RACER) continue;
    if (c.who !== WHO.NONE && speedOf(c) > CARJACK_SPEED) continue;
    // From the nearest point of its side.
    const cos = cosA(c.a);
    const sin = sinA(c.a);
    const half = CARS[c.kind]!.len / 2;
    const f = clamp((p.x - c.x) * cos + (p.y - c.y) * sin, -half, half);
    const d = dist(p.x, p.y, c.x + cos * f, c.y + sin * f) - (c.id === state.job.car ? 6 : 0);
    if (d < REACH - 4 && d < far) {
      far = d;
      best = c;
    }
  }
  return best;
}

export function getIn(state: CaperState, c: Car): void {
  const p = state.player;
  const rng = createRng(state.rng);
  if (c.who !== WHO.NONE) {
    // The driver hops out on the far side, and has something to say.
    const side = (p.x - c.x) * -sinA(c.a) + (p.y - c.y) * cosA(c.a) > 0 ? -1 : 1;
    const goose = c.kind === CAR.CRUISER;
    const d = newPed(state, goose ? 3 : rng.int(6), c.x - sinA(c.a) * side * 8, c.y + cosA(c.a) * side * 8);
    d.mode = FOLK.FIST;
    d.t = 170;
    d.say = goose ? BARK.HEY : c.kind === CAR.VAN && rng.int(2) === 0 ? BARK.MY_VAN : BARK.BRING_BACK;
    addHeat(state, goose ? 1.1 : state.heat.unseen < 60 && geese(state) > 0 ? 0.5 : 0.34);
  } else if (c.spot >= 0) {
    if (!state.taken.includes(c.spot)) state.taken.push(c.spot);
    addHeat(state, 0.12);
  }
  c.who = WHO.PLAYER;
  c.spot = -1;
  c.rev = 0;
  c.stuck = 0;
  p.car = c.id;
  p.hop = 12;
  p.carry = 0;
  state.gear = 0;
  state.goalA = -1;
  state.walk = -1;
  state.held = 0;
  cue(state, 'door');
}

export function getOut(state: CaperState, city: City, c: Car): void {
  const p = state.player;
  const spec = CARS[c.kind]!;
  c.who = c.hp <= 0 ? WHO.WRECK : WHO.NONE;
  p.car = -1;
  p.hop = 12;
  state.gear = 0;
  state.goalA = -1;
  state.walk = -1;
  // The first side with room.
  const r = spec.wid / 2 + DUCK_R + 1.5;
  const l = spec.len / 2 + DUCK_R + 1.5;
  for (const [f, s] of [[0, -r], [0, r], [-l, 0], [l, 0]] as const) {
    const x = c.x + cosA(c.a) * f - sinA(c.a) * s;
    const y = c.y + sinA(c.a) * f + cosA(c.a) * s;
    if (solid(city, x, y) === 0) {
      p.x = x;
      p.y = y;
      break;
    }
  }
  p.a = wrap(c.a + 3072);
  p.vx = 0;
  p.vy = 0;
  cue(state, 'door');
}

const solid = (city: City, x: number, y: number): number => {
  const tx = Math.floor(x / TILE);
  const ty = Math.floor(y / TILE);
  return tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H ? 2 : city.solid[ty * CITY_W + tx]!;
};

// ─── The lock ────────────────────────────────────────────────────────────────────────────────────

function newPin(state: CaperState): void {
  const rng = createRng(state.rng);
  const l = state.lock;
  l.half = 0.13 - l.pin * 0.02;
  l.notch = 0.24 + rng.int(53) / 100;
}

function openLock(state: CaperState, c: Car): void {
  state.lock = { car: c.id, pin: 0, pins: 3, at: 0, way: 1, notch: 0.5, half: 0.13, tries: 3 };
  newPin(state);
  cue(state, 'pin');
}

function stepLock(state: CaperState, press: boolean): void {
  const l = state.lock;
  const c = state.cars.find((k) => k.id === l.car);
  // Farther off than `carInReach` ever offers it: the car was pushed away.
  if (c === undefined || dist(c.x, c.y, state.player.x, state.player.y) > REACH + CARS[c.kind]!.len / 2 + 8) {
    l.car = -1;
    return;
  }
  l.at += (l.way * (0.95 + l.pin * 0.28)) / HZ;
  if (l.at >= 1 || l.at <= 0) {
    l.at = clamp(l.at, 0, 1);
    l.way = -l.way;
  }
  if (!press) return;
  if (Math.abs(l.at - l.notch) <= l.half) {
    l.pin++;
    if (l.pin >= l.pins) {
      l.car = -1;
      c.locked = 0;
      cue(state, 'open');
      getIn(state, c);
      return;
    }
    cue(state, 'pin');
    newPin(state);
    return;
  }
  l.tries--;
  cue(state, 'slip');
  if (l.tries <= 0) {
    // The alarm. It opens all the same: loudly.
    l.car = -1;
    c.locked = 0;
    honk(state, c);
    addHeat(state, 1);
    getIn(state, c);
  }
}

// ─── One step ────────────────────────────────────────────────────────────────────────────────────

/** Turns input bits into what a driver does. */
function wheel(state: CaperState, c: Car, b: number, pressed: number): Drive {
  const p = state.player;
  const v = forward(c);
  const slide = (b & BTN.BRAKE) !== 0;
  const wants = (b & BTN.BOOST) !== 0 && p.boost > 0.02;
  let go: number;
  let steer = ((b & BTN.RIGHT) !== 0 ? 1 : 0) - ((b & BTN.LEFT) !== 0 ? 1 : 0);
  if ((b & BTN.CRUISE) === 0) {
    go = (b & BTN.UP) !== 0 ? 1 : (b & BTN.DOWN) !== 0 ? -1 : 0;
    if (wants && go === 0 && !slide) go = 1;
    // Turning the wheel takes a moment: tiny taps make tiny corrections.
    state.held = steer === 0 ? 0 : Math.min(12, state.held + 1);
    steer *= 0.45 + (state.held / 12) * 0.55;
    state.goalA = -1;
  } else {
    if ((pressed & BTN.TAP_UP) !== 0) state.gear = Math.min(TOP_GEAR, state.gear + 1);
    if ((pressed & BTN.TAP_DOWN) !== 0) state.gear = Math.max(-1, state.gear - 1);
    if ((pressed & BTN.STOP) !== 0) state.gear = 0;
    const tap = ((pressed & BTN.TAP_RIGHT) !== 0 ? 1 : 0) - ((pressed & BTN.TAP_LEFT) !== 0 ? 1 : 0);
    if (tap !== 0) {
      // From the eighth it is nearest to, one eighth on.
      const from = state.goalA >= 0 ? state.goalA : Math.round(c.a / 512) * 512;
      state.goalA = wrap(from + tap * 512);
      state.held = 0;
    }
    state.held = steer === 0 ? 0 : state.held + 1;
    if (state.held > 34) state.goalA = -1;
    else if (state.goalA >= 0) {
      const off = turnTo(c.a, state.goalA);
      if (Math.abs(off) < 30) {
        steer = 0;
        c.a = wrap(c.a + off);
        // Straight along the street already: the street takes over.
        if (state.goalA % 1024 === 0) state.goalA = -1;
      } else steer = clamp(off / 150, -1, 1);
    } else steer = 0;
    const top = CARS[c.kind]!.top * (wants ? 1.3 : 1);
    if (state.gear < 0) go = -1;
    else if (state.gear === 0) go = v > 3 ? -0.8 : v < -3 ? 1 : 0;
    else {
      const want = top * SPEEDS[state.gear]!;
      go = v < want - 1 ? 1 : v > want + 5 ? -0.6 : 0.3;
    }
    // Into a corner a careful duck lifts its foot.
    if (Math.abs(steer) > 0.9 && v > 62 && !slide) go = Math.min(go, -0.35);
  }
  const boost = wants && go > 0 && !slide;
  if (boost) {
    p.boost = Math.max(0, p.boost - DT / BOOST_SECONDS);
    if ((pressed & BTN.BOOST) !== 0) cue(state, 'boost');
    if (state.frame % 3 === 0) fx(state, FX.DUST, c.x - cosA(c.a) * 7, c.y - sinA(c.a) * 7, -c.vx * 0.2, -c.vy * 0.2, 16);
  } else p.boost = Math.min(1, p.boost + DT / BOOST_REFILL);
  return { go, steer, slide, boost, align: true };
}

export function stepPlayer(state: CaperState, city: City, b: number, pressed: number, knock: Knock): void {
  const p = state.player;
  if (p.hop > 0) p.hop--;
  if ((b & BTN.RESET) !== 0) {
    state.gear = 0;
    state.goalA = -1;
    state.walk = -1;
    state.held = 0;
  }
  const use = (pressed & BTN.USE) !== 0;
  if (state.lock.car >= 0) {
    if ((pressed & (BTN.BACK | BTN.TAP_DOWN)) !== 0) state.lock.car = -1;
    else {
      stepLock(state, use || (pressed & BTN.BRAKE) !== 0);
      p.vx = 0;
      p.vy = 0;
      return;
    }
  } else if (use && p.hop === 0) act(state, city);

  const mine = state.cars.find((c) => c.id === p.car);
  if (mine === undefined) {
    p.car = -1;
    p.drift = 0;
    walk(state, city, b, pressed);
  } else {
    const held = state.job.kind === JOB.RACE && state.job.t < COUNTDOWN;
    const slide = moveCar(state, city, mine, held ? { go: 0, steer: 0, slide: true, boost: false, align: false } : wheel(state, mine, b, pressed));
    if (slide > 20 && speedOf(mine) > 34) {
      if (p.drift === 8) cue(state, 'skid');
      p.drift++;
      if (p.drift === LONG_DRIFT) award(state, ACH.DRIFT);
    } else if (p.drift > 0) p.drift = mine.slip > 0 ? p.drift : 0;
    wallCar(state, city, mine, knock);
    if (knock.hit > 24) {
      cue(state, 'crash');
      state.job.bumps++;
      if (state.goalA >= 0) state.goalA = -1;
    }
    if (runOver(state, city, mine)) state.job.bumps++;
    p.x = mine.x;
    p.y = mine.y;
    p.a = mine.a;
    // Nobody breaks Nana's scooter while learning to ride it.
    if (state.story === 0 && mine.id === state.job.car) mine.hp = Math.max(mine.hp, CARS[mine.kind]!.hp * 0.4);
    if ((pressed & BTN.HONK) !== 0) {
      honk(state, mine);
      if (mine.kind === CAR.CRUISER) award(state, ACH.COVER);
    }
    if (mine.wet > 0) {
      // Ducks float.
      mine.who = WHO.NONE;
      p.car = -1;
      p.swim = 1;
      p.vx = mine.vx * 0.3;
      p.vy = mine.vy * 0.3;
      state.gear = 0;
      state.walk = -1;
    } else if (mine.hp <= 0) getOut(state, city, mine);
  }

  // Golden Crumbs.
  const reach = p.car >= 0 ? 8.5 : 5;
  for (let i = 0; i < city.crumbs.length; i++) {
    const c = city.crumbs[i]!;
    if (state.golden[i] === 1 || Math.abs(c.x - p.x) > reach || Math.abs(c.y - p.y) > reach) continue;
    state.golden[i] = 1;
    state.goldenFound++;
    earn(state, 15);
    state.note = { k: NOTE.GOLD, n: state.goldenFound, t: 0 };
    fx(state, FX.RING, c.x, c.y, 0, 0, 30);
    cue(state, 'golden');
    progress(state, ACH.GOLDEN, state.goldenFound / HALF_LOAF);
  }
}

function unwedge(city: City, p: { x: number; y: number }): void {
  for (let r = 1; r <= 24; r++) {
    for (let i = 0; i < 16; i++) {
      const x = p.x + cosA(i * 256) * r;
      const y = p.y + sinA(i * 256) * r;
      if (!free(city, x, y)) continue;
      p.x = x;
      p.y = y;
      return;
    }
  }
}

function walk(state: CaperState, city: City, b: number, pressed: number): void {
  const p = state.player;
  let mx: number;
  let my: number;
  if ((b & BTN.CRUISE) !== 0) {
    // A tap sets off that way; the same tap again, or Stop, stands still.
    const tap = (pressed & BTN.TAP_RIGHT) !== 0 ? 0 : (pressed & BTN.TAP_DOWN) !== 0 ? 1 : (pressed & BTN.TAP_LEFT) !== 0 ? 2 : (pressed & BTN.TAP_UP) !== 0 ? 3 : -1;
    if (tap >= 0) state.walk = tap === state.walk ? -1 : tap;
    if ((pressed & BTN.STOP) !== 0) state.walk = -1;
    mx = state.walk === 0 ? 1 : state.walk === 2 ? -1 : 0;
    my = state.walk === 1 ? 1 : state.walk === 3 ? -1 : 0;
  } else {
    mx = ((b & BTN.RIGHT) !== 0 ? 1 : 0) - ((b & BTN.LEFT) !== 0 ? 1 : 0);
    my = ((b & BTN.DOWN) !== 0 ? 1 : 0) - ((b & BTN.UP) !== 0 ? 1 : 0);
  }
  const k = kindOf(city, p.x, p.y);
  const wasWet = p.swim > 0;
  if (k === T.WATER || k === T.POOL) p.swim++;
  else p.swim = 0;
  if (p.swim === 1 && !wasWet) {
    cue(state, 'splash');
    fx(state, FX.SPLASH, p.x, p.y, 0, 0, 24);
  }
  const top = (p.swim > 0 ? SWIM_SPEED : WALK_SPEED) * (p.carry > 0 ? 0.8 : 1) * ((b & BTN.BOOST) !== 0 ? 1.25 : 1);
  const n = mx !== 0 && my !== 0 ? 0.7071 : 1;
  const accel = p.swim > 0 ? 3 : 7;
  p.vx = approach(p.vx, mx * n * top, accel);
  p.vy = approach(p.vy, my * n * top, accel);
  if (mx !== 0 || my !== 0) {
    p.a = angleOf(mx, my);
    p.gait++;
  } else p.gait = 0;
  // Squeezed into a wall (between it and a car): out to the nearest open spot, or no key would move him.
  if (!free(city, p.x, p.y)) unwedge(city, p);
  // One axis at a time: walls are slid along.
  const x = p.x + p.vx * DT;
  if (free(city, x, p.y)) p.x = x;
  else p.vx = 0;
  const y = p.y + p.vy * DT;
  if (free(city, p.x, y)) p.y = y;
  else p.vy = 0;
  // Vehicles are solid to a duck.
  for (const c of state.cars) {
    if (c.wet > 0 || Math.abs(c.x - p.x) > 14 || Math.abs(c.y - p.y) > 14) continue;
    const spec = CARS[c.kind]!;
    const cos = cosA(c.a);
    const sin = sinA(c.a);
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    const f = dx * cos + dy * sin;
    const l = -dx * sin + dy * cos;
    const lx = spec.len / 2 + DUCK_R;
    const ly = spec.wid / 2 + DUCK_R;
    if (Math.abs(f) >= lx || Math.abs(l) >= ly) continue;
    // Out by the nearer side.
    let nx: number;
    let ny: number;
    if (ly - Math.abs(l) < lx - Math.abs(f)) {
      const o = (l < 0 ? -ly : ly) - l;
      nx = p.x - sin * o;
      ny = p.y + cos * o;
    } else {
      const o = (f < 0 ? -lx : lx) - f;
      nx = p.x + cos * o;
      ny = p.y + sin * o;
    }
    if (free(city, nx, ny)) {
      p.x = nx;
      p.y = ny;
    }
  }
}

const kindOf = (city: City, x: number, y: number): number => {
  const tx = Math.floor(x / TILE);
  const ty = Math.floor(y / TILE);
  return tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H ? T.WATER : city.kind[ty * CITY_W + tx]!;
};

/** Room for a duck: no building within its radius, and still inside the map. */
function free(city: City, x: number, y: number): boolean {
  if (x < 20 || y < 20 || x > CITY_W * TILE - 20 || y > CITY_H * TILE - 20) return false;
  for (const [ox, oy] of [[-DUCK_R, -DUCK_R], [DUCK_R, -DUCK_R], [-DUCK_R, DUCK_R], [DUCK_R, DUCK_R]] as const) if (solid(city, x + ox, y + oy) === 1) return false;
  return true;
}

/** The use key. */
function act(state: CaperState, city: City): void {
  const a = actionAt(state, city);
  switch (a.k) {
    case ACT.TALK:
      startMission(state, city, a.id, false);
      break;
    case ACT.GIG:
      startGig(state, city, a.id, false);
      break;
    case ACT.MARKET:
      state.panel = PANEL.MARKET;
      state.sel = 0;
      state.visit = 0;
      state.district = a.id;
      cue(state, 'talk');
      break;
    case ACT.SPA:
      if (a.id === 0) spa(state);
      else cue(state, 'deny');
      break;
    case ACT.GET_IN: {
      const c = state.cars.find((k) => k.id === a.id)!;
      if (c.locked === 1) openLock(state, c);
      else getIn(state, c);
      break;
    }
    case ACT.GET_OUT:
      getOut(state, city, state.cars.find((k) => k.id === a.id)!);
      break;
    default:
  }
}

/** The Pond Spa: a bath, a new colour, no more geese. On the house when a job sends you. */
function spa(state: CaperState): void {
  const c = state.cars.find((k) => k.id === state.player.car);
  if (c === undefined) return;
  const job = stageOf(state)?.k === STAGE.PAINT && c.id === state.job.car;
  if (!job) {
    if (state.crumbs < SPA_PRICE) {
      cue(state, 'deny');
      return;
    }
    state.crumbs -= SPA_PRICE;
  }
  const rng = createRng(state.rng);
  // Any colour but the one it has.
  const next = 8 + rng.int(8);
  c.paint = next === c.paint ? 8 + ((next - 7) % 8) : next;
  c.hp = CARS[c.kind]!.hp;
  c.vx = 0;
  c.vy = 0;
  calm(state, true);
  if (job) state.job.n = 1;
  for (let n = 0; n < 16; n++) fx(state, FX.SPLASH, c.x + ((n * 7) % 17) - 8, c.y + ((n * 5) % 13) - 6, 0, 0, 20 + n * 2);
  cue(state, 'spray');
}
