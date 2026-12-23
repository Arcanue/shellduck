/**
 * The pond as a picture of half-block pixels: teal water with still ripples, the floe as a slab of
 * ice seen from the side and above (a bright rim, a side that stands in the water), rubber ducks that
 * stand on it and face where they are going, their arrows, and what happens in a slide: ducks lean
 * into the launch, leave tracks, spark when they meet, and go in with a splash. On a crack a line runs
 * round the ice, then the lost rim breaks into chunks that drift off and sink.
 *
 * The ice and the water only change when the floe does, so they are painted once and copied; from
 * frame to frame nothing but the ducks and the arrows moves.
 */

import type { Color, Surface } from '../../engine/contracts/index.js';
import { fromFixed, hash32 } from '../../engine/contracts/index.js';
import { CRACK_AT, REVEAL_FRAMES, SHRINK_FRAMES, drawnOrder, type Move, type PondState } from './module-state.js';
import { FALL_FRAMES, soloSlide, type Duck, type Floe } from './physics.js';
import type { PondArt } from './palette.js';
import { Pix, blend, clamp01, easeOut } from '../../engine/util/pixkit.js';
import { duckSprite, type DuckSprite } from './sprites.js';
import { arrowsOf, facing, selectedDuck, sunk } from './view-state.js';
import { footOf, toPixel, type PondLayout } from './surface-layout.js';

/** What the painters need beside the state. */
export interface Scene {
  readonly lay: PondLayout;
  readonly art: PondArt;
  readonly state: PondState;
  /** The local seat, or -1. */
  readonly local: number;
  readonly timeMs: number;
  readonly still: boolean;
}

/** A 32-bit mix of three integers: the cosmetic noise of the picture (snow, ripples). */
function mix32(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h ^ c, 0x27d4eb2f);
  h ^= h >>> 13;
  return h >>> 0;
}

/** The 48 rim wobbles (-1..1) of a round, fixed per round so the edge looks chipped (49th = the 1st). */
function rimTable(seed: number, round: number): Float64Array {
  const t = new Float64Array(49);
  for (let i = 0; i < 48; i++) t[i] = ((hash32(`pp/rim/${seed}/${round}/${i}`) & 0xff) / 255) * 2 - 1;
  t[48] = t[0]!;
  return t;
}

function rimNoise(table: Float64Array, angle: number): number {
  const u = ((angle + Math.PI) / (2 * Math.PI)) * 48;
  const bucket = Math.min(47, Math.floor(u));
  const t = u - bucket;
  return table[bucket]! * (1 - t) + table[bucket + 1]! * t;
}

const disc = (f: Floe): { readonly x: number; readonly y: number; readonly r: number } => ({ x: fromFixed(f.cx), y: fromFixed(f.cy), r: fromFixed(f.r) });

const canvas = new Pix(1, 1);
let kept: { readonly key: string; readonly data: Uint32Array } | undefined;

/** The canvas for a view, with the water and the ice painted on it. */
export function paintPond(view: Surface, scene: Scene): Pix {
  const { lay, art, state: st } = scene;
  const p = canvas.resize(view.width, view.height * 2);
  const f = (d: Floe): string => `${d.cx},${d.cy},${d.r}`;
  const shrink = st.phase === 'shrink' ? st.phaseFrames : -1;
  // The chunks move every other frame: a slow drift, at half the bytes.
  const key = `${p.width}x${p.height}/${lay.scale}/${lay.scaleY}/${lay.cy}/${f(st.floe)}/${shrink >= 0 ? `${f(st.nextFloe)}/${f(st.oldFloe)}/${shrink < CRACK_AT ? shrink : shrink >> 1}` : ''}/${st.seed}/${st.match}/${st.round}/${art.ice}/${art.water}/${art.deep}`;
  if (kept !== undefined && kept.key === key) p.data.set(kept.data);
  else {
    paintBase(p, scene, shrink);
    kept = { key, data: Uint32Array.from(p.data) };
  }
  return p;
}

