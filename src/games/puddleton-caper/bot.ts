/**
 * The autopilot: plays the story from wherever the state stands. Tests use it to prove that every
 * job can be finished in every city, the golden replays record it, and the preview borrows its
 * driving.
 *
 * It has no memory: each step it reads the state and decides again. What needs a memory (backing out
 * of a corner) is taken from the frame count: stuck, it reverses for part of every couple of seconds.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { CARS } from './cars.js';
import { cityOf } from './city.js';
import type { City } from './city-types.js';
import { CITY_H, CITY_W, T, TILE } from './city-types.js';
import { nearestRoad, routeBetween } from './city-graph.js';
import { angleOf, clamp, cosA, dist, sinA, turnTo } from './math.js';
import { MISSIONS, STAGE } from './missions.js';
import { forward, speedOf } from './sim-car.js';
import { clearLine, driveTo, wetLine } from './sim-driver.js';
import { COUNTDOWN, TAG, TAIL_FAR, stageOf } from './sim-jobs.js';
import { geese } from './sim-patrol.js';
import { ACT, SPA_PRICE, actionAt } from './sim-player.js';
import { BTN, JOB, MODE, PANEL, WHO, type CaperInput, type CaperState, type Car } from './sim-types.js';

const press = (state: CaperState, bit: number): number => ((state.prev & bit) !== 0 ? 0 : bit);

/** Where the bot wants to be: the job's mark, or the next giver. */
export function botGoal(state: CaperState, city: City): { x: number; y: number; near: number } | undefined {
  const j = state.job;
  if (j.kind === JOB.NONE) {
    if (state.story >= MISSIONS.length) return undefined;
    const p = city.places[MISSIONS[state.story]!.at]!;
    return { x: p.x, y: p.y, near: 9 };
  }
  // Geese to lose and wheels to do it with: the Pond Spa, when there is money for it.
  const hunted = geese(state) > 0 && state.heat.unseen < 80;
  if (stageOf(state)?.k === STAGE.PAINT && hunted) return away(state, city);
  if (stageOf(state)?.k === STAGE.SHAKE) {
    if (hunted) return away(state, city);
    if (state.crumbs >= SPA_PRICE && state.player.car >= 0) {
      const a = city.places['spa']!;
      const b = city.places['spa-2']!;
      const at = dist(a.x, a.y, state.player.x, state.player.y) < dist(b.x, b.y, state.player.x, state.player.y) ? a : b;
      return { x: at.x, y: at.y, near: 9 };
    }
    return away(state, city);
  }
  return j.has === 1 ? { x: j.x, y: j.y, near: stageOf(state)?.k === STAGE.SNAP ? 12 : 7 } : undefined;
}

/** Of the crossings some way off, one that lies ahead and that no cruiser is nearer to. */
function away(state: CaperState, city: City): { x: number; y: number; near: number } {
  const p = state.player;
  const mine = state.cars.find((c) => c.id === p.car);
  const ux = mine !== undefined ? cosA(mine.a) : 0;
  const uy = mine !== undefined ? sinA(mine.a) : 0;
  let best = 0;
  let score = -Infinity;
  for (let i = 0; i < city.nodes.length; i++) {
    const n = city.nodes[i]!;
    const d = dist(n.x, n.y, p.x, p.y);
    if (d < 160 || d > 460) continue;
    let safe = 300;
    for (const c of state.cars) if (c.who === WHO.PATROL && c.wet === 0) safe = Math.min(safe, dist(n.x, n.y, c.x, c.y) - d * 0.4);
    // Turning round means driving into them.
    const worth = safe + (((n.x - p.x) * ux + (n.y - p.y) * uy) / d) * 220;
    if (worth > score) {
      score = worth;
      best = i;
    }
  }
  return { x: city.nodes[best]!.x, y: city.nodes[best]!.y, near: 0 };
}

