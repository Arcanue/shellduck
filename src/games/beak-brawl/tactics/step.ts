/**
 * A Tactics match frame by frame: the round call, planning against the clock, the reveal, the beat
 * acted out by the fighters' own sprites, the KO and the end. The fight (state.ts `Fight`) is the
 * stage it plays on: this file moves its fighters, poses and marks so the Versus renderer draws the
 * beat, and keeps its phase, clock and banners in step, so the HUD, the round calls and the result
 * card work as they do in Versus.
 *
 * Everything runs on the step count: the planning clock is frames, never wall time.
 */

import { MAX_HEALTH, Phase, SUB, STAGE_EDGE, St, Slot } from '../data.js';
import { BANNER_FRAMES, Banner, Ev, FX_FIELDS, FX_LIFE, FX_MAX, Fx, defOf, stageOf, type Fight, type Fighter } from '../state.js';
import { afterRound, botChoice, botLockAt, emit, endRound, land, lockIn, outcomeOf, readyToReveal, reveal, roundResult, startPlanning, timeUp } from './match.js';
import { BAR, Band, Fate, Kind, METER_CAP, Opt, actOf, type Act } from './rules.js';
import { ACT_FRAMES, IMPACT, INTRO_FIGHT_AT, INTRO_FRAMES, KO_FRAMES, Last, PLAN_FRAMES, REVEAL_FRAMES, TP, newTactics, type TacticsState } from './state.js';

/** Distance between the fighters' feet at each band, in world pixels. */
export const BAND_GAP: readonly number[] = Object.freeze([18, 32, 48]);
/** Frames after the impact in which the fighters settle at the new range. */
const SETTLE = 18;
/** Height of a Dodge's hop, in world pixels. */
const HOP = 9;

/** A fresh Tactics match on the fight `f` (just made by newFight): round 1, mid range. */
export function beginTactics(f: Fight, salt: number): TacticsState {
  const ts = newTactics();
  ts.salt = salt >>> 0;
  placeAt(ts, f, Band.MID);
  f.phase = Phase.INTRO;
  f.phaseT = 0;
  f.timer = PLAN_FRAMES;
  return ts;
}

/** Puts both fighters standing at `band`'s distance, centred on the stage. */
function placeAt(ts: TacticsState, f: Fight, band: number): void {
  const mid = (stageOf(f).width * SUB) >> 1;
  const gap = BAND_GAP[band]! * SUB;
  f.p[0].x = mid - (gap >> 1);
  f.p[1].x = mid + (gap >> 1);
  ts.from = [f.p[0].x, f.p[1].x];
  for (let p = 0; p < 2; p++) {
    const me = f.p[p]!;
    me.y = 0;
    me.vx = 0;
    me.vy = 0;
    me.face = p === 0 ? 1 : -1;
    stand(me);
    f.shot[p]!.live = 0;
  }
}

function stand(me: Fighter): void {
  me.st = St.STAND;
  me.t = 0;
  me.slot = -1;
  me.walk = 0;
  me.stun = 0;
}

function to(me: Fighter, st: number, t: number, slot = -1): void {
  me.st = st;
  me.t = t;
  me.slot = slot;
  me.walk = 0;
}

/** Adds a mark (a spark, a guard wall, feathers) at world pixel (x, y). */
function mark(f: Fight, kind: number, x: number, y: number, dir: number): void {
  let at = -1;
  let oldest = -1;
  for (let i = 0; i < FX_MAX; i++) {
    const o = i * FX_FIELDS;
    if (f.fx[o] === 0) {
      at = i;
      break;
    }
    if (f.fx[o + 3]! > oldest) {
      oldest = f.fx[o + 3]!;
      at = i;
    }
  }
  const o = at * FX_FIELDS;
  f.fx[o] = kind;
  f.fx[o + 1] = x;
  f.fx[o + 2] = y;
  f.fx[o + 3] = 0;
  f.fx[o + 4] = dir;
}

function ageMarks(f: Fight): void {
  for (let i = 0; i < FX_MAX; i++) {
    const o = i * FX_FIELDS;
    const kind = f.fx[o]!;
    if (kind === 0) continue;
    f.fx[o + 3]!++;
    if (f.fx[o + 3]! >= (FX_LIFE[kind] ?? 10)) f.fx.fill(0, o, o + FX_FIELDS);
  }
  if (f.banner !== Banner.NONE && ++f.bannerT >= BANNER_FRAMES) {
    f.banner = Banner.NONE;
    f.bannerT = 0;
  }
}

