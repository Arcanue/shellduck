/**
 * The fight state: everything one match of Beak Brawl is, as plain integers. sim.ts steps it,
 * codec.ts saves, loads and hashes it, bot.ts reads it, the renderer draws it.
 *
 * Nothing here is a float, a clock or a reference to anything outside: a state is fully described
 * by its numbers, so a copy made with `saveFight` behaves exactly like the original on any machine.
 */

import { seedRng, type RngState } from '../../engine/contracts/index.js';
import { BOT_LEVEL_SLOTS, MAX_HEALTH, Phase, ROUND_FRAMES, STAGES, SUB, St, type FighterDef, type StageDef } from './data.js';
import { FIGHTERS } from './fighters.js';

/** One fighter in a match. */
export interface Fighter {
  /** Position of the feet's middle and speed, in sub-units. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 1 facing right, -1 facing left. */
  face: number;
  /** State (data.ts `St`) and the frames spent in it, counted from 1. */
  st: number;
  t: number;
  /** The move in progress (a slot), or -1. */
  slot: number;
  /** Hits the move has landed, and frames until it may hit again. */
  hitsDone: number;
  rehitT: number;
  /** 0: the move touched nothing yet; 1: it was guarded; 2: it hit; 3: a throw that connected. */
  touched: number;
  /** Armour hits left in this move. */
  armor: number;
  /** The move began in the air or left the floor (it ends on landing). */
  aerial: number;
  /** The button that started the move, while a second press may still turn it into a chord. */
  kara: number;
  /** Lights chained in a row (Zip). */
  chain: number;
  hp: number;
  meter: number;
  /** Frames left of hitstun, guard stun, knockdown, getting up, reeling, landing. */
  stun: number;
  /** Knockback speed (signed, sub-units per frame); it fades by itself. */
  kb: number;
  /** Air jumps and float frames left before landing, and whether an air attack was used. */
  airJumps: number;
  floatT: number;
  airActs: number;
  /** Hits taken in the combo going on (for damage scaling), and air hits in this juggle. */
  combo: number;
  juggle: number;
  /** Frames left in which it cannot be thrown. */
  throwProt: number;
  /** Buttons last frame, and frames each press stays buffered: Light, Heavy, Special, Brace, Up. */
  prev: number;
  bufL: number;
  bufH: number;
  bufS: number;
  bufB: number;
  bufU: number;
  /** The direction held when Special was pressed (0 none, 1 forward, 2 back, 3 down), and Down with Heavy. */
  dirS: number;
  dirH: number;
  /** -1 walking back, 1 forward, 0 standing (for the animation). */
  walk: number;
  /** Rounds won. */
  wins: number;
  /** Match counters for the result card and achievements. */
  hitsLanded: number;
  damageDealt: number;
  perfects: number;
  throwsLanded: number;
  counters: number;
  maxCombo: number;
}

/** A shot in flight (one per fighter). */
export interface Shot {
  /** 0 when there is none. */
  live: number;
  x: number;
  y: number;
  vx: number;
  life: number;
  hits: number;
  rehitT: number;
  /** The slot of the move that made it (its damage and stun come from there). */
  slot: number;
}

/** Wake-up choices a bot counts about its opponent. */
export const Wake = Object.freeze({ BRACE: 0, STRIKE: 1, THROW: 2, JUMP: 3, SPECIAL: 4, NOTHING: 5 } as const);
export const WAKE_KINDS = 6;
/** How the opponent dealt with this fighter's jump-ins. */
export const AntiAir = Object.freeze({ HIT_IT: 0, BRACED: 1, GOT_HIT: 2 } as const);
export const ANTI_AIR_KINDS = 3;
/** What the opponent did to this fighter as it got up. */
export const Oki = Object.freeze({ THREW: 0, STRUCK: 1 } as const);
export const OKI_KINDS = 2;
/** A habit counter stops here. */
export const HABIT_MAX = 250;