export function caperBot(state: CaperState, _player: number, _level: BotLevel, _rng: Rng): CaperInput | null {
  const city = cityOf(state.seed);
  if (state.mode === MODE.READY) return { b: state.modeT > 30 ? press(state, BTN.USE) : 0 };
  if (state.mode === MODE.PAUSED) return { b: press(state, BTN.PAUSE) };
  if (state.mode === MODE.NABBED) return { b: 0 };
  if (state.panel !== PANEL.NONE) return { b: press(state, BTN.BACK) };
  if (state.lock.car >= 0) {
    const l = state.lock;
    return { b: Math.abs(l.at - l.notch) < l.half * 0.5 ? press(state, BTN.USE) : 0 };
  }
  if (state.job.kind === JOB.NONE && state.retry.t > 0) return { b: press(state, BTN.RETRY) };
  const goal = botGoal(state, city);
  if (goal === undefined) return { b: 0 };
  const p = state.player;
  const mine = state.cars.find((c) => c.id === p.car);
  return { b: mine === undefined ? onFoot(state, city, goal) : driving(state, city, mine, goal) };
}

function driving(state: CaperState, city: City, mine: Car, goal: { x: number; y: number; near: number }): number {
  const j = state.job;
  const stage = stageOf(state);
  const d = dist(mine.x, mine.y, goal.x, goal.y);
  const speed = speedOf(mine);
  const action = actionAt(state, city);
  // Something to do here?
  const wantsOut = (stage?.k === STAGE.LOAD && d < 40) || (j.kind === JOB.MISSION && j.car >= 0 && j.car !== mine.id && stage?.k !== STAGE.SHAKE && (stage?.own === true || stage?.k === STAGE.RIDE) && d < 26);
  if (stage?.k === STAGE.LOAD && speed > 4) return BTN.DOWN;
  if (d < 13 || wantsOut) {
    if (action.k === ACT.TALK || action.k === ACT.SPA) return press(state, BTN.USE);
    if (wantsOut && speed < 12) return action.k === ACT.GET_OUT ? press(state, BTN.USE) : 0;
    if (forward(mine) > 3) return BTN.DOWN;
    if (d < goal.near) return 0;
  }
  if (j.kind === JOB.RACE && j.t < COUNTDOWN) return 0;

  // As fast as the end of the way allows.
  const top = CARS[mine.kind]!.top;
  let want = Math.min(top, 24 + d * 0.9);
  let target = goal;
  if (stage?.k === STAGE.TAIL) {
    want = clamp((d - 70) * 1.2 + 44, 0, 84);
    if (d > TAIL_FAR * 0.7) want = top;
  } else if (stage?.k === STAGE.RAM) {
    // Aim where the limousine will be.
    const car = state.cars.find((c) => c.tag === TAG.LIMO);
    want = top;
    if (car !== undefined && d < 90) target = { x: car.x + car.vx * 0.35, y: car.y + car.vy * 0.35, near: 0 };
  }
  // Backing out of a corner: for a while of every two seconds, when hardly moving.
  const probe: Car = { ...mine };
  const phase = state.frame % 150;
  const direct = (d < 60 && clearLine(city, mine.x, mine.y, target.x, target.y) && !wetLine(city, mine.x, mine.y, target.x, target.y)) || offRoad(city, mine);
  // Which side of the street is freer? The right one, unless somebody dawdles there.
  const right = gapAhead(state, mine, 0);
  const left = right.gap < 60 ? gapAhead(state, mine, -11) : right;
  const over = stage?.k !== STAGE.RAM && right.gap < 46 && left.gap > right.gap + 24;
  const gap = over ? left : right;
  if (stage?.k !== STAGE.RAM) want = Math.min(want, Math.max(gap.gap < 5 ? 0 : 14, gap.speed + (gap.gap - 7) * 1.5));
  const o = driveTo(city, probe, target.x, target.y, { speed: want, keep: over ? -5 : 5, direct });
  const stuck = Math.abs(forward(mine)) < 7 && want > 10;
  // Nose to nose with somebody: one of the two has to back up.
  if (gap.gap < 8 && Math.abs(gap.speed) < 3 && speed < 4 && state.frame % 420 < 80) return BTN.DOWN | (state.frame % 840 < 420 ? BTN.LEFT : BTN.RIGHT);
  // Geese all round: out of there at once, whichever way is open.
  if (state.heat.nab > 8 && forward(mine) < 20) return (Math.floor(state.heat.nab / 34) % 2 === 0 ? BTN.DOWN : BTN.UP) | (phase < 75 ? BTN.LEFT : BTN.RIGHT) | BTN.BOOST;
  if ((stuck && phase < 60) || (forward(mine) < -1 && phase < 60)) return BTN.DOWN | (o.steer > 0.1 ? BTN.LEFT : o.steer < -0.1 ? BTN.RIGHT : 0);
  let b = o.go > 0.2 ? BTN.UP : o.go < -0.2 ? BTN.DOWN : 0;
  if (o.steer > 0.12) b |= BTN.RIGHT;
  else if (o.steer < -0.12) b |= BTN.LEFT;
  if (o.go > 0.5 && want >= top && Math.abs(o.steer) < 0.2 && geese(state) > 0 && state.player.boost > 0.3) b |= BTN.BOOST;
  return b;
}

