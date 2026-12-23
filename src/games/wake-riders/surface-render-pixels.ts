/**
 * Wake Riders' picture for terminals with colour and half blocks: the pond, its bank, the wakes, the
 * riders, and the pixel parts of the HUD, all on one canvas the size of the view.
 *
 * Bytes on the wire: only what changed since the last frame is sent, so everything that stands still
 * must draw identically frame after frame. Water, rocks and bank are painted once per pond and size;
 * a wake fades in FADE_LEVELS steps instead of continuously; reeds sprout in three stages instead of
 * blinking; the camera never moves. A frame of play then changes a few dozen cells.
 */

import type { Color } from '../../engine/contracts/index.js';
import { FIXED_ONE } from '../../engine/fixed/index.js';
import { DOWN, DX, DY, GRID_H, GRID_W, LEFT, RIGHT, cellIndex, type Arena } from './arena.js';
import { CLOSE_EVERY, FUEL_MAX, FUEL_MIN, PHASE_RACE, wakeLeft, type WakeState } from './module-state.js';
import { FADE_LEVELS, type WakePalette } from './palette.js';
import { Pix, noise } from '../../engine/util/pixkit.js';
import { PORTRAIT, SMALL_SWIMMER, SWIMMER, riderSprite, type RiderSprite } from './sprites.js';
import { edgeX, edgeY, type WakeLayout } from './surface-layout.js';
import { fadeLevel, splashAge, sproutAt, sproutStage } from './surface-render-pond.js';

/** Steps a wipeout's spray lasts, and until when its duck swims where it fell. */
const SPLASH_STEPS = 24;
const SWIM_STEPS = 150;
/** Steps a new ring of reeds takes to stand. */
const SHOOT_STEPS = 16;
/** Two cells of one wake laid at most this many steps apart follow each other. */
const FOLLOWS = 8;

const canvas = new Pix(1, 1);
const backdrops = new WeakMap<WakePalette, Map<string, Uint32Array>>();

// ─── What never changes during a round ───────────────────────────────────────────────────────────

/** Whether (x, y) is one of the four corners of the water box, which are bank and not rock. */
function isCorner(arena: Arena, x: number, y: number): boolean {
  const b = arena.bounds;
  return (x < b.x + 2 || x >= b.x + b.w - 2) && (y < b.y + 2 || y >= b.y + b.h - 2);
}

