/**
 * Paints the city round the player into a buffer of codes (palette.ts): one code a pixel.
 *
 * Bottom to top: the ground's chunks; tyre marks, the route, rings and golden crumbs; the light of
 * lamps and headlights; low things (cones, crates, stalls), folk and vehicles with their shadows;
 * then everything tall, from the edges of the view to the middle, so that what leans away from the
 * camera is overlapped by what stands nearer to it; and last the air (copter, smoke, feathers).
 *
 * All positions are rounded to whole pixels once, against a camera that is itself whole pixels, so
 * the ground never shimmers and a street that stands still sends nothing.
 */

import type { City } from './city-types.js';
import { CITY_H, CITY_W, PROP, PROP_CHUNK, PROP_CHUNKS_X, PROP_CHUNKS_Y, STYLE, TILE, type Building } from './city-types.js';
import { CARS } from './cars.js';
import { CHUNK, groundChunk } from './ground.js';
import { clamp, cosA, hash2, sinA } from './math.js';
import { C, HUE, LIGHT_MASK, LIGHT_SHIFT, NONE, SHADOW, lightAt } from './palette.js';
import { EYE, roofOf, wallColors } from './roofs.js';
import { greenAt } from './sim-traffic.js';
import { FX, FOLK, JOB, WHO, type CaperState, type Car } from './sim-types.js';
import { HEADINGS, HEADING_UNITS, carColors, carSprites, folkFor, parasolSprite, treeSprite, type Sprite } from './sprites.js';

/** How much is drawn. */
export interface WorldQuality {
  /** Windows, shadows of vehicles, tyre marks, waves of light. Off when the machine or the line is slow. */
  readonly fine: boolean;
  /** Smoke, dust, feathers. */
  readonly fx: boolean;
  /** The arrow over the player. */
  readonly mark: boolean;
}

/** What the painter draws into, and where the camera is. */
export interface Frame {
  readonly w: number;
  readonly h: number;
  readonly data: Uint16Array;
  /** Pixels a tile. */
  readonly ts: number;
  /** World pixel at the buffer's left and top edge. */
  readonly left: number;
  readonly top: number;
}

/**
 * Pixels a tile for a view of `w × h` pixels: about 26 tiles across in any window, so a big window
 * shows a finer city, not a larger one. Never more than 28 tiles: the city comes to life just
 * outside that (sim-tuning.ts SPAWN_NEAR).
 */
export function tileSize(w: number, h: number): number {
  return clamp(Math.round(Math.min(w / 24, h / 15)), Math.max(w < 64 ? 3 : 4, Math.ceil(w / 28)), 16);
}

let scratch = new Uint16Array(0);

/** A buffer for a view, with the camera on the player. */
export function frameFor(state: CaperState, w: number, h: number, ts: number, at?: { readonly x: number; readonly y: number }, snap = 1): Frame {
  const n = w * h;
  if (scratch.length < n) scratch = new Uint16Array(n);
  const s = ts / TILE;
  const p = state.player;
  // The player's pixel and the camera's lead are rounded apart: the lead then never makes the car jitter.
  const cx = at !== undefined ? Math.round(at.x * s) : Math.round(p.x * s) + Math.round(state.camX * s);
  const cy = at !== undefined ? Math.round(at.y * s) : Math.round(p.y * s) + Math.round(state.camY * s);
  const left = cx - (w >> 1);
  const top = cy - (h >> 1);
  return { w, h, data: scratch.subarray(0, n), ts, left: left - (((left % snap) + snap) % snap), top: top - (((top % snap) + snap) % snap) };
}

