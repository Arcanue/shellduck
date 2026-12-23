/**
 * Splat Standoff's bots. All three decide from a `SeatView` (view.ts) and nothing else: what the
 * seat itself may know. None of them can see the rival's locked plan, its draft or its hidden spot,
 * because the view does not hold them (bot.test.ts proves it).
 *
 * - **easy**: a random legal plan, fond of shooting, aiming anywhere, and lazy: it often stays where
 *   it stood instead of moving.
 * - **normal**: keeps a belief over the rival's five spots, updated from every public fact (steps
 *   reach one spot, a Dive shows its direction, a miss rules a spot out, a hit, a block or spatter
 *   pins the rival), expects the rival to act by plain priors, scores every legal plan by expected
 *   feather swing plus what it does to pellets, Charge, cover and to who knows what, and plays a
 *   softmax mix of them, so a fixed pattern cannot exploit it.
 * - **hard**: normal's scoring, but against a sharper picture of the rival: it works out what a
 *   reasoning duck in the rival's place would do on each spot it may be on, and blends that with
 *   the rival's own habits counted from the public record of the match (which action it takes with
 *   which resources after which kind of round, whether it stays put once seen, where it aims
 *   relative to the spot it last saw you on). It mixes a little less and keeps a small epsilon.
 *
 * Arithmetic is + - × ÷ only (no Math.exp or pow, whose last bits differ between runtimes), so a
 * bot standing in on two LAN peers picks the same plan on both.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { MAX_THINK, type SplatGame, type SplatInput } from './module-state.js';
import { PELLETS, ROUND_LIMIT, SPOTS, legalPlans, planCode, planFromCode, type Arena, type Duck, type Plan, type RoundRecord } from './rules.js';
import { viewOf, type SeatView } from './view.js';

/** Base think time per level, in 30 Hz steps (plus up to 9 steps of jitter; MAX_THINK caps it). */
const THINK: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 12, normal: 18, hard: 24 });

/** Steps the bot waits before it locks in this round. */
export function thinkFrames(state: Pick<SplatGame, 'seed' | 'match' | 'set' | 'round' | 'suddenDeaths'>, seat: number, level: BotLevel): number {
  const jitter = hash32(`splat/think/${state.seed}/${state.match}/${state.set}/${state.suddenDeaths}/${state.round}/${seat}`) % 10;
  return Math.min(MAX_THINK, THINK[level] + jitter);
}

/** `GameModule.bot`: locks a whole plan in once its think time is over. Cards move on without it. */
export function splatBot(state: SplatGame, player: number, level: BotLevel, rng: Rng): SplatInput | null {
  if (player !== 0 && player !== 1) return null;
  if (state.howto >= 0 || (state.phase !== 'place' && state.phase !== 'plan')) return null;
  if (state.commits[player] !== null || state.sealed[player]) return null;
  if (state.phaseFrames < thinkFrames(state, player, level)) return null;
  return { kind: 'commit', plan: choosePlan(viewOf(state, player), level, rng) };
}

// ─── Weights (tuned by the self-play in bot.test.ts) ─────────────────────────────────────────────

/** What a round is worth besides feathers. One feather = 1. */
export const WEIGHTS = Object.freeze({
  /** A hit that drenches (the last feather). */
  kill: 2.2,
  /** A blocked shot: the cover's hit point. */
  chip: 0.12,
  /** Learning the rival's spot; the rival learning mine. */
  find: 0.22,
  found: 0.1,
  /** A miss still rules a spot out. */
  missInfo: 0.04,
  /** Showing my spot by shooting or lobbing, while the rival can still hit back. */
  exposed: 0.03,
  /** A pellet spent, and the last one. */
  pellet: 0.02,
  lastPellet: 0.1,
  /** The Charge spent, and earned. */
  chargeSpent: 0.1,
  chargeGain: 0.2,
  /** A Reload with 0, 1 or 2 pellets left. */
  reload: Object.freeze([0.5, 0.24, 0.08]),
  /** A Dive when the rival knew my spot. */
  vanish: 0.04,
  /** Near dusk: what a feather is worth to the duck behind, to the duck ahead, and when level. */
  duskChase: 1.6,
  duskGuard: 1.5,
  duskLevel: 1.3,
});