/**
 * A bot's memory. There is one per fighter and it always runs, also for a seat a person plays, so
 * any seat can be handed to the bot at any frame and a snapshot carries all of it.
 */
export interface Brain {
  /** The buttons it wants pressed on the next frame. */
  out: number;
  /**
   * The act it is carrying out: buttons (forward is B_RIGHT, back is B_LEFT) in the low byte, the
   * move slot + 1 above it when it is a move; held for `actT` frames after `wait` frames.
   */
  act: number;
  actT: number;
  wait: number;
  /** An act to follow the first: the same packing, its frames, how long it waits for its condition (bot.ts `IF_*`). */
  next: number;
  nextT: number;
  nextWait: number;
  cond: number;
  /** Frames it rests before choosing again. */
  idle: number;
  /** What it decided about the thing it sees the opponent doing (bot.ts `M_*`), and other notes (`N_*`). */
  mem: number;
  flags: number;
  /** The opponent's state and move as it last saw them (`state | (slot + 1) << 4`), and the frame of that state. */
  seen: number;
  seenT: number;
  /** Frames the thing it sees has been in view, and the frames it lets pass before answering it (its nerves). */
  ago: number;
  lag: number;
  /** Frames left to see what the opponent does first after getting up, and frames since it got up itself. */
  watch: number;
  upT: number;
  /** Its own combo counter as last seen (it thinks about the Feather Burst once per hit). */
  hurt: number;
  /**
   * Habits it counted: the opponent's wake-up choices, its answers to jump-ins, what it does to a
   * fighter getting up (state.ts `Wake`, `AntiAir`, `Oki`), its jumps and its Braces.
   */
  readonly wake: Uint8Array;
  readonly air: Uint8Array;
  readonly oki: Uint8Array;
  foeJumps: number;
  foeBraces: number;
  /** Its own random stream, so nothing the opponent does shifts its dice. */
  readonly rng: RngState;
}

/**
 * What a bot may know of a fighter: eight numbers per frame, kept for OBS_FRAMES frames. A bot reads
 * its opponent only here, and only the row as old as its reaction time.
 */
export const OBS_FIELDS = 8;
/** Frames of history kept (a power of two): more than the slowest reaction (Easy, 24 frames). */
export const OBS_FRAMES = 32;
/** X and Y in pixels; SHOT is 0 with no shot in flight, else `x + 1 + (slot << 8)`. */
export const Obs = Object.freeze({ X: 0, Y: 1, ST: 2, SLOT: 3, T: 4, SHOT: 5, HP: 6, METER: 7 } as const);

/** Short-lived marks: sparks, dust, feathers. Five numbers each: kind, x, y (pixels), age, direction. */
export const FX_FIELDS = 5;
export const FX_MAX = 8;
export const Fx = Object.freeze({ HIT: 1, BIG_HIT: 2, GUARD: 3, PERFECT: 4, DUST: 5, FEATHERS: 6, SPLASH: 7, ARMOR: 8, BURST: 9 } as const);
/** How many frames each mark lasts, by kind. */
export const FX_LIFE: readonly number[] = Object.freeze([0, 10, 16, 10, 22, 12, 30, 18, 12, 20]);

/** Banners the simulation raises (round and KO banners come from the phase). */
export const Banner = Object.freeze({ NONE: 0, COUNTER: 1, PERFECT: 2, ARMOR: 3, BURST: 4, TECH: 5 } as const);
export const BANNER_FRAMES = 50;

/** What happened in a step, for sound and counters. `code | player << 8 | arg << 16`. */
export const Ev = Object.freeze({
  ROUND: 1,
  FIGHT: 2,
  JUMP: 3,
  LAND: 4,
  SWING: 5,
  HIT: 6,
  GUARD: 7,
  PERFECT: 8,
  GRAB: 9,
  SLAM: 10,
  SHOT: 11,
  ARMOR: 12,
  PARRY: 13,
  KO: 14,
  TIME_UP: 15,
  SUPER: 16,
  BURST: 17,
  EX: 18,
  DOWN: 19,
  MATCH: 20,
  TECH: 21,
} as const);