export function paintWorld(state: CaperState, city: City, f: Frame, q: WorldQuality, guide?: readonly { readonly x: number; readonly y: number }[]): void {
  const { w, h, data, ts, left, top } = f;
  const s = ts / TILE;
  const light = lightAt(state.clock);
  const night = light.lamp > 0.3;
  copyGround(city, f);

  const sx = (x: number): number => Math.round(x * s) - left;
  const sy = (y: number): number => Math.round(y * s) - top;
  const put = (x: number, y: number, c: number): void => {
    if (x >= 0 && y >= 0 && x < w && y < h) data[y * w + x] = c;
  };
  /** Paints a flat colour and keeps the light that falls there. */
  const tint = (x: number, y: number, c: number): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = y * w + x;
    data[i] = (data[i]! & (SHADOW | LIGHT_MASK)) | c;
  };
  const lift = (x: number, y: number, l: number): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = y * w + x;
    const v = data[i]!;
    if ((v & LIGHT_MASK) >> LIGHT_SHIFT < l) data[i] = (v & ~LIGHT_MASK) | (l << LIGHT_SHIFT);
  };
  const seen = (x: number, y: number, r: number): boolean => x > -r && y > -r && x < w + r && y < h + r;

  // ── On the ground ──
  if (q.fine) {
    for (const k of state.skids) {
      const x = k.x * s - left;
      const y = k.y * s - top;
      if (!seen(x, y, 8)) continue;
      const ox = -sinA(k.a) * 2.4 * s;
      const oy = cosA(k.a) * 2.4 * s;
      tint(Math.round(x + ox), Math.round(y + oy), C.SKID);
      tint(Math.round(x - ox), Math.round(y - oy), C.SKID);
    }
  }
  stoplights(state, city, f, tint);
  if (guide !== undefined) paintGuide(state, guide, f, put);
  paintGoal(state, f, sx, sy, tint);
  for (let i = 0; i < city.crumbs.length; i++) {
    if (state.golden[i] === 1) continue;
    const c = city.crumbs[i]!;
    const x = sx(c.x);
    const y = sy(c.y);
    if (!seen(x, y, 4)) continue;
    const phase = ((state.frame >> 3) + i * 5) & 15;
    put(x, y, C.GOLD);
    put(x + 1, y, C.GOLD);
    put(x, y + 1, C.LOAF_D);
    put(x + 1, y + 1, C.GOLD);
    put(x, y, phase < 3 ? C.GOLD_L : C.GOLD);
    if (phase === 1 || phase === 2) {
      put(x - 1, y - 1, C.GOLD_L);
      put(x + 2, y - 1, C.GOLD_L);
    }
  }

  // ── Headlights ──
  if (night) for (const c of state.cars) if (c.who !== WHO.NONE && c.who !== WHO.WRECK && c.wet === 0) headlights(c, s, left, top, w, h, lift);
  if (state.heat.copter > 0) {
    const r = 15 * s;
    const x = state.heat.cx * s - left;
    const y = state.heat.cy * s - top;
    for (let j = Math.floor(y - r); j <= y + r; j++) {
      for (let i = Math.floor(x - r); i <= x + r; i++) {
        const d = (i - x) * (i - x) + (j - y) * (j - y);
        if (d <= r * r) night ? lift(i, j, d < r * r * 0.7 ? 3 : 2) : d > (r - 1.3) * (r - 1.3) && tint(i, j, C.GOLD_L);
      }
    }
  }

  if (night) beams(state, city, f, lift);

  // ── Low things ──
  const pc0 = Math.floor(left / (ts * PROP_CHUNK)) - 1;
  const pr0 = Math.floor(top / (ts * PROP_CHUNK)) - 1;
  const pc1 = Math.floor((left + w) / (ts * PROP_CHUNK)) + 1;
  const pr1 = Math.floor((top + h) / (ts * PROP_CHUNK)) + 1;
  const tall: { d: number; b: Building | undefined; k: number; x: number; y: number; r: number; v: number }[] = [];
  const mx = w / 2;
  const my = h / 2;
  const broken = new Set(state.broken);
  for (let cy = Math.max(0, pr0); cy <= Math.min(PROP_CHUNKS_Y - 1, pr1); cy++) {
    for (let cx = Math.max(0, pc0); cx <= Math.min(PROP_CHUNKS_X - 1, pc1); cx++) {
      for (const id of city.propsAt[cy * PROP_CHUNKS_X + cx]!) {
        if (broken.has(id)) continue;
        const p = city.props[id]!;
        const x = p.x * s - left;
        const y = p.y * s - top;
        if (!seen(x, y, ts * 2)) continue;
        switch (p.k) {
          case PROP.TREE:
          case PROP.LAMP:
          case PROP.PARASOL:
            tall.push({ d: (x - mx) * (x - mx) + (y - my) * (y - my), b: undefined, k: p.k, x, y, r: p.r * s, v: p.v });
            break;
          case PROP.STALL:
            stall(put, Math.round(x), Math.round(y), s, p.v);
            break;
          case PROP.CRATE: {
            const n = Math.max(2, Math.round(4.4 * s));
            const x0 = Math.round(x) - (n >> 1);
            const y0 = Math.round(y) - (n >> 1);
            for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) put(x0 + i, y0 + j, i === n - 1 || j === n - 1 ? C.WOOD_D : j === 0 || i === 0 ? C.DOCK : C.WOOD);
            break;
          }
          case PROP.BIN:
            put(Math.round(x), Math.round(y), HUE.MOSS + 1);
            put(Math.round(x) + 1, Math.round(y), HUE.MOSS);
            put(Math.round(x), Math.round(y) + 1, HUE.MOSS);
            put(Math.round(x) + 1, Math.round(y) + 1, HUE.MOSS + 2);
            break;
          case PROP.BUSH: {
            const sp = treeSprite(Math.max(1.6, p.r * 0.7 * s), 0);
            blit(f, sp, Math.round(x), Math.round(y));
            break;
          }
          default:
        }
      }
    }
  }
  for (const c of state.cones) {
    const x = sx(c.x);
    const y = sy(c.y);
    if (!seen(x, y, 4)) continue;
    put(x, y, C.CONE);
    put(x + 1, y, C.CONE);
    put(x, y - 1, c.hit === 0 ? C.WHITE : C.CONE);
    if (ts >= 7) put(x, y - 2, C.CONE);
  }

  // ── Folk and vehicles ──
  const folk = folkFor(ts);
  const shade = (x: number, y: number): void => {
    if (x >= 0 && y >= 0 && x < w && y < h) data[y * w + x]! |= SHADOW;
  };
  for (const p of state.peds) {
    const x = sx(p.x);
    const y = sy(p.y);
    if (!seen(x, y, 5)) continue;
    const who = folk.people[p.kind % folk.people.length]!;
    const step = p.mode === FOLK.WALK ? (state.frame >> 3) & 1 : p.mode === FOLK.FIST ? (state.frame >> 2) & 1 : 0;
    const sprite = p.mode === FOLK.DIVE ? who.down : who.steps[p.dir & 3]![step]!;
    shade(x + 1, y + 2);
    shade(x + 2, y + 1);
    blit(f, sprite, x, y - (p.mode === FOLK.FIST && step === 1 ? 1 : 0));
    if (p.mode === FOLK.FIST) put(x + 2, y - 3 + step, C.DUCK_D);
  }
  const cars = carSprites(ts);
  const mine = state.player.car;
  const drawCar = (c: Car): void => {
    const x = sx(c.x);
    const y = sy(c.y);
    if (!seen(x, y, ts * 2)) return;
    const sprite = cars[c.kind]![Math.round(c.a / HEADING_UNITS) & (HEADINGS - 1)]!;
    if (c.wet > 0) {
      sinking(f, sprite, x, y, carColors(c.kind, c.paint, 0), c.wet);
      return;
    }
    if (q.fine) shadowOf(f, sprite, x + Math.max(1, Math.round(1.6 * s)), y + Math.max(1, Math.round(1.6 * s)));
    const beacon = c.who === WHO.PATROL || c.who === WHO.BLOCK ? (state.frame >> 3) & 1 : 0;
    blitRoles(f, sprite, x, y, carColors(c.kind, c.paint, beacon));
    if (beacon === 1 && night) for (let j = -2; j <= 2; j++) for (let i = -3; i <= 3; i++) lift(x + i, y + j, 2);
    if (c.locked === 1) {
      put(x, y - 1, C.GOLD);
      put(x, y, C.INK);
    }
  };
  for (const c of state.cars) if (c.id !== mine) drawCar(c);
  const own = mine >= 0 ? state.cars.find((c) => c.id === mine) : undefined;
  if (own !== undefined) drawCar(own);
  const pl = state.player;
  if (pl.car < 0) {
    const x = sx(pl.x);
    const y = sy(pl.y);
    const dir = Math.round(pl.a / 1024) & 3;
    if (pl.swim > 0) {
      // Only the top of the duck, and a ring round it.
      const t = (state.frame >> 3) % 3;
      for (let i = -2 - t; i <= 2 + t; i++) {
        put(x + i, y + 2, C.FOAM);
      }
      blit(f, folk.hero.steps[dir]![0]!, x, y, 3);
    } else {
      shade(x + 1, y + 2);
      shade(x + 2, y + 2);
      shade(x + 3, y + 1);
      const moving = pl.gait > 0;
      blit(f, folk.hero.steps[dir]![moving ? (pl.gait >> 3) & 1 : 0]!, x, y);
    }
    if (pl.carry > 0) for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) put(x - 1 + i, y - 5 + j, j === 2 || i === 2 ? C.WOOD_D : C.WOOD);
  }
  const heroX = sx(pl.x);
  const heroY = sy(pl.y);
  const under = heroX >= 0 && heroY >= 0 && heroX < w && heroY < h ? data[heroY * w + heroX]! : -1;

  // ── Tall things, from the edges to the middle ──
  const seenB = new Set<number>();
  const pad = 3;
  const tx0 = Math.max(0, Math.floor(left / ts) - pad);
  const ty0 = Math.max(0, Math.floor(top / ts) - pad);
  const tx1 = Math.min(CITY_W - 1, Math.floor((left + w) / ts) + pad);
  const ty1 = Math.min(CITY_H - 1, Math.floor((top + h) / ts) + pad);
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const id = city.bldg[ty * CITY_W + tx]!;
      if (id === 0 || seenB.has(id)) continue;
      seenB.add(id);
      const b = city.buildings[id - 1]!;
      // Sorted by the point of the building nearest to the middle.
      const nx = clamp(mx, b.x * ts - left, (b.x + b.w) * ts - left) - mx;
      const ny = clamp(my, b.y * ts - top, (b.y + b.h) * ts - top) - my;
      tall.push({ d: nx * nx + ny * ny, b, k: 0, x: 0, y: 0, r: 0, v: 0 });
    }
  }
  tall.sort((p, r) => r.d - p.d);
  for (const t of tall) {
    if (t.b !== undefined) {
      paintBuilding(f, t.b, q.fine, state.frame);
      continue;
    }
    const z = t.k === PROP.TREE ? 9 + t.r / s : t.k === PROP.LAMP ? 13 : 8;
    const lean = z / (EYE - z);
    const x = Math.round(t.x + (t.x - mx) * lean);
    const y = Math.round(t.y + (t.y - my) * lean);
    if (t.k === PROP.LAMP) {
      const x0 = Math.round(t.x);
      const y0 = Math.round(t.y);
      const n = Math.max(1, Math.abs(x - x0), Math.abs(y - y0));
      for (let i = 0; i < n; i++) put(x0 + Math.round(((x - x0) * i) / n), y0 + Math.round(((y - y0) * i) / n), C.POST);
      put(x, y, C.LAMP);
      if (ts >= 7) put(x + 1, y, C.LAMP);
      else if (n === 1) put(x, y + 1, C.POST);
    } else blit(f, t.k === PROP.TREE ? treeSprite(t.r, t.v) : parasolSprite(t.r, t.v), x, y);
  }
  // The player behind a roof: a checkered ghost, so nobody loses their duck.
  if (under >= 0 && data[heroY * w + heroX] !== under && own !== undefined) {
    const sprite = cars[own.kind]![Math.round(own.a / HEADING_UNITS) & (HEADINGS - 1)]!;
    ghost(f, sprite, heroX, heroY);
  } else if (under >= 0 && data[heroY * w + heroX] !== under) {
    ghost(f, folk.hero.steps[0]![0]!, heroX, heroY);
  }

  // ── In the air ──
  if (q.fx) for (const e of state.fx) paintFx(e.k, sx(e.x), sy(e.y), e.t, e.max, put, tint, ts);
  if (state.heat.copter > 0) copter(state, f, s, put, shade);
  if (q.mark && state.lock.car < 0) {
    // Which one is me: a small arrow, always in the same place.
    const tall2 = Math.round((own !== undefined ? 8 : 4) * s) + 3 + ((state.frame >> 4) & 1);
    const y = heroY - tall2;
    for (let i = -1; i <= 1; i++) put(heroX + i, y, C.RING);
    put(heroX, y + 1, C.RING);
    put(heroX - 2, y, C.INK);
    put(heroX + 2, y, C.INK);
    put(heroX - 1, y + 1, C.INK);
    put(heroX + 1, y + 1, C.INK);
    put(heroX, y + 2, C.INK);
    for (let i = -1; i <= 1; i++) put(heroX + i, y - 1, C.INK);
  }
}

