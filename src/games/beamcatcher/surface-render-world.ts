/**
 * The painted night: sky, moon, hills and pond, and everything that flies, in half-block pixels.
 *
 * The backdrop never moves, so between two frames only what flies is sent to the terminal. For the
 * same reason a shake moves the ships and beams by a pixel and leaves the sky where it is, and
 * nothing ever tints the whole window.
 */

import type { Color } from '../../engine/contracts/index.js';
import { FONT_5, FONT_7, Pix, blend, fitScale, noise } from '../../engine/util/pixkit.js';
import { bossPhase } from './bosses.js';
import { blastColumns, mirrored, shieldRadius, sin, sweepAt, wingmates } from './logic.js';
import { Bit, POPUP_STEPS, RING_STEPS } from './module-fx.js';
import { INK, SKIES, SKIES_256, SPRITE, type Sky } from './palette.js';
import { DUCKLING, ROCKET, SHIPS, type Sprite } from './sprites.js';
import type { BeamLayout } from './surface-layout.js';
import { KINDS, PERFECT_STEPS, SHIP_Y, SWEEP_BURN, SWEEP_WARN, WATER_Y, WORLD_W, isBoss } from './tuning.js';
import { Kind, Mode, Phase, type BeamState, type Foe } from './types.js';
import { chapterOf } from './waves.js';

export interface WorldLook {
  /** A preview: wings, twinkles and small sparks hold still (4 KB a frame, FRAME_BUDGETS.hubIdle). */
  readonly calm: boolean;
  /** Reduced motion: no shake. */
  readonly still: boolean;
  /** The terminal has 256 colours: use skies made of those (palette.ts). */
  readonly few: boolean;
}

/** World to pixels. */
interface Eye {
  readonly lay: BeamLayout;
  x(wx: number): number;
  y(wy: number): number;
}
const eyeOf = (lay: BeamLayout, dx = 0, dy = 0): Eye => ({
  lay,
  x: (wx) => wx * lay.sx + dx,
  y: (wy) => lay.top + wy * lay.sy + dy,
});

// ─── The backdrop ────────────────────────────────────────────────────────────────────────────────

const backdrops = new Map<string, Pix>();
const BACKDROPS_KEPT = 6;

/** The still part of the picture, painted once for each size and chapter. */
export function backdrop(lay: BeamLayout, chapter: number, few: boolean): Pix {
  const key = `${lay.cols}x${lay.rows}/${lay.top}/${chapter}/${few}`;
  let pix = backdrops.get(key);
  if (pix === undefined) {
    if (backdrops.size >= BACKDROPS_KEPT) backdrops.delete(backdrops.keys().next().value!);
    backdrops.set(key, (pix = paintBackdrop(lay, (few ? SKIES_256 : SKIES)[chapter]!, chapter, few)));
  }
  return pix;
}

