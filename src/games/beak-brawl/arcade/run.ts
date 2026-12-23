/**
 * An Arcade run: the player's fighter, the ladder of rivals in a seeded order, how far up it is, the
 * score, and which of the run's screens is showing. It lives in the BrawlState (`ext`) and in its
 * snapshot, so the Continue shelf keeps a run between fights and a replay rebuilds it exactly.
 *
 * Pure: no clock, no randomness but the run's own seed.
 */

import { seedRng, sfc32Next } from '../../../engine/contracts/index.js';
import { STAGES } from '../data.js';
import { FIGHTERS } from '../fighters.js';
import type { ModeExt } from '../modes.js';
import { MIRROR, RIVALS, RIVAL_TIERS, rivalLevelIndex, tierLevel, type Rival } from './rivals.js';

export const ARCADE_KIND = 'arcade';

/** The run's screens. */
export const Phase = Object.freeze({
  /** Choosing a fighter. */
  SELECT: 0,
  /** Before a fight: the ladder and the rival's line. */
  LADDER: 1,
  /** After a win, with more rivals to go. */
  WON: 2,
  /** After a loss: try again or give up. */
  LOST: 3,
  /** The ladder is cleared. */
  CLEAR: 4,
  /** The run was given up. */
  OVER: 5,
} as const);
export const PHASE_COUNT = 6;

/** Rungs of the ladder: the three other fighters, then the mirror. */
export const RUNGS = 4;

/** Frames a result screen ignores presses for, so a mash at the knockout cannot skip it. */
export const RESULT_LOCK = 36;

export interface ArcadeRun extends ModeExt {
  readonly kind: typeof ARCADE_KIND;
  phase: number;
  /** The player's fighter. */
  pick: number;
  /** The run's seed: the order of the rivals and the stages come from it. */
  seed: number;
  /** The rival (an index into RIVALS) and the stage of each rung. */
  readonly order: number[];
  readonly stages: number[];
  /** Rivals beaten so far (the rung being climbed). */
  rung: number;
  /** Fights lost and tried again. */
  continues: number;
  score: number;
  /** What the last win added to the score. */
  gained: number;
  /** Perfect Braces over the whole run. */
  perfects: number;
  /** The highlighted button (or fighter card on the select screen). */
  at: number;
  /** The BrawlState frame the screen appeared on (for RESULT_LOCK). */
  shownAt: number;
}

/** A run about to start: the select screen, with `pick` chosen. */
export function newRun(pick: number, seed: number): ArcadeRun {
  const run: ArcadeRun = {
    kind: ARCADE_KIND,
    phase: Phase.SELECT,
    pick: pick >= 0 && pick < FIGHTERS.length ? pick : 0,
    seed: seed >>> 0,
    order: [0, 0, 0, 0],
    stages: [0, 0, 0, 0],
    rung: 0,
    continues: 0,
    score: 0,
    gained: 0,
    perfects: 0,
    at: 0,
    shownAt: 0,
  };
  plan(run);
  return run;
}

/**
 * Draws the ladder from the run's seed: the three rivals who are not the player's fighter in a
 * shuffled order, then the mirror; a stage for each rung.
 */
export function plan(run: ArcadeRun): void {
  const rng = seedRng(run.seed);
  const others = RIVALS.map((_, i) => i).filter((i) => i !== MIRROR && RIVALS[i]!.fighter !== run.pick);
  for (let i = others.length - 1; i > 0; i--) {
    const j = sfc32Next(rng) % (i + 1);
    const t = others[i]!;
    others[i] = others[j]!;
    others[j] = t;
  }
  const order = [...others, MIRROR];
  for (let i = 0; i < RUNGS; i++) {
    run.order[i] = order[i]!;
    run.stages[i] = sfc32Next(rng) % STAGES.length;
  }
}

/** The rival of a rung (the current one by default). */
export function rivalAt(run: ArcadeRun, rung = run.rung): Rival {
  return RIVALS[run.order[Math.min(rung, RUNGS - 1)]!]!;
}

/** The fighter a rival plays in this run (the mirror plays the player's own). */
export function rivalFighter(run: ArcadeRun, rival: Rival): number {
  return rival.fighter >= 0 ? rival.fighter : run.pick;
}

/** The strength tier of a rung: rising from Easy on the first to Hard on the last. */
export function tierOf(rung: number): number {
  return Math.min(RIVAL_TIERS - 1, Math.max(0, rung));
}

/** The match of the current rung: fighters, bot levels and stage. */
export function matchOf(run: ArcadeRun): { readonly fighters: readonly [number, number]; readonly levels: readonly [number, number]; readonly stage: number } {
  const rival = rivalAt(run);
  const tier = tierOf(run.rung);
  return {
    fighters: [run.pick, rivalFighter(run, rival)],
    // Seat 0 is the player's; its level only matters if a bot is handed the seat.
    levels: [tierLevel(tier), rivalLevelIndex(rival.persona, tier)],
    stage: run.stages[Math.min(run.rung, RUNGS - 1)]!,
  };
}

/** What a won fight adds to the score: more for higher rungs, health kept, Perfect Braces, no rounds lost. */
export function scoreFor(rung: number, hpLeft: number, perfects: number, roundsLost: number): number {
  return 1000 * (rung + 1) + Math.max(0, hpLeft) + 150 * perfects + (roundsLost === 0 ? 500 : 0);
}

// ─── Bytes ───────────────────────────────────────────────────────────────────────────────────────

const RUN_VERSION = 1;
export const RUN_BYTES = 32;

export function saveRun(run: ArcadeRun): Uint8Array {
  const out = new Uint8Array(RUN_BYTES);
  const dv = new DataView(out.buffer);
  out[0] = RUN_VERSION;
  out[1] = run.phase;
  out[2] = run.pick;
  out[3] = run.rung;
  out[4] = Math.min(255, run.continues);
  out[5] = run.at;
  for (let i = 0; i < RUNGS; i++) {
    out[6 + i] = run.order[i]!;
    out[10 + i] = run.stages[i]!;
  }
  dv.setUint32(14, run.seed >>> 0, true);
  dv.setUint32(18, run.score >>> 0, true);
  dv.setUint32(22, run.gained >>> 0, true);
  dv.setUint16(26, Math.min(0xffff, run.perfects), true);
  dv.setUint32(28, run.shownAt >>> 0, true);
  return out;
}

function bad(what: string): never {
  throw new RangeError(`beak-brawl arcade run: bad ${what}`);
}

export function loadRun(bytes: Uint8Array): ArcadeRun {
  if (bytes.length !== RUN_BYTES || bytes[0] !== RUN_VERSION) bad('header');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const run = newRun(0, 0);
  run.phase = bytes[1]!;
  run.pick = bytes[2]!;
  run.rung = bytes[3]!;
  run.continues = bytes[4]!;
  run.at = bytes[5]!;
  if (run.phase >= PHASE_COUNT) bad('phase');
  if (run.pick >= FIGHTERS.length) bad('fighter');
  if (run.rung > RUNGS) bad('rung');
  if (run.at > 8) bad('cursor');
  for (let i = 0; i < RUNGS; i++) {
    const r = bytes[6 + i]!;
    const st = bytes[10 + i]!;
    if (r >= RIVALS.length || st >= STAGES.length) bad('ladder');
    run.order[i] = r;
    run.stages[i] = st;
  }
  run.seed = dv.getUint32(14, true);
  run.score = dv.getUint32(18, true);
  run.gained = dv.getUint32(22, true);
  run.perfects = dv.getUint16(26, true);
  run.shownAt = dv.getUint32(28, true);
  return run;
}