/** A line across each lane that comes up to a crossing with lights: red or green, as the light is. */
function stoplights(state: CaperState, city: City, f: Frame, tint: (x: number, y: number, c: number) => void): void {
  const s = f.ts / TILE;
  for (let i = 0; i < city.nodes.length; i++) {
    const n = city.nodes[i]!;
    if (!n.lights || Math.abs(n.x * s - f.left - f.w / 2) > f.w / 2 + 20 * s || Math.abs(n.y * s - f.top - f.h / 2) > f.h / 2 + 20 * s) continue;
    const green = greenAt(state.frame, i);
    for (const id of n.edges) {
      const e = city.edges[id]!;
      const c = green === (e.vertical ? 1 : 0) ? C.GO : C.STOP;
      const from = e.b === i ? -1 : 1;
      // The lane on the right-hand side of whoever drives up to the crossing.
      const side = e.vertical ? from : -from;
      for (let u = 2; u < e.half - 0.5; u += 0.9 / s) {
        const x = e.vertical ? n.x + side * u : n.x + from * (n.hw + 1.4);
        const y = e.vertical ? n.y + from * (n.hh + 1.4) : n.y + side * u;
        tint(Math.round(x * s) - f.left, Math.round(y * s) - f.top, c);
      }
    }
  }
}