/** The nearest vehicle ahead in a strip `aside` units to the right: how far, and how fast it is going the same way. */
function gapAhead(state: CaperState, mine: Car, aside: number): { gap: number; speed: number } {
  const cos = cosA(mine.a);
  const sin = sinA(mine.a);
  let gap = 200;
  let speed = 0;
  for (const c of state.cars) {
    if (c.id === mine.id || c.wet > 0) continue;
    const dx = c.x - mine.x;
    const dy = c.y - mine.y;
    const f = dx * cos + dy * sin - (CARS[c.kind]!.len + CARS[mine.kind]!.len) / 2;
    if (f < -6 || f > gap || Math.abs(-dx * sin + dy * cos - aside) > 6.4) continue;
    gap = Math.max(0, f);
    speed = c.vx * cos + c.vy * sin;
  }
  return { gap, speed };
}

/** Standing in a yard or on a pavement: straight for the street first. */
function offRoad(city: City, c: Car): boolean {
  const k = city.kind[Math.floor(c.y / TILE) * CITY_W + Math.floor(c.x / TILE)];
  if (k === T.ROAD || k === T.BRIDGE) return false;
  const at = nearestRoad(city, c.x, c.y);
  return at.off > 40;
}

/** Walks: straight when the way is clear, else along the streets, feeling round corners. */
/** Does the way from a to b cross a car, `room` to spare on every side? */
function crossesCar(c: Car, ax: number, ay: number, bx: number, by: number, room: number): boolean {
  const cos = cosA(c.a);
  const sin = sinA(c.a);
  const half = [CARS[c.kind]!.len / 2 + room, CARS[c.kind]!.wid / 2 + room];
  const from = [(ax - c.x) * cos + (ay - c.y) * sin, (ay - c.y) * cos - (ax - c.x) * sin];
  const to = [(bx - c.x) * cos + (by - c.y) * sin, (by - c.y) * cos - (bx - c.x) * sin];
  let t0 = 0;
  let t1 = 1;
  for (let k = 0; k < 2; k++) {
    const d = to[k]! - from[k]!;
    if (Math.abs(d) < 1e-6) {
      if (Math.abs(from[k]!) > half[k]!) return false;
      continue;
    }
    const u = (-half[k]! - from[k]!) / d;
    const v = (half[k]! - from[k]!) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
  }
  return t0 < t1;
}