function backdrop(arena: Arena, lay: WakeLayout, pal: WakePalette, width: number, height: number): Uint32Array {
  let byKey = backdrops.get(pal);
  if (byKey === undefined) backdrops.set(pal, (byKey = new Map()));
  const key = `${arena.index}|${width}|${height}|${lay.hudRows}`;
  const hit = byKey.get(key);
  if (hit !== undefined) return hit;
  if (byKey.size > 12) byKey.clear();
  const p = new Pix(width, height, pal.grass);
  const top = lay.hudRows * 2;
  const x0 = edgeX(lay, lay.camX);
  const y0 = edgeY(lay, lay.camY);
  const x1 = edgeX(lay, lay.camX + lay.visW);
  const y1 = edgeY(lay, lay.camY + lay.visH);

  // The meadow: tufts of grass and a few flowers.
  for (let y = top; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const n = noise(x * 131 + y, 7);
      if (n < 0.05) p.set(x, y, pal.grassHi);
      else if (n < 0.11) p.set(x, y, pal.grassLo);
      else if (n > 0.994) p.set(x, y, pal.foam);
    }
  }
  // Sand round the water, and the water.
  const rim = Math.max(1, Math.round(lay.scale / 2));
  p.roundRect(x0 - rim, y0 - rim, x1 - x0 + 2 * rim, y1 - y0 + 2 * rim, rim, pal.sand);
  p.rect(x0 - rim, y1 + rim - 1, x1 - x0 + 2 * rim, 1, pal.sandLo);
  p.rect(x0, y0, x1 - x0, y1 - y0, pal.water);

  const rockAt = (x: number, y: number): boolean => x < 0 || y < 0 || x >= GRID_W || y >= GRID_H || arena.rock[cellIndex(x, y)] !== 0;
  const inView = (x: number, y: number): boolean => x >= lay.camX && y >= lay.camY && x < lay.camX + lay.visW && y < lay.camY + lay.visH;
  // Ripples: short dashes with a light middle, scattered (a regular pattern reads as stripes).
  for (let y = lay.camY; y < lay.camY + lay.visH; y++) {
    for (let x = lay.camX; x < lay.camX + lay.visW; x++) {
      if (rockAt(x, y) || noise(x * 57 + y, 3) > 0.03) continue;
      const px = edgeX(lay, x);
      const py = edgeY(lay, y);
      const long = 2 + Math.round(lay.scale * 1.4);
      for (let n = 0; n < long && px + n < x1; n++) if (!rockAt(x + Math.floor(n / lay.scale), y)) p.set(px + n, py, n > 0 && n < long - 1 && lay.scale > 2 ? pal.shore : pal.ripple);
    }
  }

  for (let y = lay.camY; y < lay.camY + lay.visH; y++) {
    for (let x = lay.camX; x < lay.camX + lay.visW; x++) {
      if (!rockAt(x, y)) continue;
      const l = edgeX(lay, x);
      const t = edgeY(lay, y);
      const r = edgeX(lay, x + 1);
      const b = edgeY(lay, y + 1);
      const up = rockAt(x, y - 1) || !inView(x, y - 1);
      const down = rockAt(x, y + 1) || !inView(x, y + 1);
      const left = rockAt(x - 1, y) || !inView(x - 1, y);
      const right = rockAt(x + 1, y) || !inView(x + 1, y);
      if (isCorner(arena, x, y)) continue;
      // An island has grass where it is widest; a rock is lit from above, with a worn, darker foot.
      const inland = [1, 2, 3].every((n) => rockAt(x + n, y) && rockAt(x - n, y) && rockAt(x, y + n) && rockAt(x, y - n));
      p.rect(l, t, r - l, b - t, inland ? pal.grass : pal.rock);
      for (let py = t; py < b; py++) for (let px = l; px < r; px++) if (noise(px * 97 + py, 11) < 0.1) p.set(px, py, inland ? pal.grassHi : pal.rockHi);
      if (!up) p.rect(l, t, r - l, 1, pal.rockHi);
      if (!down) p.rect(l, b - 1, r - l, 1, pal.rockLo);
      if (lay.scale >= 2) {
        if (!right) p.rect(r - 1, t + (up ? 0 : 1), 1, b - t - (up ? 0 : 1), pal.rockLo);
        // Round corners, and a light line where the water laps at the foot.
        if (!up && !left) p.set(l, t, pal.water);
        if (!up && !right) p.set(r - 1, t, pal.water);
        if (!down && !left) p.set(l, b - 1, pal.water);
        if (!down && !right) p.set(r - 1, b - 1, pal.water);
        if (!down) for (let px = l; px < r; px++) if (p.get(px, b) !== pal.rock && !rockAt(x, y + 1)) p.set(px, b, pal.shore);
      }
    }
  }
  // The four corners are bank: the meadow reaches in over the sand, with a round shore.
  if (arena.rock[cellIndex(arena.bounds.x, arena.bounds.y)] !== 0 && lay.visW === arena.bounds.w && lay.visH === arena.bounds.h) {
    const q = edgeX(lay, lay.camX + 2) - x0;
    for (const [sx, sy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      for (let dy = -rim; dy < q; dy++) {
        for (let dx = -rim; dx < q; dx++) {
          // How far out of the inner corner's circle: grass, then the sand of the shore, then water.
          const far = Math.hypot(Math.max(0, dx + 1), Math.max(0, dy + 1)) - q;
          if (far > 0.4) continue;
          const px = sx === 0 ? x0 + dx : x1 - 1 - dx;
          const py = sy === 0 ? y0 + dy : y1 - 1 - dy;
          p.set(px, py, far > -rim ? pal.sand : noise(px * 131 + py, 7) < 0.05 ? pal.grassHi : pal.grass);
        }
      }
    }
  }
  if (top > 0) p.rect(0, 0, width, top, pal.overlay);
  byKey.set(key, p.data);
  return p.data;
}

