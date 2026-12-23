/**
 * How vehicles move: one body for the player, patrols, racers and whatever got bumped.
 *
 * A vehicle has a heading and a velocity that need not agree. Each step the driver turns the
 * heading and pushes along it; the tyres then eat most of the sideways part. With the handbrake
 * they eat much less, and the vehicle slides: that difference is the whole of drifting.
 */

import type { City } from './city-types.js';
import { CITY_H, CITY_W, PROP, PROP_CHUNK, PROP_CHUNKS_X, PROP_CHUNKS_Y, T, TILE } from './city-types.js';
import { CARS, type CarSpec } from './cars.js';
import { approach, clamp, cosA, hash2, sinA, turnTo, wrap } from './math.js';
import { cue, fx } from './sim-events.js';
import { BOOST_ACCEL, BOOST_TOP, DT, KERB_HOLDS, MAX_BROKEN, MAX_SKIDS, SLIP } from './sim-tuning.js';
import { FX, WHO, type CaperState, type Car } from './sim-types.js';

export interface Drive {
  /** −1 (brake, then back) to 1. */
  readonly go: number;
  /** −1 left to 1 right. */
  readonly steer: number;
  readonly slide: boolean;
  readonly boost: boolean;
  /** Straighten up along the street when not steering. */
  readonly align: boolean;
}

export const IDLE: Drive = Object.freeze({ go: 0, steer: 0, slide: false, boost: false, align: false });

const kindAt = (city: City, x: number, y: number): number => {
  const tx = Math.floor(x / TILE);
  const ty = Math.floor(y / TILE);
  return tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H ? T.WATER : city.kind[ty * CITY_W + tx]!;
};

/** Paved: full speed. */
const PAVED = new Uint8Array(16);
for (const k of [T.ROAD, T.BRIDGE, T.WALK, T.PLAZA, T.ALLEY, T.LOT, T.QUAY, T.DOCK, T.PATH]) PAVED[k] = 1;

/** Forward speed. */
export function forward(c: Car): number {
  return c.vx * cosA(c.a) + c.vy * sinA(c.a);
}

export function speedOf(c: Car): number {
  return Math.sqrt(c.vx * c.vx + c.vy * c.vy);
}

/** One step of a vehicle under a driver (IDLE for nobody). Returns the sideways speed. */
export function moveCar(state: CaperState, city: City, c: Car, d: Drive): number {
  const spec = CARS[c.kind]!;
  if (c.wet > 0) {
    c.wet++;
    c.vx *= 0.94;
    c.vy *= 0.94;
    c.x += c.vx * DT;
    c.y += c.vy * DT;
    return 0;
  }
  let speed = forward(c);
  const paved = PAVED[kindAt(city, c.x, c.y)]!;
  const top = spec.top * (paved === 1 ? 1 : spec.rough) * (d.boost ? BOOST_TOP : 1);

  // Steering: nothing turns on the spot, and everything turns a little less when it is fast.
  const pace = Math.abs(speed);
  const bite = Math.min(1, pace / 24) * (1 - 0.36 * Math.min(1, pace / spec.top));
  if (d.steer !== 0) c.a = wrap(c.a + d.steer * spec.turn * bite * (d.slide ? 1.3 : 1) * DT * (speed < -1 ? -1 : 1));
  else if (d.align && pace > 14) straighten(city, c);

  const cos = cosA(c.a);
  const sin = sinA(c.a);
  let ahead = c.vx * cos + c.vy * sin;
  let side = -c.vx * sin + c.vy * cos;
  if (d.go > 0) {
    if (ahead < 0) ahead = Math.min(0, ahead + spec.brake * DT);
    else if (ahead < top) ahead = Math.min(top, ahead + spec.accel * d.go * (d.boost ? BOOST_ACCEL : 1) * (1.12 - 0.72 * (ahead / top)) * DT);
    else ahead = approach(ahead, top, 80 * DT);
  } else if (d.go < 0) {
    if (ahead > 0) ahead = Math.max(0, ahead - spec.brake * -d.go * DT);
    else ahead = Math.max(-spec.top * 0.36, ahead - spec.accel * 0.8 * DT);
  } else ahead = approach(ahead, 0, 36 * DT);
  if (d.slide) ahead = approach(ahead, 0, 34 * DT);
  if (ahead > top) ahead = approach(ahead, top, 90 * DT);
  const kept = side * (d.slide ? spec.slide : spec.grip);
  // A slide gives some of its speed back as it catches: leaving a drift feels like being let go.
  const lost = Math.abs(side) - Math.abs(kept);
  if (d.go > 0 && ahead > 10 && ahead < top) ahead = Math.min(top, ahead + lost * 0.3);
  side = kept;
  c.vx = ahead * cos - side * sin;
  c.vy = ahead * sin + side * cos;
  c.x += c.vx * DT;
  c.y += c.vy * DT;

  const slide = Math.abs(side);
  if (slide > SLIP && paved === 1) {
    c.slip = 5;
    if (state.frame % 2 === 0) mark(state, c, spec);
    if (state.frame % 5 === c.id % 5) fx(state, FX.DUST, c.x - cos * spec.len * 0.45, c.y - sin * spec.len * 0.45, -c.vx * 0.12, -c.vy * 0.12, 22);
  } else {
    if (c.slip > 0) c.slip--;
    if (paved === 0 && pace > 26 && state.frame % 6 === c.id % 6) fx(state, FX.DUST, c.x - cos * spec.len * 0.45, c.y - sin * spec.len * 0.45, -c.vx * 0.1, -c.vy * 0.1, 18);
  }
  return slide;
}