/** Rounds before dusk in which the count of feathers starts to weigh on every plan. */
const DUSK_ROUNDS = 2;

/** Softmax temperatures and hard's safety epsilon. */
const TAU: Readonly<Record<'normal' | 'hard', number>> = Object.freeze({ normal: 0.22, hard: 0.11 });
const EPSILON = 0.05;

/** How a duck is expected to act before anything is known about it. */
interface Habits {
  /** Chance it stays put on a round it does not Dive, when its spot was hidden, and when it was seen. */
  readonly stayHidden: number;
  readonly staySeen: number;
  /** Chance of a Dive when one is possible. */
  readonly dive: number;
  /** Relative weights of Shoot, Lob, Brace and Reload, given pellets and Charge (illegal ones are dropped). */
  action(pellets: number, charge: number, mood: number): readonly [number, number, number, number];
}

const PRIOR: Habits = Object.freeze({
  stayHidden: 0.45,
  staySeen: 0.36,
  dive: 0.07,
  action: (pellets: number): readonly [number, number, number, number] => [1, 1.4, 0.7, pellets === 0 ? 1.6 : pellets === 1 ? 0.5 : 0.15],
});

// ─── Beliefs ─────────────────────────────────────────────────────────────────────────────────────

type Belief = number[];

function uniform(arena: Arena): Belief {
  const n = arena.hi - arena.lo + 1;
  return Array.from({ length: SPOTS }, (_, s) => (s >= arena.lo && s <= arena.hi ? 1 / n : 0));
}

function normalise(b: Belief, fallback: Belief): Belief {
  let sum = 0;
  for (const v of b) sum += v;
  if (!(sum > 0)) return fallback;
  return b.map((v) => v / sum);
}

/** Where a duck is after a round without a Dive: it stays with chance `stay`, else steps to a neighbour. */
export function predictStep(b: readonly number[], arena: Arena, stay: number): Belief {
  const out = [0, 0, 0, 0, 0];
  for (let p = arena.lo; p <= arena.hi; p++) {
    const w = b[p]!;
    if (w <= 0) continue;
    const left = p - 1 >= arena.lo;
    const right = p + 1 <= arena.hi;
    const n = (left ? 1 : 0) + (right ? 1 : 0);
    if (n === 0) {
      out[p]! += w;
      continue;
    }
    out[p]! += w * stay;
    if (left) out[p - 1]! += (w * (1 - stay)) / n;
    if (right) out[p + 1]! += (w * (1 - stay)) / n;
  }
  return out;
}

function predictDive(b: readonly number[], arena: Arena, dir: number): Belief {
  const out = [0, 0, 0, 0, 0];
  for (let p = arena.lo; p <= arena.hi; p++) {
    const w = b[p]!;
    if (w <= 0) continue;
    const spots: number[] = [];
    for (let t = arena.lo; t <= arena.hi; t++) if ((t - p) * dir >= 2) spots.push(t);
    for (const t of spots) out[t]! += w / spots.length;
  }
  return out;
}

/** The records of the arena being played (this set's rounds, or this Last Feather's), oldest first. */
export function arenaRecords(view: Pick<SeatView, 'history' | 'set' | 'round' | 'lastFeather' | 'phase'>): RoundRecord[] {
  const out: RoundRecord[] = [];
  // While planning round n the newest record is round n - 1; on a reveal or a card it is round n.
  let expect = view.phase === 'plan' || view.phase === 'place' ? view.round - 1 : view.round;
  for (let i = view.history.length - 1; i >= 0 && expect >= 1; i--, expect--) {
    const rec = view.history[i]!;
    if (rec.set !== view.set || rec.lastFeather !== view.lastFeather || rec.round !== expect) break;
    out.push(rec);
  }
  return out.reverse();
}

/**
 * The chance that seat `who` stands on each spot, from the public record alone (so both ducks can
 * work it out for either seat). `mask` is the rules' own set of possible spots; the belief never
 * leaves it.
 */