// ─── The pond ────────────────────────────────────────────────────────────────────────────────────

/** The colour of a reed bed at pixel (x, y): upright stems, some with a cattail on top. */
function reedColor(x: number, y: number, pal: WakePalette): Color {
  const stem = noise(x, 5);
  if ((x & 1) === 1) return stem < 0.5 ? pal.reedLo : pal.reed;
  const at = (y + Math.floor(stem * 9)) % 9;
  if (stem > 0.72 && at < 2) return pal.cattail;
  return at === 8 ? pal.sprout : pal.reedHi;
}

/** Paints the whole view of `cols` × `rows` cells except its words; the canvas is this module's own, good until the next call. */
export function paintPond(cols: number, rows: number, lay: WakeLayout, s: WakeState, arena: Arena, pal: WakePalette, still: boolean): Pix {
  const p = canvas.resize(cols, rows * 2);
  p.data.set(backdrop(arena, lay, pal, p.width, p.height));
  const ring = s.rings * 2;
  const stage = sproutStage(s);
  const ribbon = lay.scale >= 2;
  // The newest ring shoots up over a few steps, not all at once.
  const shot = still || s.phase !== PHASE_RACE ? SHOOT_STEPS : s.roundStep - s.closeStart - (s.rings - 1) * CLOSE_EVERY;

  for (let y = lay.camY; y < lay.camY + lay.visH; y++) {
    for (let x = lay.camX; x < lay.camX + lay.visW; x++) {
      const i = cellIndex(x, y);
      if (arena.rock[i] !== 0) continue;
      const edge = arena.edge[i]!;
      const left = wakeLeft(s, i);
      if (edge >= ring && left <= 0 && (stage === 0 || edge >= ring + 2)) continue;
      const l = edgeX(lay, x);
      const t = edgeY(lay, y);
      const r = edgeX(lay, x + 1);
      const b = edgeY(lay, y + 1);
      if (edge < ring && (edge < ring - 2 || shot >= SHOOT_STEPS || noise(i, 9) * SHOOT_STEPS <= shot)) {
        for (let py = t; py < b; py++) for (let px = l; px < r; px++) p.data[py * p.width + px] = reedColor(px, py, pal);
        continue;
      }
      if (left > 0) {
        const who = s.owner[i]! - 1;
        const level = fadeLevel(left);
        const core = pal.wake[who]![level]!;
        p.rect(l, t, r - l, b - t, core);
        // Its lines of foam go first.
        if (!ribbon || level >= FADE_LEVELS - 2) continue;
        const foam = pal.wakeFoam[who]![level]!;
        const joins = (dir: number): boolean => {
          const nx = x + DX[dir]!;
          const ny = y + DY[dir]!;
          if (nx < 0 || ny < 0 || nx >= GRID_W || ny >= GRID_H) return false;
          const j = cellIndex(nx, ny);
          return (s.owner[j] === s.owner[i] && wakeLeft(s, j) > 0 && Math.abs(s.laid[j]! - s.laid[i]!) <= FOLLOWS) || (s.r[who]!.alive && s.r[who]!.x === nx && s.r[who]!.y === ny && s.roundStep - s.laid[i]! <= FOLLOWS);
        };
        if (!joins(0)) p.rect(l, t, r - l, 1, foam);
        if (!joins(LEFT)) p.rect(l, t, 1, b - t, foam);
        if (b - t >= 3 && !joins(DOWN)) p.rect(l, b - 1, r - l, 1, foam);
        if (r - l >= 3 && !joins(RIGHT)) p.rect(r - 1, t, 1, b - t, foam);
        continue;
      }
      if (edge < ring || sproutAt(x, y, stage)) {
        const high = Math.max(1, Math.round((lay.scale * (edge < ring ? 3 : stage)) / 3));
        p.rect((l + r) >> 1, b - high, 1, high, pal.sprout);
      }
    }
  }

  // Reeds in the round corners, which the grid has as bank.
  if (ring > 0 && lay.visW === arena.bounds.w && lay.visH === arena.bounds.h) {
    for (const cy of [lay.camY, lay.camY + lay.visH - 2]) {
      for (const cx of [lay.camX, lay.camX + lay.visW - 2]) {
        for (let y = edgeY(lay, cy); y < edgeY(lay, cy + 2); y++) for (let x = edgeX(lay, cx); x < edgeX(lay, cx + 2); x++) if (p.get(x, y) === pal.water) p.set(x, y, reedColor(x, y, pal));
      }
    }
  }

  // The thrown: spray, then a duck swimming home. Under the riders, who still race.
  for (let i = 0; i < s.riders; i++) {
    const age = splashAge(s, i);
    if (age >= 0 && age < SWIM_STEPS) paintFallen(p, lay, s, i, age, pal, still);
  }
  // Riders from the back to the front of the picture.
  const order = [0, 1, 2, 3].filter((i) => i < s.riders && s.r[i]!.alive).sort((a, b) => s.r[a]!.y - s.r[b]!.y || a - b);
  for (const i of order) paintRider(p, lay, s, i, pal, still);
  return p;
}

