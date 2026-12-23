/**
 * The state of a run, and what a player sends into it.
 *
 * Everything is plain data. Flags are 0 or 1 and enumerations are small numbers, so one table of
 * ranges can check a save (module-save.ts). The city is not here: it is `cityOf(state.seed)`.
 *
 * Positions are units (8 a tile), speeds units a second, angles the engine's 4096ths of a turn,
 * times steps of a 60th of a second unless a name says otherwise.
 */

import type { GameEvent } from '../../engine/contracts/index.js';

/** Who drives a vehicle. */
export const WHO = Object.freeze({
  /** Nobody: parked. */
  NONE: 0,
  PLAYER: 1,
  /** Traffic on its lane. */
  TRAFFIC: 2,
  /** Traffic that was bumped off it: slides, stops, and finds its way back. */
  LOOSE: 3,
  /** Goose Patrol, chasing or looking. */
  PATROL: 4,
  /** Goose Patrol standing across a road. */
  BLOCK: 5,
  RACER: 6,
  /** The Duchess's chauffeur. */
  LIMO: 7,
  /** Out of order: smokes where it stands. */
  WRECK: 8,
});

export interface Car {
  id: number;
  kind: number;
  paint: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  a: number;
  hp: number;
  who: number;
  locked: number;
  /** Which part it plays in a job (0 none). */
  tag: number;
  /** Index into the city's parked cars it came from, −1 for none. */
  spot: number;
  /** Lane: the edge, which way along it (0 a to b, 1 b to a), distance along the lane. */
  edge: number;
  dir: number;
  s: number;
  /** The edge it takes at the next crossing (−1 undecided) and how far through the turn it is (0 to 1). */
  next: number;
  turn: number;
  /** Traffic going round something: units still to go beside it, and how far out of its lane it is. */
  pass: number;
  out: number;
  /** Speed along the lane; for others the speed their driver wants. */
  sp: number;
  /** Driver's timers: reversing out of a corner, how long it has been stuck, a general one. */
  rev: number;
  stuck: number;
  t: number;
  /** Chase role, checkpoint counter. */
  role: number;
  /** Steps since it hit the water (0: dry). */
  wet: number;
  /** Steps left of a honk. */
  honk: number;
  /** Handbrake or a slide: leaves marks. */
  slip: number;
}

/** What somebody on foot is doing. */
export const FOLK = Object.freeze({ WALK: 0, DIVE: 1, FIST: 2, WAIT: 3 });

export interface Ped {
  id: number;
  kind: number;
  x: number;
  y: number;
  /** 0 right, 1 down, 2 left, 3 up. */
  dir: number;
  mode: number;
  t: number;
  vx: number;
  vy: number;
  /** What they are saying (missions.ts BARKS), −1 nothing. */
  say: number;
}

/** Little moving things that only decorate. */
export const FX = Object.freeze({ DUST: 0, SPARK: 1, SMOKE: 2, SPLASH: 3, FEATHER: 4, LEAF: 5, CRUMB: 6, HONK: 7, RING: 8, HEART: 9 });

export interface Fx {
  k: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  t: number;
  max: number;
}

/** A tyre mark: two wheels, one short stretch. */
export interface Skid {
  x: number;
  y: number;
  a: number;
  /** The frame it was laid. */
  f: number;
}

export interface Cone {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 0 standing, else knocked. */
  hit: number;
}

export interface Player {
  x: number;
  y: number;
  a: number;
  vx: number;
  vy: number;
  /** Index into `cars` by id; −1 on foot. */
  car: number;
  /** Steps left of getting in or out. */
  hop: number;
  swim: number;
  /** Steps walked: the gait. */
  gait: number;
  /** Carrying a crate. */
  carry: number;
  /** Boost left, 0 to 1. */
  boost: number;
  /** Steps of drift so far, and the best. */
  drift: number;
}

/** The lock mini-game: a pip runs along a bar, the key stops it on the notch. */
export interface Lock {
  /** The car being opened, −1 none. */
  car: number;
  /** Pins done, of how many. */
  pin: number;
  pins: number;
  /** The pip, 0 to 1, and which way it runs. */
  at: number;
  way: number;
  /** The notch: its middle and half its width. */
  notch: number;
  half: number;
  /** Misses left before the alarm. */
  tries: number;
}

export interface Heat {
  /** Geese as a number with a fraction: 2.4 shows two. */
  pts: number;
  /** Steps since the patrol last saw the player. */
  unseen: number;
  /** Where that was. */
  lx: number;
  ly: number;
  /** How far the boxing-in is, in steps. */
  nab: number;
  copter: number;
  cx: number;
  cy: number;
  /** Steps until the next cruiser, the next roadblock. */
  wait: number;
  blockWait: number;
  /** Geese lost in this chase (achievement). */
  run: number;
  /** The most geese since Heat was last 0. */
  peak: number;
}

export const JOB = Object.freeze({ NONE: 0, MISSION: 1, COURIER: 2, TAXI: 3, RACE: 4 });

