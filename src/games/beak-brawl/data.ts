/**
 * Beak Brawl's rules as data: units, buttons, fighter states, move slots and the frame-data type.
 * The four fighters' own tables are in fighters.ts; the simulation (sim.ts) reads only these tables,
 * so a new fighter is a new table plus sprites and never a change to the simulation.
 *
 * Units. One world pixel is one half-block pixel on screen at scale 1 (one column wide, half a row
 * tall), so boxes are in "cell units" horizontally. Positions and speeds are integers in 1/256 pixel
 * (`SUB`); there is no float anywhere in the simulation. `x` is the middle of a fighter's feet, `y`
 * its height above the floor (up is positive).
 *
 * Frame data. A move lasts `startup + active + recovery` frames, counted from 1. Frames
 * `1..startup` are startup, the next `active` frames can hit, the rest is recovery. Advantage after a
 * hit on the first active frame is `hitstun - (active - 1) - recovery` (and `guardStun` likewise).
 */

/** Sub-units per world pixel. */
export const SUB = 256;
/** Simulation rate: frame data is written for exactly this. */
export const SIM_HZ = 60;

// ─── Buttons: one byte per player per frame ──────────────────────────────────────────────────────

export const B_UP = 1;
export const B_DOWN = 2;
export const B_LEFT = 4;
export const B_RIGHT = 8;
export const B_LIGHT = 16;
export const B_HEAVY = 32;
export const B_SPECIAL = 64;
export const B_BRACE = 128;
/** Chords: two buttons pressed within CHORD_FRAMES of each other. */
export const CHORD_THROW = B_LIGHT | B_HEAVY;
export const CHORD_EX = B_SPECIAL | B_BRACE;
export const CHORD_SUPER = B_SPECIAL | B_HEAVY;

// ─── Rules ───────────────────────────────────────────────────────────────────────────────────────

export const MAX_HEALTH = 1000;
/** One bar of Bread Meter. */
export const METER_BAR = 1000;
export const METER_MAX = 3 * METER_BAR;
export const COST_EX = METER_BAR;
export const COST_BURST = 2 * METER_BAR;
export const COST_SUPER = 3 * METER_BAR;
/** Rounds a fighter must win (best of three). */
export const ROUNDS_TO_WIN = 2;
/** Round length: 60 seconds of simulation frames. */
export const ROUND_FRAMES = 60 * SIM_HZ;
/** A press stays usable for this many frames (terminal input jitter, cancels, wake-up). */
export const INPUT_BUFFER = 6;
/** Two presses this close together are one chord (and may replace a move that just started). */
export const CHORD_FRAMES = 3;
/** A tap of Brace guards for this long; holding it guards for as long as it is held. */
export const BRACE_FRAMES = 12;
/** A strike landing within this many frames of the Brace starting is a Perfect Brace. */
export const PERFECT_FRAMES = 4;
/** Open frames after a Brace that blocked nothing. */
export const BRACE_RECOVERY = 6;
/** How long the attacker reels after a Perfect Brace. */
export const PARRIED_FRAMES = 22;
export const PERFECT_METER = 250;
/** Frames both fighters freeze on a hit, a heavy or counter hit, a guard. */
export const HITSTOP_LIGHT = 5;
export const HITSTOP_HEAVY = 8;
export const HITSTOP_GUARD = 3;
/** The pause when a Super starts. */
export const SUPER_FREEZE = 28;
/** Counter hit (struck during a move's startup or active frames): damage in percent, extra stun. */
export const COUNTER_DAMAGE_PCT = 125;
export const COUNTER_STUN = 4;
/** Damage of each further hit of a combo, in percent of the move's damage. */
export const COMBO_SCALE: readonly number[] = Object.freeze([100, 90, 80, 70, 60, 50, 40]);
/** Air hits before a juggled fighter can no longer be hit until it lands. */
export const MAX_JUGGLE = 3;
/** Chip damage through a guard, in percent (specials and supers only). */
export const CHIP_PCT = 12;
/** Meter per point of damage, in percent: dealt, dealt into a guard, taken, guarded. */
export const METER_HIT_PCT = 120;
export const METER_GUARDED_PCT = 40;
export const METER_TAKEN_PCT = 70;
export const METER_GUARDING_PCT = 30;
export const METER_SPECIAL_WHIFF = 30;
/** Frames on the floor, getting up, and safe from throws after getting up or leaving stun. */
export const KNOCKDOWN_FRAMES = 34;
export const GETUP_FRAMES = 14;
export const THROW_PROTECT = 7;
export const PREJUMP_FRAMES = 3;
export const LAND_FRAMES = 3;
/** How long a thrown fighter is held before the slam, and the throw's own recovery after it. */
export const THROW_HOLD = 22;
/** Round phases, in frames. */
export const INTRO_FRAMES = 84;
export const INTRO_FIGHT_AT = 54;
export const KO_FRAMES = 120;
export const MATCH_END_FRAMES = 150;
/** Feet never rise above this (so no jump leaves the smallest view), and fighters stay this close. */
export const CEILING = 20 * SUB;
export const MAX_SEPARATION = 56 * SUB;
/** Fighters stay this far from a stage's ends. */
export const STAGE_EDGE = 9 * SUB;
/** Knockback loses 1/8 of itself (at least this much) every frame. */
export const KNOCKBACK_FRICTION = 10;
/** The Feather Burst: reach in pixels and how long the burster is safe. */
export const BURST_REACH = 20;
/** No frame counter of a state counts past this. */
export const T_MAX = 30000;
/**
 * Bot levels a seat may hold (`Fight.level`): 0 to 2 are Easy, Normal and Hard, the ones after them
 * the Arcade rivals' (arcade/rivals.ts). A save holds the index, so the list only ever grows.
 */