function paintBase(p: Pix, { lay, art, state: st }: Scene, shrink: number): void {
  const floe = disc(st.floe);
  const next = disc(st.nextFloe);
  const old = disc(st.oldFloe);
  const sx = lay.scale;
  const sy = lay.scaleY;
  const rim = rimTable(st.seed, st.match * 64 + st.round);
  const wall = lay.wall / sy;
  const line = 1.1 / sy;
  const band = Math.max(1.2, 1.6 / sy);
  const drifting = shrink >= CRACK_AT;
  const drift = drifting ? ((shrink - (shrink & 1) - CRACK_AT) / (SHRINK_FRAMES - CRACK_AT)) : 0;
  // The crack runs round the ice from one side.
  const run = shrink >= 0 && !drifting ? clamp01(shrink / (CRACK_AT - 1)) * Math.PI : 0;
  const edgeAt = (dx: number, dy: number): number => floe.r + rimNoise(rim, Math.atan2(dy, dx)) * 0.2;
  for (let py = 0; py < p.height; py++) {
    const wy = (py + 0.5 - lay.cy) / sy;
    for (let px = 0; px < p.width; px++) {
      const wx = (px + 0.5 - lay.cx) / sx;
      const dx = wx - floe.x;
      const dy = wy - floe.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      let c: Color = art.water;
      const near = Math.abs(d - floe.r) < wall + 1.5;
      const edge = near ? edgeAt(dx, dy) : floe.r;
      if (d <= edge) {
        // Ice: a bright rim, a band in shade inside it, snow where it is trodden least.
        c = d > edge - line ? art.rim : d > edge - band - line ? art.iceShade : art.ice;
        if (c === art.ice && (mix32(Math.floor(px / 2), py, 1) & 31) === 0) c = art.snow;
        if (run > 0) {
          const wobble = ((mix32(Math.floor(px / 3), 7, st.round) & 3) - 1.5) * 0.14;
          const nx = wx - next.x;
          const ny = wy - next.y;
          if (Math.abs(Math.sqrt(nx * nx + ny * ny) + wobble - next.r) < 0.7 / sy && Math.abs(Math.atan2(ny, nx)) <= run) c = art.crack;
        }
      } else {
        const up = dy - wall;
        const du = near ? Math.sqrt(dx * dx + up * up) : d;
        if (dy > 0 && near && du <= edgeAt(dx, up)) {
          // The side of the floe, darker at its foot.
          const low = dy - wall * 0.55;
          c = Math.sqrt(dx * dx + low * low) <= edgeAt(dx, low) ? art.wall : art.wallLow;
        } else {
          const gap = (dy > 0 ? du : d) - floe.r;
          // The water laps at the ice, and has a few still ripples.
          if (gap < 0.34) c = art.shore;
          else if (gap > 0.95 && gap < 1.2 && Math.floor(Math.atan2(dy, dx) * 9) % 4 !== 0) c = art.ripple;
          else if ((mix32(Math.floor((px + py * 7) / 7), py, 3) & 31) === 0) c = art.ripple;
          if (drifting) {
            const ox = wx - old.x;
            const oy = wy - old.y;
            const od = Math.sqrt(ox * ox + oy * oy);
            const out = drift * 1.6;
            const angle = Math.atan2(oy, ox);
            const chunk = Math.floor(((angle + Math.PI) / (2 * Math.PI)) * 24);
            const back = Math.sqrt((wx - next.x - Math.cos(angle) * out) ** 2 + (wy - next.y - Math.sin(angle) * out) ** 2);
            // Chunks break off with gaps between them, and go down one after another.
            const gone = drift * 1.5 - (mix32(chunk, 5, st.round) & 7) / 14;
            const within = ((angle + Math.PI) / (2 * Math.PI)) * 24 - chunk;
            if (od <= old.r + out && back > next.r + 0.3 && gone < 1 && within > 0.06 + drift * 0.25 && within < 0.94 - drift * 0.25) c = blend(art.iceShade, art.water, Math.max(0, Math.round(gone * 5) / 5));
          }
        }
      }
      p.data[py * p.width + px] = c;
    }
  }
}

// ─── Ducks ───────────────────────────────────────────────────────────────────────────────────────

/** A duck's own colours. */
function inks(art: PondArt, seat: number): Readonly<Record<string, Color>> {
  return { Y: art.body[seat]!, y: art.bodyLo[seat]!, h: art.bodyHi[seat]!, O: art.beak, K: art.eye };
}

/** The headgear of `seat`, on a sprite whose top-left is (`x`, `y`): none, a bobble hat, a scarf, a pointed hat. */
function paintHat(p: Pix, sprite: DuckSprite, x: number, y: number, seat: number, art: PondArt, k: number, rows: number): void {
  if (sprite.height < 8 || rows < 6) return;
  const hx = x + sprite.headX * k;
  const hat = art.hat[seat]!;
  if (seat === 1) {
    p.rect(hx - 2 * k, y, 5 * k, k, art.rim);
    p.rect(hx - 2 * k, y - k, 5 * k, k, hat);
    p.rect(hx - k, y - 2 * k, 3 * k, k, hat);
    p.rect(hx, y - 3 * k, k, k, art.gold);
  } else if (seat === 2) {
    const [row, from, width] = sprite.neck;
    p.rect(x + from * k, y + row * k, width * k, k, hat);
    p.rect(x + (from + 1) * k, y + (row + 1) * k, k, 2 * k, hat);
  } else if (seat === 3) {
    p.rect(hx - 2 * k, y, 5 * k, k, art.rim);
    p.rect(hx - k, y - 2 * k, 3 * k, 2 * k, hat);
    p.rect(hx, y - 4 * k, k, 2 * k, hat);
  }
}

