/**
 * The Versus bot.
 *
 * It plays by the same rules as a person: it produces one byte of buttons per frame and nothing
 * else. What makes it fair is what it may look at.
 *
 * - Its own fighter, as it is now.
 * - The opponent only through the observation ring (state.ts `obs`), and only the row as old as its
 *   reaction time: 24 frames (400 ms) on Easy, 15 (250 ms) on Normal, 9 (150 ms) on Hard. It never
 *   reads the opponent's buttons, input buffer, live position or meter. An input therefore reaches
 *   it one reaction time after it took effect on screen, the way it reaches a person.
 * - The frame-data tables. It knows how long a move it sees has left, how far it reaches and what
 *   of its own is fast enough to answer, which is where punishes and combos come from.
 *
 * It lives in the fight state (one `Brain` per fighter, with its own random stream) and thinks at
 * the end of every step for both fighters, also the one a person is playing. So the buttons for the
 * next frame are a plain read (`botButtons`), a snapshot carries the bot whole, and a seat can be
 * handed to it on any frame.
 *
 * One frame of thought, in order: learn from what it sees (wake-up and anti-air habits); if it is
 * being hit, consider the Feather Burst; reflexes against what the opponent is seen doing (anti-air,
 * Brace, punish, throw a Bracing opponent, pressure on a knockdown); the act it already committed
 * to; and with nothing else to do, a weighted choice from the neutral table for its distance band.
 * The levels differ in reaction time and in how often each reflex fires (`BOT_LEVELS`).
 */

import { sfc32Next } from '../../engine/contracts/index.js';
import {
  B_BRACE,
  B_DOWN,
  B_HEAVY,
  B_LEFT,
  B_LIGHT,
  B_RIGHT,
  B_SPECIAL,
  B_UP,
  CHORD_EX,
  CHORD_SUPER,
  CHORD_THROW,
  COST_BURST,
  COST_EX,
  COST_SUPER,
  C_HEAVY,
  C_LIGHT,
  C_SPECIAL,
  C_SUPER,
  F_BURST,
  F_FREE_CANCEL,
  F_NO_HIT,
  F_PARRY,
  F_SPECIAL,
  F_THROW,
  GETUP_FRAMES,
  KNOCKDOWN_FRAMES,
  PARRIED_FRAMES,
  Phase,
  SLOT_COUNT,
  SUB,
  Slot,
  St,
  THROW_PROTECT,
  T_MAX,
  moveTotal,
  type FighterDef,
  type MoveDef,
} from './data.js';
import { RIVAL_LEVEL_BASE, rivalLevel } from './arcade/rivals.js';
import { AntiAir, HABIT_MAX, OBS_FIELDS, OBS_FRAMES, Obs, Oki, Wake, clearPlan, defOf, type Brain, type Fight, type Fighter } from './state.js';

/** How one strength of bot differs from another. Percentages are chances out of 100. */
export interface BotLevel {
  readonly name: string;
  /** Frames between something happening and the bot's answer taking effect, at its quickest. */
  readonly react: number;
  /** Up to this many more frames, drawn anew for each thing it sees: nobody reacts the same every time. */
  readonly jitter: number;
  /** Braces a strike or shot it sees coming. */
  readonly guard: number;
  /** Waits for the last moment so the Brace is a Perfect Brace. */
  readonly perfect: number;
  /** Punishes a move it sees whiff or recover, and throws an opponent it sees Bracing. */
  readonly punish: number;
  /** How far down the list of its moves a punish may reach: 0 normals only, 1 specials too, 2 everything. */
  readonly tools: number;
  /** Answers a jump with its anti-air. */
  readonly antiAir: number;
  /** Goes on from a normal that touched into the next move. */
  readonly combo: number;
  /** Only goes on when the normal really hit (the others also go on into a guard). */
  readonly confirm: boolean;
  /** Checks that a move can reach before using it in neutral. */
  readonly sense: number;
  /** Picks a neutral option blindly. */
  readonly wild: number;
  /** Frames it rests between two decisions, from and to. */
  readonly idleMin: number;
  readonly idleMax: number;
  /** Uses the Feather Burst when a combo is hurting and it has the meter. */
  readonly burst: number;
  /** Follows a knockdown up at all. */
  readonly oki: number;
  /** How much the counted habits weigh: 0 not at all. */
  readonly learn: number;
  /** Braces on getting up with the opponent near. */
  readonly wakeGuard: number;
  /** How much it likes each neutral option, in percent of the table's weight (a personality: arcade/rivals.ts). */
  readonly bias?: BotBias;
}

/** The neutral options, by name, for a personality's `bias`. */
export const BIAS_KEYS = Object.freeze(['in', 'out', 'wait', 'light', 'heavy', 'sweep', 'throw', 'brace', 'jump', 'zone', 'approach', 'close', 'super', 'escape', 'hop'] as const);
export type BotBias = Readonly<Partial<Record<(typeof BIAS_KEYS)[number], number>>>;

export const BOT_LEVELS: readonly BotLevel[] = Object.freeze([
  Object.freeze({ name: 'easy', react: 24, jitter: 10, guard: 30, perfect: 0, punish: 20, tools: 0, antiAir: 15, combo: 25, confirm: false, sense: 55, wild: 35, idleMin: 14, idleMax: 40, burst: 0, oki: 25, learn: 0, wakeGuard: 20 }),
  Object.freeze({ name: 'normal', react: 15, jitter: 6, guard: 62, perfect: 12, punish: 60, tools: 1, antiAir: 50, combo: 65, confirm: false, sense: 85, wild: 12, idleMin: 6, idleMax: 20, burst: 25, oki: 65, learn: 1, wakeGuard: 40 }),
  Object.freeze({ name: 'hard', react: 9, jitter: 4, guard: 90, perfect: 45, punish: 95, tools: 2, antiAir: 85, combo: 95, confirm: true, sense: 98, wild: 3, idleMin: 1, idleMax: 8, burst: 60, oki: 95, learn: 2, wakeGuard: 55 }),
]);

/** The bot level a seat holds (`Fight.level`): a plain one, or an Arcade rival's; Normal for anything else. */
export function botLevelOf(index: number): BotLevel {
  if (index < RIVAL_LEVEL_BASE) return BOT_LEVELS[index] ?? BOT_LEVELS[1]!;
  return rivalLevel(index - RIVAL_LEVEL_BASE, BOT_LEVELS) ?? BOT_LEVELS[1]!;
}

