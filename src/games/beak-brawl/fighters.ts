/**
 * The four fighters as data: archetype numbers and one frame-data row per move. Everything the
 * simulation knows about a fighter is in this file; adding the other four and the boss later is
 * another table here plus a look in sprites.ts.
 *
 * - Quill (mallard): the all-rounder. A shot, a rising anti-air, a lunge and a backdash.
 * - Bruna (muscovy): the grappler. Slow, heavy, takes less damage; a command grab, an armoured
 *   body charge and a spin that covers both sides.
 * - Zip (teal): rushdown. The fastest feet and buttons, the lowest damage, a second jump, a dash
 *   that cancels into anything, a flurry and a snap upwards.
 * - Mandy (mandarin): the fencer. The longest reach, a counter stance, a slow fall.
 *
 * Reading a row: startup / active / recovery in frames, damage out of 1000 health, hitstun and
 * guard stun in frames, knockback in 1/256 pixel per frame, box as [forward from, to, up from, to]
 * in pixels. `frameDataRows()` prints the whole table (the training room will show it).
 */

import {
  C_HEAVY,
  C_LIGHT,
  C_SPECIAL,
  C_SUPER,
  COST_SUPER,
  F_AIR,
  F_BOTH_SIDES,
  F_FREE_CANCEL,
  F_KNOCKDOWN,
  F_LAUNCH,
  F_NO_HIT,
  F_PARRY,
  F_SPECIAL,
  F_SUPER,
  F_THROUGH,
  F_THROW,
  F_UNBLOCKABLE,
  SLOT_NAMES,
  Slot,
  ex,
  move,
  moveTotal,
  onGuard,
  onHit,
  slots,
  type FighterDef,
  type MoveDef,
} from './data.js';

const THROW = F_THROW | F_KNOCKDOWN | F_UNBLOCKABLE;
const CHAIN = C_HEAVY | C_SPECIAL | C_SUPER;
const INTO_SPECIAL = C_SPECIAL | C_SUPER;

// ─── Quill ─────────────────────────────────────────────────────────────────────────────────────────

const crumbToss = move({
  name: 'Crumb Toss',
  startup: 13,
  active: 1,
  recovery: 20,
  damage: 60,
  hitstun: 16,
  guardStun: 11,
  pushHit: 180,
  pushGuard: 200,
  flags: F_SPECIAL | F_NO_HIT,
  shot: { speed: 560, life: 80, at: [10, 10], size: [2, 2], hits: 1, rehit: 0 },
  pose: ['toss', 'toss', 'idle'],
});
const paddleRush = move({
  name: 'Paddle Rush',
  startup: 12,
  active: 6,
  recovery: 16,
  damage: 85,
  hitstun: 21,
  guardStun: 14,
  pushHit: 300,
  pushGuard: 300,
  box: [3, 13, 5, 13],
  flags: F_SPECIAL,
  cancel: C_SUPER,
  drive: [5, 16, 620],
  pose: ['lunge', 'lunge', 'idle'],
});
const feintFlap = move({ name: 'Feint Flap', startup: 18, active: 0, recovery: 4, flags: F_SPECIAL | F_NO_HIT, invuln: [1, 9], drive: [1, 9, -760], pose: ['dash', 'dash', 'idle'] });
const updraft = move({
  name: 'Updraft',
  startup: 4,
  active: 12,
  recovery: 6,
  damage: 120,
  guardStun: 16,
  pushHit: 160,
  pushGuard: 200,
  box: [0, 10, 6, 22],
  flags: F_SPECIAL | F_KNOCKDOWN | F_LAUNCH,
  launch: 560,
  invuln: [1, 7],
  rise: [5, 560],
  landing: 14,
  pose: ['crouch', 'rise', 'fall'],
});