function mark(state: CaperState, c: Car, spec: CarSpec): void {
  if (state.skids.length >= MAX_SKIDS) state.skids.shift();
  state.skids.push({ x: c.x - cosA(c.a) * spec.len * 0.34, y: c.y - sinA(c.a) * spec.len * 0.34, a: c.a, f: state.frame });
}

/** Turns gently to the street's direction when nearly along it already. */
function straighten(city: City, c: Car): void {
  const tx = Math.floor(c.x / TILE);
  const ty = Math.floor(c.y / TILE);
  if (tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H) return;
  const dir = city.road[ty * CITY_W + tx]! & 3;
  if (dir === 0) return;
  let best = 400;
  for (let q = 0; q < 4; q++) {
    if (dir === 1 && (q & 1) === 1) continue;
    if (dir === 2 && (q & 1) === 0) continue;
    const t = turnTo(c.a, q * 1024);
    if (Math.abs(t) < Math.abs(best)) best = t;
  }
  if (Math.abs(best) < 260) c.a = wrap(c.a + clamp(best, -7, 7));
}

// ─── Walls and water ─────────────────────────────────────────────────────────────────────────────

/** How hard the last wall was hit (closing speed), for the caller. */
export interface Knock {
  hit: number;
}

/** Keeps a vehicle out of buildings, and at the kerb of the water unless it is fast. */
export function wallCar(state: CaperState, city: City, c: Car, knock: Knock): void {
  knock.hit = 0;
  if (c.wet > 0) return;
  const spec = CARS[c.kind]!;
  const r = spec.wid / 2;
  const reach = spec.len / 2 - r;
  for (let k = -1; k <= 1; k++) {
    const ox = cosA(c.a) * reach * k;
    const oy = sinA(c.a) * reach * k;
    const px = c.x + ox;
    const py = c.y + oy;
    const tx0 = Math.floor((px - r) / TILE);
    const tx1 = Math.floor((px + r) / TILE);
    const ty0 = Math.floor((py - r) / TILE);
    const ty1 = Math.floor((py + r) / TILE);
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const solid = tx < 0 || ty < 0 || tx >= CITY_W || ty >= CITY_H ? 2 : city.solid[ty * CITY_W + tx]!;
        if (solid === 0) continue;
        const nx = clamp(px, tx * TILE, tx * TILE + TILE);
        const ny = clamp(py, ty * TILE, ty * TILE + TILE);
        let dx = px - nx;
        let dy = py - ny;
        let d2 = dx * dx + dy * dy;
        if (d2 >= r * r) continue;
        if (solid === 2) {
          // The kerb holds a slow vehicle. A fast one goes over it.
          const into = -(c.vx * dx + c.vy * dy);
          const d = Math.sqrt(d2);
          if (d2 < 1e-6 || into / d > KERB_HOLDS) continue;
        }
        if (d2 < 1e-6) {
          // The middle is inside: out by the way it came.
          dx = c.x - px + (c.x - (tx + 0.5) * TILE) * 0.01;
          dy = c.y - py + (c.y - (ty + 0.5) * TILE) * 0.01;
          d2 = dx * dx + dy * dy;
          if (d2 < 1e-9) {
            dx = 1;
            d2 = 1;
          }
        }
        const d = Math.sqrt(d2);
        const ux = dx / d;
        const uy = dy / d;
        const out = r - Math.min(d, r);
        c.x += ux * Math.max(out, 0.02);
        c.y += uy * Math.max(out, 0.02);
        const vn = c.vx * ux + c.vy * uy;
        if (vn < 0) {
          c.vx -= ux * vn * 1.22;
          c.vy -= uy * vn * 1.22;
          c.vx *= 0.985;
          c.vy *= 0.985;
          // The wall turns the nose along itself.
          const torque = (ox * uy - oy * ux) / Math.max(1, reach);
          c.a = wrap(c.a + clamp(torque * -vn * 1.1, -46, 46));
          if (-vn > knock.hit) knock.hit = -vn;
          if (-vn > 26) for (let n = 0; n < 3; n++) spark(state, nx, ny, ux, uy, n);
        }
      }
    }
  }
  if (knock.hit > 30) hurt(c, knock.hit * 0.1);
  // Over the edge.
  if (kindAt(city, c.x, c.y) === T.WATER || kindAt(city, c.x, c.y) === T.POOL) {
    c.wet = 1;
    cue(state, 'splash', c.x, c.y);
    fx(state, FX.SPLASH, c.x, c.y, 0, 0, 34);
    fx(state, FX.SPLASH, c.x + 3, c.y - 2, 0, 0, 24);
  }
}