export interface DuckPose {
  /** Width and height against the sprite's own (squash and stretch). */
  readonly wide?: number;
  readonly tall?: number;
  /** Rows of the sprite above the water (all of them when missing). */
  readonly show?: number;
  readonly times?: number;
  /** False: no line round it. */
  readonly line?: boolean;
  /** Two lines all round it, this colour outside the dark one: it stands apart from the ducks behind it. */
  readonly halo?: Color;
}

/** A duck standing with the middle of its foot at (`cx`, `foot`). */
export function paintDuck(p: Pix, sprite: DuckSprite, cx: number, foot: number, seat: number, art: PondArt, pose: DuckPose = {}): void {
  const k = pose.times ?? 1;
  const w = Math.max(1, Math.round(sprite.width * k * (pose.wide ?? 1)));
  const h = Math.max(1, Math.round(sprite.height * k * (pose.tall ?? 1)));
  const show = Math.min(h, Math.round((pose.show ?? sprite.height) * k));
  const x = Math.round(cx - w / 2);
  const y = Math.round(foot) - show + 1;
  const ink = inks(art, seat);
  const solid = (row: number, q: number): boolean => row >= 0 && row < h && q >= 0 && q < w && ink[sprite.rows[Math.min(sprite.height - 1, Math.floor(((row + 0.5) * sprite.height) / h))]![Math.min(sprite.width - 1, Math.floor(((q + 0.5) * sprite.width) / w))]!] !== undefined;
  if (pose.halo !== undefined) {
    const line = sprite.height >= 8 ? 2 : 1;
    for (let row = -line; row < show + line; row++) {
      for (let q = -line; q < w + line; q++) {
        let near = 3;
        for (let dy = -line; dy <= line; dy++) for (let dx = -line; dx <= line; dx++) if (row + dy < show && solid(row + dy, q + dx)) near = Math.min(near, Math.abs(dx) + Math.abs(dy));
        if (near > 0 && near <= line) p.set(x + q, y + row, near === line ? pose.halo : art.edge[seat]!);
      }
    }
  } else if (sprite.height >= 5 && pose.line !== false) {
    // A dark line round it, so ducks in a row stay apart. The small ones have it over the head only.
    const around = sprite.height >= 8;
    for (let row = -1; row <= (around ? show : 0); row++) {
      for (let q = -1; q <= w; q++) {
        if (solid(row, q) && row < show) continue;
        if (solid(row + 1, q) || (around && (solid(row, q - 1) || solid(row, q + 1) || solid(row - 1, q)))) p.set(x + q, y + row, (around ? art.edge : art.bodyLo)[seat]!);
      }
    }
  }
  for (let row = 0; row < show; row++) {
    const src = sprite.rows[Math.min(sprite.height - 1, Math.floor(((row + 0.5) * sprite.height) / h))]!;
    for (let q = 0; q < w; q++) {
      const color = ink[src[Math.min(sprite.width - 1, Math.floor(((q + 0.5) * sprite.width) / w))]!];
      if (color !== undefined) p.set(x + q, y + row, color);
    }
  }
  paintHat(p, sprite, x, y, seat, art, k, show / k);
}

