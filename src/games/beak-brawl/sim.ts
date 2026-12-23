/**
 * Beak Brawl's simulation: one fixed step of a match, 60 times a second.
 *
 * `stepFight(fight, buttons0, buttons1)` takes one byte of buttons per player and nothing else. It
 * is pure integer arithmetic on the fight state (state.ts) and the frame-data tables (fighters.ts):
 * no float, no clock, no random number that is not in the state. `saveFight`, `loadFight` and
 * `hashFight` (codec.ts) complete what a rollback session needs to drive it.
 *
 * One frame, in order:
 * 1. Buttons: press edges go into the 6-frame buffer (also while the frame is frozen by hitstop).
 * 2. Each fighter's state machine: finish what ended, then start what the buttons ask for.
 * 3. Movement, gravity, landing; the bodies push each other apart and stay on the stage.
 * 4. Shots fly.
 * 5. Every strike, shot and throw of the frame is judged against the state both fighters were in
 *    before any of them landed, then all are applied: trades are real and seat order never matters.
 * 6. Knockouts and the round clock.
 * Then both bots think (bot.ts) and what each fighter looked like is written to the history the
 * bots read with their reaction delay.
 *
 * The counter triangle falls out of the rules rather than a table: a throw connects on a Bracing
 * fighter, a Brace stops a strike, and a strike that lands during a throw's startup is a counter hit.
 */

import {
  B_BRACE,
  B_DOWN,
  B_HEAVY,
  B_LEFT,
  B_LIGHT,
  B_RIGHT,
  B_SPECIAL,
  B_UP,
  BRACE_FRAMES,
  BRACE_RECOVERY,
  CEILING,
  CHIP_PCT,
  CHORD_EX,
  CHORD_FRAMES,
  CHORD_SUPER,
  CHORD_THROW,
  COMBO_SCALE,
  COST_BURST,
  COST_EX,
  COST_SUPER,
  COUNTER_DAMAGE_PCT,
  COUNTER_STUN,
  C_HEAVY,
  C_LIGHT,
  C_SPECIAL,
  C_SUPER,
  F_BOTH_SIDES,
  F_BURST,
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
  GETUP_FRAMES,
  HITSTOP_GUARD,
  HITSTOP_HEAVY,
  HITSTOP_LIGHT,
  INPUT_BUFFER,
  INTRO_FIGHT_AT,
  INTRO_FRAMES,
  KNOCKBACK_FRICTION,
  KNOCKDOWN_FRAMES,
  KO_FRAMES,
  LAND_FRAMES,
  MAX_JUGGLE,
  MAX_SEPARATION,
  METER_GUARDED_PCT,
  METER_GUARDING_PCT,
  METER_HIT_PCT,
  METER_MAX,
  METER_SPECIAL_WHIFF,
  METER_TAKEN_PCT,
  PARRIED_FRAMES,
  PERFECT_FRAMES,
  PERFECT_METER,
  PREJUMP_FRAMES,
  Phase,
  ROUNDS_TO_WIN,
  STAGE_EDGE,
  SUB,
  SUPER_FREEZE,
  Slot,
  St,
  THROW_HOLD,
  THROW_PROTECT,
  T_MAX,
  moveTotal,
  type FighterDef,
  type MoveDef,
} from './data.js';
import { observe, think } from './bot.js';
import { BANNER_FRAMES, Banner, Ev, FX_FIELDS, FX_LIFE, FX_MAX, Fx, defOf, placeForRound, stageOf, type Fight, type Fighter } from './state.js';

/** Frames a thrower needs after the slam. */
const THROW_AFTER = 12;
/** How a floating fighter falls (Mandy's Drift): gravity it keeps, and its top falling speed. */
const FLOAT_GRAVITY = 8;
const FLOAT_FALL = 70;
/** Upward speed of a fighter knocked off its feet by a move that names none. */
const KNOCKDOWN_POP = 330;
/** Lights a chain may hold (Zip's Nip cancels into itself). */
const MAX_CHAIN = 3;
/** Bodies push each other only this high: a jump whose feet are above it passes over. */
const PUSH_HEIGHT = 9 * SUB;
/** Recovery of both fighters when two throws meet. */
const TECH_FRAMES = 14;

const pct = (value: number, percent: number): number => Math.trunc((value * percent) / 100);

function emit(f: Fight, code: number, player: number, arg: number): void {
  f.ev.push(code | (player << 8) | (arg << 16));
}

/** Adds a mark (spark, dust) at a point given in pixels; the oldest gives way when all are in use. */
function mark(f: Fight, kind: number, xSub: number, ySub: number, dir: number): void {
  const fx = f.fx;
  let at = 0;
  let oldest = -1;
  for (let i = 0; i < FX_MAX; i++) {
    const o = i * FX_FIELDS;
    if (fx[o] === 0) {
      at = o;
      oldest = 1 << 30;
      break;
    }
    if (fx[o + 3]! > oldest) {
      oldest = fx[o + 3]!;
      at = o;
    }
  }
  fx[at] = kind;
  fx[at + 1] = xSub >> 8;
  fx[at + 2] = ySub >> 8;
  fx[at + 3] = 0;
  fx[at + 4] = dir;
}

function ageMarks(f: Fight): void {
  const fx = f.fx;
  for (let o = 0; o < FX_MAX * FX_FIELDS; o += FX_FIELDS) {
    const kind = fx[o]!;
    if (kind === 0) continue;
    if (++fx[o + 3]! > FX_LIFE[kind]!) fx[o] = 0;
  }
  if (f.banner !== 0 && ++f.bannerT > BANNER_FRAMES) f.banner = 0;
}

function raise(f: Fight, banner: number, player: number): void {
  f.banner = banner;
  f.bannerT = 0;
  f.bannerP = player;
}

function addMeter(me: Fighter, amount: number): void {
  me.meter += amount;
  if (me.meter > METER_MAX) me.meter = METER_MAX;
}

function airborne(me: Fighter): boolean {
  return me.y > 0 || me.vy > 0;
}

/** The move a fighter is in, or undefined. */
export function moveOf(def: FighterDef, me: Fighter): MoveDef | undefined {
  return me.st === St.ATTACK && me.slot >= 0 ? def.moves[me.slot] : undefined;
}

// ─── Buttons ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Records this frame's buttons; returns the ones pressed this frame. `tick` ages the buffer. A press
 * is good on its own frame and for INPUT_BUFFER frames after it.
 */