export const BOT_LEVEL_SLOTS = 32;

// ─── Fighter states ──────────────────────────────────────────────────────────────────────────────

export const St = Object.freeze({
  STAND: 0,
  PREJUMP: 1,
  AIR: 2,
  ATTACK: 3,
  HITSTUN: 4,
  AIRHIT: 5,
  GUARD: 6,
  GUARDSTUN: 7,
  GUARDREC: 8,
  KNOCKDOWN: 9,
  GETUP: 10,
  THROWN: 11,
  PARRIED: 12,
  LAND: 13,
  KO: 14,
  WIN: 15,
} as const);
export type StateId = (typeof St)[keyof typeof St];
export const STATE_COUNT = 16;
export const STATE_NAMES: readonly string[] = Object.freeze([
  'stand',
  'prejump',
  'air',
  'attack',
  'hitstun',
  'airhit',
  'guard',
  'guardstun',
  'guardrec',
  'knockdown',
  'getup',
  'thrown',
  'parried',
  'land',
  'ko',
  'win',
]);

/** Round phases. */
export const Phase = Object.freeze({ INTRO: 0, FIGHT: 1, KO: 2, MATCH_END: 3 } as const);

// ─── Moves ───────────────────────────────────────────────────────────────────────────────────────

/** What triggers a move. Every fighter fills the same slots, so inputs mean the same for all. */
export const Slot = Object.freeze({
  /** Light. */
  L: 0,
  /** Heavy. */
  H: 1,
  /** Down + Heavy: the sweep. */
  DH: 2,
  /** Light and Heavy in the air. */
  AL: 3,
  AH: 4,
  /** Light + Heavy: throw. */
  TH: 5,
  /** Special: neutral, forward, back, down. */
  SN: 6,
  SF: 7,
  SB: 8,
  SD: 9,
  /** The EX versions (Special + Brace, one bar). */
  EN: 10,
  EF: 11,
  EB: 12,
  ED: 13,
  /** Special + Heavy with three bars. */
  SUP: 14,
  /** Special + Brace while being hit, two bars. */
  BURST: 15,
} as const);
export type SlotId = (typeof Slot)[keyof typeof Slot];
export const SLOT_COUNT = 16;
export const SLOT_NAMES: readonly string[] = Object.freeze(['L', 'H', 'D+H', 'air L', 'air H', 'L+H', 'S', 'F+S', 'B+S', 'D+S', 'EX S', 'EX F+S', 'EX B+S', 'EX D+S', 'S+H', 'burst']);

/** Move flags. */
export const F_KNOCKDOWN = 1;
/** The victim is launched (see `launch`) and can be juggled. */
export const F_LAUNCH = 2;
/** Used in the air; ends on landing. */
export const F_AIR = 4;
/** The box reaches behind the fighter too. */
export const F_BOTH_SIDES = 8;
export const F_UNBLOCKABLE = 16;
/** A special: chip damage through a guard; normals cancel into it. */
export const F_SPECIAL = 32;
export const F_SUPER = 64;
/** A throw: connects by range, beats Brace, loses to strikes during startup. */
export const F_THROW = 128;
/** A counter stance: a strike that touches it during the active frames is turned back. */
export const F_PARRY = 256;
/** Movement only: no box. */
export const F_NO_HIT = 512;
/** Passes through the opponent while it drives. */
export const F_THROUGH = 1024;
/** May be cancelled into any normal or special from `freeCancelAt`, hit or not. */
export const F_FREE_CANCEL = 2048;
/** The combo escape. */
export const F_BURST = 4096;

/** What a move may be cancelled into once it has touched the opponent. */
export const C_LIGHT = 1;
export const C_HEAVY = 2;
export const C_SPECIAL = 4;
export const C_SUPER = 8;