export function publicBelief(records: readonly RoundRecord[], who: number, arena: Arena, mask: number, habits: Pick<Habits, 'stayHidden' | 'staySeen'> = PRIOR): Belief {
  let b = uniform(arena);
  let seen = false;
  for (const rec of records) {
    const side = rec.sides[who]!;
    const other = rec.sides[1 - who]!;
    const moved = side.action === 'dive' ? predictDive(b, arena, side.dive) : predictStep(b, arena, seen ? habits.staySeen : habits.stayHidden);
    if (side.at >= 0) {
      b = [0, 0, 0, 0, 0];
      b[side.at] = 1;
      seen = true;
      continue;
    }
    seen = false;
    if (other.action === 'shoot') moved[other.target] = 0;
    else if (other.action === 'lob') for (let t = other.target - 1; t <= other.target + 1; t++) if (t >= 0 && t < SPOTS) moved[t] = 0;
    b = normalise(moved, b);
  }
  const masked = b.map((v, s) => ((mask & (1 << s)) !== 0 ? v : 0));
  const inMask = uniform(arena).map((v, s) => ((mask & (1 << s)) !== 0 ? v : 0));
  return normalise(masked, normalise(inMask, uniform(arena)));
}

// ─── Modelling the other duck ────────────────────────────────────────────────────────────────────

/** A duck as its rival knows it: resources and cover, no spot. */
interface PublicDuck {
  readonly feathers: number;
  readonly pellets: number;
  readonly charge: number;
  readonly cover: readonly number[];
}

const CODES = SPOTS * 36;
const PLAN_OF: readonly (Plan | undefined)[] = Object.freeze(Array.from({ length: CODES }, (_, code) => planFromCode(code)));

/**
 * A distribution over the plans of a duck whose spot is only believed (`bel`), by plan code: it
 * moves as `habits` say, picks an action by `habits.action` among those its resources allow, and
 * aims a Shoot or Lob by `aim` (the chance it gives each far spot).
 */
function modelPlans(duck: PublicDuck, bel: readonly number[], aim: readonly number[], arena: Arena, habits: Habits, seen: boolean, mood: number): Float64Array {
  const dist = new Float64Array(CODES);
  const [wShoot, wLob, wBrace, wReload] = habits.action(duck.pellets, duck.charge, mood);
  const shoot = duck.pellets > 0 ? wShoot : 0;
  const lob = duck.charge > 0 ? wLob : 0;
  const brace = arena.lastFeather ? 0 : wBrace;
  const reload = duck.pellets < PELLETS ? wReload : 0;
  const total = shoot + lob + brace + reload;
  const stay = seen ? habits.staySeen : habits.stayHidden;
  for (let p = arena.lo; p <= arena.hi; p++) {
    const w = bel[p]!;
    if (w <= 0) continue;
    const dives: number[] = [];
    for (let t = arena.lo; t <= arena.hi; t++) if (Math.abs(t - p) >= 2) dives.push(t);
    const pDive = dives.length > 0 && total > 0 ? habits.dive : dives.length > 0 ? 1 : 0;
    for (const t of dives) dist[planCode({ spot: t, action: 'dive', target: -1 })]! += (w * pDive) / dives.length;
    if (total <= 0) continue;
    const left = p - 1 >= arena.lo;
    const right = p + 1 <= arena.hi;
    const n = (left ? 1 : 0) + (right ? 1 : 0);
    for (let s = p - 1; s <= p + 1; s++) {
      if (s < arena.lo || s > arena.hi) continue;
      const pMove = n === 0 ? 1 : s === p ? stay : (1 - stay) / n;
      const base = (w * (1 - pDive) * pMove) / total;
      if (brace > 0) dist[s * 36 + 2 * 6]! += base * brace;
      if (reload > 0) dist[s * 36 + 3 * 6]! += base * reload;
      for (let t = arena.lo; t <= arena.hi; t++) {
        if (shoot > 0) dist[s * 36 + 1 * 6 + t + 1]! += base * shoot * aim[t]!;
        if (lob > 0) dist[s * 36 + 4 * 6 + t + 1]! += base * lob * aim[t]!;
      }
    }
  }
  return dist;
}