export const QUILL: FighterDef = Object.freeze<FighterDef>({
  id: 'quill',
  name: 'Quill',
  archetype: 'All-rounder',
  blurb: 'A mallard with an answer for everything: crumbs afar, updrafts close.',
  walkForward: 160,
  walkBack: 125,
  jumpSpeed: 600,
  gravity: 44,
  jumpDrift: 170,
  airJumps: 0,
  floatFrames: 0,
  halfWidth: 5,
  height: 16,
  guts: 100,
  moves: slots({
    light: move({ name: 'Peck', startup: 4, active: 3, recovery: 7, damage: 40, hitstun: 14, guardStun: 9, pushHit: 150, pushGuard: 170, box: [3, 12, 8, 13], cancel: CHAIN }),
    heavy: move({ name: 'Wing Swat', startup: 9, active: 4, recovery: 16, damage: 90, hitstun: 20, guardStun: 14, pushHit: 260, pushGuard: 280, box: [3, 15, 6, 14], cancel: INTO_SPECIAL, pose: ['heavyWind', 'heavy', 'idle'] }),
    sweep: move({ name: 'Paddle Sweep', startup: 11, active: 4, recovery: 20, damage: 80, guardStun: 14, pushHit: 200, pushGuard: 240, box: [2, 16, 0, 5], flags: F_KNOCKDOWN, pose: ['crouch', 'sweep', 'crouch'] }),
    airLight: move({ name: 'Air Peck', startup: 4, active: 10, recovery: 4, damage: 45, hitstun: 15, guardStun: 11, pushHit: 150, pushGuard: 170, box: [2, 11, -2, 7], flags: F_AIR, pose: ['jump', 'airKick', 'fall'] }),
    airHeavy: move({ name: 'Dive Flap', startup: 7, active: 8, recovery: 6, damage: 80, hitstun: 19, guardStun: 14, pushHit: 240, pushGuard: 260, box: [2, 13, -3, 8], flags: F_AIR, pose: ['jump', 'airKick', 'fall'] }),
    grab: move({ name: 'Bill Toss', startup: 5, active: 2, recovery: 20, damage: 120, pushHit: 420, flags: THROW, range: 4, pose: ['grab', 'grab', 'idle'] }),
    special: crumbToss,
    forward: paddleRush,
    back: feintFlap,
    down: updraft,
    exSpecial: ex(crumbToss, { startup: 10, recovery: 18, damage: 50, shot: { speed: 760, life: 70, at: [10, 10], size: [3, 3], hits: 2, rehit: 5 } }),
    exForward: ex(paddleRush, { startup: 8, damage: 110, flags: F_SPECIAL | F_KNOCKDOWN, armor: [3, 12, 1] }),
    exBack: ex(feintFlap, { startup: 14, recovery: 2, invuln: [1, 14] }),
    exDown: ex(updraft, { damage: 150, invuln: [1, 12] }),
    superMove: move({
      name: 'Crumb Rain',
      startup: 8,
      active: 1,
      recovery: 30,
      damage: 64,
      hitstun: 18,
      guardStun: 12,
      pushHit: 60,
      pushGuard: 80,
      flags: F_SPECIAL | F_SUPER | F_NO_HIT | F_KNOCKDOWN,
      cost: COST_SUPER,
      shot: { speed: 0, life: 34, at: [0, 0], size: [9, 14], hits: 5, rehit: 6, rain: true },
      pose: ['toss', 'toss', 'win'],
    }),
  }),
  bot: { zone: Slot.SN, antiAir: Slot.SD, approach: Slot.SF, close: -1, escape: Slot.SB, likes: [60, 80, 60], jumpy: 30, tempo: 90 },
});

// ─── Bruna ───────────────────────────────────────────────────────────────────────────────────────

const bellyBounce = move({
  name: 'Belly Bounce',
  startup: 16,
  active: 6,
  recovery: 20,
  damage: 85,
  guardStun: 16,
  pushHit: 420,
  pushGuard: 300,
  box: [3, 13, 3, 14],
  flags: F_SPECIAL | F_KNOCKDOWN,
  armor: [4, 22, 1],
  drive: [10, 22, 320],
  pose: ['belly', 'belly', 'idle'],
});
const pondSlam = move({ name: 'Pond Slam', startup: 9, active: 3, recovery: 30, damage: 160, pushHit: 300, flags: THROW | F_SPECIAL, range: 7, pose: ['grab', 'grab', 'idle'] });
const wingLariat = move({
  name: 'Wing Lariat',
  startup: 8,
  active: 14,
  recovery: 18,
  damage: 65,
  hitstun: 18,
  guardStun: 13,
  pushHit: 260,
  pushGuard: 240,
  box: [-13, 13, 8, 17],
  flags: F_SPECIAL | F_BOTH_SIDES | F_KNOCKDOWN,
  hits: 2,
  rehit: 7,
  pose: ['heavyWind', 'spin', 'idle'],
});