/** The lighthouse's two beams sweep the water. */
function beams(state: CaperState, city: City, f: Frame, lift: (x: number, y: number, l: number) => void): void {
  const at = city.places['lighthouse'];
  if (at === undefined) return;
  const s = f.ts / TILE;
  const x = at.x * s - f.left;
  const y = at.y * s - f.top;
  const far = 120 * s;
  if (x < -far || y < -far || x > f.w + far || y > f.h + far) return;
  const a = (state.frame * 7) & 4095;
  for (const turn of [0, 2048]) {
    const cos = cosA(a + turn);
    const sin = sinA(a + turn);
    for (let d = 8 * s; d < far; d++) {
      const r = 1 + d * 0.1;
      for (let k = -r; k <= r; k += 0.8) lift(Math.round(x + cos * d - sin * k), Math.round(y + sin * d + cos * k), d < far * 0.5 ? 2 : 1);
    }
  }
}

function copyGround(city: City, f: Frame): void {
  const { w, h, data, ts, left, top } = f;
  const size = CHUNK * ts;
  const c0 = Math.floor(left / size);
  const r0 = Math.floor(top / size);
  const c1 = Math.floor((left + w - 1) / size);
  const r1 = Math.floor((top + h - 1) / size);
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const chunk = groundChunk(city, ts, c, r);
      const x0 = c * size - left;
      const y0 = r * size - top;
      const from = Math.max(0, -x0);
      const to = Math.min(size, w - x0);
      for (let y = Math.max(0, -y0); y < Math.min(size, h - y0); y++) data.set(chunk.subarray(y * size + from, y * size + to), (y0 + y) * w + x0 + from);
    }
  }
}