/** What `mine` against `theirs` is worth to the duck playing `mine`. */
function payoff(mine: Plan, theirs: Plan, me: Duck, rival: PublicDuck, pinned: boolean, dusk: boolean): number {
  const W = WEIGHTS;
  let u = 0;
  const myBrace = mine.action === 'brace' && me.cover[mine.spot]! > 0;
  const theirBrace = theirs.action === 'brace' && rival.cover[theirs.spot]! > 0;
  // With dusk close the feather count decides the set: the duck behind must land one, the duck ahead must not take one.
  const lead = me.feathers - rival.feathers;
  const chase = !dusk ? 1 : lead < 0 ? W.duskChase : lead > 0 ? 1 / W.duskGuard : W.duskLevel;
  const guard = !dusk ? 1 : lead > 0 ? W.duskGuard : lead < 0 ? 1 / W.duskChase : W.duskLevel;
  const hitThem = rival.feathers <= 1 ? W.kill : chase;
  const hitMe = me.feathers <= 1 ? W.kill : guard;
  if (mine.action === 'shoot') {
    u -= me.pellets === 1 ? W.lastPellet : W.pellet;
    if (theirs.spot !== mine.target) u += W.missInfo;
    else if (theirBrace) u += W.chip + W.find;
    else u += hitThem + W.find;
  } else if (mine.action === 'lob') {
    u -= W.chargeSpent;
    const off = Math.abs(theirs.spot - mine.target);
    if (off === 0) u += hitThem + W.find;
    else if (off === 1) u += W.find;
    else u += W.missInfo;
  }
  if (mine.action === 'shoot' || mine.action === 'lob') {
    // The rival sees the muzzle puff; it matters while it has something to answer with.
    const armed = rival.pellets - (theirs.action === 'shoot' ? 1 : 0) > 0 || rival.charge - (theirs.action === 'lob' ? 1 : 0) > 0 || theirs.action === 'reload' || theirs.action === 'brace';
    u -= armed ? W.exposed : W.exposed / 3;
  }
  if (theirs.action === 'shoot' && theirs.target === mine.spot) {
    if (myBrace) u -= W.chip + W.found;
    else u -= hitMe + W.found;
  } else if (theirs.action === 'lob') {
    const off = Math.abs(mine.spot - theirs.target);
    if (off === 0) u -= hitMe + W.found;
    else if (off === 1) u -= W.found;
  }
  if (mine.action === 'brace' || mine.action === 'reload') {
    if (me.charge === 0) u += W.chargeGain;
    if (mine.action === 'reload') u += W.reload[me.pellets] ?? 0;
  } else if (mine.action === 'dive' && pinned) u += W.vanish;
  return u;
}

/** Every legal plan of `me` with its expected worth against `dist` (a distribution over the rival's plans). */
function evaluate(me: Duck, rival: PublicDuck, dist: Float64Array, arena: Arena, pinned: boolean, dusk: boolean): { plans: Plan[]; ev: number[] } {
  const plans = legalPlans(me, arena);
  const live: number[] = [];
  for (let code = 0; code < CODES; code++) if (dist[code]! > 0) live.push(code);
  const ev = plans.map((mine) => {
    let sum = 0;
    for (const code of live) sum += dist[code]! * payoff(mine, PLAN_OF[code]!, me, rival, pinned, dusk);
    return sum;
  });
  return { plans, ev };
}

/** e^x for x ≤ 0 by repeated squaring of (1 + x/64): multiplications only, the same on every runtime. */
function expNeg(x: number): number {
  if (x < -40) return 0;
  let v = 1 + x / 64;
  if (v <= 0) return 0;
  for (let i = 0; i < 6; i++) v *= v;
  return v;
}

/** Softmax of `ev` at temperature `tau`. */
export function softmax(ev: readonly number[], tau: number): number[] {
  let best = -Infinity;
  for (const v of ev) if (v > best) best = v;
  const w = ev.map((v) => expNeg((v - best) / tau));
  let sum = 0;
  for (const v of w) sum += v;
  return w.map((v) => v / sum);
}

function sample<T>(items: readonly T[], probs: readonly number[], rng: Rng): T {
  let r = rng.next();
  for (let i = 0; i < items.length; i++) {
    r -= probs[i]!;
    if (r < 0) return items[i]!;
  }
  return items[items.length - 1]!;
}

function popcount(mask: number): number {
  let n = 0;
  for (let s = 0; s < SPOTS; s++) if ((mask & (1 << s)) !== 0) n++;
  return n;
}

/** True in the last rounds before dusk (never in Last Feather, which has none). */
function nearDusk(view: Pick<SeatView, 'round' | 'lastFeather'>): boolean {
  return !view.lastFeather && view.round > ROUND_LIMIT - DUSK_ROUNDS;
}

