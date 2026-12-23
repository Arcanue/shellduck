/**
 * A bench for the tests: fights that start in the open, fighters put where a test needs them, and
 * a few ways to step and watch. Tests only; nothing in the game imports it.
 */

import { INTRO_FRAMES, METER_MAX, Phase, SUB, St } from './data.js';
import { FIGHTERS, fighterIndex } from './fighters.js';
import { stepFight } from './sim.js';
import { OBS_FRAMES, clearPlan, newFight, stageOf, type Fight, type Fighter } from './state.js';

export interface LabOptions {
  /** Distance between the two fighters' middles, in pixels (default 20). */
  readonly gap?: number;
  readonly stage?: number;
  readonly seed?: number;
  readonly levels?: readonly [number, number];
  /** Give both fighters a full Bread Meter. */
  readonly meter?: boolean;
}

/** A fight past its intro: both fighters standing `gap` pixels apart around the stage's middle. */
export function lab(a: string | number = 'quill', b: string | number = 'quill', options: LabOptions = {}): Fight {
  const ia = typeof a === 'number' ? a : fighterIndex(a);
  const ib = typeof b === 'number' ? b : fighterIndex(b);
  if (ia < 0 || ib < 0) throw new Error(`no such fighter: ${a} or ${b}`);
  const f = newFight({ seed: options.seed ?? 1, stage: options.stage ?? 0, fighters: [ia, ib], ...(options.levels !== undefined ? { levels: options.levels } : {}) });
  for (let i = 0; i < INTRO_FRAMES; i++) stepFight(f, 0, 0);
  if (f.phase !== Phase.FIGHT) throw new Error('the intro did not end');
  place(f, options.gap ?? 20);
  if (options.meter === true) {
    f.p[0].meter = METER_MAX;
    f.p[1].meter = METER_MAX;
  }
  return f;
}

/** Puts the fighters `gap` pixels apart around `middle` (default: the stage's middle), on the floor. */
export function place(f: Fight, gap: number, middle?: number): void {
  const mid = middle ?? stageOf(f).width >> 1;
  const left = mid - (gap >> 1);
  f.p[0].x = left * SUB;
  f.p[1].x = (left + gap) * SUB;
  for (const me of f.p) {
    me.y = 0;
    me.vx = 0;
    me.vy = 0;
    me.kb = 0;
  }
  f.p[0].face = 1;
  f.p[1].face = -1;
}

/**
 * Lets the bots' delayed view catch up with where the fighters were just put: nothing pressed for as
 * long as the view reaches back, then both bots' plans dropped and `rest` frames of rest given, so
 * what a bot does next is its answer to what the test does next.
 */
export function settle(f: Fight, rest = 0): void {
  for (let i = 0; i < OBS_FRAMES; i++) stepFight(f, 0, 0);
  for (const brain of f.brain) {
    clearPlan(brain);
    brain.idle = rest;
  }
}

/** Lifts a fighter into the air, as if at the top of a jump. */
export function lift(me: Fighter, pixels: number): void {
  me.st = St.AIR;
  me.t = 10;
  me.y = pixels * SUB;
  me.vy = 0;
  me.vx = 0;
}

/** Steps `frames` frames with these buttons held. */
export function hold(f: Fight, b0: number, b1: number, frames: number): void {
  for (let i = 0; i < frames; i++) stepFight(f, b0, b1);
}

/** Steps with nothing pressed until `done` says so; returns the frames stepped. Throws past `max`. */
export function until(f: Fight, done: (f: Fight) => boolean, max = 900, b0 = 0, b1 = 0): number {
  for (let i = 1; i <= max; i++) {
    stepFight(f, b0, b1);
    if (done(f)) return i;
  }
  throw new Error(`nothing happened in ${max} frames`);
}

/** Steps one frame at a time, skipping the frozen ones (hitstop, the Super pause) without counting them. */
export function unfrozen(f: Fight, frames: number, b0 = 0, b1 = 0): void {
  let left = frames;
  let guard = 0;
  while (left > 0) {
    const frozen = f.hitstop > 0 || f.freeze > 0;
    stepFight(f, b0, b1);
    if (!frozen) left--;
    if (++guard > 5000) throw new Error('frozen for ever');
  }
}

/** Centre distance in whole pixels. */
export function gapOf(f: Fight): number {
  return Math.abs(f.p[1].x - f.p[0].x) >> 8;
}

/** The fighter definition by name. */
export function defNamed(id: string): (typeof FIGHTERS)[number] {
  const def = FIGHTERS[fighterIndex(id)];
  if (def === undefined) throw new Error(`no such fighter: ${id}`);
  return def;
}