function buffer(me: Fighter, b: number, tick: boolean): number {
  const pressed = b & ~me.prev & 0xff;
  me.prev = b;
  if (tick) {
    if (me.bufL > 0) me.bufL--;
    if (me.bufH > 0) me.bufH--;
    if (me.bufS > 0) me.bufS--;
    if (me.bufB > 0) me.bufB--;
    if (me.bufU > 0) me.bufU--;
  }
  if ((pressed & B_LIGHT) !== 0) me.bufL = INPUT_BUFFER + 1;
  // The direction held with a Heavy or a Special is kept with the press, so a buffered move is the one asked for.
  if ((pressed & B_HEAVY) !== 0) {
    me.bufH = INPUT_BUFFER + 1;
    me.dirH = (b & B_DOWN) !== 0 ? 1 : 0;
  }
  if ((pressed & B_SPECIAL) !== 0) {
    me.bufS = INPUT_BUFFER + 1;
    me.dirS = specialDir(me, b);
  }
  if ((pressed & B_BRACE) !== 0) me.bufB = INPUT_BUFFER + 1;
  if ((pressed & B_UP) !== 0) me.bufU = INPUT_BUFFER + 1;
  return pressed;
}

/** True when two buffered presses came within CHORD_FRAMES of each other. */
function chord(a: number, b: number): boolean {
  return a > 0 && b > 0 && Math.abs(a - b) < CHORD_FRAMES;
}

/** 0 neutral, 1 forward, 2 back, 3 down: the offset of a special's slot from Slot.SN. */
function specialDir(me: Fighter, b: number): number {
  if ((b & B_DOWN) !== 0) return 3;
  const dir = ((b & B_RIGHT) !== 0 ? 1 : 0) - ((b & B_LEFT) !== 0 ? 1 : 0);
  if (dir === 0) return 0;
  return dir === me.face ? 1 : 2;
}

// ─── Starting things ─────────────────────────────────────────────────────────────────────────────

function toState(me: Fighter, st: number, t: number): void {
  me.st = st;
  me.t = t;
  me.slot = -1;
  me.touched = 0;
  me.kara = 0;
}

/** Starts the move in `slot` as this frame's first frame of it. */
function start(f: Fight, p: number, slot: number, kara: number): void {
  const me = f.p[p]!;
  const m = defOf(f, p).moves[slot]!;
  const inAir = airborne(me);
  me.st = St.ATTACK;
  me.t = 1;
  me.chain = slot === Slot.L ? Math.min(me.chain + 1, 16) : 0;
  me.slot = slot;
  me.hitsDone = 0;
  me.rehitT = 0;
  me.touched = 0;
  me.armor = m.armor !== undefined ? m.armor[2] : 0;
  me.aerial = inAir ? 1 : 0;
  me.kara = kara;
  me.walk = 0;
  me.stun = 0;
  if (!inAir) me.vx = 0;
  else me.airActs = 1;
  // Whatever buttons the move was made of are spent.
  if (slot === Slot.L || slot === Slot.AL || slot === Slot.TH) me.bufL = 0;
  if (slot === Slot.H || slot === Slot.DH || slot === Slot.AH || slot === Slot.TH || slot === Slot.SUP) me.bufH = 0;
  if (slot >= Slot.SN) me.bufS = 0;
  if ((slot >= Slot.EN && slot <= Slot.ED) || slot === Slot.BURST) me.bufB = 0;
  me.meter -= m.cost;
  if ((m.flags & F_SPECIAL) !== 0 && m.cost === 0) addMeter(me, METER_SPECIAL_WHIFF);
  emit(f, Ev.SWING, p, slot);
  if ((m.flags & F_SUPER) !== 0) {
    f.freeze = SUPER_FREEZE;
    f.freezeBy = p;
    emit(f, Ev.SUPER, p, 0);
  } else if (m.cost === COST_EX) {
    emit(f, Ev.EX, p, 0);
  }
}

/** Starts whatever the buffered buttons ask for on the ground. Returns true when something began. */
function groundAction(f: Fight, p: number): boolean {
  const me = f.p[p]!;
  if (chord(me.bufS, me.bufH) && me.meter >= COST_SUPER) {
    start(f, p, Slot.SUP, 0);
    return true;
  }
  if (chord(me.bufS, me.bufB) && me.meter >= COST_EX) {
    start(f, p, Slot.EN + me.dirS, 0);
    return true;
  }
  if (chord(me.bufL, me.bufH)) {
    start(f, p, Slot.TH, 0);
    return true;
  }
  if (me.bufS > 0) {
    start(f, p, Slot.SN + me.dirS, B_SPECIAL);
    return true;
  }
  if (me.bufH > 0) {
    start(f, p, me.dirH !== 0 ? Slot.DH : Slot.H, B_HEAVY);
    return true;
  }
  if (me.bufL > 0) {
    start(f, p, Slot.L, B_LIGHT);
    return true;
  }
  if (me.bufB > 0) {
    me.bufB = 0;
    toState(me, St.GUARD, 1);
    me.kara = B_BRACE;
    me.vx = 0;
    me.walk = 0;
    return true;
  }
  return false;
}

/** A second press within CHORD_FRAMES of a move's start turns it into the chord's move. */
function karaChord(f: Fight, p: number, pressed: number): boolean {
  const me = f.p[p]!;
  if (me.kara === 0 || me.t > CHORD_FRAMES || pressed === 0 || me.touched !== 0) return false;
  const both = me.kara | pressed;
  if ((both & CHORD_SUPER) === CHORD_SUPER && me.meter >= COST_SUPER && !airborne(me)) {
    start(f, p, Slot.SUP, 0);
    return true;
  }
  if ((both & CHORD_EX) === CHORD_EX && me.meter >= COST_EX && !airborne(me)) {
    const dir = me.st === St.ATTACK && me.slot >= Slot.SN && me.slot <= Slot.SD ? me.slot - Slot.SN : me.dirS;
    start(f, p, Slot.EN + dir, 0);
    return true;
  }
  if ((both & CHORD_THROW) === CHORD_THROW && !airborne(me) && me.st === St.ATTACK) {
    start(f, p, Slot.TH, 0);
    return true;
  }
  return false;
}