export const BRUNA: FighterDef = Object.freeze<FighterDef>({
  id: 'bruna',
  name: 'Bruna',
  archetype: 'Grappler',
  blurb: 'A muscovy who walks through hits; up close, the Pond Slam ends it.',
  walkForward: 112,
  walkBack: 88,
  jumpSpeed: 560,
  gravity: 46,
  jumpDrift: 120,
  airJumps: 0,
  floatFrames: 0,
  halfWidth: 7,
  height: 18,
  guts: 96,
  moves: slots({
    light: move({ name: 'Shove', startup: 5, active: 3, recovery: 8, damage: 50, hitstun: 15, guardStun: 10, pushHit: 170, pushGuard: 190, box: [4, 13, 7, 14], cancel: CHAIN }),
    heavy: move({ name: 'Haymaker Wing', startup: 12, active: 5, recovery: 18, damage: 110, hitstun: 23, guardStun: 16, pushHit: 320, pushGuard: 320, box: [4, 17, 5, 15], cancel: INTO_SPECIAL, pose: ['heavyWind', 'heavy', 'idle'] }),
    sweep: move({ name: 'Tail Sweep', startup: 13, active: 5, recovery: 22, damage: 100, guardStun: 15, pushHit: 220, pushGuard: 260, box: [3, 17, 0, 6], flags: F_KNOCKDOWN, pose: ['crouch', 'sweep', 'crouch'] }),
    airLight: move({ name: 'Elbow', startup: 5, active: 10, recovery: 4, damage: 50, hitstun: 15, guardStun: 11, pushHit: 160, pushGuard: 180, box: [2, 11, -2, 8], flags: F_AIR, pose: ['jump', 'airKick', 'fall'] }),
    airHeavy: move({ name: 'Belly Flop', startup: 8, active: 10, recovery: 6, damage: 105, hitstun: 20, guardStun: 15, pushHit: 260, pushGuard: 280, box: [-4, 10, -4, 6], flags: F_AIR, pose: ['jump', 'belly', 'fall'] }),
    grab: move({ name: 'Bear Hug', startup: 5, active: 2, recovery: 22, damage: 140, pushHit: 380, flags: THROW, range: 5, pose: ['grab', 'grab', 'idle'] }),
    special: bellyBounce,
    forward: pondSlam,
    down: wingLariat,
    exSpecial: ex(bellyBounce, { startup: 12, damage: 115, armor: [1, 24, 2], drive: [6, 18, 320] }),
    exForward: ex(pondSlam, { startup: 6, range: 10, damage: 200 }),
    exDown: ex(wingLariat, { damage: 60, hits: 3, rehit: 5, invuln: [1, 8] }),
    superMove: move({ name: 'Pond Crusher', startup: 6, active: 3, recovery: 34, damage: 360, pushHit: 300, flags: THROW | F_SPECIAL | F_SUPER, range: 13, cost: COST_SUPER, pose: ['grab', 'grab', 'win'] }),
  }),
  bot: { zone: -1, antiAir: Slot.SD, approach: Slot.SN, close: Slot.SF, escape: -1, likes: [100, 55, 10], jumpy: 18, tempo: 100 },
});

// ─── Zip ─────────────────────────────────────────────────────────────────────────────────────────

const peckFlurry = move({
  name: 'Peck Flurry',
  startup: 6,
  active: 16,
  recovery: 12,
  damage: 30,
  hitstun: 13,
  guardStun: 10,
  pushHit: 60,
  pushGuard: 90,
  box: [3, 13, 7, 13],
  flags: F_SPECIAL,
  cancel: C_SUPER,
  hits: 4,
  rehit: 4,
  pose: ['jabWind', 'flurry', 'idle'],
});
const skySnap = move({ name: 'Sky Snap', startup: 5, active: 5, recovery: 17, damage: 70, guardStun: 13, pushHit: 180, pushGuard: 200, box: [0, 9, 9, 21], flags: F_SPECIAL | F_KNOCKDOWN | F_LAUNCH, launch: 480, pose: ['crouch', 'rise', 'idle'] });
const zigDash = move({ name: 'Zig Dash', startup: 12, active: 0, recovery: 2, flags: F_SPECIAL | F_NO_HIT | F_FREE_CANCEL, freeCancelAt: 6, drive: [2, 10, 780], pose: ['dash', 'dash', 'idle'] });
const zagDash = move({ name: 'Zag Dash', startup: 12, active: 0, recovery: 2, flags: F_SPECIAL | F_NO_HIT | F_FREE_CANCEL, freeCancelAt: 6, drive: [2, 10, -780], pose: ['dash', 'dash', 'idle'] });

