/**
 * Streets as a graph: which way to go, for patrols, racers, the route line and the autopilot.
 *
 * Shortest ways are kept per destination: one Dijkstra run over about 170 crossings gives the next
 * street from everywhere, so asking again costs nothing. All of it is a pure function of the city
 * and kept beside it, never in the state.
 */

import type { City, RoadEdge } from './city-types.js';

interface Ways {
  /** Distance to the destination, by node. */
  readonly far: Float64Array;
  /** The edge to take from each node, −1 at the destination. */
  readonly next: Int16Array;
}

const memo = new WeakMap<City, Map<number, Ways>>();

/** The shortest ways from everywhere to the crossing `to`. */
export function waysTo(city: City, to: number): Ways {
  let all = memo.get(city);
  if (all === undefined) {
    all = new Map();
    memo.set(city, all);
  }
  const hit = all.get(to);
  if (hit !== undefined) return hit;
  const n = city.nodes.length;
  const far = new Float64Array(n).fill(Infinity);
  const next = new Int16Array(n).fill(-1);
  const done = new Uint8Array(n);
  far[to] = 0;
  for (;;) {
    let best = -1;
    for (let i = 0; i < n; i++) if (done[i] === 0 && far[i]! < Infinity && (best < 0 || far[i]! < far[best]!)) best = i;
    if (best < 0) break;
    done[best] = 1;
    for (const e of city.nodes[best]!.edges) {
      const edge = city.edges[e]!;
      const other = edge.a === best ? edge.b : edge.a;
      const d = far[best]! + edge.len;
      if (d < far[other]!) {
        far[other] = d;
        next[other] = e;
      }
    }
  }
  const ways: Ways = { far, next };
  all.set(to, ways);
  return ways;
}

export interface OnRoad {
  edge: number;
  /** Distance from the edge's `a` end, along it. */
  s: number;
  /** Distance from the centre line. */
  off: number;
}

/** The street nearest to a point. */
export function nearestRoad(city: City, x: number, y: number): OnRoad {
  let edge = 0;
  let s = 0;
  let off = Infinity;
  for (let i = 0; i < city.edges.length; i++) {
    const e = city.edges[i]!;
    const a = city.nodes[e.a]!;
    const along = e.vertical ? y - a.y : x - a.x;
    const t = along < 0 ? 0 : along > e.len ? e.len : along;
    const px = e.vertical ? a.x : a.x + t;
    const py = e.vertical ? a.y + t : a.y;
    const d = Math.abs(x - px) + Math.abs(y - py);
    if (d < off) {
      off = d;
      edge = i;
      s = t;
    }
  }
  return { edge, s, off };
}

/** The crossing at the far end of an edge. */
export function otherEnd(e: RoadEdge, node: number): number {
  return e.a === node ? e.b : e.a;
}

export interface Route {
  /** Corners to pass, in order; the last is where the destination's street is met. */
  readonly points: { x: number; y: number }[];
  readonly length: number;
}

/**
 * The way by road from one point to another: a list of corners, starting with where the start meets
 * its street. `heading` (optional unit vector) makes turning round on the spot cost a little, so the
 * way does not flip while driving.
 */
export function routeBetween(city: City, fx: number, fy: number, tx: number, ty: number, hx = 0, hy = 0): Route {
  const from = nearestRoad(city, fx, fy);
  const to = nearestRoad(city, tx, ty);
  const fe = city.edges[from.edge]!;
  const te = city.edges[to.edge]!;
  const fa = city.nodes[fe.a]!;
  const ta = city.nodes[te.a]!;
  const start = { x: fe.vertical ? fa.x : fa.x + from.s, y: fe.vertical ? fa.y + from.s : fa.y };
  const end = { x: te.vertical ? ta.x : ta.x + to.s, y: te.vertical ? ta.y + to.s : ta.y };
  if (from.edge === to.edge) return { points: [start, end], length: Math.abs(from.s - to.s) };
  // How far along the street the start is heading: against it costs a U-turn.
  const along = fe.vertical ? hy : hx;
  const costA = from.s + (along > 0.5 ? 60 : 0);
  const costB = fe.len - from.s + (along < -0.5 ? 60 : 0);
  let best = Infinity;
  let node = fe.a;
  let dest = te.a;
  for (const d of [te.a, te.b]) {
    const ways = waysTo(city, d);
    const tail = d === te.a ? to.s : te.len - to.s;
    for (const n of [fe.a, fe.b]) {
      const c = (n === fe.a ? costA : costB) + ways.far[n]! + tail;
      if (c < best) {
        best = c;
        node = n;
        dest = d;
      }
    }
  }
  const points = [start];
  const ways = waysTo(city, dest);
  for (let n = node, guard = 0; guard < 400; guard++) {
    points.push({ x: city.nodes[n]!.x, y: city.nodes[n]!.y });
    if (n === dest) break;
    const e = ways.next[n]!;
    if (e < 0) break;
    n = otherEnd(city.edges[e]!, n);
  }
  points.push(end);
  return { points, length: best };
}