/** Cancels a move that touched the opponent into what its `cancel` mask allows. */
function cancelInto(f: Fight, p: number, m: MoveDef): boolean {
  const me = f.p[p]!;
  if (airborne(me)) return false;
  if ((m.cancel & C_SUPER) !== 0 && chord(me.bufS, me.bufH) && me.meter >= COST_SUPER) {
    start(f, p, Slot.SUP, 0);
    return true;
  }
  if ((m.cancel & C_SPECIAL) !== 0 && (m.flags & F_SPECIAL) === 0) {
    if (chord(me.bufS, me.bufB) && me.meter >= COST_EX) {
      start(f, p, Slot.EN + me.dirS, 0);
      return true;
    }
    if (me.bufS > 0) {
      start(f, p, Slot.SN + me.dirS, 0);
      return true;
    }
  }
  if ((m.cancel & C_HEAVY) !== 0 && me.bufH > 0) {
    start(f, p, me.dirH !== 0 ? Slot.DH : Slot.H, 0);
    return true;
  }
  if ((m.cancel & C_LIGHT) !== 0 && me.bufL > 0 && me.chain < MAX_CHAIN) {
    start(f, p, Slot.L, 0);
    return true;
  }
  return false;
}

// ─── The state machine ───────────────────────────────────────────────────────────────────────────

function toStand(me: Fighter): void {
  toState(me, St.STAND, 1);
  me.vx = 0;
  me.walk = 0;
  me.chain = 0;
}

/**
 * One pass over a fighter's state. Returns true when it changed into a state that must be looked at
 * again in the same frame (a move that ended lets the next buffered one start with no gap).
 */
function advance(f: Fight, p: number, b: number, pressed: number, live: boolean): boolean {
  const me = f.p[p]!;
  const foe = f.p[1 - p]!;
  const def = defOf(f, p);
  switch (me.st) {
    case St.STAND: {
      me.combo = 0;
      me.juggle = 0;
      if (foe.x !== me.x) me.face = foe.x > me.x ? 1 : -1;
      if (!live) {
        me.vx = 0;
        me.walk = 0;
        if (f.roundWinner === p && me.hp > 0) toState(me, St.WIN, 1);
        return false;
      }
      if (groundAction(f, p)) return false;
      // Brace held from before (through a knockdown, say) guards too, but with no Perfect Brace window.
      if ((b & B_BRACE) !== 0) {
        toState(me, St.GUARD, BRACE_FRAMES + 1);
        me.vx = 0;
        me.walk = 0;
        return false;
      }
      // A jump needs a press (buffered like any other): holding Up after a float does not jump again.
      if (me.bufU > 0) {
        me.bufU = 0;
        toState(me, St.PREJUMP, 1);
        me.walk = 0;
        me.vx = 0;
        return false;
      }
      const dir = ((b & B_RIGHT) !== 0 ? 1 : 0) - ((b & B_LEFT) !== 0 ? 1 : 0);
      me.walk = dir === 0 ? 0 : dir * me.face;
      me.vx = dir === 0 ? 0 : dir * (dir === me.face ? def.walkForward : def.walkBack);
      return false;
    }
    case St.PREJUMP: {
      if (me.t <= PREJUMP_FRAMES) return false;
      const dir = ((b & B_RIGHT) !== 0 ? 1 : 0) - ((b & B_LEFT) !== 0 ? 1 : 0);
      toState(me, St.AIR, 1);
      me.vy = def.jumpSpeed;
      me.vx = dir * def.jumpDrift;
      me.airActs = 0;
      me.bufU = 0;
      emit(f, Ev.JUMP, p, 0);
      return false;
    }
    case St.AIR: {
      if (!live) return false;
      if (me.airActs === 0 && (me.bufH > 0 || me.bufL > 0)) {
        if (foe.x !== me.x) me.face = foe.x > me.x ? 1 : -1;
        if (me.bufH > 0) {
          start(f, p, Slot.AH, 0);
          return false;
        }
        if (me.bufL > 0) {
          start(f, p, Slot.AL, 0);
          return false;
        }
      }
      if ((pressed & B_UP) !== 0 && me.airJumps > 0 && me.t > 5) {
        const dir = ((b & B_RIGHT) !== 0 ? 1 : 0) - ((b & B_LEFT) !== 0 ? 1 : 0);
        me.airJumps--;
        me.bufU = 0;
        // A flutter, not a second full jump: the ceiling is low so that every jump fits the smallest view.
        me.vy = (def.jumpSpeed * 3) >> 3;
        me.vx = dir * def.jumpDrift;
        me.t = 1;
        me.airActs = 0;
        emit(f, Ev.JUMP, p, 1);
        return false;
      }
      if ((b & B_UP) !== 0 && me.vy < 0 && me.floatT > 0) {
        me.floatT--;
        me.vy += def.gravity - FLOAT_GRAVITY;
        if (me.vy < -FLOAT_FALL) me.vy = -FLOAT_FALL;
      }
      return false;
    }
    case St.ATTACK: {
      const m = def.moves[me.slot]!;
      if (me.touched === 3) {
        // A throw that connected: hold, slam, recover.
        me.vx = 0;
        if (me.t === THROW_HOLD) slam(f, p, m);
        if (me.t > THROW_HOLD + THROW_AFTER) {
          toStand(me);
          return true;
        }
        return false;
      }
      if (live) {
        if (karaChord(f, p, pressed)) return false;
        if ((me.touched === 1 || me.touched === 2) && m.cancel !== 0 && cancelInto(f, p, m)) return false;
        if ((m.flags & F_FREE_CANCEL) !== 0 && me.t >= m.freeCancelAt && !airborne(me)) {
          if (foe.x !== me.x) me.face = foe.x > me.x ? 1 : -1;
          if (groundAction(f, p)) return false;
        }
      }
      if (m.rise !== undefined && me.t === m.rise[0]) {
        me.vy = m.rise[1];
        me.aerial = 1;
      }
      if (m.drive !== undefined && me.t >= m.drive[0] && me.t <= m.drive[1]) me.vx = me.face * m.drive[2];
      else if (me.aerial === 0) me.vx = 0;
      if (m.shot !== undefined && me.t === m.startup + 1) spawnShot(f, p, m);
      if (me.t > moveTotal(m)) {
        if (!airborne(me)) {
          toStand(me);
          return true;
        }
        // An air normal that ran out falls freely; a rising special stays committed until it lands.
        if (m.rise === undefined) toState(me, St.AIR, 1);
      }
      return false;
    }
    case St.GUARD: {
      me.vx = 0;
      if (foe.x !== me.x) me.face = foe.x > me.x ? 1 : -1;
      if (live && karaChord(f, p, pressed)) return false;
      if (me.t > BRACE_FRAMES && ((b & B_BRACE) === 0 || !live)) {
        toState(me, St.GUARDREC, 1);
        me.stun = BRACE_RECOVERY - 1;
      }
      return false;
    }
    case St.GUARDSTUN: {
      if (me.stun > 0) {
        me.stun--;
        return false;
      }
      me.throwProt = THROW_PROTECT;
      if (live && me.bufB > 0) {
        // A fresh press during the stun is a fresh Brace, with its own Perfect window.
        me.bufB = 0;
        toState(me, St.GUARD, 1);
        return false;
      }
      if (live && (b & B_BRACE) !== 0) {
        toState(me, St.GUARD, BRACE_FRAMES + 1);
        return false;
      }
      toStand(me);
      return true;
    }
    case St.HITSTUN: {
      if (live && burst(f, p)) return false;
      if (me.stun > 0) {
        me.stun--;
        return false;
      }
      me.throwProt = THROW_PROTECT;
      toStand(me);
      return true;
    }
    case St.AIRHIT: {
      if (live && burst(f, p)) return false;
      return false;
    }
    case St.KNOCKDOWN: {
      me.vx = 0;
      if (me.hp <= 0) {
        toState(me, St.KO, 1);
        return false;
      }
      if (me.stun > 0) {
        me.stun--;
        return false;
      }
      toState(me, St.GETUP, 1);
      me.stun = GETUP_FRAMES - 1;
      return false;
    }
    case St.GETUP: {
      if (me.stun > 0) {
        me.stun--;
        return false;
      }
      me.throwProt = THROW_PROTECT;
      toStand(me);
      return true;
    }
    case St.THROWN: {
      // The thrower's slam ends it; if the thrower is gone for any reason, fall.
      if (foe.st !== St.ATTACK || foe.touched !== 3) {
        toState(me, St.AIRHIT, 1);
        me.vy = KNOCKDOWN_POP;
      }
      return false;
    }
    case St.GUARDREC:
    case St.PARRIED:
    case St.LAND: {
      me.vx = 0;
      if (me.stun > 0) {
        me.stun--;
        return false;
      }
      if (airborne(me)) return false;
      toStand(me);
      return true;
    }
    default:
      return false;
  }
}