/** The round before this one: was `who` seen in it, and how it went for it (0 quiet, 1 it found the rival, 2 it was hurt). */
function lastRound(records: readonly RoundRecord[], who: number): { seen: boolean; mood: number } {
  const rec = records[records.length - 1];
  if (rec === undefined) return { seen: false, mood: 0 };
  const side = rec.sides[who]!;
  return { seen: side.at >= 0, mood: side.hurt ? 2 : side.result === 'hit' || side.result === 'blocked' || side.result === 'near' ? 1 : 0 };
}

// ─── Normal ──────────────────────────────────────────────────────────────────────────────────────

interface Reading {
  readonly records: RoundRecord[];
  /** The rival's spot as I believe it, and mine as the rival must believe it. */
  readonly rival: Belief;
  readonly mine: Belief;
}

function read(view: SeatView): Reading {
  const records = arenaRecords(view);
  return {
    records,
    rival: publicBelief(records, 1 - view.seat, view.arena, view.rival.mask),
    mine: publicBelief(records, view.seat, view.arena, view.myMask),
  };
}

/**
 * Normal's scoring of every legal plan of the seat: expected worth against a rival that moves and
 * acts by the plain priors and aims where it must believe the seat will be. Also the engine score
 * an agent seat's candidates carry.
 */
export function scorePlans(view: SeatView): { plans: Plan[]; ev: number[] } {
  if (view.me.pos < 0) {
    const plans = legalPlans(view.me, view.arena);
    return { plans, ev: plans.map((p) => startWeight(p.spot, view.arena) - 1) };
  }
  const r = read(view);
  const theirs = lastRound(r.records, 1 - view.seat);
  const mineLast = lastRound(r.records, view.seat);
  const aimAtMe = predictStep(r.mine, view.arena, mineLast.seen ? PRIOR.staySeen : PRIOR.stayHidden);
  const dist = modelPlans(view.rival, r.rival, aimAtMe, view.arena, PRIOR, theirs.seen, theirs.mood);
  return evaluate(view.me, view.rival, dist, view.arena, popcount(view.myMask) === 1, nearDusk(view));
}

/** Start spots: the edges have one neighbour only, so they are picked a little less. */
function startWeight(spot: number, arena: Arena): number {
  return spot === arena.lo || spot === arena.hi ? 0.8 : 1.1;
}

function chooseStart(view: SeatView, level: BotLevel, rng: Rng): Plan {
  const plans = legalPlans(view.me, view.arena);
  if (level === 'easy') return rng.pick(plans);
  const w = plans.map((p) => startWeight(p.spot, view.arena));
  const sum = w.reduce((a, b) => a + b, 0);
  return sample(plans, w.map((v) => v / sum), rng);
}

// ─── Easy ────────────────────────────────────────────────────────────────────────────────────────

/** Easy's chance to stay where it is when its pick would have moved it (it is a lazy duck). */
const EASY_STAY = 0.45;

function chooseEasy(view: SeatView, rng: Rng): Plan {
  const plans = legalPlans(view.me, view.arena);
  const weightOf = (p: Plan): number => {
    switch (p.action) {
      case 'shoot':
        return 0.55;
      case 'lob':
        return 0.4;
      case 'brace':
        return 0.2;
      case 'reload':
        return view.me.pellets === 0 ? 0.8 : 0.1;
      default:
        return 0.08;
    }
  };
  // Weight by action first, so five targets do not make Shoot five times as likely.
  const byAction = new Map<string, Plan[]>();
  for (const p of plans) {
    const list = byAction.get(p.action);
    if (list === undefined) byAction.set(p.action, [p]);
    else list.push(p);
  }
  const groups = [...byAction.values()];
  const w = groups.map((g) => weightOf(g[0]!));
  const sum = w.reduce((a, b) => a + b, 0);
  const pick = rng.pick(sample(groups, w.map((v) => v / sum), rng));
  if (pick.action === 'dive' || pick.spot === view.me.pos || !rng.chance(EASY_STAY)) return pick;
  return { spot: view.me.pos, action: pick.action, target: pick.target };
}

// ─── Hard ────────────────────────────────────────────────────────────────────────────────────────

