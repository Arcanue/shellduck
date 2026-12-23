/**
 * A driver for everyone who is not the player: patrols, racers, the chauffeur, the autopilot.
 *
 * It follows the way by road with one idea: aim at a point a little ahead on the line, farther when
 * faster, and ease off when the line bends. Stuck against something, it backs out and tries again.
 */

import { CARS } from './cars.js';
import { routeBetween } from './city-graph.js';
import type { City } from './city-types.js';
import { CITY_H, CITY_W, T, TILE } from './city-types.js';
import { angleOf, clamp, cosA, sinA, turnTo } from './math.js';
import { forward, type Drive } from './sim-car.js';
import type { Car } from './sim-types.js';

export interface DriveOptions {
  /** Speed it would like, u/s. */
  readonly speed: number;
  /** Straight at the target, not by road. */
  readonly direct?: boolean;
  /** How far right of the line it keeps. */
  readonly keep?: number;
  /** Slides round corners. */
  readonly bold?: boolean;
}

/** Nothing but air between two points (buildings block, water does not). */
export function clearLine(city: City, x0: number, y0: number, x1: number, y1: number): boolean {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const n = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 5);
  for (let i = 1; i < n; i++) {
    const tx = Math.floor((x0 + (dx * i) / n) / TILE);
    const ty = Math.floor((y0 + (dy * i) / n) / TILE);
    if (tx >= 0 && ty >= 0 && tx < CITY_W && ty < CITY_H && city.solid[ty * CITY_W + tx] === 1) return false;
  }
  return true;
}

/** Water within a few units of a line: a driver in a hurry still brakes for that. */
export function wetLine(city: City, x0: number, y0: number, x1: number, y1: number): boolean {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const n = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 5);
  for (let i = 1; i <= n; i++) {
    const tx = Math.floor((x0 + (dx * i) / n) / TILE);
    const ty = Math.floor((y0 + (dy * i) / n) / TILE);
    if (tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H) return true;
    const k = city.kind[ty * CITY_W + tx]!;
    if (k === T.WATER || k === T.POOL) return true;
  }
  return false;
}

/** A point `far` units along a list of corners, and the direction of the line there. */
function pointOn(points: readonly { x: number; y: number }[], far: number): { x: number; y: number; ux: number; uy: number } {
  let left = far;
  let ux = 1;
  let uy = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-6) continue;
    ux = dx / len;
    uy = dy / len;
    if (left <= len) return { x: a.x + ux * left, y: a.y + uy * left, ux, uy };
    left -= len;
  }
  const last = points[points.length - 1]!;
  return { x: last.x, y: last.y, ux, uy };
}

/** What a driver does this step to get to a point. Uses the car's `rev` and `stuck` timers. */
export function driveTo(city: City, c: Car, tx: number, ty: number, o: DriveOptions): Drive {
  const v = forward(c);
  const cos = cosA(c.a);
  const sin = sinA(c.a);
  let ax = tx;
  let ay = ty;
  let want = o.speed;
  if (o.direct !== true) {
    const route = routeBetween(city, c.x, c.y, tx, ty, cos, sin);
    const far = Math.abs(tx - c.x) + Math.abs(ty - c.y);
    // The street ends beside the target: the rest is across the pavement.
    if (far > 14 && route.length > 24) {
      const near = pointOn(route.points, 15 + Math.max(0, v) * 0.18);
      const keep = o.keep ?? 0;
      ax = near.x - near.uy * keep;
      ay = near.y + near.ux * keep;
      // Look where the line goes next: slow for a bend, more for a sharp one.
      const next = pointOn(route.points, 20 + Math.max(0, v) * 0.55);
      const bend = Math.abs(turnTo(c.a, angleOf(next.x - c.x, next.y - c.y)));
      want = Math.min(want, bend > 300 ? Math.max(30, CARS[c.kind]!.top * (1 - Math.min(1, bend / 1100) * 0.72)) : want);
    }
  }
  const off = turnTo(c.a, angleOf(ax - c.x, ay - c.y));
  if (c.rev > 0) {
    c.rev--;
    return { go: -0.9, steer: clamp(-off / 260, -1, 1), slide: false, boost: false, align: false };
  }
  // Wanting to go and not going: back out.
  if (want > 8 && Math.abs(v) < 5) {
    c.stuck++;
    if (c.stuck > 46) {
      c.stuck = 0;
      c.rev = 44;
    }
  } else c.stuck = Math.max(0, c.stuck - 3);
  // Slow vehicles turn tighter: without this a target beside the car is circled for ever.
  if (Math.abs(off) > 950) want = Math.min(want, 15);
  else if (Math.abs(off) > 600) want = Math.min(want, 30);
  const slide = o.bold === true && Math.abs(off) > 420 && v > 52;
  return { go: v < want - 1 ? 1 : v > want + 10 ? -0.8 : v > want ? 0 : 0.4, steer: clamp(off / 170, -1, 1), slide, boost: false, align: Math.abs(off) < 40 };
}