/** Feather Burst: Special + Brace while being hit, for two bars. */
function burst(f: Fight, p: number): boolean {
  const me = f.p[p]!;
  if (!chord(me.bufS, me.bufB) || me.meter < COST_BURST) return false;
  const wasAir = airborne(me);
  start(f, p, Slot.BURST, 0);
  me.aerial = wasAir ? 1 : 0;
  me.kb = 0;
  me.vx = 0;
  if (wasAir && me.vy < 0) me.vy = 0;
  me.combo = 0;
  me.juggle = 0;
  emit(f, Ev.BURST, p, 0);
  return true;
}

function control(f: Fight, p: number, b: number, pressed: number, live: boolean): void {
  const me = f.p[p]!;
  if (me.t < T_MAX) me.t++;
  if (me.throwProt > 0) me.throwProt--;
  if (me.rehitT > 0) me.rehitT--;
  for (let pass = 0; pass < 4; pass++) if (!advance(f, p, b, pressed, live)) break;
}

// ─── Movement ────────────────────────────────────────────────────────────────────────────────────

function land(f: Fight, p: number): void {
  const me = f.p[p]!;
  const def = defOf(f, p);
  me.y = 0;
  me.vy = 0;
  me.airJumps = def.airJumps;
  me.floatT = def.floatFrames;
  me.airActs = 0;
  if (me.st === St.AIRHIT) {
    toState(me, St.KNOCKDOWN, 0);
    me.stun = KNOCKDOWN_FRAMES;
    me.vx = 0;
    me.kb >>= 1;
    mark(f, Fx.SPLASH, me.x, 0, me.face);
    emit(f, Ev.DOWN, p, 0);
    return;
  }
  if (me.st === St.PARRIED) {
    me.vx = 0;
    return;
  }
  const m = moveOf(def, me);
  const stuck = m !== undefined ? m.landing : LAND_FRAMES;
  toState(me, St.LAND, 0);
  me.aerial = 0;
  me.stun = stuck;
  me.vx = 0;
  mark(f, Fx.DUST, me.x, 0, me.face);
  emit(f, Ev.LAND, p, 0);
}

function physics(f: Fight, p: number): void {
  const me = f.p[p]!;
  if (me.st === St.THROWN) return;
  if (me.kb !== 0) {
    me.x += me.kb;
    const fade = Math.max(KNOCKBACK_FRICTION, Math.abs(me.kb) >> 3);
    me.kb = me.kb > 0 ? Math.max(0, me.kb - fade) : Math.min(0, me.kb + fade);
  }
  me.x += me.vx;
  if (!airborne(me)) return;
  me.y += me.vy;
  me.vy -= defOf(f, p).gravity;
  if (me.y > CEILING) {
    me.y = CEILING;
    if (me.vy > 0) me.vy = 0;
  }
  if (me.y <= 0) land(f, p);
}

/** True when the fighter's body takes part in pushing (not lying down, held or passing through). */
function solid(f: Fight, p: number): boolean {
  const me = f.p[p]!;
  if (me.st === St.KNOCKDOWN || me.st === St.GETUP || me.st === St.KO || me.st === St.THROWN) return false;
  const m = moveOf(defOf(f, p), me);
  if (m !== undefined && (m.flags & F_THROUGH) !== 0 && m.drive !== undefined && me.t >= m.drive[0] && me.t <= m.drive[1]) return false;
  return true;
}