/** Smoothing: how many imagined rounds of prior behaviour a habit count starts with. */
const KAPPA = 3;

/** The rival's habits, counted from the public record of the whole match. */
export interface Learned {
  /** Rounds counted. */
  readonly rounds: number;
  readonly habits: Habits;
  /** Where it aims when it knew my spot the round before: at it, next to it, elsewhere (chances). */
  readonly aimSame: number;
  readonly aimNear: number;
  /** Rounds that aim estimate rests on. */
  readonly aimRounds: number;
}

/** Counts what seat `who` has done in `history`, smoothed towards the priors. */
export function learn(history: readonly RoundRecord[], who: number): Learned {
  // [resources: pellets > 0, Charge][mood][shoot, lob, brace, reload]
  const counts: number[][] = Array.from({ length: 12 }, () => [0, 0, 0, 0]);
  let dives = 0;
  let diveChances = 0;
  let stays = 0;
  let stayChances = 0;
  let same = 0;
  let near = 0;
  let aims = 0;
  let pellets = PELLETS;
  let charge = 0;
  let at = -1;
  let meAt = -1;
  let mood = 0;
  let rounds = 0;
  for (const rec of history) {
    if (rec.round === 1) {
      pellets = PELLETS;
      charge = 0;
      at = -1;
      meAt = -1;
      mood = 0;
    }
    const side = rec.sides[who]!;
    const other = rec.sides[1 - who]!;
    if (side.late) {
      // The timer's default says nothing about the duck's habits.
    } else {
      rounds++;
      diveChances++;
      const ctx = ((pellets > 0 ? 1 : 0) * 2 + (charge > 0 ? 1 : 0)) * 3 + mood;
      if (side.action === 'dive') dives++;
      else {
        const k = side.action === 'shoot' ? 0 : side.action === 'lob' ? 1 : side.action === 'brace' ? 2 : 3;
        counts[ctx]![k]!++;
        if (at >= 0 && side.at >= 0) {
          stayChances++;
          if (side.at === at) stays++;
        }
      }
      if ((side.action === 'shoot' || side.action === 'lob') && meAt >= 0) {
        aims++;
        const off = Math.abs(side.target - meAt);
        if (off === 0) same++;
        else if (off === 1) near++;
      }
    }
    if (side.action === 'shoot') pellets--;
    else if (side.action === 'lob') charge--;
    else if (side.action === 'reload') pellets = PELLETS;
    if (side.action === 'brace' || side.action === 'reload') charge = 1;
    at = side.at;
    meAt = other.at;
    mood = side.hurt ? 2 : side.result === 'hit' || side.result === 'blocked' || side.result === 'near' ? 1 : 0;
  }
  const staySeen = (stays + KAPPA * PRIOR.staySeen) / (stayChances + KAPPA);
  const dive = (dives + KAPPA * PRIOR.dive) / (diveChances + KAPPA);
  const habits: Habits = {
    stayHidden: PRIOR.stayHidden + (staySeen - PRIOR.staySeen) / 2,
    staySeen,
    dive,
    action: (p, c, m): readonly [number, number, number, number] => {
      const prior = PRIOR.action(p, c, m);
      const got = counts[((p > 0 ? 1 : 0) * 2 + (c > 0 ? 1 : 0)) * 3 + m]!;
      // The prior's weights are scaled to sum to KAPPA rounds among the actions these resources allow.
      const allowed: [number, number, number, number] = [p > 0 ? prior[0] : 0, c > 0 ? prior[1] : 0, prior[2], p < PELLETS ? prior[3] : 0];
      const sum = allowed[0] + allowed[1] + allowed[2] + allowed[3];
      const scale = sum > 0 ? KAPPA / sum : 0;
      return [got[0]! + allowed[0] * scale, got[1]! + allowed[1] * scale, got[2]! + allowed[2] * scale, got[3]! + allowed[3] * scale];
    },
  };
  return { rounds, habits, aimSame: (same + KAPPA * 0.4) / (aims + KAPPA), aimNear: (near + KAPPA * 0.5) / (aims + KAPPA), aimRounds: aims };
}