/** Everything on the ice and in the water beside it. */
export function paintDucks(p: Pix, scene: Scene): void {
  const { lay, art, state: st, local, timeMs, still } = scene;
  const at = (d: Duck): { readonly px: number; readonly py: number } => toPixel(lay, fromFixed(d.x), fromFixed(d.y));
  const large = lay.scale >= 3.6;
  const chosen = selectedDuck(st, local);
  const rx = lay.scale * 1.05;
  const ry = lay.scaleY * 0.85;

  // Tracks in the snow behind the ducks that slide.
  for (const d of st.ducks) {
    if (!d.alive) continue;
    const { px, py } = at(d);
    if (st.phase === 'slide') {
      const back = Math.min(9, st.phaseFrames);
      for (const side of large ? [-0.5, 0.5] : [0]) {
        const nx = fromFixed(d.vx);
        const ny = fromFixed(d.vy);
        if (Math.hypot(nx, ny) < 0.05) continue;
        const n = Math.hypot(nx, ny);
        const ox = (-ny / n) * side * lay.scale;
        const oy = (nx / n) * side * lay.scaleY;
        p.line(px + ox, py + oy, px + ox - nx * back * lay.scale, py + oy - ny * back * lay.scaleY, art.shadow);
      }
    }
    p.ellipse(px, py, Math.max(1, rx - 0.4), Math.max(0, ry * 0.6), art.shadow);
  }

  if (chosen >= 0) {
    // The duck whose turn it is to be aimed stands in a ring.
    const { px, py } = at(st.ducks[chosen]!);
    const beat = still ? 0 : 0.5 + 0.5 * Math.sin(timeMs / 260);
    p.ring(px, py, rx + (large ? 2 : 1.4), ry + (large ? 1.6 : 1), beat > 0.5 ? art.mark : art.arrow[local]!);
    if (large) p.ring(px, py, rx + 3, ry + 2.4, beat > 0.5 ? art.mark : art.arrow[local]!);
  }
  paintArrows(p, scene, chosen);

  // Nearer ducks stand in front, and the one being aimed in front of them all, whole.
  for (const i of drawnOrder(st, chosen)) {
    const d = st.ducks[i]!;
    const { px, py } = at(d);
    const sprite = duckSprite(facing(st, i, local), lay.scale);
    if (d.alive) {
      const foot = py + footOf(lay);
      const hop = i === chosen && !still ? Math.max(0, Math.sin(timeMs / 260)) * (large ? 1.6 : 0) : 0;
      paintDuck(p, sprite, px, foot - hop, d.owner, art, i === chosen ? { halo: large ? art.rim : art.mark } : still ? {} : lean(st, i));
    } else if (d.fall >= 0 && sunk(st, d) < FALL_FRAMES) paintSplash(p, scene, sprite, px, py, d);
  }
  paintBumps(p, scene);
}

/** Squash before a launch, stretch as it goes. */
function lean(st: PondState, i: number): DuckPose {
  const d = st.ducks[i]!;
  const move = st.revealed[d.owner]?.[i - d.owner * st.ducksPer];
  if (move === undefined || move.power === 0) return {};
  if (st.phase === 'reveal' && st.phaseFrames >= REVEAL_FRAMES - 6) return { wide: 1.12, tall: 0.8 };
  if (st.phase === 'slide' && st.phaseFrames < 5) return { wide: 0.9, tall: 1.12 };
  return {};
}

/** Where a duck went in: it goes under while drops fly and rings run out. */
function paintSplash(p: Pix, scene: Scene, sprite: DuckSprite, x: number, y: number, d: Duck): void {
  const { lay, art, still } = scene;
  const t = sunk(scene.state, d) / FALL_FRAMES;
  const foot = y + lay.scaleY;
  const under = clamp01((t - 0.12) / 0.6);
  if (under < 1) paintDuck(p, sprite, x, foot, d.owner, art, { show: sprite.height * (1 - under) });
  for (const late of [0, 0.25]) {
    const k = clamp01((t - late) / (1 - late));
    if (k > 0 && k < 1) p.ring(x, foot, lay.scale * (1 + easeOut(k) * 2.6), lay.scaleY * (0.8 + easeOut(k) * 2.2), late === 0 ? art.splash : art.shore);
  }
  if (still || t > 0.6) return;
  const k = t / 0.6;
  for (let n = 0; n < 8; n++) {
    const a = (n / 8) * 2 * Math.PI + d.owner;
    const far = lay.scale * (0.8 + 1.9 * easeOut(k));
    const size = lay.scale >= 3.6 && n % 2 === 0 && k < 0.7 ? 2 : 1;
    p.rect(x + Math.cos(a) * far, foot + Math.sin(a) * far * 0.45 - Math.sin(k * Math.PI) * lay.scale * 2.2, size, size, art.splash);
  }
}