function paintBackdrop(lay: BeamLayout, sky: Sky, chapter: number, few: boolean): Pix {
  const W = lay.cols;
  const H = lay.rows * 2;
  const pix = new Pix(W, H, sky.bands[0]!);
  const eye = eyeOf(lay);
  const shore = Math.round(eye.y(WATER_Y));
  // Twice the bands of the palette, each new one halfway between its neighbours.
  pix.bands(0, shore, few ? sky.bands : sky.bands.flatMap((c, i) => (i === 0 ? [c] : [blend(sky.bands[i - 1]!, c, 0.5), c])));
  const stars = Math.round((W * shore) / 90);
  for (let i = 0; i < stars; i++) {
    const y = noise(i, 2) * shore * 0.8;
    pix.set(noise(i, 1) * W, y, sky.star, 0.25 + 0.65 * noise(i, 3) * (1 - y / shore));
  }
  // The moon, with a soft ring of light and its old scars.
  const r = Math.max(3, Math.min(W * 0.055, H * 0.11));
  const mx = W * 0.82;
  const my = shore * 0.27;
  for (const [k, a] of [[1.9, 0.06], [1.5, 0.08], [1.22, 0.12]] as const) pix.ellipse(mx, my, r * k, r * k, sky.moon, a);
  pix.ellipse(mx, my, r, r, sky.moon);
  for (const [dx, dy, q] of [[-0.35, -0.25, 0.24], [0.3, 0.2, 0.3], [-0.2, 0.5, 0.16], [0.45, -0.4, 0.13]] as const) pix.ellipse(mx + dx * r, my + dy * r, q * r, q * r, sky.moonShade);
  // Clouds of the storm, or nothing.
  if (chapter === 2) for (let i = 0; i < 7; i++) pix.ellipse(noise(i, 7) * W, shore * (0.03 + 0.12 * noise(i, 8)), W * (0.07 + 0.08 * noise(i, 9)), Math.max(1.5, H * 0.035), sky.hillFar, 0.55);
  // Two rows of hills, the reeds, the pond.
  for (let x = 0; x < W; x++) {
    const u = (x / W) * 4096;
    const far = (0.1 + 0.045 * sin(u * 1.6 + 300 + chapter * 700) + 0.025 * sin(u * 3.9 + 900)) * shore;
    const near = (0.045 + 0.03 * sin(u * 2.3 + 2100 + chapter * 400) + 0.012 * sin(u * 7.1)) * shore;
    pix.rect(x, shore - far, 1, far, sky.hillFar);
    pix.rect(x, shore - near, 1, near, sky.hill);
    const edge = Math.min(x, W - 1 - x) / W;
    if (edge < 0.1 && noise(x, 11) > 0.45) pix.rect(x, shore - 2 - Math.round(noise(x, 12) * H * 0.07 * (1 - edge * 8)), 1, H * 0.09, sky.hill);
  }
  pix.bands(shore, H - shore, [sky.water, blend(sky.water, sky.waterLow, 0.5), sky.waterLow]);
  // The moon in the water: broken bars of light.
  for (let y = shore + 1; y < H; y += 2) {
    const w = r * (0.5 + 0.9 * noise(y, 21));
    pix.rect(mx - w + (noise(y, 22) - 0.5) * r * 0.7, y, w * 2, 1, sky.moon, 0.4);
  }
  return pix;
}

// ─── A frame ─────────────────────────────────────────────────────────────────────────────────────

const canvases = new Map<string, Pix>();

/** Paints the whole world and returns the canvas. */
export function paintWorld(state: BeamState, lay: BeamLayout, look: WorldLook): Pix {
  const key = `${lay.cols}x${lay.rows}`;
  let pix = canvases.get(key);
  if (pix === undefined) {
    if (canvases.size >= BACKDROPS_KEPT) canvases.clear();
    canvases.set(key, (pix = new Pix(lay.cols, lay.rows * 2)));
  }
  const chapter = chapterOf(state.wave);
  pix.data.set(backdrop(lay, chapter, look.few).data);
  // The shake: a few whole pixels, one jolt every four steps, on what flies.
  const jolt = look.still || look.calm ? 0 : Math.min(2, Math.ceil(state.shake / 9));
  const beat = state.shake >> 2;
  const eye = eyeOf(lay, jolt * ((beat & 1) === 0 ? 1 : -1), jolt > 1 ? ((beat & 2) === 0 ? 1 : -1) : 0);

  if (chapter === 2 && !look.calm && !look.still) lightning(pix, eye, state);
  reflections(pix, eye, state);
  for (const r of state.rings) ringOf(pix, eye, r.x, r.y, r.t, r.c);
  sweeps(pix, eye, state, look);
  const boss = state.foes.find((f) => isBoss(f.k));
  if (boss !== undefined) flagship(pix, eye, boss, state);
  for (const f of state.foes) if (!isBoss(f.k)) ship(pix, eye, f, state, look);
  for (const s of state.shots) {
    const h = lay.big ? 3 : 2;
    pix.rect(eye.x(s.x), eye.y(s.y) - 1, 1, h, INK.shot);
  }
  blast(pix, eye, state, look);
  for (const b of state.bolts) bolt(pix, eye, b.x, b.y, b.vx, b.vy, b.thorn, look);
  particles(pix, eye, state, look);
  if (state.phase !== Phase.Over) rocket(pix, eye, state, look);
  return pix;
}

const PART_LOOK: Readonly<Record<number, Color>> = Object.freeze({
  [Bit.Spark]: INK.beam,
  [Bit.FeatherDark]: INK.feather,
  [Bit.FeatherLight]: INK.featherLight,
  [Bit.Trinket]: INK.gold,
  [Bit.Splash]: INK.splash,
  [Bit.Ember]: INK.flame,
  [Bit.Thorn]: INK.thorn,
});