/** Directions inside an act: towards the opponent and away from it. */
const FWD = B_RIGHT;
const BACK = B_LEFT;

/** `Brain.mem`: what it decided about the thing it sees the opponent doing. */
const M_GUARD = 1;
const M_PUNISH = 2;
const M_PERFECT = 4;
const M_ANTI_AIR = 8;
const M_OTHER = 16;
/** It has answered already. */
const M_DONE = 32;
/** The follow-up it chose for a knockdown, in two bits: none yet, a timed strike, a throw, a bait. */
const M_OKI = 0x300;
const OKI_STRIKE = 0x100;
const OKI_THROW = 0x200;
const OKI_BAIT = 0x300;
const M_OKI_NONE = 0x400;

/** `Brain.flags`. */
const N_STARTED = 1;
const N_SHOT = 2;
const N_SHOT_GUARD = 4;
const N_SHOT_PERFECT = 8;
const N_SHOT_OTHER = 16;
const N_SHOT_DONE = 32;
const N_AIR = 64;
const N_AIR_COUNTED = 128;
const N_WAKE = 256;
const N_PRESSED = 512;

/** `Brain.cond`: when the follow-up fires. */
const IF_TIME = 0;
const IF_HIT = 1;
const IF_TOUCH = 2;

/** Frames after the opponent gets up in which its first action counts as its wake-up choice. */
const WAKE_WATCH = 10;

const roll = (br: Brain, percent: number): boolean => sfc32Next(br.rng) % 100 < percent;
const dice = (br: Brain, n: number): number => sfc32Next(br.rng) % n;

/** The buttons the bot of seat `p` wants pressed on the frame about to be stepped. */
export function botButtons(f: Fight, p: number): number {
  return f.brain[p]!.out;
}

/** Writes what both fighters look like this frame into the ring the bots read later. */
export function observe(f: Fight): void {
  const row = (f.frame & (OBS_FRAMES - 1)) * OBS_FIELDS;
  const obs = f.obs;
  for (let p = 0; p < 2; p++) {
    const me = f.p[p]!;
    const s = f.shot[p]!;
    const o = p * OBS_FRAMES * OBS_FIELDS + row;
    obs[o + Obs.X] = me.x >> 8;
    obs[o + Obs.Y] = (me.y + 255) >> 8;
    obs[o + Obs.ST] = me.st;
    obs[o + Obs.SLOT] = me.slot;
    obs[o + Obs.T] = me.t;
    obs[o + Obs.SHOT] = s.live === 0 ? 0 : (Math.min(254, Math.max(0, s.x >> 8)) + 1) | (s.slot << 8);
    obs[o + Obs.HP] = me.hp;
    obs[o + Obs.METER] = me.meter;
  }
}

// ─── Reading the frame data ──────────────────────────────────────────────────────────────────────

/** The buttons that start a slot's move, forward being FWD. */
export function buttonsOf(slot: number): number {
  switch (slot) {
    case Slot.L:
    case Slot.AL:
      return B_LIGHT;
    case Slot.H:
    case Slot.AH:
      return B_HEAVY;
    case Slot.DH:
      return B_HEAVY | B_DOWN;
    case Slot.TH:
      return CHORD_THROW;
    case Slot.SN:
      return B_SPECIAL;
    case Slot.SF:
      return B_SPECIAL | FWD;
    case Slot.SB:
      return B_SPECIAL | BACK;
    case Slot.SD:
      return B_SPECIAL | B_DOWN;
    case Slot.EN:
      return CHORD_EX;
    case Slot.EF:
      return CHORD_EX | FWD;
    case Slot.EB:
      return CHORD_EX | BACK;
    case Slot.ED:
      return CHORD_EX | B_DOWN;
    case Slot.SUP:
      return CHORD_SUPER;
    default:
      return CHORD_EX;
  }
}

/** Pixels a move has carried its fighter forward by frame `until`. */
function travel(m: MoveDef, until: number): number {
  if (m.drive === undefined) return 0;
  const frames = Math.min(m.drive[1], until) - m.drive[0] + 1;
  return frames > 0 ? (frames * m.drive[2]) >> 8 : 0;
}

/**
 * The distance between the two fighters' middles at which a strike still touches a body of half
 * width `half`: on its first active frame, or on its last when `late`. -1 for a move with no box.
 */
export function reachOf(m: MoveDef, half: number, late: boolean): number {
  if (m.box === undefined) return -1;
  return m.box[1] + half + 1 + travel(m, late ? m.startup + m.active : m.startup + 1);
}

/** The same for a throw. */
export function grabReachOf(def: FighterDef, m: MoveDef, half: number): number {
  return def.halfWidth + half + m.range + travel(m, m.startup + 1);
}

/** Frames a fighter spends in the air on a plain jump. */
function airTime(def: FighterDef): number {
  return Math.trunc((2 * def.jumpSpeed) / def.gravity);
}

/** Frames from a move's first frame until its fighter can act again if it touches nothing. */
function stuckFrames(m: MoveDef, def: FighterDef): number {
  if (m.rise !== undefined) return m.rise[0] + Math.trunc((2 * m.rise[1]) / def.gravity) + m.landing;
  if ((m.flags & F_FREE_CANCEL) !== 0) return m.freeCancelAt;
  return moveTotal(m);
}

/** True for a move that hurts with its own box (not a throw, a stance, a shot or plain movement). */
function isStrike(m: MoveDef): boolean {
  return m.box !== undefined && (m.flags & (F_NO_HIT | F_THROW | F_PARRY | F_BURST)) === 0;
}

/** Slots a punish looks through, by how much of the kit a level uses. */
const PUNISH_SLOTS: readonly (readonly number[])[] = [
  [Slot.L, Slot.H],
  [Slot.L, Slot.H, Slot.DH, Slot.TH, Slot.SN, Slot.SF, Slot.SD],
  [Slot.L, Slot.H, Slot.DH, Slot.TH, Slot.SN, Slot.SF, Slot.SD, Slot.EN, Slot.EF, Slot.ED, Slot.SUP],
];

/**
 * The most rewarding move that comes out within `budget` frames and reaches an opponent `gap`
 * pixels away: its slot, or -1. `grab` says whether a throw would connect.
 */
