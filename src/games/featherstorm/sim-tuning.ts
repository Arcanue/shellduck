/**
 * Every number the simulation plays by, in one place: the tables the tests read and the constants
 * the step uses. Distances are Q16.16 tiles, times are frames at 60 Hz, angles are 4096 per turn
 * (contracts/fixed.ts), so nothing here depends on the JavaScript engine's floating point.
 *
 * Changing any value changes every replay: bump FEATHERSTORM_SIM_ABI (meta.ts).
 */

import type { Fixed } from '../../engine/contracts/index.js';
import { fixedCos, toFixed } from '../../engine/contracts/index.js';
import type { EnemyKind } from './level.js';

/** Simulation steps per second (the same number as `meta.simHz`). */
export const SIM_HZ = 60;

// ─── The player ──────────────────────────────────────────────────────────────────────────────────

export const PLAYER = Object.freeze({
  radius: toFixed(0.22),
  /** Tiles per frame: 3.3, 2.4 and 2.8 tiles a second. */
  walk: toFixed(0.055),
  back: toFixed(0.04),
  strafe: toFixed(0.047),
  /** Velocity closes this share of the gap to its target each frame (a right shift: exact). */
  accelShift: 2,
  /** Angle units per frame while a turn key is held (about 150° a second). */
  turnHold: 28,
  /** Angle units per frame while an aim key is held (about 30° a second): for a far target. */
  turnAim: 6,
  /** Most angle units one frame may turn by mouse or by the autopilot. */
  turnInputMax: 192,
  maxHp: 100,
  /** How far Use reaches, in tiles. */
  useReach: toFixed(1.3),
  /** Pickups are collected within this distance. */
  pickupReach: toFixed(0.5),
  /** Tiles per frame a walker stopped by a corner is eased sideways into the opening (sim-grid.ts cornerHelp). */
  nudge: toFixed(0.03),
});

/**
 * The latch scheme (terminals without key-release events): a tap is all the terminal reports, so
 * walking latches until stopped and turns and sidesteps are short impulses that auto-repeat extends.
 */
export const LATCH = Object.freeze({
  /**
   * Angle units one turn tap adds to the pending turn: 64 is 1/64 of a turn (5.6°), so 16 taps are
   * exactly a quarter turn however fast they arrive.
   */
  turnTap: 64,
  /** Angle units per frame a pending turn is paid out at: one tap, and more than one tap waiting (auto-repeat). */
  turnRate: 16,
  turnRateFast: 32,
  /** Most pending turn kept: what is still to come when a held key is let go (there is no release to say so). */
  turnPendingMax: 96,
  /**
   * Angle units one aim tap turns, at once: a quarter of a turn step (1.4°). A turn step alone
   * cannot put the crosshair on a Heron across a room; four aim taps are exactly one turn step.
   */
  aimTap: 16,
  /** Frames one sidestep tap lasts (0.23 s, about two thirds of a tile). */
  strafeFrames: 14,
  /** Frames one fire tap keeps the Squirt Cannon's stream running. */
  streamFrames: 24,
  /** Frames a fire tap waits for the Crumb Popper's cooldown before it is forgotten. */
  fireBuffer: 12,
});

// ─── Weapons ─────────────────────────────────────────────────────────────────────────────────────

/** Weapon slots. */
export const W_POPPER = 0;
export const W_CANNON = 1;

/** One row per weapon: what the table tests read. */
export interface WeaponSpec {
  readonly id: 'popper' | 'cannon';
  readonly name: string;
  /** Damage per hit (the Popper's shot, one tick of the Cannon's stream). */
  readonly damage: number;
  /** Frames between shots or stream ticks. */
  readonly cooldown: number;
  /** Reach in tiles. */
  readonly range: Fixed;
  /** Popper: extra radius around the aim line (aim assist). Cannon: half-width of the cone per tile of distance. */
  readonly spread: Fixed;
  /** Tiles an enemy is pushed back per hit (the Cannon's push). */
  readonly push: Fixed;
  /** Frames a hit enemy cannot act. */
  readonly stun: number;
  /** Ammo used per shot or tick. */
  readonly cost: number;
  /** Ammo the weapon holds. */
  readonly capacity: number;
  /** True when one shot can hit several enemies. */
  readonly pierce: boolean;
}

export const WEAPONS: readonly WeaponSpec[] = Object.freeze([
  // The Crumb Popper: one precise crumb at a time, any distance, from a pocket that refills itself.
  Object.freeze({ id: 'popper' as const, name: 'Crumb Popper', damage: 2, cooldown: 16, range: toFixed(24), spread: toFixed(0.14), push: 0, stun: 4, cost: 1, capacity: 12, pierce: false }),
  // The Squirt Cannon: a short, wide stream that soaks everything in its cone and shoves it back.
  Object.freeze({ id: 'cannon' as const, name: 'Squirt Cannon', damage: 1, cooldown: 5, range: toFixed(3.75), spread: toFixed(0.3), push: toFixed(0.16), stun: 7, cost: 1, capacity: 60, pierce: true }),
]);

export const AMMO = Object.freeze({
  /** Frames for one crumb to come back to the Popper's pocket. */
  crumbRegen: 40,
  /** Water the Cannon starts with when it is found, and what a canister adds. */
  cannonStart: 40,
  canister: 30,
  /** Frames per unit of water while the player stands in the channel. */
  wadeRefill: 3,
  /** What a loaf of bread heals. */
  bread: 25,
});

