/**
 * Cloud Hopper's juice: particles, "+1" popups, callouts, flash, shake and the easing sky.
 *
 * This is scene.ts made deterministic. The legacy scene drew its randomness from `Math.random` and
 * kept positions in screen pixels of one layout; here everything lives in the game state, measured in
 * world units (the sky is 100 units tall, logic.ts), and every random number comes from the state's
 * own cosmetic RNG (`fx`). Two reasons:
 * - Replays, the picker preview and a Continue-shelf save must reproduce a run exactly, sparkles
 *   included (contracts/game.ts: everything that changes lives in `S`).
 * - The cosmetic stream is separate from the spire stream, so how much a player flaps never changes
 *   which spires the seed produces (a same-seed race stays fair).
 *
 * Trigonometry goes through the fixed-point tables (contracts/fixed.ts) rather than `Math.sin`,
 * whose last bits differ between engines: particle positions are part of the state hash.
 */

import { ANGLE_UNITS, FIXED_ONE, fixedCos, fixedSin, sfc32Next } from '../../engine/contracts/index.js';
import { H, MEDALS, PILLAR_W, milestoneCallout, skyStage, speedFor, type Pillar, type State } from './logic.js';
import { PIP } from './palette.js';

/**
 * World units per pixel of the legacy design. The legacy juice was tuned in screen pixels on a
 * terminal about 50 rows tall, where one world unit drew as ~0.9 pixels; multiplying those numbers by
 * PX keeps the same feel at that size and scales it with the sky everywhere else.
 */
export const PX = 1 / 0.9;

/** Cinder's drawn body radius in world units (the hitbox, logic.ts `PIP_R`, is smaller on purpose). */
export const PIP_DRAW_R = 4.8;

/** Particles alive at once; older ones go first. Bounds state size and the per-step cost. */
export const MAX_PARTICLES = 240;

/** Below this world y a particle has fallen out of the ground rows and is dropped. */
const FLOOR_Y = H + 12;

export type ParticleKind = 'ember' | 'feather' | 'dust' | 'glyph' | 'streak';

/** One particle, in world units and seconds. */
export interface Particle {
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  /** 0xRRGGBB. Embers ignore it and take their colour from the ember ramp as they age. */
  color: number;
  /** Index into the renderer's spark glyphs for 'glyph' particles, else -1. */
  glyph: number;
  /** Downward acceleration (negative floats up). */
  grav: number;
  /** Phase offset of a feather's side-to-side drift. */
  sway: number;
}

/** A floating "+1", in world units. */
export interface Popup {
  x: number;
  y: number;
  text: string;
  color: number;
  life: number;
  max: number;
}

/** A big announcement ("SUNSET!", a medal, "NEW BEST!"). Only the first in the queue shows. */
export interface Callout {
  text: string;
  /** Second line, '' for none. */
  sub: string;
  color: number;
  to: number;
  life: number;
  max: number;
}

/** The juice part of the game state. */
export interface Juice {
  /** sfc32 state of the cosmetic RNG. */
  readonly fx: Uint32Array;
  /** Eased sky stage (follows `skyStage(score)`; 0 day, 1 sunset, 2 night, 3 dawn, 4 day …). */
  skyK: number;
  /** White-out after a crash, 1 → 0. */
  flash: number;
  /** Seconds of screen shake left, and its amplitude in pixels. */
  shake: number;
  shakeAmp: number;
  /** Seconds since the score last changed (the score digits pop). */
  bump: number;
  /** Accumulators for the ember trail and the wind streaks. */
  emberAcc: number;
  windAcc: number;
  particles: Particle[];
  popups: Popup[];
  callouts: Callout[];
}

/** Indexes into the renderer's spark glyphs (`✦ • ✻ ·` with ASCII forms). */
export const SPARK = { star: 0, dot: 1, burst: 2, tiny: 3 } as const;
const SPARK_CYCLE = [SPARK.star, SPARK.dot, SPARK.burst, SPARK.tiny, SPARK.star, SPARK.dot] as const;
const PARTY = [0xff5c57, 0xff9f43, 0xffe066, 0x5fd97a, 0x5ee0d6, 0x6c9bff, 0xc792ea, 0xff8fc8] as const;
/** Callout colours per sky phase (day, sunset, night, dawn). */
const SKY_CALLOUT_COLORS = [0xffe066, 0xff9a5c, 0x9fb4ff, 0xffb3c8] as const;
const EMBER = 0xffc45a;

// ─── Deterministic helpers ───────────────────────────────────────────────────────────────────────

const UNITS_PER_RAD = ANGLE_UNITS / (2 * Math.PI);

/** sin(rad) from the fixed-point table: the same bits on every engine, error < 0.002. */
export function tableSin(rad: number): number {
  return fixedSin(Math.round(rad * UNITS_PER_RAD) & (ANGLE_UNITS - 1)) / FIXED_ONE;
}