function pickPunish(def: FighterDef, me: Fighter, level: BotLevel, gap: number, half: number, budget: number, grab: boolean): number {
  let best = -1;
  let bestScore = 0;
  for (const slot of PUNISH_SLOTS[level.tools]!) {
    const m = def.moves[slot]!;
    if (m.cost > me.meter || m.startup > budget) continue;
    let score = 0;
    if ((m.flags & F_THROW) !== 0) {
      // It sees whole pixels: one pixel is kept in hand.
      if (!grab || gap >= grabReachOf(def, m, half)) continue;
      score = m.damage;
    } else if (m.shot !== undefined) {
      // A shot has to fly there as well.
      if (m.shot.rain !== true && m.startup + Math.trunc((gap * SUB) / m.shot.speed) > budget) continue;
      score = m.damage * m.shot.hits;
    } else if (isStrike(m)) {
      if (gap > reachOf(m, half, false)) continue;
      score = m.damage * m.hits;
      // What it leads to: a light into a heavy into a special, a heavy into a special.
      if ((m.cancel & C_HEAVY) !== 0) score += 90;
      else if ((m.cancel & C_SPECIAL) !== 0) score += 60;
    } else {
      continue;
    }
    // Meter is worth keeping unless it buys real damage.
    score -= m.cost >> 4;
    if (score > bestScore) {
      bestScore = score;
      best = slot;
    }
  }
  return best;
}

/** The special to cancel into after `m` hit: the most damaging one that still combos, or -1. */
function specialAfter(def: FighterDef, me: Fighter, m: MoveDef, gap: number, half: number, ex: boolean): number {
  let best = -1;
  let bestDamage = 0;
  const last = ex && me.meter >= COST_EX ? Slot.ED : Slot.SD;
  for (let slot = Slot.SN; slot <= last; slot++) {
    const s = def.moves[slot]!;
    if (s.startup >= m.hitstun || s.cost > me.meter) continue;
    let damage = 0;
    if (s.shot !== undefined) damage = s.damage * s.shot.hits;
    else if (isStrike(s) && gap + 6 <= reachOf(s, half, true)) damage = s.damage * s.hits;
    damage -= s.cost >> 5;
    if (damage > bestDamage) {
      bestDamage = damage;
      best = slot;
    }
  }
  return best;
}

// ─── Acts ────────────────────────────────────────────────────────────────────────────────────────

/** Commits to an act: `buttons` held for `frames`, starting now. */
function plan(br: Brain, buttons: number, frames: number): void {
  br.act = buttons;
  br.actT = frames;
  br.wait = 0;
  br.next = 0;
  br.nextT = 0;
  br.nextWait = 0;
  br.cond = 0;
  br.flags &= ~N_STARTED;
}

/** Commits to a move by its slot. */
function planMove(br: Brain, slot: number): void {
  plan(br, buttonsOf(slot) | ((slot + 1) << 8), 1);
}

/** Queues what follows the act. */
function then(br: Brain, buttons: number, frames: number, wait: number, cond: number): void {
  br.next = buttons;
  br.nextT = frames;
  br.nextWait = wait;
  br.cond = cond;
}

/** After committing to `slot`: queue the next link of the combo, if the level goes for it. */
function follow(br: Brain, level: BotLevel, def: FighterDef, me: Fighter, slot: number, gap: number, half: number): void {
  const m = def.moves[slot]!;
  if (m.cancel === 0 || !roll(br, level.combo)) return;
  let to = -1;
  if ((m.cancel & C_SUPER) !== 0 && me.meter >= COST_SUPER && level.tools === 2 && slot !== Slot.L) to = Slot.SUP;
  else if ((m.cancel & C_LIGHT) !== 0 && me.chain < 1) to = Slot.L;
  else if ((m.cancel & C_HEAVY) !== 0) to = Slot.H;
  else if ((m.cancel & C_SPECIAL) !== 0) to = specialAfter(def, me, m, gap, half, level.tools === 2 && me.meter < COST_SUPER);
  if (to < 0) return;
  then(br, buttonsOf(to) | ((to + 1) << 8), 1, m.startup + m.active + 12, level.confirm ? IF_HIT : IF_TOUCH);
}

/** A jump at the opponent with an air attack timed for the way down. */
function planJumpIn(br: Brain, def: FighterDef, heavy: boolean): void {
  const slot = heavy ? Slot.AH : Slot.AL;
  const m = def.moves[slot]!;
  plan(br, B_UP | FWD, 5);
  then(br, buttonsOf(slot), 1, Math.max(1, airTime(def) - m.startup - m.active - 2), IF_TIME);
}

/** Turns an act's buttons into real ones for a fighter facing `face`. */
function toButtons(act: number, face: number): number {
  const b = act & 0xff;
  if (face > 0) return b;
  return (b & ~(B_LEFT | B_RIGHT)) | ((b & B_LEFT) !== 0 ? B_RIGHT : 0) | ((b & B_RIGHT) !== 0 ? B_LEFT : 0);
}

// ─── Habits ──────────────────────────────────────────────────────────────────────────────────────

function bump(counts: Uint8Array, i: number): void {
  if (counts[i]! < HABIT_MAX) counts[i]!++;
}

/** Counts what the opponent is seen doing on getting up, and how this fighter's jump-ins end. */
function learn(br: Brain, me: Fighter, foeDef: FighterDef, ost: number, oslot: number): void {
  const was = br.seen & 15;
  if (ost !== was) {
    if (was === St.GETUP) br.watch = WAKE_WATCH;
    if (ost === St.PREJUMP && br.foeJumps < HABIT_MAX) br.foeJumps++;
    if (ost === St.GUARD && br.foeBraces < HABIT_MAX) br.foeBraces++;
  }
  if (br.watch > 0) {
    let kind = -1;
    if (ost === St.GUARD) kind = Wake.BRACE;
    else if (ost === St.PREJUMP || ost === St.AIR) kind = Wake.JUMP;
    else if (ost === St.ATTACK && oslot >= 0) {
      const flags = foeDef.moves[oslot]!.flags;
      kind = (flags & F_THROW) !== 0 ? Wake.THROW : (flags & F_SPECIAL) !== 0 ? Wake.SPECIAL : Wake.STRIKE;
    } else if (ost !== St.STAND) br.watch = 0;
    else if (--br.watch === 0) kind = Wake.NOTHING;
    if (kind >= 0) {
      bump(br.wake, kind);
      br.watch = 0;
    }
  }
  // What the opponent does to this fighter as it gets up: a throw, or a strike.
  if (me.st === St.GETUP) br.upT = 1;
  else if (br.upT > 0) {
    if (me.st === St.THROWN) {
      bump(br.oki, Oki.THREW);
      br.upT = 0;
    } else if (me.st === St.HITSTUN || me.st === St.AIRHIT || me.st === St.GUARDSTUN) {
      bump(br.oki, Oki.STRUCK);
      br.upT = 0;
    } else if (++br.upT > 26) br.upT = 0;
  }
  // Its own jump-in: did it hit, was it Braced, or was it hit out of the air?
  const jumpIn = me.st === St.ATTACK && (me.slot === Slot.AL || me.slot === Slot.AH);
  if (jumpIn) {
    br.flags |= N_AIR;
    if ((br.flags & N_AIR_COUNTED) === 0 && me.touched !== 0) {
      bump(br.air, me.touched === 2 ? AntiAir.GOT_HIT : AntiAir.BRACED);
      br.flags |= N_AIR_COUNTED;
    }
  } else if ((br.flags & N_AIR) !== 0) {
    if ((br.flags & N_AIR_COUNTED) === 0 && (me.st === St.AIRHIT || me.st === St.PARRIED)) bump(br.air, AntiAir.HIT_IT);
    br.flags &= ~(N_AIR | N_AIR_COUNTED);
  }
}