// ─── Enemies ─────────────────────────────────────────────────────────────────────────────────────

/** One row per enemy kind: what the table tests read. */
export interface EnemySpec {
  readonly kind: EnemyKind;
  readonly name: string;
  readonly hp: number;
  readonly radius: Fixed;
  /** Tiles per frame at rest (patrol, walking home) and when it has seen the player. */
  readonly walk: Fixed;
  readonly chase: Fixed;
  /** How far it sees, and the cosine of half its field of view (Q16.16). */
  readonly sight: Fixed;
  readonly fovCos: Fixed;
  /** It notices anything this close whatever way it faces. */
  readonly sense: Fixed;
  /** Frames between seeing the player and acting. */
  readonly reaction: number;
  /** Distance it attacks from: melee reach, or how far a Heron throws. */
  readonly attackRange: Fixed;
  /** Frames the attack is telegraphed before it lands (a bite) or leaves (a throw). */
  readonly windup: number;
  readonly damage: number;
  /** Frames before it can act again after an attack. */
  readonly recover: number;
  /** Frames without sight of the player before it gives up and goes home. */
  readonly giveUp: number;
  /** Points for popping it. */
  readonly score: number;
  /** True for the kind that attacks from a distance (it holds its post instead of closing in). */
  readonly ranged: boolean;
}

/**
 * cos of half a field of view, as Q16.16, from the fixed-point table (never `Math.cos`, whose last
 * bits differ between engines). `halfUnits` is half the field of view in angle units (1024 = 90°).
 */
const fov = (halfUnits: number): Fixed => fixedCos(halfUnits);

export const ENEMIES: Readonly<Record<EnemyKind, EnemySpec>> = Object.freeze({
  // Rush: a fuzzy gnat that waits, then comes straight at you faster than you walk.
  gnatling: Object.freeze({
    kind: 'gnatling' as const,
    name: 'Gnatling',
    hp: 2,
    radius: toFixed(0.25),
    walk: toFixed(0.03),
    chase: toFixed(0.068),
    sight: toFixed(9),
    // 220° wide.
    fovCos: fov(1252),
    sense: toFixed(2),
    reaction: 12,
    attackRange: toFixed(0.62),
    windup: 8,
    damage: 6,
    recover: 34,
    giveUp: 240,
    score: 100,
    ranged: false,
  }),
  // Patrol: a wind-up turtle bot on a fixed round; slow, tough, and its bite hurts.
  snapjaw: Object.freeze({
    kind: 'snapjaw' as const,
    name: 'Snapjaw',
    hp: 8,
    radius: toFixed(0.32),
    walk: toFixed(0.018),
    chase: toFixed(0.036),
    sight: toFixed(8),
    // 150° wide.
    fovCos: fov(853),
    sense: toFixed(1.5),
    reaction: 24,
    attackRange: toFixed(0.8),
    windup: 18,
    damage: 14,
    recover: 40,
    giveUp: 300,
    score: 250,
    ranged: false,
  }),
  // Ranged: a tin heron that holds its post, winds up for all to see and throws mud.
  heron: Object.freeze({
    kind: 'heron' as const,
    name: 'Heron Sentry',
    hp: 5,
    radius: toFixed(0.28),
    walk: toFixed(0.02),
    chase: toFixed(0.02),
    sight: toFixed(12),
    // 180° wide.
    fovCos: fov(1024),
    sense: toFixed(1.5),
    reaction: 30,
    attackRange: toFixed(11),
    windup: 36,
    damage: 10,
    recover: 50,
    giveUp: 240,
    score: 200,
    ranged: true,
  }),
});

export const PELLET = Object.freeze({
  /** Tiles per frame (6.6 a second: slower than a crumb, fast enough to need a sidestep). */
  speed: toFixed(0.11),
  /** It hits the player within this distance. */
  radius: toFixed(0.3),
  /** Frames it flies before it falls apart. */
  life: 150,
});

// ─── Doors ───────────────────────────────────────────────────────────────────────────────────────

export const DOOR = Object.freeze({
  /** Frames to slide fully open; `open` runs 0..travel. */
  travel: 24,
  /** A walker fits through from this much open, and sight passes from this much. */
  pass: 18,
  see: 12,
  /** Frames a plain door stays open before it closes (gates and loose reeds stay open). */
  hold: 210,
});

// ─── Scoring ─────────────────────────────────────────────────────────────────────────────────────

export const SCORE = Object.freeze({
  secret: 500,
  crumb: 300,
  /** Points per second under par, and per point of health left, at the hatch. */
  perSecondUnderPar: 10,
  perHp: 2,
  /** Points for reaching the hatch at all. */
  finish: 1000,
});

/** Frames a run's end takes no answer for, and frames until its card is up. */
export const CARD_DELAY = 45;
/**
 * Frames without the fire key that count as letting go of it. A terminal that reports releases
 * needs one. One that repeats a held key instead leaves gaps between the repeats (a tenth of a
 * second at most), and a longer one before the first of them.
 */
export const LET_GO = Object.freeze({ hold: 1, taps: 12, firstRepeat: 30 });
/**
 * Frames the blaster stays quiet after the key or click that started the run (a quarter of a
 * second): a tap on Space or a click starts the run without also spending a crumb. Held longer,
 * it fires.
 */
export const START_HUSH = 15;
/** Frames a HUD message stays up. */
export const MESSAGE_FRAMES = 210;
/** Frames between two refreshes of the map the player has seen. */
export const MAP_SCAN_FRAMES = 8;