export const ZIP: FighterDef = Object.freeze<FighterDef>({
  id: 'zip',
  name: 'Zip',
  archetype: 'Rushdown',
  blurb: 'A teal that never stands still: many small hits and a second jump.',
  walkForward: 215,
  walkBack: 175,
  jumpSpeed: 610,
  gravity: 46,
  jumpDrift: 210,
  airJumps: 1,
  floatFrames: 0,
  halfWidth: 4,
  height: 14,
  guts: 104,
  moves: slots({
    light: move({ name: 'Nip', startup: 3, active: 2, recovery: 6, damage: 34, hitstun: 13, guardStun: 9, pushHit: 110, pushGuard: 130, box: [3, 10, 7, 12], cancel: C_LIGHT | CHAIN }),
    heavy: move({ name: 'Tail Whip', startup: 7, active: 3, recovery: 13, damage: 82, hitstun: 18, guardStun: 12, pushHit: 220, pushGuard: 240, box: [3, 12, 5, 13], cancel: INTO_SPECIAL, pose: ['heavyWind', 'heavy', 'idle'] }),
    sweep: move({ name: 'Slide', startup: 9, active: 6, recovery: 16, damage: 70, guardStun: 12, pushHit: 200, pushGuard: 220, box: [2, 13, 0, 4], flags: F_KNOCKDOWN, drive: [6, 15, 420], pose: ['crouch', 'sweep', 'crouch'] }),
    airLight: move({ name: 'Flit', startup: 3, active: 10, recovery: 3, damage: 35, hitstun: 13, guardStun: 10, pushHit: 120, pushGuard: 140, box: [2, 10, -2, 6], flags: F_AIR, pose: ['jump', 'airKick', 'fall'] }),
    airHeavy: move({ name: 'Dart', startup: 6, active: 8, recovery: 5, damage: 65, hitstun: 17, guardStun: 13, pushHit: 200, pushGuard: 220, box: [2, 12, -3, 6], flags: F_AIR, pose: ['jump', 'airKick', 'fall'] }),
    grab: move({ name: 'Ankle Trip', startup: 5, active: 2, recovery: 20, damage: 105, pushHit: 380, flags: THROW, range: 3, pose: ['grab', 'grab', 'idle'] }),
    special: peckFlurry,
    forward: zigDash,
    back: zagDash,
    down: skySnap,
    exSpecial: ex(peckFlurry, { active: 18, damage: 26, hits: 6, rehit: 3, flags: F_SPECIAL | F_KNOCKDOWN }),
    exForward: ex(zigDash, { flags: F_SPECIAL | F_NO_HIT | F_FREE_CANCEL | F_THROUGH, freeCancelAt: 4, invuln: [1, 8] }),
    exBack: ex(zagDash, { freeCancelAt: 4, invuln: [1, 10] }),
    exDown: ex(skySnap, { damage: 95, invuln: [1, 6] }),
    superMove: move({
      name: 'Thousand Pecks',
      startup: 5,
      active: 24,
      recovery: 22,
      damage: 42,
      hitstun: 14,
      guardStun: 10,
      pushHit: 40,
      pushGuard: 60,
      box: [3, 14, 5, 14],
      flags: F_SPECIAL | F_SUPER | F_KNOCKDOWN,
      cost: COST_SUPER,
      hits: 8,
      rehit: 3,
      drive: [4, 14, 700],
      pose: ['dash', 'flurry', 'win'],
    }),
  }),
  bot: { zone: -1, antiAir: Slot.SD, approach: Slot.SF, close: Slot.SN, escape: Slot.SB, likes: [100, 60, 10], jumpy: 26, tempo: 60 },
});

// ─── Mandy ───────────────────────────────────────────────────────────────────────────────────────

const parasolThrust = move({
  name: 'Parasol Thrust',
  startup: 12,
  active: 5,
  recovery: 20,
  damage: 100,
  hitstun: 22,
  guardStun: 15,
  pushHit: 320,
  pushGuard: 320,
  box: [6, 30, 7, 12],
  flags: F_SPECIAL,
  cancel: C_SUPER,
  pose: ['heavyWind', 'thrust', 'idle'],
});
const parasolParry = move({ name: 'Parasol Parry', startup: 2, active: 18, recovery: 18, damage: 130, pushHit: 340, flags: F_SPECIAL | F_PARRY | F_KNOCKDOWN, pose: ['stance', 'stance', 'idle'] });