export interface Job {
  kind: number;
  id: number;
  stage: number;
  /** Steps left on the clock (−1 none). */
  left: number;
  /** Steps since the stage began. */
  t: number;
  /** A counter the stage uses (crates, photos, bumps, stops), and what it counts to. */
  n: number;
  /** Bumps since the job began. */
  bumps: number;
  /** Where to go. `has` 0: nowhere in particular. */
  has: number;
  x: number;
  y: number;
  /** Progress of something held or waited for, 0 to 1. */
  hold: number;
  /** What it has paid so far. */
  pay: number;
  /** The car the job is about, by id (−1 none). */
  car: number;
}

/** Whole-screen states. */
export const MODE = Object.freeze({ READY: 0, PLAY: 1, NABBED: 2, PAUSED: 3 });
/** Panels over the city. The city waits while one is open. */
export const PANEL = Object.freeze({ NONE: 0, MAP: 1, LOG: 2, MARKET: 3 });

/** A short announcement in the middle of the screen. */
export const NOTE = Object.freeze({ NONE: 0, MISSION: 1, DONE: 2, FAILED: 3, NABBED: 4, MEDAL: 5, CLEAR: 6, GOLD: 7, DISTRICT: 8, GO: 9, BEST: 10 });

export interface CaperState {
  seed: number;
  rng: Uint32Array;
  frame: number;
  /** Minutes after midnight, with a fraction. */
  clock: number;
  mode: number;
  /** Steps in this mode. */
  modeT: number;
  player: Player;
  /** Where the camera looks, away from the player, in units. */
  camX: number;
  camY: number;
  cars: Car[];
  nextId: number;
  peds: Ped[];
  heat: Heat;
  cones: Cone[];
  /** Props knocked over lately, by id. They stand again once this list is full. */
  broken: number[];
  fx: Fx[];
  skids: Skid[];
  lock: Lock;
  job: Job;
  /** What is being said: a script (missions.ts SCRIPTS), the line, steps it has been up. −1: nothing. */
  talk: { set: number; line: number; t: number };
  note: { k: number; n: number; t: number };
  /** Story missions finished. */
  story: number;
  /** The job that failed last, offered again: its kind and id, the stage to take up, steps the offer stands,
   * and how often that very stage has failed. */
  retry: { kind: number; id: number; stage: number; t: number; tries: number };
  /** Best medal per gig (0 none, 1 bronze, 2 silver, 3 gold), and best times in steps. */
  medals: number[];
  times: number[];
  /** Spots of Golden Crumbs found (1). */
  golden: number[];
  goldenFound: number;
  crumbs: number;
  /** Crumbs earned in all, whatever became of them: the score. */
  earned: number;
  /** Goods in the satchel, and what they cost in all. */
  cargo: number[];
  cargoCost: number[];
  /** A tip-off: who pays double for what, and until when (minutes since the start). */
  tip: { good: number; district: number; until: number };
  /** Profit made since the market was opened. */
  visit: number;
  /** Minutes since the run began (prices move with it). */
  minutes: number;
  panel: number;
  /** The chosen row of a panel; the map's cursor in units. */
  sel: number;
  mapX: number;
  mapY: number;
  /** The player's own waypoint. */
  way: { on: number; x: number; y: number };
  /** Parked cars that were taken from their spots. */
  taken: number[];
  /** Tap controls: gear and the heading it steers to (−1 none), the walking direction (−1 none). */
  gear: number;
  goalA: number;
  walk: number;
  /** Steps a steering key has been down in Cruise (a long press keeps turning). */
  held: number;
  /** Input bits of the step before. */
  prev: number;
  scheme: number;
  district: number;
  /** Which music plays: 0 none yet, 1 the town, 2 the chase. */
  tune: number;
  /** Bits of achievements already given. */
  got: number;
  ev: GameEvent[];
}

// ─── Input ───────────────────────────────────────────────────────────────────────────────────────

/** Held bits first, then presses (the simulation acts on them when they appear). */
export const BTN = Object.freeze({
  UP: 1,
  DOWN: 2,
  LEFT: 4,
  RIGHT: 8,
  BRAKE: 16,
  BOOST: 32,
  USE: 64,
  HONK: 128,
  MAP: 256,
  LOG: 512,
  PAUSE: 1024,
  STOP: 2048,
  /** One tap of a direction (Cruise, menus): the direction bits say which. */
  TAP_UP: 1 << 12,
  TAP_DOWN: 1 << 13,
  TAP_LEFT: 1 << 14,
  TAP_RIGHT: 1 << 15,
  /** Cruise steering is on. */
  CRUISE: 1 << 16,
  /** The player was away: forget what was held or latched. */
  RESET: 1 << 17,
  /** Retry or restart. */
  RETRY: 1 << 18,
  /** A click on the map: `x`, `y` carry the place in units. */
  CLICK: 1 << 19,
  /** A click on a row of the market: `r` carries the row. */
  ROW: 1 << 20,
  BACK: 1 << 21,
});

export interface CaperInput {
  readonly b: number;
  readonly x?: number;
  readonly y?: number;
  readonly r?: number;
}
