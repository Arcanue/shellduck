/**
 * Featherstorm's state and input: plain data the host hashes, saves and replays.
 *
 * Positions are Q16.16 tiles and angles are 4096 per turn (contracts/fixed.ts). Timers count frames.
 * Nothing here refers to the level's static data except by index (doors, pickups), so a state is
 * small: the map itself never travels in a save.
 */

import type { Fixed, GameEvent } from '../../engine/contracts/index.js';

// ─── Input ───────────────────────────────────────────────────────────────────────────────────────

/**
 * What one step can be told. `b` is a set of BTN bits; `t` is a turn in angle units on top of the
 * buttons (mouse look, the autopilot), already clamped by whoever made the input and clamped again
 * by the step. Held bits (FWD … FIRE) act for the step they arrive in; the rest are one-shot
 * commands. The TAP bits are the latch scheme's commands: what a terminal without key-release
 * events can report (sim-tuning.ts LATCH).
 */
export interface FsInput {
  readonly b: number;
  readonly t: number;
}

export const BTN = Object.freeze({
  // Held (hold scheme, the mouse pad, the autopilot).
  FWD: 1 << 0,
  BACK: 1 << 1,
  LEFT: 1 << 2,
  RIGHT: 1 << 3,
  TURN_L: 1 << 4,
  TURN_R: 1 << 5,
  FIRE: 1 << 6,
  // One-shot commands.
  USE: 1 << 7,
  WEAPON_1: 1 << 8,
  WEAPON_2: 1 << 9,
  WEAPON_NEXT: 1 << 10,
  MAP: 1 << 11,
  PAUSE: 1 << 12,
  RESTART: 1 << 13,
  // Latch scheme: taps.
  TAP_FWD: 1 << 14,
  TAP_BACK: 1 << 15,
  TAP_STOP: 1 << 16,
  TAP_LEFT: 1 << 17,
  TAP_RIGHT: 1 << 18,
  TAP_TURN_L: 1 << 19,
  TAP_TURN_R: 1 << 20,
  TAP_FIRE: 1 << 21,
  /** Set on every input made by the latch scheme, so the state knows which help to show. */
  LATCH: 1 << 22,
  // Aiming: a slow turn while held, a hair's turn per tap in the latch scheme.
  AIM_L: 1 << 23,
  AIM_R: 1 << 24,
  TAP_AIM_L: 1 << 25,
  TAP_AIM_R: 1 << 26,
  // A click where the pause card has its two buttons. The step knows whether the card is up.
  CLICK_GO: 1 << 27,
  CLICK_AGAIN: 1 << 28,
  /** Set on every input while the pointer turns the view, so the cards can say so. */
  MOUSE: 1 << 29,
} as const);

/** Every defined bit. Anything else in an input (a corrupt replay) is ignored. */
export const BTN_MASK = (1 << 30) - 1;

/** Bits that start a run from the ready card. */
export const BTN_START = BTN.FWD | BTN.BACK | BTN.LEFT | BTN.RIGHT | BTN.FIRE | BTN.USE | BTN.TAP_FWD | BTN.TAP_BACK | BTN.TAP_FIRE;

/** The input that does nothing. */
export const NO_INPUT: FsInput = Object.freeze({ b: 0, t: 0 });

/** True when `value` is a well-formed input (replays and saves are untrusted). */
export function isFsInput(value: unknown): value is FsInput {
  if (value === null || typeof value !== 'object') return false;
  const v = value as { b?: unknown; t?: unknown };
  return typeof v.b === 'number' && Number.isInteger(v.b) && v.b >= 0 && v.b <= BTN_MASK && typeof v.t === 'number' && Number.isInteger(v.t) && v.t >= -4096 && v.t <= 4096;
}

// ─── State ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Which control scheme the last input came from (decides which help the cards show). A match that
 * has had no input yet does not know: the first step's input says (module-keymap.ts announces the
 * scheme there), and until then no card names a key.
 */
export const SCHEME_UNKNOWN = -1;
export const SCHEME_HOLD = 0;
export const SCHEME_LATCH = 1;
/** Added to either: the pointer turns the view. */
export const SCHEME_MOUSE = 2;

/** The scheme's keys are taps (a terminal without key release), with or without the mouse. */
export const latches = (scheme: number): boolean => scheme >= 0 && (scheme & SCHEME_LATCH) !== 0;
/** The pointer turns the view. */
export const mouseLooks = (scheme: number): boolean => scheme >= 0 && (scheme & SCHEME_MOUSE) !== 0;

/** Where a run stands. */
export type FsPhase = 'ready' | 'play' | 'won' | 'lost';