/** cos(rad) from the fixed-point table. */
export function tableCos(rad: number): number {
  return fixedCos(Math.round(rad * UNITS_PER_RAD) & (ANGLE_UNITS - 1)) / FIXED_ONE;
}

/** Uniform float in [a, b) from the cosmetic RNG. */
function rand(j: Juice, a: number, b: number): number {
  return a + (sfc32Next(j.fx) / 0x100000000) * (b - a);
}

/** A particle with the fields most bursts leave at their defaults. */
function particle(kind: ParticleKind, x: number, y: number, vx: number, vy: number, max: number, color: number, grav: number): Particle {
  return { kind, x, y, vx, vy, life: 0, max, color, glyph: -1, grav, sway: 0 };
}

/** A copy of an empty juice state over `fx`. */
export function freshJuice(fx: Uint32Array): Juice {
  return { fx, skyK: 0, flash: 0, shake: 0, shakeAmp: 0, bump: 9, emberAcc: 0, windAcc: 0, particles: [], popups: [], callouts: [] };
}

/** Resets everything but the RNG (a new run). */
export function resetJuice(j: Juice): void {
  j.skyK = 0;
  j.flash = 0;
  j.shake = 0;
  j.shakeAmp = 0;
  j.bump = 9;
  j.emberAcc = 0;
  j.windAcc = 0;
  j.particles = [];
  j.popups = [];
  j.callouts = [];
}

// ─── Bursts ──────────────────────────────────────────────────────────────────────────────────────

/** A puff of embers under Cinder's tail on every flap. */
export function flapJuice(j: Juice, s: State): void {
  for (let i = 0; i < 3; i++) {
    j.particles.push(
      particle('ember', s.pipX - PIP_DRAW_R * 0.6 + rand(j, -1, 1) * PX, s.y + PIP_DRAW_R * 0.6, rand(j, -18, -6) * PX, rand(j, 8, 22) * PX, rand(j, 0.25, 0.45), EMBER, 10 * PX),
    );
  }
}

/**
 * A spire was passed: pop the score, burst sparks in its gap, queue a sky or medal callout, and
 * celebrate the first time this run beats `best` (only when there was a best to beat).
 * Returns true when this score is the moment the previous best was beaten.
 */
export function scoreJuice(j: Juice, s: State, pillarId: number, score: number, best: number, bestCalled: boolean): boolean {
  j.bump = 0;
  j.popups.push({ x: s.pipX + 2.5, y: s.y - 5, text: '+1', color: 0xffe9a0, life: 0, max: 0.9 });
  const pil: Pillar | undefined = s.pillars.find((q) => q.id === pillarId);
  const gx = pil ? pil.x + PILLAR_W / 2 : s.pipX;
  const gy = pil ? pil.gapY : s.y;
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + rand(j, -0.3, 0.3);
    const v = rand(j, 14, 30) * PX;
    const p = particle('glyph', gx, gy, tableCos(a) * v, tableSin(a) * v * 1.4, rand(j, 0.45, 0.8), PARTY[(i + score) % PARTY.length]!, 0);
    p.glyph = SPARK_CYCLE[i % SPARK_CYCLE.length]!;
    j.particles.push(p);
  }
  const call = milestoneCallout(score);
  const medal = MEDALS.find((m) => m.at === score);
  if (call !== undefined) {
    j.callouts.push({ text: call, sub: medal ? `${medal.name.toUpperCase()}` : '', color: SKY_CALLOUT_COLORS[skyStage(score) % 4]!, to: 0xfff6e0, life: 0, max: 2.2 });
  } else if (medal !== undefined) {
    j.callouts.push({ text: medal.name.toUpperCase(), sub: '', color: 0xffc857, to: 0xfff6e0, life: 0, max: 2 });
  }
  if (bestCalled || best <= 0 || score <= best) return false;
  j.callouts.push({ text: 'NEW BEST!', sub: 'keep flying!', color: 0xffc857, to: 0xff8fc8, life: 0, max: 2 });
  for (let i = 0; i < 18; i++) {
    const p = particle('glyph', rand(j, 0, s.viewW), rand(j, -4, 4) * PX, rand(j, -6, 6) * PX, rand(j, 10, 26) * PX, rand(j, 1.2, 2), PARTY[i % PARTY.length]!, 6 * PX);
    p.glyph = SPARK_CYCLE[i % 4]!;
    j.particles.push(p);
  }
  return true;
}

/** How fast the white flash of a crash fades (per second, from 1). */
export const FLASH_FADE_PER_S = 3.2;