/** What to do about a knocked-down opponent, from what it did the other times it got up. */
function chooseOki(br: Brain, level: BotLevel, def: FighterDef): number {
  if (!roll(br, level.oki)) return M_OKI_NONE;
  const w = br.wake;
  const k = level.learn;
  // A timed strike beats a throw, a jump and a button; a throw beats a Brace; a bait beats a reversal.
  const strike = 6 + k * (2 * w[Wake.THROW]! + 2 * w[Wake.JUMP]! + 2 * w[Wake.STRIKE]! + w[Wake.NOTHING]!);
  const grab = (def.bot.close >= 0 ? 6 : 4) + k * (3 * w[Wake.BRACE]! + w[Wake.NOTHING]!);
  const bait = 2 + k * 3 * w[Wake.SPECIAL]!;
  const at = dice(br, strike + grab + bait);
  return at < strike ? OKI_STRIKE : at < strike + grab ? OKI_THROW : OKI_BAIT;
}

// ─── Neutral ─────────────────────────────────────────────────────────────────────────────────────

/** The neutral options. */
const O_IN = 0;
const O_OUT = 1;
const O_WAIT = 2;
const O_LIGHT = 3;
const O_HEAVY = 4;
const O_SWEEP = 5;
const O_THROW = 6;
const O_BRACE = 7;
const O_JUMP = 8;
const O_ZONE = 9;
const O_APPROACH = 10;
const O_CLOSE = 11;
const O_SUPER = 12;
const O_ESCAPE = 13;
const O_HOP = 14;
const OPTIONS = 15;

/**
 * The neutral table: how much each option weighs at each distance band (bodies up to 4 pixels
 * apart, up to 16, further). An option whose move cannot reach is dropped, the fighter's own notes
 * (data.ts `BotKit`) scale movement, jumps and specials, and what the opponent is seen doing, the
 * meter, the health and the clock adjust the rest (see `neutral`).
 */
const NEUTRAL: readonly (readonly [number, number, number])[] = [
  /* in       */ [0, 16, 24],
  /* out      */ [5, 5, 0],
  /* wait     */ [6, 8, 8],
  /* light    */ [34, 20, 0],
  /* heavy    */ [22, 26, 0],
  /* sweep    */ [10, 14, 0],
  /* throw    */ [16, 0, 0],
  /* brace    */ [8, 3, 0],
  /* jump     */ [0, 10, 10],
  /* zone     */ [0, 20, 40],
  /* approach */ [4, 20, 16],
  /* close    */ [28, 12, 0],
  /* super    */ [10, 10, 6],
  /* escape   */ [6, 2, 0],
  /* hop back */ [0, 0, 0],
];

const weights = new Int32Array(OPTIONS);