/** A rectangle relative to a fighter: forward from its middle, and up from its feet, in pixels. */
export type Box = readonly [x0: number, x1: number, y0: number, y1: number];

/** A projectile a move lets go of on its first active frame. */
export interface ShotDef {
  /** Forward speed, sub-units per frame. */
  readonly speed: number;
  /** Frames it lives. */
  readonly life: number;
  /** Where it appears: forward of the fighter and above its feet, in pixels. */
  readonly at: readonly [x: number, y: number];
  /** Half width and half height of its box, in pixels. */
  readonly size: readonly [hw: number, hh: number];
  /** Hits it has (EX shots hit twice), and the frames between two of them. */
  readonly hits: number;
  readonly rehit: number;
  /** Falls from above the opponent instead of flying forward (the Super rain). */
  readonly rain?: boolean;
}

/** A pose of the fighter rig (sprites.ts draws them). */
export type PoseId =
  | 'idle'
  | 'breathe'
  | 'blink'
  | 'walk1'
  | 'walk2'
  | 'crouch'
  | 'jump'
  | 'fall'
  | 'jabWind'
  | 'jab'
  | 'heavyWind'
  | 'heavy'
  | 'sweep'
  | 'airKick'
  | 'grab'
  | 'thrown'
  | 'guard'
  | 'hit'
  | 'airHit'
  | 'down'
  | 'getup'
  | 'toss'
  | 'rise'
  | 'lunge'
  | 'dash'
  | 'spin'
  | 'belly'
  | 'thrust'
  | 'stance'
  | 'flurry'
  | 'burst'
  | 'win';

/** One move's frame data. */
export interface MoveDef {
  /** Display name. */
  readonly name: string;
  readonly startup: number;
  readonly active: number;
  readonly recovery: number;
  readonly damage: number;
  readonly hitstun: number;
  readonly guardStun: number;
  /** Knockback speed given to the victim on hit and on guard, sub-units per frame. */
  readonly pushHit: number;
  readonly pushGuard: number;
  /** Extra meter for the attacker on hit, on top of the per-damage gain. */
  readonly meter: number;
  readonly box?: Box;
  readonly flags: number;
  /** C_* mask of what it cancels into once it touched. */
  readonly cancel: number;
  /** Multi-hit moves: how many times it may hit, and the frames between two hits. */
  readonly hits: number;
  readonly rehit: number;
  /** Armour: frames `from..to` absorb `count` strikes (half damage, no stun). */
  readonly armor?: readonly [from: number, to: number, count: number];
  /** Frames `from..to` no strike or shot can touch the fighter. */
  readonly invuln?: readonly [from: number, to: number];
  /** Frames `from..to` the fighter moves forward at `speed` sub-units per frame (negative: back). */
  readonly drive?: readonly [from: number, to: number, speed: number];
  /** On frame `at` the fighter leaves the floor with this upward speed; the move ends on landing. */
  readonly rise?: readonly [at: number, speed: number];
  readonly shot?: ShotDef;
  /** Throws and the burst: reach beyond the two bodies, in pixels. */
  readonly range: number;
  /** Meter it costs. */
  readonly cost: number;
  /** Upward speed a launched victim gets. */
  readonly launch: number;
  /** Frames stuck after landing from an air or rising move. */
  readonly landing: number;
  /** From this frame a F_FREE_CANCEL move may cancel. */
  readonly freeCancelAt: number;
  /** Poses for startup, active and recovery. */
  readonly pose: readonly [PoseId, PoseId, PoseId];
}

/** Total frames of a ground move. */
export function moveTotal(m: MoveDef): number {
  return m.startup + m.active + m.recovery;
}

/** Frame advantage after a hit on the first active frame (negative: the attacker recovers later). */
export function onHit(m: MoveDef): number {
  return m.hitstun - (m.active - 1) - m.recovery;
}

/** Frame advantage after a guard on the first active frame. */
export function onGuard(m: MoveDef): number {
  return m.guardStun - (m.active - 1) - m.recovery;
}

/** A move literal: only what differs from an ordinary strike. */
export type MoveSpec = Partial<MoveDef> & Pick<MoveDef, 'name' | 'startup' | 'active' | 'recovery'>;

/** Fills a move's defaults. */
export function move(spec: MoveSpec): MoveDef {
  return Object.freeze({
    damage: 0,
    hitstun: 0,
    guardStun: 0,
    pushHit: 0,
    pushGuard: 0,
    meter: 0,
    flags: 0,
    cancel: 0,
    hits: 1,
    rehit: 0,
    range: 0,
    cost: 0,
    launch: 0,
    landing: LAND_FRAMES,
    freeCancelAt: 0,
    pose: ['jabWind', 'jab', 'idle'] as const,
    ...spec,
  });
}