/** The way to go: a trail of breadcrumbs along the middle of the street, each lighting up in turn. */
function paintGuide(state: CaperState, points: readonly { readonly x: number; readonly y: number }[], f: Frame, put: (x: number, y: number, c: number) => void): void {
  const s = f.ts / TILE;
  const gap = 12;
  const lit = (state.frame >> 2) % 12;
  let at = gap;
  let n = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (len < 1) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    for (; at < len; at += gap, n++) {
      const x = Math.round((a.x + ux * at) * s) - f.left;
      const y = Math.round((a.y + uy * at) * s) - f.top;
      const bright = n % 12 === lit;
      put(x, y, bright ? C.WHITE : C.GOLD);
      put(x + 1, y, bright ? C.GOLD_L : C.GOLD);
      if (f.ts < 6) continue;
      put(x, y + 1, bright ? C.GOLD_L : C.GOLD);
      put(x + 1, y + 1, C.LOAF_D);
    }
    at -= len;
    if (Math.abs(b.x * s - f.left - f.w / 2) > f.w || Math.abs(b.y * s - f.top - f.h / 2) > f.h) return;
  }
}

/** The ring to reach, and the player's own waypoint. */
function paintGoal(state: CaperState, f: Frame, sx: (x: number) => number, sy: (y: number) => number, tint: (x: number, y: number, c: number) => void): void {
  const s = f.ts / TILE;
  const ring = (x: number, y: number, r: number, c: number, d: number): void => {
    const px = sx(x);
    const py = sy(y);
    const R = r * s;
    if (px < -R || py < -R || px > f.w + R || py > f.h + R) return;
    for (let j = -Math.ceil(R); j <= R; j++) {
      for (let i = -Math.ceil(R); i <= R; i++) {
        const k = Math.sqrt(i * i + j * j);
        if (k > R) continue;
        if (k > R - 1.6) tint(px + i, py + j, c);
        else if (((i + j + (state.frame >> 3)) & 3) === 0) tint(px + i, py + j, d);
      }
    }
  };
  const pulse = [0, 0.6, 1.2, 0.6][(state.frame >> 4) & 3]!;
  if (state.job.kind !== JOB.NONE && state.job.has === 1) ring(state.job.x, state.job.y, 9 + pulse, C.RING, C.RING_D);
  else if (state.way.on === 1) ring(state.way.x, state.way.y, 6 + pulse, C.ROUTE, C.ROUTE);
}

/** Copies a sprite of codes, keeping the light that falls there. `rows` limits how much of it shows. */
function blit(f: Frame, sp: Sprite, x: number, y: number, rows = 999): void {
  const { w, h, data } = f;
  const x0 = x - sp.ox;
  const y0 = y - sp.oy;
  const n = Math.min(sp.h, rows);
  for (let j = Math.max(0, -y0); j < n; j++) {
    const py = y0 + j;
    if (py >= h) break;
    for (let i = Math.max(0, -x0); i < sp.w; i++) {
      const px = x0 + i;
      if (px >= w) break;
      const c = sp.data[j * sp.w + i]!;
      if (c === NONE) continue;
      const o = py * w + px;
      data[o] = c | (data[o]! & LIGHT_MASK);
    }
  }
}

function blitRoles(f: Frame, sp: Sprite, x: number, y: number, colors: Uint16Array): void {
  const { w, h, data } = f;
  const x0 = x - sp.ox;
  const y0 = y - sp.oy;
  for (let j = Math.max(0, -y0); j < sp.h; j++) {
    const py = y0 + j;
    if (py >= h) break;
    for (let i = Math.max(0, -x0); i < sp.w; i++) {
      const px = x0 + i;
      if (px >= w) break;
      const r = sp.data[j * sp.w + i]!;
      if (r === NONE) continue;
      const o = py * w + px;
      data[o] = colors[r]! | (data[o]! & LIGHT_MASK);
    }
  }
}