/** Bodies push apart, stay on the stage and within MAX_SEPARATION; a held fighter is carried. */
function separate(f: Fight, x0: number, x1: number): void {
  const a = f.p[0]!;
  const b = f.p[1]!;
  const da = defOf(f, 0);
  const db = defOf(f, 1);
  const lo = STAGE_EDGE;
  const hi = stageOf(f).width * SUB - STAGE_EDGE;
  if (a.st === St.THROWN) {
    a.x = b.x + b.face * (da.halfWidth + db.halfWidth) * SUB;
    a.y = 0;
  } else if (b.st === St.THROWN) {
    b.x = a.x + a.face * (da.halfWidth + db.halfWidth) * SUB;
    b.y = 0;
  } else if (solid(f, 0) && solid(f, 1) && a.y < PUSH_HEIGHT + b.y && b.y < PUSH_HEIGHT + a.y) {
    const need = (da.halfWidth + db.halfWidth) * SUB;
    const dx = b.x - a.x;
    const gap = Math.abs(dx);
    if (gap < need) {
      // Seat 0 goes left when they stand on the very same spot.
      const side = dx >= 0 ? 1 : -1;
      const push = need - gap;
      const half = push >> 1;
      a.x -= side * half;
      b.x += side * (push - half);
    }
  }
  // The stage's ends. What one fighter cannot give, the other gives.
  for (let pass = 0; pass < 2; pass++) {
    const me = pass === 0 ? a : b;
    const other = pass === 0 ? b : a;
    let moved = 0;
    if (me.x < lo) {
      moved = lo - me.x;
      me.x = lo;
    } else if (me.x > hi) {
      moved = hi - me.x;
      me.x = hi;
    }
    if (moved !== 0 && solid(f, 0) && solid(f, 1) && me.st !== St.THROWN && other.st !== St.THROWN) {
      const need = (da.halfWidth + db.halfWidth) * SUB;
      if (Math.abs(other.x - me.x) < need && a.y < PUSH_HEIGHT + b.y && b.y < PUSH_HEIGHT + a.y) {
        other.x = me.x + (moved > 0 ? need : -need);
        if (other.x < lo) other.x = lo;
        if (other.x > hi) other.x = hi;
      }
    }
  }
  // Never further apart than the smallest view shows: whoever walked away this frame gives way first.
  let excess = Math.abs(b.x - a.x) - MAX_SEPARATION;
  if (excess > 0) {
    const side = b.x >= a.x ? 1 : -1;
    const outA = Math.max(0, (x0 - a.x) * side);
    const backA = Math.min(outA, excess);
    a.x += side * backA;
    excess -= backA;
    const outB = Math.max(0, (b.x - x1) * side);
    const backB = Math.min(outB, excess);
    b.x -= side * backB;
    excess -= backB;
    if (excess > 0) {
      const half = excess >> 1;
      a.x += side * half;
      b.x -= side * (excess - half);
    }
  }
}

// ─── Shots ───────────────────────────────────────────────────────────────────────────────────────

function spawnShot(f: Fight, p: number, m: MoveDef): void {
  const me = f.p[p]!;
  const foe = f.p[1 - p]!;
  const s = f.shot[p]!;
  const d = m.shot!;
  s.live = 1;
  s.slot = me.slot;
  s.hits = d.hits;
  s.life = d.life;
  s.rehitT = 0;
  if (d.rain === true) {
    // The rain falls where the opponent stands when it is called.
    s.x = foe.x;
    s.y = d.size[1] * SUB;
    s.vx = 0;
  } else {
    s.x = me.x + me.face * d.at[0] * SUB;
    s.y = me.y + d.at[1] * SUB;
    s.vx = me.face * d.speed;
  }
  emit(f, Ev.SHOT, p, 0);
}

function moveShots(f: Fight): void {
  const width = stageOf(f).width * SUB;
  for (let p = 0; p < 2; p++) {
    const s = f.shot[p]!;
    if (s.live === 0) continue;
    if (s.rehitT > 0) s.rehitT--;
    s.x += s.vx;
    if (--s.life <= 0 || s.x < -8 * SUB || s.x > width + 8 * SUB) s.live = 0;
  }
  const a = f.shot[0]!;
  const b = f.shot[1]!;
  if (a.live === 0 || b.live === 0) return;
  const sa = defOf(f, 0).moves[a.slot]!.shot!;
  const sb = defOf(f, 1).moves[b.slot]!.shot!;
  if (sa.rain === true || sb.rain === true) return;
  if (Math.abs(a.x - b.x) <= (sa.size[0] + sb.size[0]) * SUB && Math.abs(a.y - b.y) <= (sa.size[1] + sb.size[1]) * SUB) {
    mark(f, Fx.GUARD, (a.x + b.x) >> 1, (a.y + b.y) >> 1, 1);
    a.live = 0;
    b.live = 0;
  }
}

// ─── Hits ────────────────────────────────────────────────────────────────────────────────────────

/** Outcomes of one strike or shot against the fighter it touched. */
const O_HIT = 1;
const O_COUNTER = 2;
const O_GUARD = 3;
const O_PERFECT = 4;
const O_ARMOR = 5;
const O_PARRY = 6;

/** A fighter no strike or shot can touch right now. */
function untouchable(f: Fight, p: number): boolean {
  const me = f.p[p]!;
  switch (me.st) {
    case St.KNOCKDOWN:
    case St.GETUP:
    case St.THROWN:
    case St.KO:
    case St.WIN:
      return true;
    case St.AIRHIT:
      return me.juggle >= MAX_JUGGLE;
    case St.ATTACK: {
      if (me.touched === 3) return true;
      const m = defOf(f, p).moves[me.slot]!;
      return m.invuln !== undefined && me.t >= m.invuln[0] && me.t <= m.invuln[1];
    }
    default:
      return false;
  }
}

/** How fighter `d` takes a strike (`shot`: a projectile) of move `m`, judged before anything lands. */
function outcome(f: Fight, d: number, m: MoveDef, shot: boolean): number {
  const me = f.p[d]!;
  const blockable = (m.flags & F_UNBLOCKABLE) === 0;
  if (me.st === St.ATTACK) {
    const mine = defOf(f, d).moves[me.slot]!;
    const inActive = me.t > mine.startup && me.t <= mine.startup + mine.active;
    if ((mine.flags & F_PARRY) !== 0 && inActive && blockable) return shot ? O_PERFECT : O_PARRY;
    if (mine.armor !== undefined && me.armor > 0 && me.t >= mine.armor[0] && me.t <= mine.armor[1]) return O_ARMOR;
    return me.t <= mine.startup + mine.active ? O_COUNTER : O_HIT;
  }
  if (blockable && me.st === St.GUARD) return me.t <= PERFECT_FRAMES ? O_PERFECT : O_GUARD;
  if (blockable && me.st === St.GUARDSTUN) return O_GUARD;
  return me.st === St.PREJUMP ? O_COUNTER : O_HIT;
}

/** True when the boxes of a strike and a body overlap. */
function strikes(f: Fight, a: number, m: MoveDef): boolean {
  const me = f.p[a]!;
  const foe = f.p[1 - a]!;
  const fd = defOf(f, 1 - a);
  const box = m.box!;
  const xa = me.x + me.face * box[0] * SUB;
  const xb = me.x + me.face * box[1] * SUB;
  const left = Math.min(xa, xb);
  const right = Math.max(xa, xb);
  const hw = (fd.halfWidth + 1) * SUB;
  if (right < foe.x - hw || left > foe.x + hw) return false;
  return me.y + box[3] * SUB >= foe.y && me.y + box[2] * SUB <= foe.y + fd.height * SUB;
}