/** Chooses what to do with nothing to answer. */
function neutral(f: Fight, p: number, br: Brain, level: BotLevel, gap: number, ost: number, oy: number, ohp: number): void {
  const me = f.p[p]!;
  const def = defOf(f, p);
  const kit = def.bot;
  const foeDef = defOf(f, 1 - p);
  const half = foeDef.halfWidth;
  const space = gap - def.halfWidth - half;
  const band = space <= 4 ? 0 : space <= 16 ? 1 : 2;
  const careful = roll(br, level.sense);
  const grounded = oy === 0;
  const w = weights;
  for (let i = 0; i < OPTIONS; i++) w[i] = NEUTRAL[i]![band]!;

  // Go where this fighter likes to be.
  const here = kit.likes[band]!;
  let nearer = 0;
  let further = 0;
  for (let b = 0; b < 3; b++) {
    if (b < band) nearer = Math.max(nearer, kit.likes[b]!);
    if (b > band) further = Math.max(further, kit.likes[b]!);
  }
  if (band > 0) w[O_IN]! += Math.max(0, nearer - here) >> 1;
  if (band < 2) w[O_OUT]! += Math.max(0, further - here) >> 2;

  // Moves that cannot reach are not options (a careless bot swings anyway).
  const reaches = (slot: number, late: boolean): boolean => {
    const m = def.moves[slot]!;
    if (m.cost > me.meter) return false;
    if (m.shot !== undefined) return true;
    if ((m.flags & F_THROW) !== 0) return grounded && gap < grabReachOf(def, m, half);
    if (!isStrike(m)) return true;
    // A careless bot misjudges the distance by a few pixels.
    return gap <= reachOf(m, half, late) + (careful ? 0 : 5);
  };
  if (!grounded || !reaches(Slot.L, false)) w[O_LIGHT] = 0;
  if (!grounded || !reaches(Slot.H, false)) w[O_HEAVY] = 0;
  if (!grounded || !reaches(Slot.DH, false)) w[O_SWEEP] = 0;
  if (!reaches(Slot.TH, false)) w[O_THROW] = 0;
  else {
    w[O_THROW]! += Math.min(30, br.foeBraces * 2 * level.learn);
    if (ost === St.GUARD) w[O_THROW]! *= 3;
  }
  // Jumping in: liked by some fighters, and less by any that keeps being hit out of the air.
  const jumpFar = ((airTime(def) * def.jumpDrift) >> 8) + reachOf(def.moves[Slot.AH]!, half, false);
  if (gap < 12 || gap > jumpFar) w[O_JUMP] = 0;
  else {
    const fear = Math.max(1, Math.min(12, 4 + level.learn * (br.air[AntiAir.GOT_HIT]! * 2 + br.air[AntiAir.BRACED]! - br.air[AntiAir.HIT_IT]! * 3)));
    w[O_JUMP] = (w[O_JUMP]! * kit.jumpy * fear) >> 7;
  }
  // The kit's specials.
  if (kit.zone < 0 || !reaches(kit.zone, false) || (def.moves[kit.zone]!.shot !== undefined && f.shot[p]!.live !== 0)) w[O_ZONE] = 0;
  else if (def.moves[kit.zone]!.shot !== undefined) w[O_ZONE] = Math.max(4, w[O_ZONE]! - Math.min(24, br.foeJumps * level.learn));
  if (kit.approach < 0 || !reaches(kit.approach, true)) w[O_APPROACH] = 0;
  if (kit.close < 0 || !reaches(kit.close, false)) w[O_CLOSE] = 0;
  if (kit.escape < 0 || me.hp * 2 > ohp) w[O_ESCAPE] = 0;
  if (me.meter < COST_SUPER || !reaches(Slot.SUP, false) || level.tools === 0) w[O_SUPER] = 0;
  // Inside the reach of a grappler's grab, standing still or Bracing is asking for it: move or hit.
  const foeKit = foeDef.bot;
  if (level.learn > 0 && grounded && foeKit.close >= 0 && (foeDef.moves[foeKit.close]!.flags & F_THROW) !== 0 && gap <= grabReachOf(foeDef, foeDef.moves[foeKit.close]!, def.halfWidth) + 2) {
    w[O_BRACE] = 0;
    w[O_WAIT] = 0;
    w[O_OUT]! += 16;
    w[O_HOP] = 10;
  }
  // Ahead with the clock running down: stay away. The opponent nearly out: chip.
  if (level.learn > 0 && f.timer < 600 && me.hp > ohp) {
    w[O_IN]! >>= 2;
    w[O_OUT]! += 20;
    w[O_BRACE]! += 10;
  }
  if (careful && ohp <= 80) {
    w[O_ZONE]! *= 2;
    w[O_APPROACH]! *= 2;
  }

  // A personality likes some options more than others (arcade/rivals.ts); a plain level has none.
  const bias = level.bias;
  if (bias !== undefined) {
    for (let i = 0; i < OPTIONS; i++) {
      const by = bias[BIAS_KEYS[i]!];
      if (by !== undefined) w[i] = Math.trunc((w[i]! * by) / 100);
    }
  }

  let pick = -1;
  // A blind pick is one of the plain options: walking, waiting, a normal, a throw, a Brace, a jump.
  if (roll(br, level.wild)) pick = dice(br, O_JUMP + 1);
  else {
    let sum = 0;
    for (let i = 0; i < OPTIONS; i++) sum += w[i]!;
    if (sum > 0) {
      let at = dice(br, sum);
      for (let i = 0; i < OPTIONS; i++) {
        at -= w[i]!;
        if (at < 0) {
          pick = i;
          break;
        }
      }
    }
  }
  // An EX version when there is meter to spare.
  const exOf = (slot: number): number => (me.meter >= COST_EX && level.tools > 0 && slot >= Slot.SN && slot <= Slot.SD && roll(br, me.meter >= COST_SUPER ? 15 : 35) ? slot + 4 : slot);
  br.idle = Math.trunc(((level.idleMin + dice(br, level.idleMax - level.idleMin + 1)) * kit.tempo) / 100);
  switch (pick) {
    case O_IN:
      plan(br, FWD, 5 + dice(br, 10));
      br.idle >>= 1;
      break;
    case O_OUT:
      plan(br, BACK, 5 + dice(br, 8));
      br.idle >>= 1;
      break;
    case O_LIGHT:
      planMove(br, Slot.L);
      follow(br, level, def, me, Slot.L, gap, half);
      break;
    case O_HEAVY:
      planMove(br, Slot.H);
      follow(br, level, def, me, Slot.H, gap, half);
      break;
    case O_SWEEP:
      planMove(br, Slot.DH);
      break;
    case O_THROW:
      planMove(br, Slot.TH);
      break;
    case O_BRACE:
      plan(br, B_BRACE, 8 + dice(br, 10));
      break;
    case O_JUMP:
      planJumpIn(br, def, dice(br, 3) !== 0);
      break;
    case O_ZONE:
      if (kit.zone >= 0) planMove(br, exOf(kit.zone));
      break;
    case O_APPROACH:
      if (kit.approach >= 0) {
        const slot = exOf(kit.approach);
        planMove(br, slot);
        // A dash that hits nothing is followed by a button.
        if ((def.moves[slot]!.flags & F_FREE_CANCEL) !== 0) then(br, buttonsOf(Slot.L) | ((Slot.L + 1) << 8), 1, def.moves[slot]!.freeCancelAt, IF_TIME);
      }
      break;
    case O_CLOSE:
      if (kit.close >= 0) planMove(br, exOf(kit.close));
      break;
    case O_SUPER:
      if (me.meter >= COST_SUPER) planMove(br, Slot.SUP);
      break;
    case O_ESCAPE:
      if (kit.escape >= 0) planMove(br, kit.escape);
      break;
    case O_HOP:
      plan(br, B_UP | BACK, 5);
      break;
    case O_WAIT:
    default:
      break;
  }
}

/**
 * Its move was guarded. Keep the pressure on: chain a light, walk in for a throw once the guard
 * stun and the throw protection are over, set a frame trap, or back off.
 */