function particles(pix: Pix, eye: Eye, state: BeamState, look: WorldLook): void {
  state.parts.forEach((p, i) => {
    if (look.calm && (i & 3) !== 0) return;
    const left = 1 - p.life / p.max;
    const color = PART_LOOK[p.c] ?? INK.white;
    pix.set(eye.x(p.x), eye.y(p.y), color, left > 0.4 ? 1 : 0.5);
    // A feather is two pixels wide and turns as it falls.
    if ((p.c === Bit.FeatherDark || p.c === Bit.FeatherLight) && ((p.life >> 3) & 1) === 0) pix.set(eye.x(p.x) + 1, eye.y(p.y), color, 0.7);
  });
}

function ringOf(pix: Pix, eye: Eye, x: number, y: number, t: number, look: number): void {
  const u = t / RING_STEPS;
  const flat = y >= WATER_Y - 1;
  const size = (flat ? 9 : 17) * (0.2 + 0.8 * u);
  const step = Math.min(1, Math.ceil((1 - u) * 4) / 4);
  pix.ring(eye.x(x), eye.y(flat ? WATER_Y + 3 : y), size * eye.lay.sx, flat ? Math.max(0.6, size * 0.2 * eye.lay.sy) : size * eye.lay.sx, PART_LOOK[look] ?? INK.white, step * 0.75);
}

/** What glows over the pond glows in it. */
function reflections(pix: Pix, eye: Eye, state: BeamState): void {
  const top = Math.round(eye.y(WATER_Y)) + 1;
  const glow = (x: number, color: Color, a: number, w = 1): void => {
    for (let y = top; y < pix.height; y += 2) pix.rect(eye.x(x) - w / 2 + ((y >> 1) & 1), y, w, 1, color, a * (1 - (y - top) / (pix.height - top + 4)));
  };
  for (const b of state.bolts) if (b.y > 45) glow(b.x, b.thorn ? INK.thorn : INK.beam, 0.25 + ((b.y - 45) / 45) * 0.4);
  for (const s of state.sweeps) if (s.t >= SWEEP_WARN && !s.held) glow(s.bx, INK.beamCore, 0.8, 3);
  if (state.blast > 0) for (const c of blastColumns(state)) glow(c.x, INK.beam, 0.85, Math.max(2, c.hw * 2 * eye.lay.sx));
  if (state.phase !== Phase.Over) glow(state.x, state.shield > 0 ? INK.beam : INK.flame, 0.4, 2);
}

function lightning(pix: Pix, eye: Eye, state: BeamState): void {
  const n = Math.floor(state.time / 420);
  if (state.time % 420 > 9 || state.time < 420) return;
  let x = 15 + noise(n, 31) * 110;
  for (let y = 0; y < 72; y += 7) {
    const nx = x + (noise(n * 40 + y, 32) - 0.5) * 16;
    pix.line(eye.x(x), eye.y(y), eye.x(nx), eye.y(y + 7), INK.featherLight, 0, 0.55);
    x = nx;
  }
}

function bolt(pix: Pix, eye: Eye, x: number, y: number, vx: number, vy: number, thorn: boolean, look: WorldLook): void {
  const px = Math.round(eye.x(x));
  const py = Math.round(eye.y(y));
  if (thorn) {
    // A burr: wide and dark in the middle, nothing like the thin bright streak of a beam.
    pix.rect(px - 1, py, 3, 1, INK.thorn);
    pix.rect(px, py - 1, 1, 3, INK.thorn);
    pix.set(px, py, INK.thornLow);
    if (eye.lay.big) for (const [dx, dy] of [[-2, -1], [2, -1], [-2, 1], [2, 1]] as const) pix.set(px + dx, py + dy, INK.thorn, 0.8);
    return;
  }
  const len = eye.lay.big ? 5 : 3;
  const back = vy === 0 ? 0 : (vx / vy) * (eye.lay.sx / eye.lay.sy);
  for (let i = 0; i < len; i++) {
    const at = px - back * i;
    pix.set(at, py - i, i < 2 ? INK.beamCore : INK.beam, i < 3 ? 1 : 0.55);
    if (eye.lay.big && i < 3 && !look.calm) {
      pix.set(at - 1, py - i, INK.beam, 0.45);
      pix.set(at + 1, py - i, INK.beam, 0.45);
    }
  }
}