function spark(state: CaperState, x: number, y: number, ux: number, uy: number, n: number): void {
  const h = hash2(state.frame, n, 77);
  fx(state, FX.SPARK, x, y, ux * 30 + ((h & 63) - 32), uy * 30 + (((h >> 6) & 63) - 32), 14);
}

export function hurt(c: Car, by: number): void {
  c.hp = Math.max(0, c.hp - by);
}

/** Lamps, trees, stalls, crates: soft things a vehicle runs over. Slows it a little. */
export function runOver(state: CaperState, city: City, c: Car): boolean {
  if (c.wet > 0 || speedOf(c) < 22) return false;
  const cx = Math.floor(c.x / (TILE * PROP_CHUNK));
  const cy = Math.floor(c.y / (TILE * PROP_CHUNK));
  let any = false;
  for (let y = cy - 1; y <= cy + 1; y++) {
    for (let x = cx - 1; x <= cx + 1; x++) {
      if (x < 0 || y < 0 || x >= PROP_CHUNKS_X || y >= PROP_CHUNKS_Y) continue;
      for (const id of city.propsAt[y * PROP_CHUNKS_X + x]!) {
        const p = city.props[id]!;
        if (p.k === PROP.BOAT || p.k === PROP.FLOWERS || p.k === PROP.BUSH || p.k === PROP.FOUNTAIN) continue;
        const r = (p.k === PROP.TREE ? 2 : p.r * 0.8) + CARS[c.kind]!.wid * 0.45;
        const dx = p.x - c.x;
        const dy = p.y - c.y;
        if (Math.abs(dx) > 14 || Math.abs(dy) > 14) continue;
        // Nearest point of the vehicle's spine.
        const cos = cosA(c.a);
        const sin = sinA(c.a);
        const half = CARS[c.kind]!.len / 2;
        const t = clamp(dx * cos + dy * sin, -half, half);
        const ex = dx - cos * t;
        const ey = dy - sin * t;
        if (ex * ex + ey * ey > r * r || state.broken.includes(id)) continue;
        any = true;
        if (state.broken.length >= MAX_BROKEN) state.broken.shift();
        state.broken.push(id);
        const k = p.k === PROP.TREE ? 0.8 : p.k === PROP.STALL ? 0.72 : 0.88;
        c.vx *= k;
        c.vy *= k;
        for (let n = 0; n < (p.k === PROP.LAMP || p.k === PROP.BIN ? 4 : 8); n++) {
          const h = hash2(state.frame, n, id);
          fx(state, p.k === PROP.TREE ? FX.LEAF : p.k === PROP.LAMP || p.k === PROP.BIN ? FX.SPARK : FX.CRUMB, p.x, p.y, c.vx * 0.5 + ((h & 127) - 64) * 0.6, c.vy * 0.5 + (((h >> 7) & 127) - 64) * 0.6, 26 + (h % 20));
        }
        cue(state, p.k === PROP.TREE ? 'rustle' : 'clatter', p.x, p.y);
      }
    }
  }
  return any;
}