function pressure(f: Fight, p: number, br: Brain, level: BotLevel, gap: number): void {
  const me = f.p[p]!;
  const def = defOf(f, p);
  const half = defOf(f, 1 - p).halfWidth;
  const m = def.moves[me.slot]!;
  if (level.confirm) br.next = 0;
  if (!roll(br, level.combo)) return;
  if ((m.cancel & C_LIGHT) !== 0 && me.chain < 2 && roll(br, 60)) {
    then(br, buttonsOf(Slot.L) | ((Slot.L + 1) << 8), 1, 4, IF_TOUCH);
    return;
  }
  if (br.next !== 0 || (m.flags & F_SPECIAL) !== 0) return;
  const left = Math.max(0, moveTotal(m) - me.t) + 1;
  const at = dice(br, 100);
  if (at < 40 && level.tools > 0) {
    const kit = def.bot;
    const slot = kit.close >= 0 && (def.moves[kit.close]!.flags & F_THROW) !== 0 ? kit.close : Slot.TH;
    const short = gap + 5 - grabReachOf(def, def.moves[slot]!, half);
    const walk = Math.max(short > 0 ? Math.trunc((short * SUB) / def.walkForward) + 1 : 1, m.guardStun - m.active - m.recovery + 4);
    plan(br, FWD, walk);
    br.wait = left;
    then(br, buttonsOf(slot) | ((slot + 1) << 8), 1, 1, IF_TIME);
  } else if (at < 75) {
    planMove(br, Slot.L);
    br.wait = Math.max(0, left - 3);
    follow(br, level, def, me, Slot.L, gap, half);
  } else {
    plan(br, BACK, 6 + dice(br, 6));
    br.wait = left;
  }
}

// ─── Thinking ────────────────────────────────────────────────────────────────────────────────────

/** Carries the committed act on by one frame. Returns true while there is one. */
function carryOn(f: Fight, p: number, br: Brain, level: BotLevel, prevOut: number, gap: number): boolean {
  const me = f.p[p]!;
  if (br.act !== 0) {
    if (br.wait > 0) {
      br.wait--;
      return true;
    }
    const buttons = toButtons(br.act, me.face);
    // A press needs the button up first.
    if ((br.flags & N_STARTED) === 0 && (buttons & prevOut & 0xf0) !== 0) return true;
    br.flags |= N_STARTED;
    br.out = buttons;
    if (--br.actT <= 0) {
      br.act = 0;
      br.actT = 0;
      br.flags &= ~N_STARTED;
    }
    return true;
  }
  if (br.next === 0) return false;
  let fire = false;
  if (br.cond === IF_TIME) fire = --br.nextWait <= 0;
  else if (me.st === St.ATTACK && (me.touched === 2 || (br.cond === IF_TOUCH && me.touched === 1))) fire = true;
  else if (--br.nextWait <= 0 || (me.st !== St.ATTACK && me.st !== St.STAND)) br.next = 0;
  if (fire) {
    const slot = (br.next >> 8) - 1;
    plan(br, br.next, br.nextT);
    if (slot >= 0 && br.cond === 0) follow(br, level, defOf(f, p), me, slot, gap, defOf(f, 1 - p).halfWidth);
    return carryOn(f, p, br, level, prevOut, gap);
  }
  return br.next !== 0;
}