function sweeps(pix: Pix, eye: Eye, state: BeamState, look: WorldLook): void {
  for (const s of state.sweeps) {
    const y0 = eye.y(s.oy);
    const burning = s.t >= SWEEP_WARN;
    const end = s.held ? SHIP_Y - 7 : WATER_Y;
    const y1 = eye.y(end);
    if (!burning) {
      // The warning: a dotted line, and an arrow on the water that says which way it will walk.
      for (let y = Math.ceil(y0); y < y1; y += 4) pix.rect(eye.x(sweepAt(s, (y - eye.lay.top) / eye.lay.sy)), y, 1, 2, INK.warn);
      const way = s.v > 0 ? 1 : -1;
      const step = (s.t >> 3) % 3;
      for (let i = 0; i < 3; i++) pix.set(eye.x(s.bx) + way * (2 + i * 2), eye.y(WATER_Y) - 1, INK.warn, i === step ? 1 : 0.4);
      continue;
    }
    const age = s.t - SWEEP_WARN;
    const w = age < 4 || age > SWEEP_BURN - 5 ? 0 : eye.lay.big ? 2 : 1;
    for (let y = Math.ceil(y0); y < y1; y++) {
      const x = Math.round(eye.x(sweepAt(s, (y - eye.lay.top) / eye.lay.sy)));
      if (!look.calm && w > 0) pix.rect(x - w - 1, y, w * 2 + 3, 1, INK.beamLow, 0.35);
      pix.rect(x - w, y, w * 2 + 1, 1, INK.beam);
      pix.rect(x - (w >> 1), y, (w >> 1) * 2 + 1, 1, INK.beamCore);
    }
  }
}

function blast(pix: Pix, eye: Eye, state: BeamState, look: WorldLook): void {
  if (state.blast <= 0) return;
  const age = state.blastLen - state.blast;
  // It opens in three steps, closes in three, and trembles in between.
  const open = Math.min(1, (age + 1) / 3, state.blast / 4);
  const pulse = look.still || look.calm ? 0 : (state.blast >> 2) & 1;
  const foot = eye.y(SHIP_Y - 5);
  blastColumns(state).forEach((c, i) => {
    const x = eye.x(c.x);
    const half = Math.max(1, c.hw * eye.lay.sx * open) + (i === 0 ? pulse : 0);
    pix.rect(x - half - 2, 0, half * 2 + 5, foot, INK.beamLow, 0.45);
    pix.rect(x - half, 0, half * 2 + 1, foot, INK.beam);
    pix.rect(x - half * 0.55, 0, half * 1.1 + 1, foot, INK.beamCore);
    if (i === 0 && !look.calm) {
      // Rings of light that run up the beam.
      for (let y = foot - ((age * 5) % 13); y > 0; y -= 13) pix.rect(x - half - 3, y, half * 2 + 7, 1, INK.white, 0.7);
      pix.ellipse(x, foot, half + 3, 2.5, INK.white);
    }
  });
}

/** One size of a sprite, and which of its frames. */
const frame = (s: Sprite, big: boolean, n: number): Pix => {
  const set = big ? s.big : s.small;
  return set[n % set.length]!;
};

function ship(pix: Pix, eye: Eye, f: Foe, state: BeamState, look: WorldLook): void {
  const flap = look.calm ? 0 : ((state.time + f.id * 7) >> 4) & 1;
  const pic = frame(SHIPS[f.k]!, eye.lay.big, f.mode === Mode.Dive ? 0 : flap);
  const x = eye.x(f.x) - pic.width / 2;
  const y = eye.y(f.y) - pic.height / 2;
  if (y > pix.height || y + pic.height < 0) return;
  pix.stamp(pic, x, y, f.hit > 0 ? { tint: INK.white } : {});
  // A tougher ship shows what is left of it once it is hurt.
  if (f.max > 2 && f.hp < f.max) {
    const w = pic.width - 2;
    pix.rect(x + 1, y - 2, w, 1, INK.track);
    pix.rect(x + 1, y - 2, Math.max(1, Math.round((w * f.hp) / f.max)), 1, INK.warn);
  }
}