function shadowOf(f: Frame, sp: Sprite, x: number, y: number): void {
  const { w, h, data } = f;
  const x0 = x - sp.ox;
  const y0 = y - sp.oy;
  for (let j = Math.max(0, -y0); j < sp.h && y0 + j < h; j++) {
    for (let i = Math.max(0, -x0); i < sp.w && x0 + i < w; i++) if (sp.data[j * sp.w + i] !== NONE) data[(y0 + j) * w + x0 + i]! |= SHADOW;
  }
}

/** A vehicle going under: it breaks up into the water, tail last. */
function sinking(f: Frame, sp: Sprite, x: number, y: number, colors: Uint16Array, wet: number): void {
  const { w, h, data } = f;
  const gone = wet / 90;
  for (let j = 0; j < sp.h; j++) {
    for (let i = 0; i < sp.w; i++) {
      const r = sp.data[j * sp.w + i]!;
      const px = x - sp.ox + i;
      const py = y - sp.oy + j;
      if (r === NONE || px < 0 || py < 0 || px >= w || py >= h) continue;
      const k = (hash2(i, j) & 255) / 255;
      if (k < gone) {
        if (k > gone - 0.12) data[py * w + px] = C.FOAM;
        continue;
      }
      data[py * w + px] = gone > 0.45 ? (((i + j) & 1) === 0 ? C.WATER_D : colors[r]! | SHADOW) : colors[r]! | (gone > 0.2 ? SHADOW : 0);
    }
  }
}

function ghost(f: Frame, sp: Sprite, x: number, y: number): void {
  const { w, h, data } = f;
  for (let j = 0; j < sp.h; j++) {
    for (let i = 0; i < sp.w; i++) {
      if (((i + j) & 1) !== 0 || sp.data[j * sp.w + i] === NONE) continue;
      const px = x - sp.ox + i;
      const py = y - sp.oy + j;
      if (px >= 0 && py >= 0 && px < w && py < h) data[py * w + px] = C.RING;
    }
  }
}

function headlights(c: Car, s: number, left: number, top: number, w: number, h: number, lift: (x: number, y: number, l: number) => void): void {
  const cos = cosA(c.a);
  const sin = sinA(c.a);
  const nose = CARS[c.kind]!.len / 2;
  const x = c.x * s - left;
  const y = c.y * s - top;
  const reach = 38;
  if (x < -reach * s || y < -reach * s || x > w + reach * s || y > h + reach * s) return;
  const step = 0.8 / s;
  for (let d = nose; d < nose + reach; d += step) {
    // A fan with a rounded end.
    const end = nose + reach - d;
    const half = Math.min(2.4 + (d - nose) * 0.28, end < 8 ? 3 + end : 99);
    const level = d < nose + 14 ? 3 : d < nose + 28 ? 2 : 1;
    for (let k = -half; k <= half; k += step) lift(Math.round(x + (cos * d - sin * k) * s), Math.round(y + (sin * d + cos * k) * s), level);
  }
}

const STALL_HUES = [HUE.RED, HUE.MINT, HUE.BLUE, HUE.MUSTARD, HUE.PLUM, HUE.ORANGE] as const;

function stall(put: (x: number, y: number, c: number) => void, x: number, y: number, s: number, v: number): void {
  const n = Math.max(5, Math.round(10 * s));
  const m = Math.max(4, Math.round(8 * s));
  const hue = STALL_HUES[v % STALL_HUES.length]!;
  const stripe = Math.max(1, Math.round(1.6 * s));
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < n; i++) {
      const on = Math.floor(i / stripe) % 2 === 0;
      const last = j === m - 1;
      put(x - (n >> 1) + i, y - (m >> 1) + j, on ? (last ? hue + 2 : j === 0 ? hue + 1 : hue) : last ? C.CREAM : C.WHITE);
    }
  }
}