/** Cinder hit something: white flash, shake, a cloud of feathers, embers and a ring of sparks. */
export function crashJuice(j: Juice, s: State, cause: 'pillar' | 'ground'): void {
  j.flash = 1;
  j.shake = 0.42;
  j.shakeAmp = cause === 'pillar' ? 2.4 : 1.8;
  const feathers = [PIP.body, PIP.light, PIP.belly, PIP.wing, PIP.hilite];
  for (let i = 0; i < 12; i++) {
    const p = particle('feather', s.pipX, s.y, rand(j, -26, 26) * PX, rand(j, -34, -6) * PX, rand(j, 1.1, 1.9), feathers[i % feathers.length]!, 26 * PX);
    p.sway = rand(j, 0, 6);
    j.particles.push(p);
  }
  for (let i = 0; i < 16; i++) {
    const a = rand(j, 0, Math.PI * 2);
    const v = rand(j, 16, 48) * PX;
    j.particles.push(particle('ember', s.pipX, s.y, tableCos(a) * v, tableSin(a) * v, rand(j, 0.4, 0.9), EMBER, 30 * PX));
  }
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const p = particle('glyph', s.pipX, s.y, tableCos(a) * 26 * PX, tableSin(a) * 34 * PX, 0.5, i % 2 ? 0xffe066 : 0xff7a2e, 0);
    p.glyph = i % 2 ? SPARK.burst : SPARK.star;
    j.particles.push(p);
  }
}

/** Cinder hit the ground: a small thud and a puff of dust. */
export function landJuice(j: Juice, s: State): void {
  j.shake = Math.max(j.shake, 0.15);
  j.shakeAmp = Math.max(j.shakeAmp, 1);
  for (let i = 0; i < 8; i++) {
    j.particles.push(
      particle('dust', s.pipX + rand(j, -2, 2) * PX, s.y + 2 * PX, (i % 2 ? 1 : -1) * rand(j, 6, 18) * PX, rand(j, -10, -3) * PX, rand(j, 0.4, 0.7), 0xf0e6d8, 8 * PX),
    );
  }
}

// ─── Per-step update ─────────────────────────────────────────────────────────────────────────────

/**
 * Advances the juice by `dt` seconds after the physics step: sky easing, the ember trail and wind
 * streaks, particle motion, popups, callouts, flash, shake and the score pop.
 */
export function tickJuice(j: Juice, s: State, dt: number): void {
  const target = skyStage(s.score);
  if (j.skyK < target) j.skyK = Math.min(target, j.skyK + dt * 0.6);

  if (s.phase !== 'dead') {
    j.emberAcc += dt;
    const reach = PIP_DRAW_R + 0.6 * PX;
    const back = -speedFor(s.score);
    while (j.emberAcc >= 0.045) {
      j.emberAcc -= 0.045;
      const x = s.pipX - tableCos(s.angle) * reach + rand(j, -0.4, 0.4) * PX;
      const y = s.y - tableSin(s.angle) * reach + rand(j, -0.6, 0.6) * PX;
      j.particles.push(particle('ember', x, y, back * 0.7 + rand(j, -6, 6) * PX, rand(j, -12, 6) * PX, rand(j, 0.3, 0.6), EMBER, -4 * PX));
    }
  }

  if (s.phase === 'play') {
    const speed = speedFor(s.score);
    j.windAcc += dt * (2 + (speed - 32) * 0.35);
    while (j.windAcc >= 1) {
      j.windAcc -= 1;
      j.particles.push(particle('streak', s.viewW + rand(j, 0, 8) * PX, rand(j, 2 * PX, H * 0.92), -speed * rand(j, 2.2, 3.2), 0, rand(j, 0.5, 0.9), 0xffffff, 0));
    }
  }

  const ps = j.particles;
  let n = 0;
  for (let i = 0; i < ps.length; i++) {
    const q = ps[i]!;
    q.life += dt;
    q.vy += q.grav * dt;
    if (q.kind === 'feather') {
      q.vx *= 1 - dt * 1.8;
      q.vy = Math.min(q.vy, 9 * PX);
      q.x += (q.vx + tableSin((q.life + q.sway) * 7) * 9 * PX) * dt;
    } else {
      q.x += q.vx * dt;
    }
    q.y += q.vy * dt;
    if (q.life < q.max && q.y < FLOOR_Y) ps[n++] = q;
  }
  ps.length = n;
  if (n > MAX_PARTICLES) ps.splice(0, n - MAX_PARTICLES);

  let m = 0;
  for (let i = 0; i < j.popups.length; i++) {
    const p = j.popups[i]!;
    p.life += dt;
    p.y -= dt * 7;
    if (p.life < p.max) j.popups[m++] = p;
  }
  j.popups.length = m;

  const c = j.callouts[0];
  if (c !== undefined) {
    c.life += dt;
    if (c.life >= c.max) j.callouts.shift();
  }

  j.flash = Math.max(0, j.flash - dt * FLASH_FADE_PER_S);
  j.shake = Math.max(0, j.shake - dt);
  j.bump += dt;
}