function rocket(pix: Pix, eye: Eye, state: BeamState, look: WorldLook): void {
  const big = eye.lay.big;
  const pic = frame(ROCKET, big, 0);
  const cx = Math.round(eye.x(state.x));
  const cy = Math.round(eye.y(SHIP_Y));
  const x = cx - (pic.width >> 1);
  const y = cy - (pic.height >> 1);
  // The flame, longer to one side when it flies sideways.
  if (state.phase !== Phase.Ready) {
    const long = look.calm ? 2 : 1 + ((state.time >> 2) & 1) + (big ? 1 : 0);
    pix.rect(cx - (big ? 1 : 0) - state.lean, y + pic.height, big ? 3 : 1, long, INK.flame);
    pix.rect(cx - state.lean, y + pic.height, 1, Math.max(1, long - 1), INK.flameHot);
  }
  for (const dx of wingmates(state)) {
    const d = frame(DUCKLING, big, 0);
    pix.stamp(d, eye.x(state.x + dx) - d.width / 2, cy - d.height / 2 + (look.calm ? 0 : Math.round(sin(state.time * 40 + dx * 99))));
  }
  // Just hurt: it blinks, slowly enough not to flicker.
  if (state.safe === 0 || ((state.safe >> 3) & 1) === 0) pix.stamp(pic, x, y);
  if (state.shield > 0) {
    const r = shieldRadius(state) * eye.lay.sx;
    const ry = shieldRadius(state) * eye.lay.sy;
    const fresh = state.shieldAge <= PERFECT_STEPS;
    const color = fresh ? INK.beamCore : INK.beam;
    const a = state.shield < 8 ? 0.5 : 1;
    // The dome: the upper half of a ring, twice as thick while a catch would be perfect.
    const steps = Math.ceil((r + ry) * 2);
    for (let i = 0; i <= steps; i++) {
      const t = 2048 + (i / steps) * 2048;
      const dx = sin(t + 1024);
      const dy = sin(t);
      pix.set(cx + dx * r, cy + dy * ry, color, a);
      if (fresh || big) pix.set(cx + dx * (r - 1), cy + dy * (ry - 1), color, fresh ? a : 0.4);
    }
  } else if (state.charge >= 100 && !look.calm) {
    // Full: the nose glows.
    pix.set(cx, y - 1, ((state.time >> 3) & 1) === 0 ? INK.beamCore : INK.beam);
  }
}

// ─── Flagships ───────────────────────────────────────────────────────────────────────────────────

