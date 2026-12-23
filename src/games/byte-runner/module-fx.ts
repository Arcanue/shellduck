/**
 * Byte Runner's juice: particle bursts (jumps, stomps, bits, deaths, confetti), floating labels
 * ("+200 x2", "CHECKPOINT", "1UP!"), the screen flash and the shake. All of it lives in the state and
 * advances in the step from the cosmetic RNG stream (legacy scene.ts used Math.random here), so a
 * replay or a restored state shows exactly the same effects; the renderer only reads it.
 *
 * Units are world tiles and steps (1/30 s). Directions come from a fixed table, never trigonometry.
 */

import { sfc32Next } from '../../engine/contracts/index.js';

/** Particle colour families; the renderer maps each to a palette colour. */
export const Tone = Object.freeze({
  dust: 0,
  spark: 1,
  bit: 2,
  gold: 3,
  stomp: 4,
  die: 5,
  accent: 6,
  confetti: 7,
  portal: 8,
} as const);
export type Tone = (typeof Tone)[keyof typeof Tone];

/** One particle, in world tiles; velocities in tiles per step. */
export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Gravity in tiles per step². */
  readonly grav: number;
  life: number;
  readonly max: number;
  /** Index into the tone's glyph set (the renderer picks per glyph tier). */
  readonly glyph: number;
  readonly tone: Tone;
}

/** Label families for floating text. */
export type PopupTone = 'score' | 'chain' | 'gold' | 'accent' | 'danger' | 'bit';

/** A floating label, in world tiles (centred on x). */
export interface Popup {
  readonly x: number;
  y: number;
  readonly text: string;
  life: number;
  readonly max: number;
  readonly tone: PopupTone;
}

/** What the juice reads and writes in the match state. */
export interface JuiceState {
  readonly fx: Uint32Array;
  particles: Particle[];
  popups: Popup[];
  /** Steps of flash left, and its colour family. */
  flash: number;
  flashMax: number;
  flashTone: 'stomp' | 'gold' | 'die' | 'fire' | 'portal';
  /** Steps of screen shake left. */
  shake: number;
}

/** Most particles alive at once (the legacy cap was 260 at any frame rate; previews stay cheap). */
export const MAX_PARTICLES = 160;
/** Most labels at once. */
export const MAX_POPUPS = 6;

/** Sixteen unit vectors around the circle (exact constants). */
const DIRS: readonly (readonly [number, number])[] = Object.freeze([
  [1, 0],
  [0.9239, 0.3827],
  [0.7071, 0.7071],
  [0.3827, 0.9239],
  [0, 1],
  [-0.3827, 0.9239],
  [-0.7071, 0.7071],
  [-0.9239, 0.3827],
  [-1, 0],
  [-0.9239, -0.3827],
  [-0.7071, -0.7071],
  [-0.3827, -0.9239],
  [0, -1],
  [0.3827, -0.9239],
  [0.7071, -0.7071],
  [0.9239, -0.3827],
]);

/** A uniform draw in [0, 1) from the cosmetic stream. */
export function fxRand(state: Pick<JuiceState, 'fx'>): number {
  return sfc32Next(state.fx) / 0x100000000;
}

/**
 * A ring of `n` particles from (x, y). `speed` in tiles per second (the legacy unit), `grav` in tiles
 * per second², `life` in seconds, `up` an extra upward kick in tiles per second.
 */
export function burst(state: JuiceState, x: number, y: number, n: number, tone: Tone, speed: number, grav: number, life: number, up = 0): void {
  const dt = 1 / 30;
  for (let i = 0; i < n; i++) {
    if (state.particles.length >= MAX_PARTICLES) state.particles.shift();
    const k = (Math.floor((i * 16) / n) + Math.floor(fxRand(state) * 2)) % 16;
    const [dx, dy] = DIRS[k]!;
    const v = speed * (0.5 + fxRand(state) * 0.7);
    const steps = Math.max(2, Math.round((life * (0.7 + fxRand(state) * 0.5)) / dt));
    state.particles.push({
      x,
      y,
      vx: dx * v * 1.8 * dt,
      vy: (dy * v - up) * dt,
      grav: grav * dt * dt,
      life: steps,
      max: steps,
      glyph: Math.floor(fxRand(state) * 8),
      tone,
    });
  }
}

/** One particle with an explicit velocity (tiles per second) and life (seconds). */
export function spark(state: JuiceState, x: number, y: number, vx: number, vy: number, life: number, tone: Tone, glyph = 0, grav = 0): void {
  const dt = 1 / 30;
  if (state.particles.length >= MAX_PARTICLES) state.particles.shift();
  const steps = Math.max(1, Math.round(life / dt));
  state.particles.push({ x, y, vx: vx * dt, vy: vy * dt, grav: grav * dt * dt, life: steps, max: steps, glyph, tone });
}

/** A floating label for `life` seconds. */
export function popup(state: JuiceState, x: number, y: number, text: string, tone: PopupTone, life = 0.9): void {
  if (state.popups.length >= MAX_POPUPS) state.popups.shift();
  const steps = Math.round(life * 30);
  state.popups.push({ x, y, text, life: steps, max: steps, tone });
}

/** Starts a flash of `seconds` (the legacy flash decayed at 2.2 per second from its start value). */
export function flash(state: JuiceState, seconds: number, tone: JuiceState['flashTone']): void {
  const steps = Math.round(seconds * 30);
  if (steps < state.flash) return;
  state.flash = steps;
  state.flashMax = steps;
  state.flashTone = tone;
}

/** Advances every effect by one step. */
export function tickJuice(state: JuiceState): void {
  if (state.particles.length > 0) {
    let kept = 0;
    for (const p of state.particles) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += p.grav;
      p.life--;
      if (p.life > 0) state.particles[kept++] = p;
    }
    state.particles.length = kept;
  }
  if (state.popups.length > 0) {
    let kept = 0;
    for (const p of state.popups) {
      p.y -= 2.5 / 30;
      p.life--;
      if (p.life > 0) state.popups[kept++] = p;
    }
    state.popups.length = kept;
  }
  if (state.flash > 0) state.flash--;
  if (state.shake > 0) state.shake--;
}

/** Drops every effect (level change, restart, restore). */
export function clearJuice(state: JuiceState): void {
  state.particles = [];
  state.popups = [];
  state.flash = 0;
  state.shake = 0;
}