/** One building: the walls the camera sees, then the roof. */
function paintBuilding(f: Frame, b: Building, fine: boolean, frame: number): void {
  const { w, h, data, ts, left, top } = f;
  const lean = b.z / (EYE - b.z);
  const x0 = b.x * ts - left;
  const y0 = b.y * ts - top;
  const bw = b.w * ts;
  const bh = b.h * ts;
  const dx = Math.round((x0 + bw / 2 - w / 2) * lean);
  const dy = Math.round((y0 + bh / 2 - h / 2) * lean);
  if (Math.max(x0, x0 + dx) + bw < 0 || Math.max(y0, y0 + dy) + bh < 0 || Math.min(x0, x0 + dx) > w || Math.min(y0, y0 + dy) > h) return;
  const [lit, dark] = wallColors(b);
  const n = Math.max(Math.abs(dx), Math.abs(dy));
  const floors = Math.max(1, Math.round(b.z / 6));
  const win = fine && b.style !== STYLE.CONTAINER && b.style !== STYLE.SILO && b.style !== STYLE.CHIMNEY && b.style !== STYLE.BANDSTAND;
  const pitch = Math.max(3, Math.round(ts * 0.55));
  if (b.round) {
    // A cylinder: discs from the ground up, darker to the right.
    const r = Math.min(bw, bh) / 2 - ts * 0.35;
    const cx = x0 + bw / 2;
    const cy = y0 + bh / 2;
    for (let k = 0; k < n; k++) {
      const ox = cx + (dx * k) / n;
      const oy = cy + (dy * k) / n;
      const band = b.style === STYLE.LIGHTHOUSE && Math.floor((k / n) * 5) % 2 === 1;
      for (let j = Math.ceil(oy - r); j <= oy + r; j++) {
        if (j < 0 || j >= h) continue;
        const e = Math.sqrt(Math.max(0, r * r - (j - oy) * (j - oy)));
        const i0 = Math.ceil(ox - e);
        const i1 = Math.floor(ox + e);
        for (const i of [i0, i0 + 1, i1 - 1, i1]) if (i >= 0 && i < w) data[j * w + i] = band ? (i > ox ? HUE.RED + 2 : HUE.RED) : i > ox ? dark : lit;
        if (j < oy - r + 1.5 || j > oy + r - 1.5) for (let i = i0; i <= i1; i++) if (i >= 0 && i < w) data[j * w + i] = band ? HUE.RED + 2 : j > oy ? dark : lit;
      }
    }
  } else {
    for (let k = 0; k < n; k++) {
      const ox = x0 + Math.trunc((dx * k) / n);
      const oy = y0 + Math.trunc((dy * k) / n);
      const floor = Math.floor((k / n) * floors);
      const f2 = (k / n) * floors - floor;
      const row = win && (n / floors >= 2 ? f2 >= 0.3 && f2 < 0.8 : (floor & 1) === 0) && k > 0;
      const wall = k === 0;
      // The wall whose foot is seen: left when the roof slides right, and so on.
      if (dx !== 0) {
        const px = dx > 0 ? ox : ox + bw - 1;
        const base = dx > 0 ? lit : dark;
        if (px >= 0 && px < w) {
          for (let j = Math.max(0, oy); j < Math.min(h, oy + bh); j++) {
            const u = j - oy;
            const isWin = row && u % pitch >= 1 && u % pitch < pitch - 1 && u > 1 && u < bh - 2;
            data[j * w + px] = isWin ? windowColor(b.id, floor, Math.floor(u / pitch), 0) : wall ? dark : base;
          }
        }
      }
      if (dy !== 0) {
        const py = dy > 0 ? oy : oy + bh - 1;
        const base = dy > 0 ? lit : dark;
        if (py >= 0 && py < h) {
          for (let i = Math.max(0, ox); i < Math.min(w, ox + bw); i++) {
            const u = i - ox;
            const isWin = row && u % pitch >= 1 && u % pitch < pitch - 1 && u > 1 && u < bw - 2;
            data[py * w + i] = isWin ? windowColor(b.id, floor, Math.floor(u / pitch), 1) : wall ? dark : base;
          }
        }
      }
    }
  }
  const roof = roofOf(b, ts);
  const rx = x0 + dx;
  const ry = y0 + dy;
  for (let j = Math.max(0, -ry); j < bh && ry + j < h; j++) {
    const from = Math.max(0, -rx);
    const to = Math.min(bw, w - rx);
    if (from >= to) break;
    if (!b.round) {
      data.set(roof.data.subarray(j * bw + from, j * bw + to), (ry + j) * w + rx + from);
      continue;
    }
    for (let i = from; i < to; i++) {
      const c = roof.data[j * bw + i]!;
      if (c !== NONE) data[(ry + j) * w + rx + i] = c;
    }
  }
  if (b.style === STYLE.WINDMILL) {
    // Four sails, turning.
    const cx = rx + bw / 2;
    const cy = ry + bh / 2;
    const reach = ts * 3.1;
    for (let k = 0; k < 4; k++) {
      const a = frame * 7 + k * 1024;
      const ca = cosA(a);
      const sa = sinA(a);
      for (let d = 0; d < reach; d += 0.6) {
        for (let e = 0; e < (d > reach * 0.25 ? ts * 0.7 : 0.6); e += 0.6) {
          const i = Math.round(cx + ca * d - sa * e);
          const j = Math.round(cy + sa * d + ca * e);
          if (i >= 0 && j >= 0 && i < w && j < h) data[j * w + i] = e < 0.6 ? C.WOOD_D : (Math.floor(d / 2) & 1) === 0 ? C.WHITE : C.CREAM;
        }
      }
    }
  }
}