/** Health lost to `damage` after combo scaling, a counter hit and the victim's build. */
function damageOf(f: Fight, d: number, damage: number, counter: boolean): number {
  const me = f.p[d]!;
  let v = pct(damage, COMBO_SCALE[Math.min(me.combo, COMBO_SCALE.length - 1)]!);
  if (counter) v = pct(v, COUNTER_DAMAGE_PCT);
  v = pct(v, defOf(f, d).guts);
  return v < 1 ? 1 : v;
}

/** Applies one judged strike or shot. `dir` is the way the victim is pushed. */
function applyStrike(f: Fight, a: number, m: MoveDef, how: number, shot: boolean, last: boolean, dir: number, atX: number, atY: number): void {
  const att = f.p[a]!;
  const d = 1 - a;
  const vic = f.p[d]!;
  const vicAir = airborne(vic);
  const attAir = airborne(att);
  const width = stageOf(f).width * SUB;
  const cornered = vic.x <= STAGE_EDGE + SUB || vic.x >= width - STAGE_EDGE - SUB;
  switch (how) {
    case O_HIT:
    case O_COUNTER: {
      const counter = how === O_COUNTER;
      const dmg = damageOf(f, d, m.damage, counter);
      vic.hp -= dmg;
      if (vic.combo < 99) vic.combo++;
      att.hitsLanded++;
      att.damageDealt += landed(dmg, vic.hp);
      if (vic.combo > att.maxCombo) att.maxCombo = vic.combo;
      addMeter(att, pct(dmg, METER_HIT_PCT) + m.meter);
      addMeter(vic, pct(dmg, METER_TAKEN_PCT));
      const floor = (m.flags & F_KNOCKDOWN) !== 0 && last;
      if (vicAir || (m.flags & F_LAUNCH) !== 0 || floor || vic.hp <= 0) {
        if (vicAir || vic.st === St.AIRHIT) vic.juggle++;
        toState(vic, St.AIRHIT, 0);
        vic.vy = m.launch > 0 ? m.launch : KNOCKDOWN_POP;
        vic.vx = 0;
      } else {
        toState(vic, St.HITSTUN, 0);
        vic.stun = m.hitstun + (counter ? COUNTER_STUN : 0);
        vic.vx = 0;
      }
      vic.kb = (dir * m.pushHit) | 0;
      if (cornered && !shot && !attAir) att.kb = (-dir * (m.pushHit >> 1)) | 0;
      const heavy = counter || m.damage >= 80;
      f.hitstop = Math.max(f.hitstop, heavy ? HITSTOP_HEAVY : HITSTOP_LIGHT);
      mark(f, heavy ? Fx.BIG_HIT : Fx.HIT, atX, atY, dir);
      if (heavy) mark(f, Fx.FEATHERS, vic.x, vic.y + 10 * SUB, dir);
      if (counter) {
        att.counters++;
        raise(f, Banner.COUNTER, a);
      }
      if (!shot && att.st === St.ATTACK) att.touched = 2;
      emit(f, Ev.HIT, a, counter ? 2 : heavy ? 1 : 0);
      break;
    }
    case O_GUARD: {
      const chip = (m.flags & F_SPECIAL) !== 0 ? Math.max(1, pct(m.damage, CHIP_PCT)) : 0;
      vic.hp -= chip;
      addMeter(att, pct(m.damage, METER_GUARDED_PCT));
      addMeter(vic, pct(m.damage, METER_GUARDING_PCT));
      toState(vic, St.GUARDSTUN, 0);
      vic.stun = m.guardStun;
      vic.kb = (dir * m.pushGuard) | 0;
      if (cornered && !shot && !attAir) att.kb = (-dir * (m.pushGuard >> 1)) | 0;
      f.hitstop = Math.max(f.hitstop, HITSTOP_GUARD);
      mark(f, Fx.GUARD, atX, atY, dir);
      if (!shot && att.st === St.ATTACK) att.touched = 1;
      emit(f, Ev.GUARD, d, 0);
      break;
    }
    case O_PERFECT: {
      addMeter(vic, PERFECT_METER);
      vic.perfects++;
      if (vic.st === St.GUARD) {
        toStand(vic);
        vic.t = 0;
      }
      if (!shot) {
        toState(att, St.PARRIED, 0);
        att.stun = PARRIED_FRAMES;
        att.kb = -dir * 200;
        att.vx = 0;
        if (attAir) att.vy = 260;
      }
      f.hitstop = Math.max(f.hitstop, HITSTOP_HEAVY);
      mark(f, Fx.PERFECT, atX, atY, dir);
      raise(f, Banner.PERFECT, d);
      emit(f, Ev.PERFECT, d, 0);
      break;
    }
    case O_ARMOR: {
      const dmg = Math.max(1, damageOf(f, d, m.damage, false) >> 1);
      vic.hp -= dmg;
      if (vic.armor > 0) vic.armor--;
      att.damageDealt += landed(dmg, vic.hp);
      addMeter(att, pct(dmg, METER_HIT_PCT));
      addMeter(vic, pct(dmg, METER_TAKEN_PCT));
      f.hitstop = Math.max(f.hitstop, HITSTOP_LIGHT);
      mark(f, Fx.ARMOR, atX, atY, dir);
      raise(f, Banner.ARMOR, d);
      if (!shot && att.st === St.ATTACK) att.touched = 1;
      emit(f, Ev.ARMOR, d, 0);
      break;
    }
    case O_PARRY: {
      // The stance turns the strike around: the attacker takes the stance's damage and goes down.
      const stance = defOf(f, d).moves[vic.slot]!;
      const dmg = Math.max(1, pct(stance.damage, defOf(f, a).guts));
      att.hp -= dmg;
      vic.hitsLanded++;
      vic.damageDealt += landed(dmg, att.hp);
      vic.counters++;
      addMeter(vic, pct(dmg, METER_HIT_PCT));
      addMeter(att, pct(dmg, METER_TAKEN_PCT));
      toState(att, St.AIRHIT, 0);
      att.vy = KNOCKDOWN_POP;
      att.vx = 0;
      att.kb = (-dir * stance.pushHit) | 0;
      vic.touched = 2;
      vic.t = Math.max(vic.t, moveTotal(stance) - 10);
      f.hitstop = Math.max(f.hitstop, HITSTOP_HEAVY);
      mark(f, Fx.BIG_HIT, atX, atY, -dir);
      mark(f, Fx.FEATHERS, att.x, att.y + 10 * SUB, -dir);
      raise(f, Banner.COUNTER, d);
      emit(f, Ev.PARRY, d, 0);
      break;
    }
  }
}