/** One frame of thought for seat `p`: sets `brain.out`, the buttons for the next frame. */
export function think(f: Fight, p: number): void {
  const br = f.brain[p]!;
  const prevOut = br.out;
  br.out = 0;
  if (f.phase !== Phase.FIGHT) {
    clearPlan(br);
    br.idle = 0;
    return;
  }
  const level = botLevelOf(f.level[p]!);
  const me = f.p[p]!;
  const def = defOf(f, p);
  const foeDef = defOf(f, 1 - p);
  const kit = def.bot;
  const obs = f.obs;
  const base = (1 - p) * OBS_FRAMES * OBS_FIELDS;
  const row = base + ((f.frame - level.react + 1) & (OBS_FRAMES - 1)) * OBS_FIELDS;
  const ox = obs[row + Obs.X]!;
  const oy = obs[row + Obs.Y]!;
  const ost = obs[row + Obs.ST]!;
  const oslotRaw = obs[row + Obs.SLOT]!;
  const oslot = oslotRaw >= 0 && oslotRaw < SLOT_COUNT ? oslotRaw : -1;
  const ot = obs[row + Obs.T]!;
  const oshot = obs[row + Obs.SHOT]!;
  const ohp = obs[row + Obs.HP]!;
  const myX = me.x >> 8;
  const gap = Math.abs(ox - myX);
  const half = foeDef.halfWidth;
  const space = gap - def.halfWidth - half;
  const st = me.st;

  learn(br, me, foeDef, ost, oslot);
  // Is the opponent doing something new? Then make up its mind about it, once.
  const packed = ost | ((oslot + 1) << 4);
  const fresh = packed !== br.seen ? !(ost === St.GETUP && (br.seen & 15) === St.KNOCKDOWN) : ot < br.seenT;
  br.seen = packed;
  br.seenT = Math.min(ot, T_MAX);
  if (fresh) {
    br.mem = 0;
    br.ago = 0;
    br.lag = dice(br, level.jitter + 1);
    if (ost !== St.STAND) {
      if (roll(br, level.guard)) br.mem |= M_GUARD;
      if (roll(br, level.punish)) br.mem |= M_PUNISH;
      if (roll(br, level.perfect)) br.mem |= M_PERFECT;
      if (roll(br, level.antiAir)) br.mem |= M_ANTI_AIR;
      if (roll(br, 30)) br.mem |= M_OTHER;
    }
  } else if (br.ago < 255) br.ago++;
  // Its nerves: the answer to this comes a few frames after it could at the earliest.
  const ready = br.ago >= br.lag;

  // Being hit: the Feather Burst, thought about once per hit.
  if (st === St.HITSTUN || st === St.AIRHIT) {
    clearPlan(br);
    if (me.combo !== br.hurt) {
      br.hurt = me.combo;
      if (me.meter >= COST_BURST && (me.combo >= 2 || me.hp < 300) && (prevOut & CHORD_EX) === 0 && roll(br, level.burst)) br.out = CHORD_EX;
    }
    return;
  }
  br.hurt = 0;
  if (st === St.KNOCKDOWN || st === St.THROWN || st === St.KO || st === St.WIN || st === St.PARRIED) {
    clearPlan(br);
    br.flags &= ~N_WAKE;
    return;
  }
  // Mid-move or mid-air there is nothing to decide: only the act already under way.
  if (st === St.ATTACK || st === St.PREJUMP || st === St.AIR) {
    if (st !== St.ATTACK || me.touched !== 1) br.flags &= ~N_PRESSED;
    else if ((br.flags & N_PRESSED) === 0) {
      br.flags |= N_PRESSED;
      pressure(f, p, br, level, gap);
    }
    carryOn(f, p, br, level, prevOut, gap);
    return;
  }
  br.flags &= ~N_PRESSED;
  // Getting up: choose what to wake up with, once, late enough for the press to still be buffered.
  if (st === St.GETUP) {
    if ((br.flags & N_WAKE) !== 0) carryOn(f, p, br, level, prevOut, gap);
    if (me.stun > 2 || (br.flags & N_WAKE) !== 0) return;
    br.flags |= N_WAKE;
    clearPlan(br);
    if (space > 16) return;
    // Brace against an opponent that strikes on the way up, jump away from one that throws, or guess.
    const guard = level.wakeGuard + level.learn * 6 * br.oki[Oki.STRUCK]!;
    const hop = 8 + level.learn * 8 * br.oki[Oki.THREW]!;
    const at = dice(br, guard + hop + 12 + 10 + Math.max(10, 70 - level.wakeGuard));
    if (at < guard) plan(br, B_BRACE, 10 + dice(br, 10));
    else if (at < guard + hop) plan(br, B_UP | BACK, 8);
    else if (at < guard + hop + 12) {
      // A reversal: something that cannot be hit on its first frames, if this fighter has one.
      let slot = -1;
      if (kit.antiAir >= 0 && def.moves[kit.antiAir]!.invuln !== undefined) slot = kit.antiAir;
      else if (me.meter >= COST_EX && kit.antiAir >= 0 && def.moves[kit.antiAir + 4]!.invuln !== undefined) slot = kit.antiAir + 4;
      if (slot >= 0) planMove(br, slot);
      else plan(br, B_BRACE, 10 + dice(br, 10));
    } else if (at < guard + hop + 22) planMove(br, Slot.TH);
    carryOn(f, p, br, level, prevOut, gap);
    return;
  }
  br.flags &= ~N_WAKE;

  // ── What the opponent is seen doing, and how long until it matters.
  const NONE = -99;
  let danger = NONE;
  let opening = 0;
  let grabbable = false;
  let grabComing = false;
  let swinging = false;
  if (ost === St.ATTACK && oslot >= 0) {
    const m = foeDef.moves[oslot]!;
    // Where the move will be on the frame an answer takes effect.
    const nowT = ot + level.react;
    const untilActive = m.startup + 1 - nowT;
    const untilOver = m.startup + m.active - nowT;
    if ((m.flags & F_PARRY) !== 0) {
      if (untilOver >= 0) grabbable = true;
      else opening = moveTotal(m) - nowT;
    } else if ((m.flags & F_THROW) !== 0) {
      if (untilOver >= 0 && gap <= grabReachOf(foeDef, m, def.halfWidth) + 3) grabComing = untilActive >= 2;
      else opening = moveTotal(m) - nowT;
    } else if (isStrike(m)) {
      if (untilOver >= -1 && gap <= reachOf(m, def.halfWidth, true) + (oy > 0 ? 10 : 1)) danger = untilActive;
      else {
        // It will not reach: an opening. While it is still out, walking into it would be a gift.
        opening = stuckFrames(m, foeDef) - nowT;
        swinging = untilOver >= 0;
      }
    } else if ((m.flags & F_BURST) === 0) {
      opening = stuckFrames(m, foeDef) - nowT;
    }
  } else if (ost === St.GUARD || ost === St.GUARDREC) {
    grabbable = true;
  } else if (ost === St.PARRIED) {
    opening = PARRIED_FRAMES - ot - level.react;
  }

  // ── A shot in flight.
  if (oshot === 0) br.flags &= ~(N_SHOT | N_SHOT_GUARD | N_SHOT_PERFECT | N_SHOT_OTHER | N_SHOT_DONE);
  else {
    const shotDef = foeDef.moves[oshot >> 8]?.shot;
    if ((br.flags & N_SHOT) === 0) {
      br.flags |= N_SHOT;
      if (roll(br, level.guard)) br.flags |= N_SHOT_GUARD;
      if (roll(br, level.perfect)) br.flags |= N_SHOT_PERFECT;
      if (roll(br, 35)) br.flags |= N_SHOT_OTHER;
    }
    if (shotDef !== undefined) {
      const sx = (oshot & 255) - 1;
      let until = NONE;
      if (shotDef.rain === true) {
        if (Math.abs(sx - myX) <= shotDef.size[0] + def.halfWidth + 2) until = 0;
      } else if (sx === myX || sx > myX === ox > myX) {
        // It is on the opponent's side of this fighter, so it is coming.
        until = Math.trunc(((Math.abs(sx - myX) - def.halfWidth - 1 - shotDef.size[0]) * SUB) / shotDef.speed) - level.react;
      }
      if (until !== NONE && until >= -6 && st === St.STAND) {
        // Walk through it in armour, or hop it, when the fighter can and feels like it.
        if ((br.flags & (N_SHOT_OTHER | N_SHOT_DONE)) === N_SHOT_OTHER && shotDef.rain !== true) {
          const through = kit.approach >= 0 ? def.moves[kit.approach]! : undefined;
          if (through?.armor !== undefined && until >= through.armor[0] && until <= through.armor[1] - 2) {
            br.flags |= N_SHOT_DONE;
            planMove(br, kit.approach);
            carryOn(f, p, br, level, prevOut, gap);
            return;
          }
          if (through?.armor === undefined && until >= 6 && until <= 10 && kit.jumpy >= 30) {
            br.flags |= N_SHOT_DONE;
            planJumpIn(br, def, true);
            carryOn(f, p, br, level, prevOut, gap);
            return;
          }
        }
        if ((br.flags & N_SHOT_GUARD) !== 0 && (br.flags & N_SHOT_DONE) === 0 && until <= ((br.flags & N_SHOT_PERFECT) !== 0 ? 2 : 8)) {
          clearPlan(br);
          br.out = B_BRACE;
          return;
        }
      } else if (until !== NONE && until >= -6 && (st === St.GUARD || st === St.GUARDSTUN) && (br.flags & N_SHOT_GUARD) !== 0) {
        br.out = B_BRACE;
        return;
      }
    }
  }

  // ── A jump coming this way: the anti-air, timed for the way down.
  if (ready && kit.antiAir >= 0 && (br.mem & (M_ANTI_AIR | M_DONE)) === M_ANTI_AIR && st === St.STAND && oy > 0 && (ost === St.AIR || ost === St.ATTACK)) {
    const aa = def.moves[kit.antiAir]!;
    const reach = (aa.box !== undefined ? reachOf(aa, half, true) : gap) + 2;
    if (ost === St.AIR) {
      const row4 = base + ((f.frame - level.react - 3) & (OBS_FRAMES - 1)) * OBS_FIELDS;
      const closing = Math.abs(obs[row4 + Obs.X]! - myX) - gap;
      const untilLanding = airTime(foeDef) - ot - level.react;
      const gapThen = gap - Math.trunc((closing * (level.react + aa.startup)) / 4);
      if ((closing > 0 || gap <= 14) && gapThen <= reach && untilLanding >= aa.startup - 2 && untilLanding <= aa.startup + aa.active + 4) {
        br.mem |= M_DONE;
        planMove(br, kit.antiAir);
        carryOn(f, p, br, level, prevOut, gap);
        return;
      }
      if ((closing > 0 || gap <= 14) && gapThen <= reach + 6 && untilLanding > 0) {
        // Stand and wait for it instead of walking under it.
        clearPlan(br);
        return;
      }
    } else if (gap <= reach && (aa.invuln !== undefined || danger > aa.startup)) {
      br.mem |= M_DONE;
      planMove(br, kit.antiAir);
      carryOn(f, p, br, level, prevOut, gap);
      return;
    }
  }

  // ── A strike on its way: Brace (at the last moment for a Perfect Brace), a stance, or armour.
  if (ready && danger !== NONE && (br.mem & M_GUARD) !== 0 && (br.mem & M_DONE) === 0) {
    clearPlan(br);
    if ((br.mem & M_OTHER) !== 0 && st === St.STAND && danger >= 3) {
      const stance = kit.escape >= 0 && (def.moves[kit.escape]!.flags & F_PARRY) !== 0 ? kit.escape : -1;
      const armored = kit.approach >= 0 && def.moves[kit.approach]!.armor !== undefined ? kit.approach : -1;
      const other = stance >= 0 ? stance : armored >= 0 && foeDef.moves[oslot]!.hits === 1 && danger >= def.moves[armored]!.armor![0] ? armored : -1;
      if (other >= 0) {
        br.mem |= M_DONE;
        planMove(br, other);
        carryOn(f, p, br, level, prevOut, gap);
        return;
      }
    }
    if ((br.mem & M_PERFECT) !== 0 && danger > 2 && st === St.STAND) return;
    br.out = B_BRACE;
    return;
  }
  if (ready && grabComing && (br.mem & M_GUARD) !== 0 && st === St.STAND) {
    clearPlan(br);
    br.out = toButtons(B_UP | BACK, me.face);
    return;
  }
  if (st !== St.STAND) {
    // Guarding, in guard stun, landing: let go and wait to be free.
    if (st === St.GUARD && br.act !== 0) carryOn(f, p, br, level, prevOut, gap);
    return;
  }

  // ── The opponent is stuck: punish with the best that is fast enough and reaches.
  if (ready && opening > 0 && (br.mem & (M_PUNISH | M_DONE)) === M_PUNISH) {
    const slot = pickPunish(def, me, level, gap, half, opening, oy === 0);
    // A move that carries the fighter forward waits for the swing to be over.
    if (slot >= 0 && !(swinging && def.moves[slot]!.drive !== undefined)) {
      br.mem |= M_DONE;
      planMove(br, slot);
      follow(br, level, def, me, slot, gap, half);
      br.idle = level.idleMin;
      carryOn(f, p, br, level, prevOut, gap);
      return;
    }
    if (swinging) {
      clearPlan(br);
      return;
    }
    if (opening >= 10 && space > 0) {
      clearPlan(br);
      br.out = toButtons(FWD, me.face);
      return;
    }
  }
  // ── The opponent is Bracing or in a stance: throw it.
  if (ready && grabbable && (br.mem & (M_PUNISH | M_DONE)) === M_PUNISH) {
    const slot = kit.close >= 0 && (def.moves[kit.close]!.flags & F_THROW) !== 0 ? kit.close : Slot.TH;
    if (gap < grabReachOf(def, def.moves[slot]!, half)) {
      br.mem |= M_DONE;
      planMove(br, slot);
      br.idle = level.idleMin;
      carryOn(f, p, br, level, prevOut, gap);
      return;
    }
    if (space <= 12) {
      clearPlan(br);
      br.out = toButtons(FWD, me.face);
      return;
    }
  }
  // ── The opponent is down: be there when it gets up, with what its habits call for.
  if ((ost === St.KNOCKDOWN || ost === St.GETUP) && (br.mem & (M_DONE | M_OKI_NONE)) === 0) {
    if ((br.mem & M_OKI) === 0) br.mem |= chooseOki(br, level, def);
    const oki = br.mem & M_OKI;
    // Frames from the next one until the opponent can act.
    const untilUp = (ost === St.KNOCKDOWN ? KNOCKDOWN_FRAMES + GETUP_FRAMES : GETUP_FRAMES) + 1 - ot - level.react;
    if (oki === OKI_STRIKE || oki === OKI_THROW) {
      const slot = oki === OKI_STRIKE ? Slot.H : kit.close >= 0 && (def.moves[kit.close]!.flags & F_THROW) !== 0 ? kit.close : Slot.TH;
      const m = def.moves[slot]!;
      const reach = oki === OKI_STRIKE ? reachOf(m, half, false) : grabReachOf(def, m, half) - 1;
      // A strike lands on the first frame up; a throw when the throw protection has run out.
      const fireIn = untilUp + (oki === OKI_THROW ? THROW_PROTECT : 0) - m.startup;
      clearPlan(br);
      if (fireIn <= 0) {
        br.mem |= M_DONE;
        if (gap <= reach && fireIn > -m.active - 2) {
          planMove(br, slot);
          if (oki === OKI_STRIKE) follow(br, level, def, me, slot, gap, half);
          br.idle = level.idleMin;
          carryOn(f, p, br, level, prevOut, gap);
        }
        return;
      }
      if (gap > reach - 2) br.out = toButtons(FWD, me.face);
      return;
    }
    if (oki === OKI_BAIT) {
      clearPlan(br);
      if (untilUp <= 1) {
        br.mem |= M_DONE;
        plan(br, B_BRACE, 12 + dice(br, 6));
        carryOn(f, p, br, level, prevOut, gap);
      } else if (space < 4) br.out = toButtons(BACK, me.face);
      else if (space > 10) br.out = toButtons(FWD, me.face);
      return;
    }
  }

  // ── Nothing to answer: go on with the act, rest, or choose a new one.
  if (carryOn(f, p, br, level, prevOut, gap)) return;
  if (br.idle > 0) {
    br.idle--;
    return;
  }
  neutral(f, p, br, level, gap, ost, oy, ohp);
  carryOn(f, p, br, level, prevOut, gap);
}