const lettersOf = (pal: WakePalette, i: number): Readonly<Record<string, Color>> => ({ H: pal.hull[i]!, h: pal.hullHi[i]!, d: pal.hullLo[i]!, Y: pal.duck, y: pal.duckLo, O: pal.beak, K: pal.eye });

/** `sprite` in rider `i`'s colours with its top-left at (`x`, `y`), each of its pixels `times` pixels square. */
export function drawSprite(p: Pix, sprite: RiderSprite, x: number, y: number, times: number, pal: WakePalette, i: number, dim = false): void {
  const ink = lettersOf(pal, i);
  sprite.rows.forEach((row, sy) => {
    for (let sx = 0; sx < row.length; sx++) {
      const color = ink[row[sx]!];
      if (color !== undefined) p.rect(x + sx * times, y + sy * times, times, times, color, dim ? 0.45 : 1);
    }
  });
}

function paintRider(p: Pix, lay: WakeLayout, s: WakeState, i: number, pal: WakePalette, still: boolean): void {
  const r = s.r[i]!;
  const t = Math.min(1, r.progress / FIXED_ONE);
  const fx = r.px + (r.x - r.px) * t;
  const fy = r.py + (r.y - r.py) * t;
  const l = edgeX(lay, fx);
  const top = edgeY(lay, fy);
  const w = Math.max(1, Math.round(lay.scale));
  const { sprite, times } = riderSprite(r.dir, lay.scale);
  const sw = sprite.width * times;
  const sh = sprite.height * times;
  const side = r.dir === RIGHT || r.dir === LEFT;
  // The front of the ski is the front of its cell; across the lane it sits in the middle of it.
  const x = r.dir === RIGHT ? l + w - sw : r.dir === LEFT ? l : l + ((w - sw) >> 1);
  const y = side ? top + w - sh + (lay.scale >= 2 ? 1 : 0) : r.dir === DOWN ? top + w - sh : top;
  if (lay.scale >= 1.6 && r.boosting) {
    // Under boost the stern throws spray.
    const beat = still ? 0 : (s.roundStep >> 2) & 1;
    const bx = -DX[r.dir]!;
    const by = -DY[r.dir]!;
    const sternX = r.dir === RIGHT ? x : r.dir === LEFT ? x + sw - 1 : x + (sw >> 1);
    const sternY = side ? y + sh - 2 : r.dir === DOWN ? y : y + sh - 1;
    const reach = 4 + beat;
    for (let n = 1; n <= reach; n++) {
      const spread = Math.min(3, 1 + ((n + beat) >> 1));
      p.set(sternX + bx * n + by * spread, sternY + by * n + bx * spread, pal.foam);
      p.set(sternX + bx * n - by * spread, sternY + by * n - bx * spread, pal.foam);
      p.set(sternX + bx * n, sternY + by * n, pal.foam);
    }
  }
  drawSprite(p, sprite, x, y, times, pal, i);
}