/** True when `d` can be thrown right now. */
function throwable(f: Fight, d: number): boolean {
  const me = f.p[d]!;
  if (airborne(me) || me.throwProt > 0) return false;
  switch (me.st) {
    case St.STAND:
    case St.GUARD:
    case St.GUARDREC:
    case St.LAND:
    case St.PARRIED:
      return true;
    case St.ATTACK: {
      if (me.touched === 3) return false;
      const m = defOf(f, d).moves[me.slot]!;
      return !(m.invuln !== undefined && me.t >= m.invuln[0] && me.t <= m.invuln[1]);
    }
    default:
      return false;
  }
}

/** The throw (or burst) of `a` reaches the other fighter this frame. */
function reaches(f: Fight, a: number, m: MoveDef): boolean {
  const me = f.p[a]!;
  const foe = f.p[1 - a]!;
  const gap = Math.abs(foe.x - me.x);
  const reach = (defOf(f, a).halfWidth + defOf(f, 1 - a).halfWidth + m.range) * SUB;
  if (gap > reach) return false;
  if ((m.flags & F_BOTH_SIDES) !== 0) return true;
  return gap === 0 || (foe.x > me.x ? 1 : -1) === me.face;
}

/**
 * The part of a hit's `dmg` that took health, given the victim's health after it: the overkill of a
 * finishing blow is not damage dealt (the result card's Damage never passes the health there was).
 */
function landed(dmg: number, hpAfter: number): number {
  return Math.max(0, dmg + Math.min(0, hpAfter));
}

/** The thrower lets go: damage, and the victim flies. */
function slam(f: Fight, p: number, m: MoveDef): void {
  const me = f.p[p]!;
  const vic = f.p[1 - p]!;
  if (vic.st !== St.THROWN) return;
  const dmg = Math.max(1, pct(m.damage, defOf(f, 1 - p).guts));
  vic.hp -= dmg;
  me.hitsLanded++;
  me.damageDealt += landed(dmg, vic.hp);
  addMeter(me, pct(dmg, METER_HIT_PCT));
  addMeter(vic, pct(dmg, METER_TAKEN_PCT));
  toState(vic, St.AIRHIT, 0);
  vic.vy = 380;
  vic.vx = 0;
  vic.kb = (me.face * m.pushHit) | 0;
  vic.juggle = MAX_JUGGLE;
  f.hitstop = Math.max(f.hitstop, HITSTOP_HEAVY);
  mark(f, Fx.BIG_HIT, vic.x, 8 * SUB, me.face);
  mark(f, Fx.FEATHERS, vic.x, 10 * SUB, me.face);
  emit(f, Ev.SLAM, p, 0);
}

/** Judges and applies everything that connects this frame. */
function resolve(f: Fight): void {
  // 1. Judge strikes and shots against the state before any of them lands.
  const strikeHow = [0, 0];
  const shotHow = [0, 0];
  const strikeMove: (MoveDef | undefined)[] = [undefined, undefined];
  for (let a = 0; a < 2; a++) {
    const me = f.p[a]!;
    const d = 1 - a;
    const safe = untouchable(f, d);
    if (me.st === St.ATTACK && me.touched !== 3) {
      const m = defOf(f, a).moves[me.slot]!;
      const isStrike = m.box !== undefined && (m.flags & (F_NO_HIT | F_THROW | F_PARRY | F_BURST)) === 0;
      if (isStrike && !safe && me.t > m.startup && me.t <= m.startup + m.active && me.hitsDone < m.hits && me.rehitT === 0 && strikes(f, a, m)) {
        strikeHow[a] = outcome(f, d, m, false);
        strikeMove[a] = m;
      }
    }
    const s = f.shot[a]!;
    if (s.live !== 0 && s.rehitT === 0 && !safe) {
      const m = defOf(f, a).moves[s.slot]!;
      const size = m.shot!.size;
      const foe = f.p[d]!;
      const fd = defOf(f, d);
      const hw = (fd.halfWidth + 1 + size[0]) * SUB;
      if (Math.abs(s.x - foe.x) <= hw && s.y + size[1] * SUB >= foe.y && s.y - size[1] * SUB <= foe.y + fd.height * SUB) {
        shotHow[a] = outcome(f, d, m, true);
      }
    }
  }
  // 2. Judge throws and bursts. A thrower who is struck this frame throws nothing.
  const grabs = [false, false];
  const bursts = [false, false];
  for (let a = 0; a < 2; a++) {
    const me = f.p[a]!;
    if (me.st !== St.ATTACK || me.touched !== 0 || me.hitsDone !== 0) continue;
    const m = defOf(f, a).moves[me.slot]!;
    if (me.t <= m.startup || me.t > m.startup + m.active) continue;
    const struck = strikeHow[1 - a] === O_HIT || strikeHow[1 - a] === O_COUNTER || shotHow[1 - a] === O_HIT || shotHow[1 - a] === O_COUNTER;
    if ((m.flags & F_THROW) !== 0) grabs[a] = !struck && throwable(f, 1 - a) && reaches(f, a, m);
    else if ((m.flags & F_BURST) !== 0) bursts[a] = !untouchable(f, 1 - a) && reaches(f, a, m);
  }
  // 3. Apply the strikes, then the shots.
  for (let a = 0; a < 2; a++) {
    const m = strikeMove[a];
    if (m === undefined) continue;
    const me = f.p[a]!;
    const foe = f.p[1 - a]!;
    const dir = foe.x > me.x ? 1 : foe.x < me.x ? -1 : me.face;
    const last = me.hitsDone + 1 >= m.hits;
    me.hitsDone++;
    me.rehitT = m.rehit;
    applyStrike(f, a, m, strikeHow[a]!, false, last, dir, (me.x + foe.x) >> 1, me.y + ((m.box![2] + m.box![3]) >> 1) * SUB);
  }
  for (let a = 0; a < 2; a++) {
    const me = f.p[a]!;
    const foe = f.p[1 - a]!;
    const sh = shotHow[a]!;
    if (sh !== 0) {
      const s = f.shot[a]!;
      const m = defOf(f, a).moves[s.slot]!;
      const dir = s.vx > 0 ? 1 : s.vx < 0 ? -1 : foe.x >= me.x ? 1 : -1;
      const last = s.hits <= 1;
      applyStrike(f, a, m, sh, true, last, dir, s.vx === 0 ? foe.x : s.x, s.vx === 0 ? foe.y + 8 * SUB : s.y);
      s.hits--;
      s.rehitT = m.shot!.rehit;
      if (s.hits <= 0 || sh === O_PERFECT) s.live = 0;
    }
  }
  // 4. Apply the throws: two at once cancel out.
  if (grabs[0]! && grabs[1]!) {
    for (let a = 0; a < 2; a++) {
      const me = f.p[a]!;
      toState(me, St.GUARDREC, 0);
      me.stun = TECH_FRAMES;
      me.kb = (a === 0 ? -1 : 1) * (f.p[1]!.x >= f.p[0]!.x ? 1 : -1) * 320;
    }
    raise(f, Banner.TECH, 0);
    emit(f, Ev.TECH, 0, 0);
  } else {
    for (let a = 0; a < 2; a++) {
      if (!grabs[a]!) continue;
      const me = f.p[a]!;
      const vic = f.p[1 - a]!;
      me.touched = 3;
      me.t = 0;
      me.throwsLanded++;
      toState(vic, St.THROWN, 0);
      vic.stun = THROW_HOLD;
      vic.vx = 0;
      vic.vy = 0;
      vic.kb = 0;
      vic.y = 0;
      emit(f, Ev.GRAB, a, 0);
    }
  }
  // 5. The burst blows the other fighter away without damage.
  for (let a = 0; a < 2; a++) {
    if (!bursts[a]!) continue;
    const me = f.p[a]!;
    const vic = f.p[1 - a]!;
    const m = defOf(f, a).moves[me.slot]!;
    const dir = vic.x > me.x ? 1 : vic.x < me.x ? -1 : me.face;
    me.hitsDone = 1;
    toState(vic, St.AIRHIT, 0);
    vic.vy = m.launch;
    vic.vx = 0;
    vic.kb = (dir * m.pushHit) | 0;
    vic.juggle = MAX_JUGGLE;
    f.hitstop = Math.max(f.hitstop, HITSTOP_HEAVY);
    mark(f, Fx.BURST, me.x, me.y + 9 * SUB, dir);
    raise(f, Banner.BURST, a);
  }
}