function flagship(pix: Pix, eye: Eye, f: Foe, state: BeamState): void {
  const { sx, sy } = eye.lay;
  const x = eye.x(f.x);
  const y = eye.y(f.y);
  const w = KINDS[f.k]!.hw * sx;
  const h = KINDS[f.k]!.hh * sy;
  const lit = f.hit > 2;
  const ink = (letter: string): Color => (lit ? blend(SPRITE[letter]!, INK.white, 0.45) : SPRITE[letter]!);
  const phase = bossPhase(f);
  const pulse = (state.time >> 4) & 1;
  if (f.k === Kind.Lamplighter) {
    // A great balloon with a gallery of lamps under it.
    pix.ellipse(x, y - h * 0.35, w, h * 0.65, ink('k'));
    pix.ellipse(x, y - h * 0.4, w * 0.92, h * 0.55, ink('P'));
    pix.ellipse(x - w * 0.3, y - h * 0.6, w * 0.3, h * 0.2, ink('W'), 0.6);
    for (const u of [-0.5, 0, 0.5]) pix.rect(x + u * w, y - h * 0.9, 1, h, ink('K'), 0.5);
    pix.rect(x - w * 0.62, y + h * 0.35, w * 1.24, Math.max(1, h * 0.2), ink('T'));
    for (let i = -2; i <= 2; i++) {
      // Its lamps go out one phase at a time.
      const on = Math.abs(i) + phase <= 2 || (phase === 2 && i === 0);
      const lx = x + i * w * 0.27;
      pix.rect(lx - 1, y + h * 0.5, Math.max(2, w * 0.13), Math.max(2, h * 0.45), on ? (pulse === 0 ? ink('g') : ink('L')) : ink('k'));
    }
  } else if (f.k === Kind.MirrorCount) {
    // A dark manor in the air, behind mirrors that open and shut.
    pix.rect(x - w * 0.6, y - h * 0.5, w * 1.2, h * 1.2, ink('K'));
    for (const u of [-0.45, 0, 0.45]) {
      pix.poly([[x + u * w - w * 0.2, y - h * 0.45], [x + u * w, y - h * (u === 0 ? 1.1 : 0.9)], [x + u * w + w * 0.2, y - h * 0.45]], ink('k'));
      pix.rect(x + u * w - 1, y - h * 0.15, Math.max(2, w * 0.1), Math.max(2, h * 0.35), mirrored(f) ? ink('g') : ink('D'));
    }
    const shut = mirrored(f);
    const at = shut ? 0 : w * 0.62;
    for (const s of [-1, 1]) {
      const left = s < 0 ? x - at - w * 0.52 : x + at;
      const mw = shut ? w * 0.52 : w * 0.34;
      pix.rect(left, y + h * 0.05, mw, h * 0.9, ink('m'));
      pix.rect(left + 1, y + h * 0.05 + 1, Math.max(1, mw - 2), Math.max(1, h * 0.9 - 2), ink('M'));
      pix.line(left + mw * 0.25, y + h * 0.8, left + mw * 0.6, y + h * 0.2, INK.white, 0, 0.8);
    }
  } else {
    // A crown of twigs as wide as a street, with everything the magpies ever stole in it.
    for (let i = -3; i <= 3; i++) {
      const tip = Math.abs(i) % 2 === 1 ? 1.05 : 0.75;
      pix.poly([[x + (i - 0.55) * w * 0.27, y], [x + i * w * 0.29, y - h * tip], [x + (i + 0.55) * w * 0.27, y]], ink(i % 2 === 0 ? 'T' : 't'));
      pix.set(x + i * w * 0.29, y - h * tip, i % 2 === 0 ? INK.gold : ink('Q'));
    }
    pix.ellipse(x, y + h * 0.3, w, h * 0.62, ink('t'));
    pix.ellipse(x, y + h * 0.2, w * 0.94, h * 0.5, ink('T'));
    for (let i = 0; i < 14; i++) {
      const u = noise(i, 41) * 2 - 1;
      pix.line(x + u * w * 0.8, y + h * (0.02 + 0.35 * noise(i, 42)), x + u * w * 0.8 + w * 0.16, y + h * (0.1 + 0.4 * noise(i, 43)), ink('t'), 0, 0.9);
    }
    // The queen, and the eye that says how angry she is.
    pix.ellipse(x, y - h * 0.12, w * 0.24, h * 0.42, ink('k'));
    pix.ellipse(x, y + h * 0.12, w * 0.16, h * 0.22, ink('W'));
    for (const s of [-1, 1]) pix.rect(x + s * w * 0.1 - (s < 0 ? 1 : 0), y - h * 0.25, 2, 1, phase === 0 ? INK.gold : phase === 1 ? INK.flame : INK.thorn);
    for (const u of [-0.7, -0.4, 0.4, 0.7]) pix.set(x + u * w, y + h * 0.35, pulse === 0 ? INK.gold : ink('L'));
  }
}

// ─── Words in the picture ────────────────────────────────────────────────────────────────────────

/** Big letters at `y` pixels, as large as fits; false when not even the small face fits. */
export function headline(pix: Pix, text: string, y: number, color: Color, low: Color, most = 3): boolean {
  const room = pix.width - 4;
  const scale = fitScale(text, room, most, FONT_7);
  if (scale > 0) {
    pix.letters(text, pix.width / 2, y, { font: FONT_7, scale, color, low, shadow: INK.strip, align: 'center' });
    return true;
  }
  if (fitScale(text, room, 1, FONT_5) === 0) return false;
  pix.letters(text, pix.width / 2, y, { font: FONT_5, color, low, shadow: INK.strip, align: 'center' });
  return true;
}

/** Where a popup stands now, in world units. */
export const popupY = (p: { readonly y: number; readonly t: number }): number => p.y - 8 * (p.t / POPUP_STEPS);
export const popupX = (p: { readonly x: number }): number => Math.max(6, Math.min(WORLD_W - 6, p.x));