/** Windows: most are dark by day; at night the palette lights half of them. */
function windowColor(id: number, floor: number, column: number, side: number): number {
  return hash2(id * 8 + side, floor * 64 + column, 31) % 5 < 2 ? C.WIN_LIT : C.WIN;
}

function paintFx(k: number, x: number, y: number, t: number, max: number, put: (x: number, y: number, c: number) => void, tint: (x: number, y: number, c: number) => void, ts: number): void {
  const p = t / Math.max(1, max);
  switch (k) {
    case FX.DUST:
    case FX.SMOKE: {
      const c = k === FX.DUST ? (p < 0.5 ? C.DUST : C.DUST_D) : p < 0.5 ? C.SMOKE : C.DUST_D;
      const r = p < 0.35 ? 1 : p < 0.7 ? 2 : 1;
      for (let j = 0; j < r; j++) for (let i = 0; i < r; i++) put(x + i, y + j, c);
      break;
    }
    case FX.SPARK:
      put(x, y, p < 0.6 ? C.SPARK : C.CONE);
      break;
    case FX.SPLASH: {
      const r = Math.round((1 + p * 7) * (ts / 8));
      for (let a = 0; a < 16; a++) if (p < 0.7 || (a & 1) === 0) tint(x + Math.round(cosA(a * 256) * r), y + Math.round(sinA(a * 256) * r * 0.8), C.FOAM);
      break;
    }
    case FX.FEATHER:
      put(x, y, C.GOOSE);
      if (p < 0.7) put(x + (t & 8 ? 1 : -1), y, C.GOOSE);
      break;
    case FX.LEAF:
      put(x, y, (t & 4) === 0 ? C.LEAF_L : C.LEAF);
      break;
    case FX.CRUMB:
      put(x, y, p < 0.5 ? C.LOAF_L : C.LOAF);
      break;
    case FX.HONK: {
      const r = 2 + Math.round(p * 6);
      for (let a = -2; a <= 2; a++) {
        put(x + r, y + a, C.WHITE);
        put(x - r, y + a, C.WHITE);
      }
      break;
    }
    case FX.RING: {
      const r = Math.round((2 + p * 12) * (ts / 8));
      for (let a = 0; a < 24; a++) put(x + Math.round(cosA((a * 4096) / 24) * r), y + Math.round(sinA((a * 4096) / 24) * r), p < 0.5 ? C.GOLD_L : C.GOLD);
      break;
    }
    default:
      put(x, y, C.FLOWER_A);
      put(x + 1, y, C.FLOWER_A);
  }
}

/** The Honk-copter: a goose-white bubble under a blurred rotor. */
function copter(state: CaperState, f: Frame, s: number, put: (x: number, y: number, c: number) => void, shade: (x: number, y: number) => void): void {
  const z = 60;
  const lean = z / (EYE - z);
  // It hangs back from its own light, on the far side of it.
  const gx = (state.heat.cx + 16) * s - f.left;
  const gy = (state.heat.cy - 22) * s - f.top;
  const x = Math.round(gx + (gx - f.w / 2) * lean);
  const y = Math.round(gy + (gy - f.h / 2) * lean);
  const r = Math.round(7 * s);
  const body = Math.max(2, Math.round(3.4 * s));
  for (let j = -body; j <= body; j++) for (let i = -body; i <= body; i++) if (i * i + j * j <= body * body) shade(Math.round(gx + 20 * s) + i, Math.round(gy + 26 * s) + j);
  for (let d = body; d < body + 8 * s; d++) {
    put(x + d, y, HUE.TEALM);
    put(x + d, y + 1, HUE.TEALM + 2);
  }
  put(x + body + Math.round(8 * s), y - 1, C.TAIL);
  for (let j = -body; j <= body; j++) {
    for (let i = -body; i <= body; i++) {
      if (i * i + j * j > body * body + 0.5) continue;
      put(x + i, y + j, i < -body * 0.2 && Math.abs(j) < body * 0.6 ? C.SCREEN : i + j < 0 ? HUE.WHITER + 1 : HUE.WHITER + 2);
    }
  }
  const a = state.frame * 260;
  for (let k = 0; k < 2; k++) {
    const ca = cosA(a + k * 1024);
    const sa = sinA(a + k * 1024);
    for (let d = -r * 1.5; d <= r * 1.5; d++) put(x + Math.round(ca * d), y + Math.round(sa * d), C.INK_2);
  }
}