function raise(f: Fight, banner: number, p: number): void {
  f.banner = banner;
  f.bannerT = 0;
  f.bannerP = p;
}

/** The acts of the last beat, rebuilt from what was written down at the reveal. */
export function lastActs(ts: TacticsState, f: Fight): [Act, Act] {
  const L = ts.last;
  const meterOf = (level: number): number => (level === 2 ? METER_CAP : level === 1 ? BAR : 0);
  return [actOf(L[Last.A]!, f.who[0], L[Last.BAND]!, meterOf(L[Last.LEVEL0]!)), actOf(L[Last.B]!, f.who[1], L[Last.BAND]!, meterOf(L[Last.LEVEL1]!))];
}

/** The Versus move slot that animates an act. */
function slotOf(f: Fight, p: number, act: Act): number {
  switch (act.opt) {
    case Opt.SL:
      return Slot.L;
    case Opt.SH:
      return Slot.H;
    case Opt.TH:
      return Slot.TH;
    case Opt.SP:
      return specialSlot(f, p, act);
    default:
      return -1;
  }
}

/** The slot of a fighter's special for the act (rules.ts SpecialDef.slot, by name). */
function specialSlot(f: Fight, p: number, act: Act): number {
  const moves = defOf(f, p).moves;
  const name = act.name.replace(/^(EX |Super )/, '');
  for (const slot of [Slot.SN, Slot.SF, Slot.SB, Slot.SD]) if (moves[slot]?.name === name) return slot;
  return Slot.SN;
}

/** Stage limits for feet, in sub-units. */
function limits(f: Fight): [number, number] {
  return [STAGE_EDGE, stageOf(f).width * SUB - STAGE_EDGE];
}

/** Moves the pair by `dx` sub-units each (or less) so neither leaves the stage. */
function keepOnStage(f: Fight, x0: number, x1: number): [number, number] {
  const [lo, hi] = limits(f);
  let a = x0;
  let b = x1;
  if (a < lo) {
    b += lo - a;
    a = lo;
  }
  if (b > hi) {
    a -= b - hi;
    b = hi;
  }
  return [Math.max(lo, a), Math.min(hi, b)];
}

/** Where the fighters stand at action frame `t` of the last beat. */
function positions(ts: TacticsState, f: Fight, acts: readonly [Act, Act], t: number): [number, number] {
  const L = ts.last;
  const [s0, s1] = ts.from;
  const start = s1 - s0;
  const contactGap = BAND_GAP[L[Last.CONTACT]!]! * SUB;
  const endGap = BAND_GAP[L[Last.AFTER]!]! * SUB;
  // Before the impact each fighter covers its share of the distance its travel closes.
  const w0 = Math.abs(acts[0].travel);
  const w1 = Math.abs(acts[1].travel);
  const close = start - contactGap;
  const share0 = w0 + w1 === 0 ? close >> 1 : Math.trunc((close * w0) / (w0 + w1));
  const c0 = s0 + share0;
  const c1 = s1 - (close - share0);
  if (t <= IMPACT) {
    const k = Math.min(IMPACT, t);
    return keepOnStage(f, s0 + Math.trunc(((c0 - s0) * k) / IMPACT), s1 + Math.trunc(((c1 - s1) * k) / IMPACT));
  }
  // After it: whoever was knocked back (or both) drifts to the new range.
  const more = endGap - contactGap;
  const hit0 = L[Last.DMG0]! > 0;
  const hit1 = L[Last.DMG1]! > 0;
  const back0 = hit0 && !hit1 ? more : hit1 && !hit0 ? 0 : more >> 1;
  const e0 = c0 - back0;
  const e1 = c1 + (more - back0);
  const k = Math.min(SETTLE, t - IMPACT);
  return keepOnStage(f, c0 + Math.trunc(((e0 - c0) * k) / SETTLE), c1 + Math.trunc(((e1 - c1) * k) / SETTLE));
}

