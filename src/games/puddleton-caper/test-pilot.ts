/**
 * A pilot for the pty test: it reads the debug line of `dev-play.ts --debug` off the screen (where
 * the player is and which way he looks, where the job wants him) and taps the keys of the Cruise
 * scheme, one at a time. It knows the street map, as a player with the map open would. Only test
 * files import this.
 */

import type { City } from './city-types.js';
import { routeBetween } from './city-graph.js';
import { angleOf, cosA, dist, sinA, turnTo } from './math.js';

export interface Reading {
  readonly x: number;
  readonly y: number;
  readonly a: number;
  readonly driving: boolean;
  /** Job kind, id and stage. */
  readonly job: readonly [number, number, number];
  readonly goal: { readonly x: number; readonly y: number };
  readonly story: number;
  /** The prompt offers to get in. */
  readonly prompt: boolean;
}

/** The debug line and the prompt, from the text of a screen. Null when it is not there. */
export function readScreen(text: string): Reading | null {
  const m = /x(-?\d+) y(-?\d+) a(\d+) c([01]) j(\d+)\.(-?\d+)\.(\d+) g(-?\d+),(-?\d+) s(\d+) /.exec(text);
  if (m === null) return null;
  const n = m.slice(1).map(Number);
  return { x: n[0]!, y: n[1]!, a: n[2]!, driving: n[3] === 1, job: [n[4]!, n[5]!, n[6]!], goal: { x: n[7]!, y: n[8]! }, story: n[9]!, prompt: /E\s+hop (in|on)/.test(text) };
}

export type PilotKey = 'w' | 'a' | 's' | 'd' | 'x' | 'e';
/** A key to tap, or milliseconds to wait. */
export type Move = PilotKey | number;

export class Pilot {
  readonly log: string[] = [];
  private gear = 0;
  private walking: PilotKey | undefined;
  private last = { x: 0, y: 0, at: -1 };
  private unstuck = 0;

  private readonly city: City;

  constructor(city: City) {
    this.city = city;
  }

  decide(r: Reading, now: number): Move[] {
    const moves = r.driving ? this.drive(r, now) : this.walk(r);
    if (moves.length > 0) this.log.push(`${Math.round(now)} ms ${r.x},${r.y} a${r.a} j${r.job.join('.')} g${r.goal.x},${r.goal.y}: ${moves.join(' ')}`);
    return moves;
  }

  private walk(r: Reading): Move[] {
    this.gear = 0;
    this.last.at = -1;
    if (r.prompt) {
      this.walking = undefined;
      return ['e', 400];
    }
    if (r.goal.x === 0 && r.goal.y === 0) return [200];
    const dx = r.goal.x - r.x;
    const dy = r.goal.y - r.y;
    const key: PilotKey = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'd' : 'a') : dy > 0 ? 's' : 'w';
    // The same tap again would stop him.
    if (key === this.walking) return [];
    this.walking = key;
    return [key, 150];
  }

  private drive(r: Reading, now: number): Move[] {
    const to = dist(r.x, r.y, r.goal.x, r.goal.y);
    if (r.goal.x === 0 && r.goal.y === 0) return this.stop();
    if (to < 10) return [...this.stop(), 300];

    // Against a wall, or nose to nose: back, a little round, and on.
    if (this.last.at < 0 || dist(r.x, r.y, this.last.x, this.last.y) > 5) this.last = { x: r.x, y: r.y, at: now };
    else if (this.gear > 0 && now - this.last.at > 1300) {
      this.last.at = -1;
      this.gear = 1;
      this.unstuck++;
      return ['x', 60, 's', 700, this.unstuck % 2 === 0 ? 'd' : 'a', 250, 'x', 120, 'w', 300];
    }

    const way = routeBetween(this.city, r.x, r.y, r.goal.x, r.goal.y, cosA(r.a), sinA(r.a)).points;
    // The corner to make for; one that is as good as reached is behind.
    let k = 1;
    const reach = this.gear > 1 ? 19 : 11;
    while (k < way.length - 1 && dist(r.x, r.y, way[k]!.x, way[k]!.y) < reach) k++;
    const target = to < 34 ? r.goal : way[k]!;
    const before = way[k - 1]!;
    const along = to < 34 ? angleOf(target.x - r.x, target.y - r.y) : angleOf(target.x - before.x, target.y - before.y);
    const taps = Math.round(turnTo(r.a, along) / 512);
    if (taps !== 0) {
      const out: Move[] = this.gear === 1 ? [] : this.shift(1);
      for (let i = 0; i < Math.min(4, Math.abs(taps)); i++) out.push(taps > 0 ? 'd' : 'a', 45);
      return [...out, 330];
    }
    // Second gear where the street is long.
    return this.shift(to > 70 && dist(r.x, r.y, target.x, target.y) > 75 ? 2 : 1);
  }

  private shift(gear: number): Move[] {
    const out: Move[] = [];
    while (this.gear < gear) {
      out.push('w', 45);
      this.gear++;
    }
    while (this.gear > gear) {
      out.push('s', 45);
      this.gear--;
    }
    return out;
  }

  private stop(): Move[] {
    if (this.gear === 0) return [];
    this.gear = 0;
    return ['x'];
  }
}