export const MANDY: FighterDef = Object.freeze<FighterDef>({
  id: 'mandy',
  name: 'Mandy',
  archetype: 'Fencer',
  blurb: 'A mandarin with a parasol: the longest reach and a parry for any hit.',
  walkForward: 150,
  walkBack: 135,
  jumpSpeed: 580,
  gravity: 38,
  jumpDrift: 140,
  airJumps: 0,
  floatFrames: 40,
  halfWidth: 5,
  height: 16,
  guts: 100,
  moves: slots({
    light: move({ name: 'Parasol Poke', startup: 5, active: 3, recovery: 8, damage: 40, hitstun: 14, guardStun: 9, pushHit: 150, pushGuard: 180, box: [4, 17, 8, 12], cancel: CHAIN, pose: ['jabWind', 'thrust', 'idle'] }),
    heavy: move({ name: 'Parasol Slash', startup: 9, active: 4, recovery: 17, damage: 95, hitstun: 20, guardStun: 14, pushHit: 270, pushGuard: 290, box: [4, 21, 6, 14], cancel: INTO_SPECIAL, pose: ['heavyWind', 'heavy', 'idle'] }),
    sweep: move({ name: 'Handle Hook', startup: 12, active: 4, recovery: 21, damage: 80, guardStun: 14, pushHit: 200, pushGuard: 240, box: [3, 20, 0, 5], flags: F_KNOCKDOWN, pose: ['crouch', 'sweep', 'crouch'] }),
    airLight: move({ name: 'Tip Tap', startup: 5, active: 10, recovery: 4, damage: 40, hitstun: 14, guardStun: 10, pushHit: 140, pushGuard: 160, box: [2, 15, -2, 6], flags: F_AIR, pose: ['jump', 'airKick', 'fall'] }),
    airHeavy: move({ name: 'Canopy Drop', startup: 7, active: 9, recovery: 6, damage: 85, hitstun: 19, guardStun: 14, pushHit: 240, pushGuard: 260, box: [1, 14, -4, 7], flags: F_AIR, pose: ['jump', 'airKick', 'fall'] }),
    grab: move({ name: 'Curtsy Toss', startup: 5, active: 2, recovery: 20, damage: 110, pushHit: 420, flags: THROW, range: 4, pose: ['grab', 'grab', 'idle'] }),
    special: parasolThrust,
    forward: move({ ...parasolThrust, name: 'Stepping Thrust', startup: 14, drive: [3, 11, 330] }),
    back: parasolParry,
    down: parasolParry,
    exSpecial: ex(parasolThrust, { startup: 9, damage: 65, hits: 2, rehit: 3, flags: F_SPECIAL | F_KNOCKDOWN }),
    exBack: ex(parasolParry, { startup: 1, active: 26, recovery: 12, damage: 170 }),
    exDown: ex(parasolParry, { startup: 1, active: 26, recovery: 12, damage: 170 }),
    superMove: move({
      name: 'Monsoon Waltz',
      startup: 7,
      active: 20,
      recovery: 24,
      damage: 62,
      hitstun: 16,
      guardStun: 11,
      pushHit: 30,
      pushGuard: 60,
      box: [6, 34, 5, 14],
      flags: F_SPECIAL | F_SUPER | F_KNOCKDOWN,
      cost: COST_SUPER,
      hits: 5,
      rehit: 4,
      pose: ['heavyWind', 'thrust', 'win'],
    }),
  }),
  bot: { zone: Slot.SN, antiAir: Slot.SD, approach: Slot.SF, close: -1, escape: Slot.SB, likes: [30, 100, 70], jumpy: 22, tempo: 125 },
});

/** The roster, in select-screen order. A fighter's index is its id inside the simulation. */
export const FIGHTERS: readonly FighterDef[] = Object.freeze([QUILL, BRUNA, ZIP, MANDY]);

/** A fighter's index by id, or -1. */
export function fighterIndex(id: string): number {
  return FIGHTERS.findIndex((f) => f.id === id);
}

/** One printable row of frame data. */
export interface FrameDataRow {
  readonly fighter: string;
  readonly input: string;
  readonly move: string;
  readonly startup: number;
  readonly active: number;
  readonly recovery: number;
  readonly total: number;
  readonly damage: number;
  readonly onHit: number | 'KD' | '-';
  readonly onGuard: number | '-';
  readonly cost: number;
}

/** The whole frame-data table, one row per fighter and slot (the training room shows it). */
export function frameDataRows(fighters: readonly FighterDef[] = FIGHTERS): FrameDataRow[] {
  const rows: FrameDataRow[] = [];
  for (const f of fighters) {
    f.moves.forEach((m: MoveDef, slot) => {
      const strikes = (m.flags & (F_NO_HIT | F_THROW | F_PARRY)) === 0;
      rows.push({
        fighter: f.name,
        input: SLOT_NAMES[slot]!,
        move: m.name,
        startup: m.startup,
        active: m.active,
        recovery: m.recovery,
        total: moveTotal(m),
        damage: m.damage * (m.shot !== undefined ? m.shot.hits : m.hits),
        onHit: !strikes ? '-' : (m.flags & F_KNOCKDOWN) !== 0 ? 'KD' : onHit(m),
        onGuard: !strikes || (m.flags & F_UNBLOCKABLE) !== 0 ? '-' : onGuard(m),
        cost: m.cost,
      });
    });
  }
  return rows;
}