function paintFallen(p: Pix, lay: WakeLayout, s: WakeState, i: number, age: number, pal: WakePalette, still: boolean): void {
  const r = s.r[i]!;
  if (r.x < lay.camX - 1 || r.y < lay.camY - 1 || r.x > lay.camX + lay.visW || r.y > lay.camY + lay.visH) return;
  // It fell where it came from: what it hit is in the next cell.
  const cx = edgeX(lay, r.px) + lay.scale / 2;
  const cy = edgeY(lay, r.py) + lay.scale / 2;
  const small = lay.scale < 1.6;
  if (still || age >= SPLASH_STEPS / 2) {
    const duck = small ? SMALL_SWIMMER : SWIMMER;
    const bob = still ? 0 : (age >> 4) & 1;
    const x = Math.round(cx - duck.width / 2);
    const y = Math.round(cy - duck.height / 2) + (small ? 0 : bob);
    if (!small) p.rect(x - 1 + bob, y + duck.height, duck.width + 1, 1, pal.shore);
    drawSprite(p, duck, x, y, 1, pal, i);
  }
  if (still || age >= SPLASH_STEPS) return;
  const t = age / SPLASH_STEPS;
  const far = lay.scale * (0.8 + 2.4 * (1 - (1 - t) ** 2));
  if (age < 6) p.ellipse(cx, cy, lay.scale * (0.6 + age * 0.12), lay.scale * (0.6 + age * 0.12), pal.foam);
  // A ring runs out over the water, and drops fly up and fall back.
  if (t < 0.8) p.ring(cx, cy, far, far * 0.8, pal.shore);
  for (let n = 0; n < 9; n++) {
    const a = (n / 9) * 2 * Math.PI + i;
    const size = lay.scale >= 3 && n % 3 === 0 && t < 0.6 ? 2 : 1;
    p.rect(cx + Math.cos(a) * far * 1.25, cy + Math.sin(a) * far - Math.sin(t * Math.PI) * lay.scale * 2, size, size, pal.foam);
  }
}

// ─── The HUD's pictures ──────────────────────────────────────────────────────────────────────────

/** The portrait in the six pixels the HUD strip is high. */
const ICON: RiderSprite = Object.freeze({ width: PORTRAIT.width, height: 6, rows: Object.freeze([0, 1, 2, 4, 5, 6].map((n) => PORTRAIT.rows[n]!)) });

/** Pixels a pip takes with the gap after it. */
export const PIP = 4;

/** Rider `i`'s portrait at pixel `x` of the big HUD, and a pip per round to win, `won` of them filled (`pop` 0..1 grows the last one). */
export function paintRiderSlot(p: Pix, x: number, i: number, won: number, target: number, out: boolean, pal: WakePalette, pop: number): void {
  drawSprite(p, ICON, x, 0, 1, pal, i, out);
  for (let n = 0; n < target; n++) {
    const px = x + 11 + n * PIP;
    p.rect(px, 3, 3, 2, pal.track);
    if (n < won - 1 || (n === won - 1 && pop >= 1)) p.rect(px, 3, 3, 2, pal.duck);
    else if (n === won - 1) p.rect(px - 1, 2, 5, 4, pal.foam);
  }
}

/** The boost tank: a bar that empties, with a mark where an empty one starts to work again. */
export function paintTank(p: Pix, x: number, width: number, fuel: number, spent: boolean, pal: WakePalette): void {
  p.rect(x, 3, width, 2, pal.track);
  const lit = Math.ceil((fuel * width) / FUEL_MAX);
  p.rect(x, 3, lit, 2, spent ? pal.sandLo : pal.duck);
  if (spent) p.rect(x + Math.round((FUEL_MIN * width) / FUEL_MAX), 3, 1, 2, pal.foam);
}