/** Poses both fighters for action frame `t` of the last beat. */
function act(ts: TacticsState, f: Fight, t: number): void {
  const L = ts.last;
  const acts = lastActs(ts, f);
  const [x0, x1] = positions(ts, f, acts, t);
  const moving = t < IMPACT;
  for (let p = 0; p < 2; p++) {
    const me = f.p[p]!;
    const mine = acts[p]!;
    const fate = L[Last.FATE0 + p]!;
    const took = L[Last.DMG0 + p]! > 0;
    const before = p === 0 ? ts.from[0] : ts.from[1];
    me.x = p === 0 ? x0 : x1;
    me.y = 0;
    me.vy = 0;
    // Hit (armour aside): reel, or go down for a throw or a big hit, and get up.
    if (took && t >= IMPACT && fate !== Fate.ARMORED) {
      reel(me, fate, t, L[Last.DMG0 + p]!);
      continue;
    }
    if (mine.kind === Kind.BRACE) {
      if (t >= IMPACT - 10 && t < IMPACT + 14) to(me, fate === Fate.BLOCKED && t >= IMPACT ? St.GUARDSTUN : St.GUARD, t);
      else stand(me);
      continue;
    }
    if (mine.kind === Kind.DODGE) {
      const from = IMPACT - 12;
      const span = 22;
      if (t >= from && t < from + span) {
        const u = t - from;
        me.st = St.AIR;
        me.t = u + 1;
        me.slot = -1;
        me.walk = 0;
        me.y = Math.trunc((4 * HOP * SUB * u * (span - u)) / (span * span));
        me.vy = u < span >> 1 ? 1 : -1;
      } else walkOrStand(me, moving, before, p === 0 ? x0 : x1);
      continue;
    }
    if (mine.kind === Kind.MOVE || mine.kind === Kind.NONE) {
      walkOrStand(me, moving, before, p === 0 ? x0 : x1);
      continue;
    }
    // An attack: its move is timed so the first active frame falls on the impact.
    const slot = slotOf(f, p, mine);
    const m = defOf(f, p).moves[slot];
    if (m === undefined) {
      stand(me);
      continue;
    }
    const begin = IMPACT - m.startup;
    const total = m.startup + Math.max(1, m.active) + Math.min(m.recovery, 18);
    if (t === begin) emit(f, Ev.SWING, p);
    if (t >= begin && t < begin + total) to(me, St.ATTACK, t - begin + 1, slot);
    else walkOrStand(me, moving, before, p === 0 ? x0 : x1);
    // A crumb in flight.
    const shot = f.shot[p]!;
    if (mine.kind === Kind.SHOT && t >= IMPACT - 10 && t < IMPACT) {
      const dir = p === 0 ? 1 : -1;
      const from = me.x + dir * 10 * SUB;
      const target = f.p[1 - p]!.x;
      shot.live = 1;
      shot.slot = slot;
      shot.vx = dir * 400;
      shot.y = 10 * SUB;
      shot.x = from + Math.trunc(((target - from) * (t - (IMPACT - 10))) / 10);
    } else shot.live = 0;
  }
}

function walkOrStand(me: Fighter, moving: boolean, before: number, now: number): void {
  if (moving && now !== before) {
    me.st = St.STAND;
    me.slot = -1;
    me.t = 0;
    me.walk = (now - before) * me.face > 0 ? 1 : -1;
  } else stand(me);
}

function reel(me: Fighter, fate: number, t: number, damage: number): void {
  const u = t - IMPACT;
  const down = fate === Fate.THROWN || damage >= 100;
  if (fate === Fate.THROWN && u < 14) to(me, St.THROWN, u + 1);
  else if (down && u < 34) to(me, St.KNOCKDOWN, u + 1);
  else if (down && u < 42) to(me, St.GETUP, u - 33);
  else if (!down && u < 16) to(me, St.HITSTUN, u + 1);
  else stand(me);
  if (me.hp === 0 && u >= 14) to(me, St.KO, u + 1);
}