/** A parked car in the way of somebody on foot: the corner of it to make for. */
function roundCar(state: CaperState, city: City, x: number, y: number, tx: number, ty: number): { x: number; y: number } | undefined {
  for (const c of state.cars) {
    const d = dist(c.x, c.y, x, y);
    if (d > 40 || c.wet > 0 || speedOf(c) > 5 || c.id === state.job.car || dist(c.x, c.y, tx, ty) < 3 || !crossesCar(c, x, y, tx, ty, 2.5)) continue;
    let best: { x: number; y: number } | undefined;
    let least = Infinity;
    for (const [i, j] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      const u = i * (CARS[c.kind]!.len / 2 + 6);
      const v = j * (CARS[c.kind]!.wid / 2 + 6);
      const at = { x: c.x + cosA(c.a) * u - sinA(c.a) * v, y: c.y + sinA(c.a) * u + cosA(c.a) * v };
      if (dist(at.x, at.y, x, y) < 2 || crossesCar(c, x, y, at.x, at.y, 2.5) || !clearLine(city, x, y, at.x, at.y)) continue;
      const way = dist(x, y, at.x, at.y) + dist(at.x, at.y, tx, ty);
      if (way < least) {
        least = way;
        best = at;
      }
    }
    if (best !== undefined) return best;
  }
  return undefined;
}

function onFoot(state: CaperState, city: City, goal: { x: number; y: number; near: number }): number {
  const p = state.player;
  const action = actionAt(state, city);
  const j = state.job;
  if (action.k === ACT.TALK) return press(state, BTN.USE);
  const d = dist(p.x, p.y, goal.x, goal.y);
  if (d < Math.max(3, goal.near - 3)) return 0;
  if (action.k === ACT.GET_IN && p.hop === 0) {
    const c = state.cars.find((k) => k.id === action.id)!;
    const loading = stageOf(state)?.k === STAGE.LOAD;
    // Its own ride, or any wheels when the way is long.
    if (!loading && (c.id === j.car || (d > 150 && c.locked === 0 && c.who !== WHO.PATROL && c.who !== WHO.BLOCK))) return press(state, BTN.USE);
  }
  let tx = goal.x;
  let ty = goal.y;
  if (d > 130 && j.kind !== JOB.NONE ? stageOf(state)?.k !== STAGE.RIDE : d > 130) {
    // Far to go: to the nearest parked car first.
    let best = Infinity;
    for (const c of state.cars) {
      if (c.who !== WHO.NONE || c.locked === 1 || c.wet > 0) continue;
      const e = dist(p.x, p.y, c.x, c.y);
      if (e < best && e < 150) {
        best = e;
        tx = c.x;
        ty = c.y;
      }
    }
  }
  const route = clearLine(city, p.x, p.y, tx, ty) ? undefined : routeBetween(city, p.x, p.y, tx, ty);
  if (route !== undefined) {
    // The farthest corner in plain sight.
    let k = 0;
    for (let i = 0; i < Math.min(5, route.points.length); i++) if (clearLine(city, p.x, p.y, route.points[i]!.x, route.points[i]!.y)) k = i;
    tx = route.points[k]!.x;
    ty = route.points[k]!.y;
  }
  const beside = roundCar(state, city, p.x, p.y, tx, ty);
  if (beside !== undefined) {
    tx = beside.x;
    ty = beside.y;
  }
  let a = angleOf(tx - p.x, ty - p.y);
  // Walking into something: sidle, one way and then the other.
  const slow = Math.abs(p.vx) + Math.abs(p.vy) < 8 && p.gait > 20;
  const phase = Math.floor(state.frame / 40) % 4;
  if (slow || (p.gait > 0 && blockedAhead(city, state, a))) a += phase < 2 ? 1024 : -1024;
  const dx = cosA(a);
  const dy = sinA(a);
  return (dx > 0.38 ? BTN.RIGHT : dx < -0.38 ? BTN.LEFT : 0) | (dy > 0.38 ? BTN.DOWN : dy < -0.38 ? BTN.UP : 0);
}

function blockedAhead(city: City, state: CaperState, a: number): boolean {
  const p = state.player;
  const x = p.x + cosA(a) * 6;
  const y = p.y + sinA(a) * 6;
  const tx = Math.floor(x / TILE);
  const ty = Math.floor(y / TILE);
  if (tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H || city.solid[ty * CITY_W + tx] === 1) return true;
  return state.cars.some((c) => c.id !== state.job.car && c.wet === 0 && dist(c.x, c.y, x, y) < 7 && Math.abs(turnTo(a, angleOf(c.x - p.x, c.y - p.y))) < 700);
}
