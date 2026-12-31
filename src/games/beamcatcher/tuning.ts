/** Beamcatcher's numbers. Everything here is part of the simulation: a change needs a new sim ABI. */

import { Kind } from './types.js';

/** The world in units, whatever the window: replays and saves play the same at every size. */
export const WORLD_W = 160;
export const WORLD_H = 100;
export const SHIP_Y = 84;
/** Where the pond begins. */
export const WATER_Y = 90;
/** The rocket keeps this far from the sides. */
export const EDGE = 7;

export const SHIP_SPEED = 1.35;
/** Half width and half height of what can be hit of the rocket. */
export const SHIP_HW = 3.2;
export const SHIP_HH = 3;
export const HULL_START = 3;
export const HULL_MAX = 4;
export const SAFE_STEPS = 120;

export const SHIELD_STEPS = 40;
export const SHIELD_STEPS_UP = 14;
export const SHIELD_WAIT = 20;
export const SHIELD_R = 9;
export const SHIELD_R_UP = 3.5;
/** A catch this soon after the shield went up is a perfect one. */
export const PERFECT_STEPS = 11;
export const SLOW_STEPS = 16;

export const CHARGE_MAX = 100;
export const CHARGE_BOLT = 9;
export const CHARGE_SWEEP = 0.7;
export const CHARGE_MIN = 20;

export const BLAST_BASE = 16;
export const BLAST_PER_CHARGE = 0.4;
export const BLAST_HW = 3;
export const BLAST_HW_PER_CHARGE = 0.05;
export const BLAST_DAMAGE = 0.5;
/** Where the side beams of Forked Blast stand. */
export const FORK_X = 24;

export const GUN_STEPS = 18;
export const GUN_STEPS_UP = 3;
export const SHOT_SPEED = 2.4;

export const SWEEP_WARN = 55;
export const SWEEP_BURN = 80;
export const SWEEP_HW = 1.6;

export const FLOCK_TOP = 13;
export const ROW_GAP = 11;
export const COL_GAP = 15;
export const ENTER_STEPS = 80;

export const CLEAR_STEPS = 75;
/** A card that ends something takes no key for its first 600 ms (docs/architecture/ui.md). */
export const CARD_GUARD = 36;
export const OVER_DELAY = 60;

export const MAX = Object.freeze({ foes: 44, bolts: 70, sweeps: 4, shots: 48, parts: 90, rings: 14, popups: 10 });

/** What each kind can take, how big it is (half sizes) and what it pays. */
export interface KindSpec {
  readonly hp: number;
  readonly hw: number;
  readonly hh: number;
  readonly pays: number;
}
export const KINDS: readonly KindSpec[] = Object.freeze([
  { hp: 1, hw: 5, hh: 3.5, pays: 10 },
  { hp: 3, hw: 5.5, hh: 4.5, pays: 30 },
  { hp: 2, hw: 4.5, hh: 4, pays: 25 },
  { hp: 5, hw: 6.5, hh: 3.5, pays: 60 },
  { hp: 2, hw: 4.5, hh: 4, pays: 40 },
  { hp: 9, hw: 7, hh: 5, pays: 90 },
  { hp: 95, hw: 16, hh: 9, pays: 600 },
  { hp: 130, hw: 17, hh: 9, pays: 900 },
  { hp: 170, hw: 20, hh: 10, pays: 1500 },
]);
export const isBoss = (k: number): boolean => k >= Kind.Lamplighter;

/** Steps between two volleys in wave `w`. */
export const fireEvery = (w: number): number => Math.max(26, Math.round(82 - w * 2.5));
/** Fall of a bolt in wave `w`, units a step. */
export const boltSpeed = (w: number): number => Math.min(1.6, 0.55 + w * 0.028);
/** Ships that fire in one volley of wave `w`. */
export const volleySize = (w: number): number => Math.min(6, 1 + Math.floor(w / 4));
/** Hull of a ship of kind `k` in wave `w`: a crew learns, and the Long Night never stops learning. */
export function hullOf(k: number, w: number): number {
  const base = KINDS[k]!.hp;
  if (isBoss(k)) return Math.round(base * (1 + 0.8 * Math.floor(w / 15)));
  const deep = Math.max(0, w - 14);
  return k === Kind.Kite ? base + Math.floor(w / 5) + (deep >> 1) : base + Math.floor(w / 4) + deep;
}
/** How fast the flock sinks in wave `w`. */
export const sinkSpeed = (w: number): number => Math.min(0.026, 0.01 + w * 0.0007);

/** One more on the multiplier for every so many kills and catches in a row. */
export const COMBO_STEP = 8;
export const MULT_MAX = 8;
export const multOf = (combo: number): number => Math.min(MULT_MAX, 1 + Math.floor(combo / COMBO_STEP));