/** A whole match. */
export interface Fight {
  /** Steps taken. */
  frame: number;
  /** Stage and fighter indexes (into STAGES and FIGHTERS). */
  readonly stage: number;
  readonly who: readonly [number, number];
  /** Bot strength per seat: 0 easy, 1 normal, 2 hard, then the Arcade rivals (data.ts `BOT_LEVEL_SLOTS`). */
  readonly level: readonly [number, number];
  phase: number;
  phaseT: number;
  /** Round number, from 1. */
  round: number;
  /** Frames left on the round clock. */
  timer: number;
  /** Frames both fighters stay frozen: after a hit, and while a Super starts. */
  hitstop: number;
  freeze: number;
  /** Who started the Super that froze the frame. */
  freezeBy: number;
  /** How the round in the KO phase ended: 0 or 1 won it, 2 a draw; and whether the clock ended it. */
  roundWinner: number;
  timeUp: number;
  /** -1 while the match runs, then the winning seat, or 2 for a drawn match. */
  winner: number;
  banner: number;
  bannerT: number;
  bannerP: number;
  readonly p: readonly [Fighter, Fighter];
  readonly shot: readonly [Shot, Shot];
  readonly brain: readonly [Brain, Brain];
  /** `OBS_FRAMES × OBS_FIELDS` numbers per fighter: fighter 0's history, then fighter 1's. */
  readonly obs: Int16Array;
  readonly fx: Int16Array;
  /** Events of the last step (cleared at the start of every step; never part of a save). */
  ev: number[];
}

/** How to start a match. */
export interface FightSetup {
  readonly seed: number;
  readonly stage: number;
  readonly fighters: readonly [number, number];
  readonly levels?: readonly [number, number];
}

function newFighter(): Fighter {
  return {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    face: 1,
    st: St.STAND,
    t: 0,
    slot: -1,
    hitsDone: 0,
    rehitT: 0,
    touched: 0,
    armor: 0,
    aerial: 0,
    kara: 0,
    chain: 0,
    hp: MAX_HEALTH,
    meter: 0,
    stun: 0,
    kb: 0,
    airJumps: 0,
    floatT: 0,
    airActs: 0,
    combo: 0,
    juggle: 0,
    throwProt: 0,
    prev: 0,
    bufL: 0,
    bufH: 0,
    bufS: 0,
    bufB: 0,
    bufU: 0,
    dirS: 0,
    dirH: 0,
    walk: 0,
    wins: 0,
    hitsLanded: 0,
    damageDealt: 0,
    perfects: 0,
    throwsLanded: 0,
    counters: 0,
    maxCombo: 0,
  };
}

function newShot(): Shot {
  return { live: 0, x: 0, y: 0, vx: 0, life: 0, hits: 0, rehitT: 0, slot: 0 };
}

function newBrain(seed: number): Brain {
  return {
    out: 0,
    act: 0,
    actT: 0,
    wait: 0,
    next: 0,
    nextT: 0,
    nextWait: 0,
    cond: 0,
    idle: 0,
    mem: 0,
    flags: 0,
    seen: 0,
    seenT: 0,
    ago: 0,
    lag: 0,
    watch: 0,
    upT: 0,
    hurt: 0,
    wake: new Uint8Array(WAKE_KINDS),
    air: new Uint8Array(ANTI_AIR_KINDS),
    oki: new Uint8Array(OKI_KINDS),
    foeJumps: 0,
    foeBraces: 0,
    rng: seedRng(seed),
  };
}

/** Drops whatever a brain was doing; what it learned about its opponent stays. */
export function clearPlan(brain: Brain): void {
  brain.act = 0;
  brain.actT = 0;
  brain.wait = 0;
  brain.next = 0;
  brain.nextT = 0;
  brain.nextWait = 0;
  brain.cond = 0;
}