/** Sparks, walls, banners and the knockout's feathers, on the frame the blows land. */
function impact(ts: TacticsState, f: Fight): void {
  const L = ts.last;
  for (let p = 0; p < 2; p++) {
    const me = f.p[p]!;
    const fate = L[Last.FATE0 + p]!;
    const dmg = L[Last.DMG0 + p]!;
    const x = me.x >> 8;
    const dir = p === 0 ? -1 : 1;
    if (fate === Fate.BLOCKED) {
      mark(f, Fx.PERFECT, x + 4 * -dir, 11, dir);
      raise(f, Banner.PERFECT, p);
    } else if (fate === Fate.ARMORED) {
      mark(f, Fx.ARMOR, x, 11, dir);
      raise(f, Banner.ARMOR, p);
    } else if (fate === Fate.SLIPPED) {
      mark(f, Fx.DUST, x, 1, dir);
    } else if (fate === Fate.TECH) {
      mark(f, Fx.GUARD, x, 12, dir);
      if (p === 0) raise(f, Banner.TECH, 0);
    }
    if (dmg > 0) {
      mark(f, dmg >= 100 ? Fx.BIG_HIT : Fx.HIT, x, fate === Fate.THROWN ? 4 : 12, dir);
      if (fate === Fate.COUNTER || fate === Fate.PARRIED) raise(f, Banner.COUNTER, 1 - p);
      if (fate === Fate.THROWN) mark(f, Fx.DUST, x, 1, dir);
      if (me.hp === 0) mark(f, Fx.FEATHERS, x, 14, dir);
    }
  }
}

/**
 * One frame of a Tactics match. `bots` lists the seats the match itself plays (a picker preview
 * plays both; otherwise bots come in through `GameModule.bot` as inputs like any player).
 */
export function stepTactics(ts: TacticsState, f: Fight, bots: readonly [number, number] = [-1, -1]): void {
  f.ev.length = 0;
  f.frame++;
  ageMarks(f);
  ts.t++;
  switch (ts.phase) {
    case TP.INTRO:
      f.phase = Phase.INTRO;
      f.phaseT = ts.t;
      if (ts.t === 1) {
        emit(f, Ev.ROUND, 0, f.round);
        placeAt(ts, f, ts.band);
      }
      if (ts.t === INTRO_FIGHT_AT) emit(f, Ev.FIGHT, 0, 0);
      if (ts.t >= INTRO_FRAMES) {
        f.phase = Phase.FIGHT;
        f.phaseT = 0;
        startPlanning(ts);
      }
      break;
    case TP.PLAN: {
      f.phaseT++;
      if (ts.planLeft > 0) ts.planLeft--;
      f.timer = ts.planLeft;
      for (let seat = 0; seat < 2; seat++) {
        const level = bots[seat]!;
        if (level >= 0 && ts.choice[seat]! < 0 && ts.t >= botLockAt(ts, seat, level)) lockIn(ts, seat, botChoice(ts, f, seat, level));
      }
      if (ts.planLeft === 0) timeUp(ts);
      if (readyToReveal(ts)) {
        reveal(ts, f);
        ts.from = [f.p[0].x, f.p[1].x];
      }
      break;
    }
    case TP.REVEAL:
      f.phaseT++;
      if (ts.t >= REVEAL_FRAMES) {
        ts.phase = TP.ACT;
        ts.t = 0;
        act(ts, f, 0);
      }
      break;
    case TP.ACT: {
      f.phaseT++;
      if (ts.t === IMPACT) {
        // Picks, range and Bread are as they were at the reveal: the same outcome, from the state alone.
        land(ts, f, outcomeOf(ts, f));
        impact(ts, f);
      }
      act(ts, f, ts.t);
      if (ts.t >= ACT_FRAMES) {
        for (const me of f.p) if (me.hp > 0) stand(me);
        f.shot[0].live = 0;
        f.shot[1].live = 0;
        const r = roundResult(ts, f);
        if (r < 0) {
          ts.beat++;
          startPlanning(ts);
          ts.t = 0;
        } else {
          endRound(ts, f, r);
          f.phase = Phase.KO;
          f.phaseT = 0;
        }
      }
      break;
    }
    case TP.KO:
      f.phaseT = ts.t;
      // The loser stays down; the winner takes a bow.
      for (let p = 0; p < 2; p++) {
        const me = f.p[p]!;
        if (me.hp === 0) to(me, St.KO, ts.t);
        else if (ts.t > 30 && (f.roundWinner === p || f.roundWinner === 2)) to(me, St.WIN, ts.t - 30);
      }
      if (ts.t >= KO_FRAMES) {
        if (afterRound(ts, f)) {
          f.phase = Phase.MATCH_END;
          f.phaseT = 0;
        } else {
          for (const me of f.p) me.hp = MAX_HEALTH;
          f.phase = Phase.INTRO;
          f.phaseT = 0;
          f.timer = PLAN_FRAMES;
        }
      }
      break;
    default:
      // The match is over: the phase clock runs for the result card to follow (module-state.ts).
      f.phase = Phase.MATCH_END;
      if (f.phaseT < 30000) f.phaseT++;
      break;
  }
}