/** A spark where two ducks have just met: they are close, and part fast. */
function paintBumps(p: Pix, { lay, art, state: st }: Scene): void {
  if (st.phase !== 'slide') return;
  for (let i = 0; i < st.ducks.length; i++) {
    const a = st.ducks[i]!;
    if (!a.alive) continue;
    for (let j = i + 1; j < st.ducks.length; j++) {
      const b = st.ducks[j]!;
      if (!b.alive) continue;
      const dx = fromFixed(b.x - a.x);
      const dy = fromFixed(b.y - a.y);
      const gap = Math.hypot(dx, dy) - 2;
      if (gap > 0.9 || gap < -0.5) continue;
      const apart = (dx * fromFixed(b.vx - a.vx) + dy * fromFixed(b.vy - a.vy)) / (gap + 2);
      if (apart < 0.1 || gap > apart * 3) continue;
      const { px, py } = toPixel(lay, fromFixed(a.x) + dx / 2, fromFixed(a.y) + dy / 2);
      const r = lay.scale * (0.35 + 0.35 * (gap / (apart * 3)));
      const y = py - lay.scaleY;
      for (let n = 0; n < 8; n++) {
        const t = (n / 8) * 2 * Math.PI;
        p.line(px + Math.cos(t) * r, y + Math.sin(t) * r * 0.8, px + Math.cos(t) * r * (n % 2 === 0 ? 2.4 : 1.7), y + Math.sin(t) * r * (n % 2 === 0 ? 1.9 : 1.3), art.gold);
      }
      p.ellipse(px, y, r, r * 0.8, art.rim);
    }
  }
}

// ─── Arrows ──────────────────────────────────────────────────────────────────────────────────────

function paintArrows(p: Pix, scene: Scene, chosen: number): void {
  const { state: st } = scene;
  const grow = st.phase === 'reveal' && !scene.still ? easeOut((st.phaseFrames + 2) / (REVEAL_FRAMES * 0.6)) : 1;
  for (const a of arrowsOf(st, scene.local)) {
    if (a.move.power > 0) paintArrow(p, scene, st.ducks[a.duck]!, a.move, grow, a.duck === chosen);
    else if (a.duck === chosen) paintAim(p, scene, st.ducks[a.duck]!, a.move);
  }
}

/** A duck that stays put still shows where it looks: a small head beside it. */
function paintAim(p: Pix, { lay, art }: Scene, d: Duck, move: Move): void {
  const a = (move.dir / 16) * 2 * Math.PI;
  const { px, py } = toPixel(lay, fromFixed(d.x) + Math.cos(a) * 2.6, fromFixed(d.y) + Math.sin(a) * 2.6);
  head(p, lay, px, py, Math.cos(a) * lay.scale, Math.sin(a) * lay.scaleY, art.arrow[d.owner]!);
}

/** An arrowhead with its tip at (`x`, `y`), pointing along (`dx`, `dy`) in pixels. */
function head(p: Pix, lay: PondLayout, x: number, y: number, dx: number, dy: number, color: Color): void {
  const n = Math.hypot(dx, dy) || 1;
  const ux = dx / n;
  const uy = dy / n;
  const long = lay.scale >= 3.6 ? 6 : lay.scale >= 2 ? 3 : 2;
  const half = lay.scale >= 3.6 ? 3 : lay.scale >= 2 ? 1.5 : 1;
  p.poly([[x, y], [x - ux * long - uy * half, y - uy * long + ux * half], [x - ux * long + uy * half, y - uy * long - ux * half]], color);
}

/** The way a duck goes when nothing is in its way: dashes to where it stops, or to where it leaves the ice. */
function paintArrow(p: Pix, { lay, art, state: st, timeMs, still }: Scene, d: Duck, move: Move, grow: number, lively: boolean): void {
  const end = soloSlide(d.x, d.y, move.dir, move.power, st.floe);
  const a = toPixel(lay, fromFixed(d.x), fromFixed(d.y));
  const b = toPixel(lay, fromFixed(end.x), fromFixed(end.y));
  const dx = (b.px - a.px) * grow;
  const dy = (b.py - a.py) * grow;
  const len = Math.hypot(dx, dy);
  const color = art.arrow[d.owner]!;
  const large = lay.scale >= 3.6;
  const from = lay.scale * 1.5;
  if (len <= from) return;
  const ux = dx / len;
  const uy = dy / len;
  const dash = large ? 6 : 3;
  // The dashes of the duck being aimed run towards the end.
  const shift = lively && !still ? Math.floor(timeMs / 90) % dash : 0;
  for (let t = from; t < len - (large ? 4 : 2); t++) {
    if ((((Math.round(t) - shift) % dash) + dash) % dash >= dash / 2) continue;
    p.set(a.px + ux * t, a.py + uy * t, color);
    if (large) p.set(a.px + ux * t, a.py + uy * t + 1, color);
  }
  const x = a.px + dx;
  const y = a.py + dy;
  if (end.off && grow >= 1) {
    // It would go in: a cross on the water.
    const arm = large ? 3 : 1;
    for (let k = -arm; k <= arm; k++) {
      for (const w of large ? [0, 1] : [0]) {
        p.set(x + k + w, y + k * 0.8, art.danger);
        p.set(x + k + w, y - k * 0.8, art.danger);
      }
    }
    return;
  }
  head(p, lay, x, y, dx, dy, color);
}