// ─── Rounds ──────────────────────────────────────────────────────────────────────────────────────

function endRound(f: Fight, winner: number, timeUp: boolean): void {
  f.phase = Phase.KO;
  f.phaseT = 0;
  f.roundWinner = winner;
  f.timeUp = timeUp ? 1 : 0;
  f.shot[0]!.live = 0;
  f.shot[1]!.live = 0;
  if (winner === 2) {
    f.p[0]!.wins++;
    f.p[1]!.wins++;
  } else {
    f.p[winner]!.wins++;
  }
  emit(f, timeUp ? Ev.TIME_UP : Ev.KO, winner === 2 ? 0 : winner, winner);
}

function checkEnd(f: Fight): void {
  const a = f.p[0]!;
  const b = f.p[1]!;
  if (a.hp < 0) a.hp = 0;
  if (b.hp < 0) b.hp = 0;
  if (a.hp === 0 || b.hp === 0) {
    // Whoever is out goes down, wherever the last hit left them.
    for (let p = 0; p < 2; p++) {
      const me = f.p[p]!;
      if (me.hp > 0 || me.st === St.AIRHIT || me.st === St.KNOCKDOWN || me.st === St.THROWN) continue;
      toState(me, St.AIRHIT, 0);
      me.vy = KNOCKDOWN_POP;
    }
    endRound(f, a.hp === 0 && b.hp === 0 ? 2 : a.hp === 0 ? 1 : 0, false);
    return;
  }
  if (f.timer <= 0) endRound(f, a.hp === b.hp ? 2 : a.hp > b.hp ? 0 : 1, true);
}

function afterRound(f: Fight): void {
  const a = f.p[0]!.wins >= ROUNDS_TO_WIN;
  const b = f.p[1]!.wins >= ROUNDS_TO_WIN;
  if (a || b) {
    f.phase = Phase.MATCH_END;
    f.phaseT = 0;
    f.winner = a && b ? 2 : a ? 0 : 1;
    emit(f, Ev.MATCH, 0, f.winner);
    return;
  }
  f.round++;
  placeForRound(f);
  f.phase = Phase.INTRO;
  f.phaseT = 0;
}

function fightFrame(f: Fight, b0: number, b1: number, live: boolean): void {
  const a = f.p[0]!;
  const b = f.p[1]!;
  if (f.freeze > 0 || f.hitstop > 0) {
    if (f.freeze > 0) f.freeze--;
    else f.hitstop--;
    buffer(a, b0, false);
    buffer(b, b1, false);
    return;
  }
  const pressed0 = buffer(a, b0, true);
  const pressed1 = buffer(b, b1, true);
  if (live) f.timer--;
  control(f, 0, b0, pressed0, live);
  control(f, 1, b1, pressed1, live);
  const x0 = a.x;
  const x1 = b.x;
  physics(f, 0);
  physics(f, 1);
  separate(f, x0, x1);
  moveShots(f);
  if (live) {
    resolve(f);
    checkEnd(f);
  } else {
    if (a.hp < 0) a.hp = 0;
    if (b.hp < 0) b.hp = 0;
  }
}

/** Advances the match by one frame. `b0` and `b1` are the two players' buttons (data.ts `B_*`). */
export function stepFight(f: Fight, b0: number, b1: number): void {
  f.ev.length = 0;
  f.frame++;
  ageMarks(f);
  switch (f.phase) {
    case Phase.INTRO:
      f.phaseT++;
      if (f.phaseT === 1) emit(f, Ev.ROUND, 0, f.round);
      if (f.phaseT === INTRO_FIGHT_AT) emit(f, Ev.FIGHT, 0, 0);
      // Buttons held through the intro are not presses when the round opens.
      f.p[0]!.prev = b0 & 0xff;
      f.p[1]!.prev = b1 & 0xff;
      if (f.phaseT >= INTRO_FRAMES) {
        f.phase = Phase.FIGHT;
        f.phaseT = 0;
      }
      break;
    case Phase.FIGHT:
      f.phaseT++;
      fightFrame(f, b0 & 0xff, b1 & 0xff, true);
      break;
    case Phase.KO:
      f.phaseT++;
      fightFrame(f, 0, 0, false);
      if (f.phaseT >= KO_FRAMES) afterRound(f);
      break;
    default:
      if (f.phaseT < T_MAX) f.phaseT++;
      fightFrame(f, 0, 0, false);
      break;
  }
  think(f, 0);
  think(f, 1);
  observe(f);
}

/** True once the match has a result. */
export function fightOver(f: Fight): boolean {
  return f.phase === Phase.MATCH_END;
}