export interface Player {
  x: Fixed;
  y: Fixed;
  /** Facing, 0..4095. */
  angle: number;
  /** Velocity in tiles per frame (it eases towards what the keys ask for). */
  vx: Fixed;
  vy: Fixed;
  hp: number;
  /** Selected weapon slot (W_POPPER, W_CANNON). */
  weapon: number;
  hasCannon: boolean;
  /** Crumbs in the Popper's pocket, and frames until the next one comes back. */
  crumbs: number;
  crumbRegen: number;
  /** Water in the Cannon's tank, and frames until the next unit while wading. */
  water: number;
  wade: number;
  valve: boolean;
  /** Frames until the weapon can fire again. On a card: frames the keys that answer it must still be up (module-state.ts `answers`). */
  cooldown: number;
  /** Latch scheme: -1 walking backwards, 0 standing, 1 walking forwards. */
  latchMove: number;
  /** Latch scheme: frames of sidestep left (negative: to the left). */
  strafeImpulse: number;
  /** Latch scheme: angle units of tapped turn still to pay out (negative: to the left). */
  turnPending: number;
  /** Latch scheme: frames a tapped shot still waits for the cooldown, and frames of stream left. */
  fireBuffer: number;
  stream: number;
  /** Frames the muzzle shows its puff or its stream. */
  flash: number;
  /** Frames the "you were hit" marker shows, and where the hit came from relative to the view (angle units). */
  hurt: number;
  hurtFrom: number;
  /** Angle units turned in the last step (the renderer draws less detail in a fast turn). */
  turned: number;
}

/** What an enemy is doing. */
export const MODE = Object.freeze({
  /** At its post, or walking its route. */
  POST: 0,
  /** It has seen the player and is reacting (`timer` frames left). */
  ALERT: 1,
  /** Closing in (melee kinds), or looking for the player where it last saw them. */
  CHASE: 2,
  /** Telegraphing an attack (`timer` frames left). */
  WINDUP: 3,
  /** Catching its breath after an attack (`timer` frames left). */
  RECOVER: 4,
  /** Walking home after losing the player. */
  RETURN: 5,
  /** Popped. It stays in the list so indexes never shift. */
  GONE: 6,
} as const);

export interface Enemy {
  /** Index into level.ts ENEMY_KINDS. */
  kind: number;
  x: Fixed;
  y: Fixed;
  angle: number;
  hp: number;
  mode: number;
  timer: number;
  /** Frames it cannot act (a hit, the Cannon's push). */
  stun: number;
  /** Frames it shows its hit flash. */
  hurt: number;
  /** Next waypoint of its route. */
  routeAt: number;
  /** It saw the player at its last look. */
  sees: boolean;
  /** Where it last saw the player, and frames since. */
  lastX: Fixed;
  lastY: Fixed;
  lost: number;
  /** The tile it is walking to (row-major), or -1, and frames until it plans again. */
  nav: number;
  navT: number;
  /** Animation and weave phase (frames). */
  phase: number;
}

/** A Heron's mud pellet. */
export interface Pellet {
  x: Fixed;
  y: Fixed;
  vx: Fixed;
  vy: Fixed;
  life: number;
  damage: number;
}

/** Short-lived effects the renderer draws as billboards. */
export const FX = Object.freeze({
  /** An enemy popped: confetti feathers and springs. */
  POP: 0,
  /** A crumb hit something. */
  PUFF: 1,
  /** Water or mud hit something. */
  SPLASH: 2,
} as const);

export interface Effect {
  kind: number;
  x: Fixed;
  y: Fixed;
  /** Frames lived, and frames it lasts. */
  t: number;
  max: number;
}

/** The whole match. */
export interface FsState {
  /** Match seed (uint32). */
  readonly seed: number;
  /** Runs started before this one (restarts). */
  run: number;
  /** sfc32 state: weave phases, pop confetti. */
  readonly rng: Uint32Array;
  phase: FsPhase;
  /** Frames played (the level clock; it stops while paused and on cards). */
  frame: number;
  /** Frames since the run ended (won or lost). */
  endT: number;
  /** The game's own pause (P). Nothing advances while it is set. */
  paused: boolean;
  /** SCHEME_HOLD or SCHEME_LATCH (and SCHEME_MOUSE), from the last input; SCHEME_UNKNOWN before the first. */
  scheme: number;
  mapOpen: boolean;
  player: Player;
  /** Per door: how far it is open (0..DOOR.travel), which way it moves (-1, 0, 1), frames left open (-1: stays). */
  doorOpen: number[];
  doorMove: number[];
  doorHold: number[];
  /** Per pickup: collected. */
  taken: boolean[];
  enemies: Enemy[];
  pellets: Pellet[];
  fx: Effect[];
  /** Tiles the player has seen (1), row-major: the map overlay. */
  seen: Uint8Array;
  /** Zone the player is in (index + 1, 0: none) and zones found secret so far. */
  zone: number;
  secrets: number;
  secretFound: boolean[];
  pops: number;
  score: number;
  /** Shots and stream ticks fired, and how many hit (the win card's accuracy). */
  shots: number;
  hits: number;
  /** HUD message and frames it stays. */
  message: string;
  messageT: number;
  /** The player's best score before this match. */
  best: number;
  /** This run's result event went out. */
  resultSent: boolean;
  musicOn: boolean;
  /** Events produced since the last drain. */
  events: GameEvent[];
}