/** The fighter definition of seat `p`. */
export function defOf(f: Fight, p: number): FighterDef {
  return FIGHTERS[f.who[p]!]!;
}

/** The stage of a fight. */
export function stageOf(f: Fight): StageDef {
  return STAGES[f.stage]!;
}

/** Distance between the two fighters at the start of a round, in pixels. */
export const START_GAP = 34;

/** Puts both fighters at their marks for a new round: health and the clock reset, meter stays. */
export function placeForRound(f: Fight): void {
  const mid = (stageOf(f).width * SUB) >> 1;
  for (let i = 0; i < 2; i++) {
    const me = f.p[i]!;
    me.x = mid + (i === 0 ? -1 : 1) * ((START_GAP * SUB) >> 1);
    me.y = 0;
    me.vx = 0;
    me.vy = 0;
    me.face = i === 0 ? 1 : -1;
    me.st = St.STAND;
    me.t = 0;
    me.slot = -1;
    me.hitsDone = 0;
    me.rehitT = 0;
    me.touched = 0;
    me.armor = 0;
    me.aerial = 0;
    me.kara = 0;
    me.chain = 0;
    me.hp = MAX_HEALTH;
    me.stun = 0;
    me.kb = 0;
    me.airJumps = defOf(f, i).airJumps;
    me.floatT = defOf(f, i).floatFrames;
    me.airActs = 0;
    me.combo = 0;
    me.juggle = 0;
    me.throwProt = 0;
    me.bufL = 0;
    me.bufH = 0;
    me.bufS = 0;
    me.bufB = 0;
    me.bufU = 0;
    me.dirS = 0;
    me.dirH = 0;
    me.walk = 0;
    f.shot[i]!.live = 0;
    const brain = f.brain[i]!;
    clearPlan(brain);
    brain.out = 0;
    brain.idle = 0;
    brain.mem = 0;
    brain.flags = 0;
    brain.seen = 0;
    brain.seenT = 0;
    brain.ago = 0;
    brain.lag = 0;
    brain.watch = 0;
    brain.upT = 0;
    brain.hurt = 0;
  }
  f.timer = ROUND_FRAMES;
  f.hitstop = 0;
  f.freeze = 0;
  f.banner = 0;
  f.bannerT = 0;
  f.fx.fill(0);
}

/** A fresh match: round 1, in its intro. Deterministic in `setup`. */
export function newFight(setup: FightSetup): Fight {
  const who: readonly [number, number] = [clampIndex(setup.fighters[0], FIGHTERS.length), clampIndex(setup.fighters[1], FIGHTERS.length)];
  const level: readonly [number, number] = [clampIndex(setup.levels?.[0] ?? 1, BOT_LEVEL_SLOTS), clampIndex(setup.levels?.[1] ?? 1, BOT_LEVEL_SLOTS)];
  const seed = setup.seed >>> 0;
  const f: Fight = {
    frame: 0,
    stage: clampIndex(setup.stage, STAGES.length),
    who,
    level,
    phase: Phase.INTRO,
    phaseT: 0,
    round: 1,
    timer: ROUND_FRAMES,
    hitstop: 0,
    freeze: 0,
    freezeBy: 0,
    roundWinner: 0,
    timeUp: 0,
    winner: -1,
    banner: 0,
    bannerT: 0,
    bannerP: 0,
    p: [newFighter(), newFighter()],
    shot: [newShot(), newShot()],
    // Two streams from one seed; the constants only keep them apart.
    brain: [newBrain((seed ^ 0x9e3779b9) >>> 0), newBrain((Math.imul(seed, 0x85ebca6b) ^ 0xc2b2ae35) >>> 0)],
    obs: new Int16Array(2 * OBS_FRAMES * OBS_FIELDS),
    fx: new Int16Array(FX_MAX * FX_FIELDS),
    ev: [],
  };
  placeForRound(f);
  return f;
}

function clampIndex(v: number, n: number): number {
  return Number.isInteger(v) && v >= 0 && v < n ? v : 0;
}
