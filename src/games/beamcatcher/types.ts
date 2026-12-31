/** Beamcatcher's state: plain data, so the host can hash, replay and save it. */

import type { GameEvent } from '../../engine/contracts/index.js';

export const Phase = Object.freeze({
  /** The first card: what the keys do. */
  Ready: 0,
  /** Ships in the sky. */
  Play: 1,
  /** The sky is clear; a breath before the cards. */
  Clear: 2,
  /** Pick one of three upgrades. */
  Cards: 3,
  /** The rocket is down. */
  Over: 4,
} as const);

/** Kinds of ship. The first six fly in flocks, the last three are flagships. */
export const Kind = Object.freeze({ Kite: 0, Lantern: 1, Diver: 2, Mirror: 3, Tinker: 4, Nest: 5, Lamplighter: 6, MirrorCount: 7, CrownNest: 8 } as const);

export const Mode = Object.freeze({
  /** Flying in to its place in the flock. */
  Enter: 0,
  Flock: 1,
  /** A diver on its way down (`t` counts). */
  Dive: 2,
  /** Launched by a nest: no place in the flock, it just comes down. */
  Loose: 3,
} as const);

export interface Foe {
  id: number;
  k: number;
  x: number;
  y: number;
  hp: number;
  max: number;
  /** Its place in the flock: offset from the middle, and height. */
  hx: number;
  hy: number;
  mode: number;
  /** Steps in this mode. */
  t: number;
  /** Where it flies in from, or dives from. */
  fx: number;
  fy: number;
  /** Steps until it may do its own thing again (heal, launch, mirror). */
  cd: number;
  /** Steps left of the white glint after a hit. */
  hit: number;
}

/** Something falling (or flying aside) that hurts. `thorn`: cannot be caught. */
export interface Bolt {
  x: number;
  y: number;
  vx: number;
  vy: number;
  thorn: boolean;
}

/** A long beam from a ship down to the water, whose foot walks along the shore. */
export interface Sweep {
  /** The ship it comes from; it ends with that ship. */
  id: number;
  /** Where it leaves the ship, and where its foot is. */
  ox: number;
  oy: number;
  bx: number;
  /** How far the foot walks each step. */
  v: number;
  /** Steps since it was announced; it burns from SWEEP_WARN on. */
  t: number;
  /** This step the shield (or the hull) stopped it. */
  held: boolean;
}

export interface Shot {
  x: number;
  y: number;
  vx: number;
}

/** A particle. `c` picks its look (module-fx.ts `Bit`). */
export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  c: number;
}

/** A widening ring: on the water, or in the air around a catch. */
export interface Ring {
  x: number;
  y: number;
  t: number;
  c: number;
}

/** Words or points that rise and fade. */
export interface Popup {
  x: number;
  y: number;
  t: number;
  text: string;
}

export interface BeamState {
  readonly seed: number;
  /** Runs started before this one. */
  run: number;
  /** The run's own random stream, and the one for looks. */
  readonly rng: Uint32Array;
  readonly fxRng: Uint32Array;

  phase: number;
  /** Steps in this phase. */
  phaseT: number;
  /** Steps of play in this run. */
  time: number;
  paused: boolean;
  /** Last seen control scheme, for the words on the cards. */
  latch: boolean;

  /** Waves cleared: 0 is the first wave. */
  wave: number;
  /** Steps since the wave began. */
  waveT: number;
  /** Ships the wave began with. */
  waveSize: number;
  /** How far the flock has sunk. */
  sink: number;
  /** Steps to the next volley. */
  fireT: number;
  /** The rocket was hit in this wave. */
  waveHit: boolean;

  x: number;
  /** Where the mouse sent it, or -1. */
  goal: number;
  /** -1, 0, 1: the way it moves now (for the drawing: it leans). */
  lean: number;
  hull: number;
  /** Steps it cannot be hurt. */
  safe: number;
  /** Steps the shield stays up, how long it has been up, and steps until it can go up again. */
  shield: number;
  shieldAge: number;
  shieldWait: number;
  /** 0..100. */
  charge: number;
  /** Steps left of a blast, its length and its charge. */
  blast: number;
  blastLen: number;
  blastPower: number;
  blastKills: number;
  gunT: number;
  gunN: number;
  /** Steps of slow motion left. */
  slow: number;

  score: number;
  combo: number;
  kills: number;
  catches: number;
  perfects: number;
  bosses: number;
  best: number;
  newBest: boolean;
  resultSent: boolean;
  musicOn: boolean;

  /** Level of each upgrade (upgrades.ts order). */
  ups: number[];
  /** The cards on the table, and the lit one. */
  offer: number[];
  pick: number;

  foes: Foe[];
  bolts: Bolt[];
  sweeps: Sweep[];
  shots: Shot[];
  nextId: number;

  parts: Particle[];
  rings: Ring[];
  popups: Popup[];
  /** Steps of shake left. */
  shake: number;

  events: GameEvent[];
}

/** Press bits of an input. */
export const B = Object.freeze({
  Shield: 1,
  Blast: 2,
  Pause: 4,
  Restart: 8,
  Left: 16,
  Right: 32,
  Card1: 64,
  Card2: 128,
  Card3: 256,
  Click: 512,
  /** Not a press: the scheme in use is the tap one. */
  Latch: 1024,
  /** Not a press: the scheme in use is the hold one. */
  Hold: 2048,
} as const);

export interface BeamInput {
  /** Presses (`B`). */
  readonly b: number;
  /** Way to move this step. */
  readonly m: -1 | 0 | 1;
  /** Where the mouse points, in world units, or -1. */
  readonly x: number;
  /** The card under the mouse, or -1. */
  readonly c: number;
}