// ─── Vehicle against vehicle ─────────────────────────────────────────────────────────────────────

/** Pushes two vehicles apart. Returns their closing speed (0 when they do not touch). */
export function bump(state: CaperState, a: Car, b: Car): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  if (Math.abs(dx) > 19 || Math.abs(dy) > 19) return 0;
  const sa = CARS[a.kind]!;
  const sb = CARS[b.kind]!;
  const ra = sa.wid / 2;
  const rb = sb.wid / 2;
  const la = sa.len / 2 - ra;
  const lb = sb.len / 2 - rb;
  if (dx * dx + dy * dy > (la + lb + ra + rb) * (la + lb + ra + rb)) return 0;
  let deep = 0;
  let ux = 0;
  let uy = 0;
  let ia = 0;
  let ib = 0;
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      const ex = dx + cosA(a.a) * la * i - cosA(b.a) * lb * j;
      const ey = dy + sinA(a.a) * la * i - sinA(b.a) * lb * j;
      const d2 = ex * ex + ey * ey;
      const r = ra + rb;
      if (d2 >= r * r) continue;
      const d = Math.sqrt(d2);
      if (r - d > deep) {
        deep = r - d;
        ux = d > 1e-6 ? ex / d : 1;
        uy = d > 1e-6 ? ey / d : 0;
        ia = i;
        ib = j;
      }
    }
  }
  if (deep === 0) return 0;
  // Parked and blocking vehicles are heavier to shove than to hit.
  const ma = sa.mass;
  const mb = sb.mass;
  const wa = mb / (ma + mb);
  const wb = ma / (ma + mb);
  a.x += ux * deep * wa;
  a.y += uy * deep * wa;
  b.x -= ux * deep * wb;
  b.y -= uy * deep * wb;
  const vn = (a.vx - b.vx) * ux + (a.vy - b.vy) * uy;
  if (vn >= 0) return 0.001;
  const j = -vn * 1.35;
  a.vx += ux * j * wa;
  a.vy += uy * j * wa;
  b.vx -= ux * j * wb;
  b.vy -= uy * j * wb;
  const ta = (cosA(a.a) * uy - sinA(a.a) * ux) * ia;
  const tb = (cosA(b.a) * uy - sinA(b.a) * ux) * ib;
  a.a = wrap(a.a + clamp(ta * j * wa * 1.6, -70, 70));
  b.a = wrap(b.a - clamp(tb * j * wb * 1.6, -70, 70));
  if (-vn > 24) for (let n = 0; n < 4; n++) spark(state, b.x + ux * rb, b.y + uy * rb, ux, uy, n);
  return -vn;
}

/** A vehicle nobody drives comes to rest. */
export function coast(state: CaperState, city: City, c: Car, knock: Knock): void {
  if (c.vx === 0 && c.vy === 0 && c.wet === 0) return;
  c.vx *= 0.95;
  c.vy *= 0.95;
  moveCar(state, city, c, IDLE);
  if (Math.abs(c.vx) + Math.abs(c.vy) < 1.5) {
    c.vx = 0;
    c.vy = 0;
  }
  wallCar(state, city, c, knock);
}

/** Whether a vehicle is out of the running. */
export function lost(c: Car): boolean {
  return c.wet > 0 || c.who === WHO.WRECK;
}