/** Hard's picture of the rival's next plan, by plan code (exported for the tests). */
export function hardModel(view: SeatView): Float64Array {
  const r = read(view);
  const arena = view.arena;
  const rivalSeat = 1 - view.seat;
  const learned = learn(view.history, rivalSeat);
  const theirs = lastRound(r.records, rivalSeat);
  const mineLast = lastRound(r.records, view.seat);
  const rivalNow = publicBelief(r.records, rivalSeat, arena, view.rival.mask, learned.habits);
  const mePublic: PublicDuck = view.me;

  // 1. A reasoning rival: on each spot it may be on, what normal's scoring would have it do. It
  //    models me by the priors, aiming where the public record says it may be.
  const aimAtRival = predictStep(r.rival, arena, theirs.seen ? PRIOR.staySeen : PRIOR.stayHidden);
  const meAsSeen = modelPlans(mePublic, r.mine, aimAtRival, arena, PRIOR, mineLast.seen, mineLast.mood);
  const reasoned = new Float64Array(CODES);
  const pinnedRival = popcount(view.rival.mask) === 1;
  for (let p = arena.lo; p <= arena.hi; p++) {
    const w = rivalNow[p]!;
    if (w <= 0) continue;
    const there: Duck = { feathers: view.rival.feathers, pellets: view.rival.pellets, charge: view.rival.charge, pos: p, cover: [...view.rival.cover] };
    const scored = evaluate(there, mePublic, meAsSeen, arena, pinnedRival, nearDusk(view));
    const probs = softmax(scored.ev, TAU.normal);
    scored.plans.forEach((plan, i) => {
      reasoned[planCode(plan)]! += w * probs[i]!;
    });
  }

  // 2. Its habits so far: the same shape as the priors, with its own numbers.
  let aim = predictStep(r.mine, arena, mineLast.seen ? PRIOR.staySeen : PRIOR.stayHidden);
  const mySpots: number[] = [];
  for (let s = 0; s < SPOTS; s++) if ((view.myMask & (1 << s)) !== 0) mySpots.push(s);
  if (mySpots.length === 1 && learned.aimRounds > 0) {
    const s = mySpots[0]!;
    const nearSpots = [s - 1, s + 1].filter((t) => t >= arena.lo && t <= arena.hi);
    const farSpots: number[] = [];
    for (let t = arena.lo; t <= arena.hi; t++) if (Math.abs(t - s) >= 2) farSpots.push(t);
    const rest = Math.max(0, 1 - learned.aimSame - learned.aimNear);
    const counted = [0, 0, 0, 0, 0];
    counted[s] = learned.aimSame;
    for (const t of nearSpots) counted[t] = learned.aimNear / nearSpots.length;
    for (const t of farSpots) counted[t] = rest / farSpots.length;
    aim = normalise(counted, aim);
  }
  const habitual = modelPlans(view.rival, rivalNow, aim, arena, learned.habits, theirs.seen, theirs.mood);

  // The more rounds are on record, the more the habits count.
  const alpha = Math.min(0.65, learned.rounds / (learned.rounds + 6));
  const out = new Float64Array(CODES);
  for (let code = 0; code < CODES; code++) out[code] = (1 - alpha) * reasoned[code]! + alpha * habitual[code]!;
  return out;
}

function chooseHard(view: SeatView, rng: Rng): Plan {
  const scored = evaluate(view.me, view.rival, hardModel(view), view.arena, popcount(view.myMask) === 1, nearDusk(view));
  let best = -Infinity;
  for (const v of scored.ev) if (v > best) best = v;
  if (rng.chance(EPSILON)) {
    // The safety epsilon: any plan that is not clearly worse, so even a perfect read of hard has holes.
    const fair = scored.plans.filter((_, i) => scored.ev[i]! >= best - 0.35);
    return rng.pick(fair);
  }
  return sample(scored.plans, softmax(scored.ev, TAU.hard), rng);
}

/** The plan a bot of `level` locks in for the seat of `view`. */
export function choosePlan(view: SeatView, level: BotLevel, rng: Rng): Plan {
  if (view.me.pos < 0) return chooseStart(view, level, rng);
  if (level === 'easy') return chooseEasy(view, rng);
  if (level === 'hard') return chooseHard(view, rng);
  const scored = scorePlans(view);
  return sample(scored.plans, softmax(scored.ev, TAU.normal), rng);
}