// ─── Fighters ────────────────────────────────────────────────────────────────────────────────────

/** How the local bot should use a fighter's kit (bot.ts): slots by purpose, -1 when it has none. */
export interface BotKit {
  /** A shot or long poke for far range. */
  readonly zone: number;
  /** The answer to a jump-in. */
  readonly antiAir: number;
  /** A move that closes distance. */
  readonly approach: number;
  /** A command grab or other close-range special. */
  readonly close: number;
  /** A way out (backdash, parry). */
  readonly escape: number;
  /** How much it likes each range, 0..100: close, mid, far. */
  readonly likes: readonly [number, number, number];
  /** How often it jumps, 0..100. */
  readonly jumpy: number;
  /** How long it rests between two decisions, in percent of its level's rest (a rushdown hardly rests). */
  readonly tempo: number;
}

/** A fighter: numbers, moves and the bot's notes. Sprites and colours live in sprites.ts. */
export interface FighterDef {
  readonly id: string;
  readonly name: string;
  readonly archetype: string;
  /** One line for the select screen. */
  readonly blurb: string;
  /** Walk speeds, sub-units per frame. */
  readonly walkForward: number;
  readonly walkBack: number;
  /** Jump: upward speed, gravity per frame, sideways speed. */
  readonly jumpSpeed: number;
  readonly gravity: number;
  readonly jumpDrift: number;
  /** Jumps it may start in the air (Zip: 1). */
  readonly airJumps: number;
  /** Frames it may slow its fall by holding Up (Mandy's Drift). */
  readonly floatFrames: number;
  /** Half width of the body and its height, in pixels. */
  readonly halfWidth: number;
  readonly height: number;
  /** Damage taken, in percent (the heavy takes less, the light more). */
  readonly guts: number;
  /** Moves by slot. Every slot is filled: a missing direction falls back to the neutral special. */
  readonly moves: readonly MoveDef[];
  readonly bot: BotKit;
}

/** The burst is the same for everyone. */
export const BURST_MOVE: MoveDef = move({
  name: 'Feather Burst',
  startup: 2,
  active: 6,
  recovery: 14,
  flags: F_BURST | F_UNBLOCKABLE | F_KNOCKDOWN | F_BOTH_SIDES | F_LAUNCH,
  invuln: [1, 14],
  range: BURST_REACH,
  cost: COST_BURST,
  launch: 420,
  pushHit: 520,
  pose: ['burst', 'burst', 'idle'],
});

/** The EX version of a special: one bar, and whatever `over` changes. */
export function ex(base: MoveDef, over: Partial<MoveDef>): MoveDef {
  return Object.freeze({ ...base, name: `EX ${base.name}`, cost: COST_EX, ...over });
}

/** A fighter's slot table from its named moves (missing directions fall back to the neutral special). */
export function slots(m: {
  readonly light: MoveDef;
  readonly heavy: MoveDef;
  readonly sweep: MoveDef;
  readonly airLight: MoveDef;
  readonly airHeavy: MoveDef;
  readonly grab: MoveDef;
  readonly special: MoveDef;
  readonly forward?: MoveDef;
  readonly back?: MoveDef;
  readonly down?: MoveDef;
  readonly exSpecial: MoveDef;
  readonly exForward?: MoveDef;
  readonly exBack?: MoveDef;
  readonly exDown?: MoveDef;
  readonly superMove: MoveDef;
}): readonly MoveDef[] {
  return Object.freeze([
    m.light,
    m.heavy,
    m.sweep,
    m.airLight,
    m.airHeavy,
    m.grab,
    m.special,
    m.forward ?? m.special,
    m.back ?? m.special,
    m.down ?? m.special,
    m.exSpecial,
    m.exForward ?? m.exSpecial,
    m.exBack ?? m.exSpecial,
    m.exDown ?? m.exSpecial,
    m.superMove,
    BURST_MOVE,
  ]);
}

// ─── Stages ──────────────────────────────────────────────────────────────────────────────────────

/** A stage, as far as the simulation cares: its width. The look is in render-stage.ts. */
export interface StageDef {
  readonly id: string;
  readonly name: string;
  readonly blurb: string;
  /** Width in pixels (100 to 120). */
  readonly width: number;
}

export const STAGES: readonly StageDef[] = Object.freeze([
  Object.freeze({ id: 'pond-dock', name: 'Pond Dock', blurb: 'Old planks over still water. Wide, with room to back off.', width: 120 }),
  Object.freeze({ id: 'mill-roof', name: 'Mill Roof', blurb: 'The ridge of the mill, sails turning behind. Narrow: the edge comes fast.', width: 104 }),
]);
