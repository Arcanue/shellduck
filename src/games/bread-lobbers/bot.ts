/**
 * Bread Lobbers' local bots (research 04 §5.3): solve the ballistic equation, refine the answer with
 * simulated flights, then spoil it with noise that shrinks with the level.
 *
 * - **Easy** ignores the wind, tries two arcs, always throws a Crumb Shot at a random duck, and its
 *   aim wanders by about six degrees and eight points of power.
 * - **Normal** reads the wind, tries four arcs at the nearest duck, plays its best two out on a copy
 *   of the match first, now and then reaches for a seed or an acorn, and wanders by about two degrees.
 * - **Hard** tries eight arcs at every duck, plays its best few out on copies, and picks its bread by
 *   the lie of the land: an acorn or a Burrow Loaf when a ridge is in the way, a Triple Seed or a
 *   Splash Bomb when ducks stand close together, a Feather Warp when it can hit nothing from where it
 *   is. Its aim wanders by under a degree.
 *
 * A bot takes its turn in two inputs, as a person would: `set` (the aim shows, with its dotted arc),
 * then `fire` a moment later. It never changes the state it looks at; all its randomness comes from
 * the host-owned `rng`, and all its arithmetic is integer, so a bot standing in on two LAN peers
 * throws the same bread on both.
 *
 * Working a turn out costs a few hundred flights of bread. A bot does that a little every step
 * while it waits to aim (see `Thought`), so no single step pays for all of it.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { clampInt, idivRound } from './fx.js';
import { inPlay } from './module-state.js';
import { duckTarget, finish, predictShot, scoreRecord, solveAimsSteps, type Solution, type Thinking } from './predict.js';
import { ACORN, BURROW, CRUMB, DUCK_H, MAP_W, MAX_ANGLE, MAX_POWER, MIN_ANGLE, MIN_POWER, SPLASH, TRIPLE, WARP, WEAPONS } from './rules.js';
import { BOOM } from './shot.js';
import { surfaceY } from './terrain.js';
import { CARD_NONE, CTRL_BOT, CTRL_HOUSE, IN_PLAY, LEVELS, type LobGame, type LobInput } from './types.js';

/** A bot's whole turn: the aim and the bread. */
export interface BotPlan {
  readonly angle: number;
  readonly power: number;
  readonly weapon: number;
}

/** Arcs tried per level, for a target to the right (mirrored for the left). */
const FAN: Readonly<Record<BotLevel, readonly number[]>> = Object.freeze({
  easy: Object.freeze([60, 45]),
  normal: Object.freeze([70, 55, 40, 25]),
  hard: Object.freeze([82, 74, 66, 58, 50, 40, 30, 20]),
});
/** Corrections by simulated flight per arc. */
const REFINE: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 1, normal: 3, hard: 5 });
/** Widest the aim wanders, in degrees and in power; the spread is bell-shaped with a third of this as its deviation. */
export const NOISE: Readonly<Record<BotLevel, { readonly angle: number; readonly power: number }>> = Object.freeze({
  easy: Object.freeze({ angle: 18, power: 24 }),
  normal: Object.freeze({ angle: 6, power: 8 }),
  hard: Object.freeze({ angle: 2, power: 3 }),
});
/** Steps into its turn at which a bot shows its aim, and steps it then holds it before throwing. */
export const BOT_AIM_AT: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 44, normal: 36, hard: 28 });
export const BOT_HOLD = 28;
/** The same in attract mode, where nobody is waiting to read the screen. */
export const DEMO_AIM_AT = 24;
export const DEMO_HOLD = 12;
/** Steps a demo waits on a finished round before the next one. */
export const DEMO_NEXT = 75;
/** A special bread must beat the Crumb Shot by this much to be worth one of its few throws. */
const SPECIAL_EDGE = 8;

/** A bell-shaped whole number in [-spread, spread]: the mean of three uniform draws. */
function wander(rng: Rng, spread: number): number {
  if (spread <= 0) return 0;
  const n = 2 * spread + 1;
  return idivRound(rng.int(n) + rng.int(n) + rng.int(n) - 3 * spread, 3);
}

/** The other ducks in play, nearest first. */
function rivals(st: LobGame, seat: number): number[] {
  const me = st.ducks[seat]!;
  return inPlay(st)
    .filter((i) => i !== seat)
    .sort((a, b) => Math.abs(st.ducks[a]!.x - me.x) - Math.abs(st.ducks[b]!.x - me.x) || a - b);
}

/** The highest dry ground well away from every duck: where a duck with no throw worth making warps to. */
function refuge(st: LobGame): { readonly x: number; readonly y: number } | null {
  let best: { x: number; y: number } | null = null;
  for (let x = 8; x < MAP_W - 8; x += 2) {
    const y = surfaceY(st.cells, x);
    if (y >= st.waterY - 6) continue;
    if (st.ducks.some((d) => d.out === IN_PLAY && Math.abs(d.x - x) < 16)) continue;
    if (best === null || y < best.y) best = { x, y };
  }
  return best;
}

/**
 * Hard's choice before any noise: the throw that does best when played out on a copy of the match.
 * In steps: one unit per arc refined and per throw played out.
 */
function* thinkBest(st: LobGame, seat: number): Thinking<BotPlan> {
  const me = st.ducks[seat]!;
  const foes = rivals(st, seat);
  const stock = (w: number): boolean => me.ammo[w] !== 0;
  const direct = (yield* solveAimsSteps(st, seat, foes.map((i) => duckTarget(st, i)), CRUMB, FAN.hard, REFINE.hard, st.wind)).slice(0, 3);
  let best: BotPlan = { angle: me.angle, power: me.power, weapon: CRUMB };
  let bestScore = -100000;
  let crumbScore = -100000;
  const consider = (sol: Solution, weapon: number, edge: number): void => {
    const rec = predictShot(st, seat, sol.angle, sol.power, weapon);
    if (rec === null) return;
    const score = scoreRecord(seat, rec) - edge;
    if (weapon === CRUMB && score > crumbScore) crumbScore = score;
    if (score > bestScore) {
      bestScore = score;
      best = { angle: sol.angle, power: sol.power, weapon };
    }
  };
  for (const sol of direct) {
    consider(sol, CRUMB, 0);
    yield;
  }
  const lead = direct[0];
  if (lead !== undefined) {
    const t = lead.target;
    // Ducks close together: bread that covers ground.
    const crowd = foes.some((i) => i !== t.duck && Math.abs(st.ducks[i]!.x - t.x) <= 22 && Math.abs(st.ducks[i]!.y - t.y) <= 16);
    if (stock(TRIPLE) && (crowd || lead.miss > 3)) {
      consider(lead, TRIPLE, SPECIAL_EDGE);
      yield;
    }
    if (stock(SPLASH) && crowd) {
      consider(lead, SPLASH, SPECIAL_EDGE);
      yield;
    }
    // A ridge in the way (the best arc still comes down short or long of the duck): go over it in
    // bounces, or through it.
    const blocked = lead.miss > 6 || (lead.probe.code === BOOM && lead.probe.duck < 0 && lead.probe.y < t.y - DUCK_H - 6);
    if (blocked || crumbScore <= 0) {
      if (stock(ACORN)) {
        for (const sol of (yield* solveAimsSteps(st, seat, [t], ACORN, FAN.hard, 3, st.wind)).slice(0, 2)) {
          consider(sol, ACORN, SPECIAL_EDGE);
          yield;
        }
      }
      if (stock(BURROW)) {
        for (const sol of (yield* solveAimsSteps(st, seat, [t], BURROW, [40, 30, 20, 10], 3, st.wind)).slice(0, 2)) {
          consider(sol, BURROW, SPECIAL_EDGE);
          yield;
        }
      }
    }
  }
  // Nothing to hit from here: move to the high ground instead of wasting a turn.
  if (bestScore <= 0 && stock(WARP)) {
    const spot = refuge(st);
    if (spot !== null && Math.abs(spot.x - me.x) > 12) {
      const sol = (yield* solveAimsSteps(st, seat, [{ x: spot.x, y: spot.y, duck: -1 }], WARP, FAN.hard, 3, st.wind))[0];
      if (sol !== undefined && sol.miss <= 10) return { angle: sol.angle, power: sol.power, weapon: WARP };
    }
  }
  return best;
}

/** `planBest`, a few units of thinking at a time (the demo's opening spreads it over its first steps). */
export function planBestSteps(st: LobGame, seat: number): Thinking<BotPlan> {
  return thinkBest(st, seat);
}

/** Hard's choice before any noise, all at once. The test drivers and the pty match driver use it. */
export function planBest(st: LobGame, seat: number): BotPlan {
  return finish(thinkBest(st, seat));
}

/** The better of `sols` for `weapon`, each played out on a copy of the match (one unit of work each). */
function* pickPlayed(st: LobGame, seat: number, sols: readonly Solution[], weapon: number): Thinking<BotPlan | null> {
  let plan: BotPlan | null = null;
  let bestScore = -100000;
  for (const sol of sols) {
    const rec = predictShot(st, seat, sol.angle, sol.power, weapon);
    yield;
    const score = rec === null ? -100000 : scoreRecord(seat, rec);
    if (score > bestScore) {
      bestScore = score;
      plan = { angle: sol.angle, power: sol.power, weapon };
    }
  }
  return plan;
}

/**
 * Everything a level works out about its turn before a single die is thrown: an aim for each choice
 * the dice may then make (which bread for Normal, which duck for Easy). Keeping the dice out of the
 * thinking is what lets it be spread over several steps and still be the same turn.
 */
interface Brief {
  /** The aim when there is nobody to throw at, and the fallback for a choice with no solution. */
  readonly idle: BotPlan;
  /** Other ducks in play, nearest first. */
  readonly foes: readonly number[];
  /** Hard: its one plan. */
  readonly best: BotPlan | null;
  /** Normal: its aim per bread it may throw (index: the bread). */
  readonly byBread: readonly (BotPlan | null)[];
  /** Easy: its aim per duck (index as in `foes`). */
  readonly byFoe: readonly (BotPlan | null)[];
}

/** Bread Normal reaches for now and then. */
const NORMAL_FANCY: readonly number[] = Object.freeze([TRIPLE, ACORN]);

function* think(st: LobGame, seat: number, level: BotLevel): Thinking<Brief> {
  const me = st.ducks[seat]!;
  const foes = rivals(st, seat);
  const idle: BotPlan = { angle: me.angle, power: me.power, weapon: CRUMB };
  if (foes.length === 0) return { idle, foes, best: null, byBread: [], byFoe: [] };
  if (level === 'hard') return { idle, foes, best: yield* thinkBest(st, seat), byBread: [], byFoe: [] };
  if (level === 'normal') {
    // Four arcs at the nearest duck, the best two played out, for each bread it may reach for.
    const target = [duckTarget(st, foes[0]!)];
    const arcs = (yield* solveAimsSteps(st, seat, target, CRUMB, FAN.normal, REFINE.normal, st.wind)).slice(0, 2);
    const byBread: (BotPlan | null)[] = [];
    byBread[CRUMB] = yield* pickPlayed(st, seat, arcs, CRUMB);
    // A Triple Seed's middle seed flies exactly as a crumb does: the same arcs serve (bot.test.ts holds that).
    byBread[TRIPLE] = me.ammo[TRIPLE] !== 0 ? yield* pickPlayed(st, seat, arcs, TRIPLE) : null;
    byBread[ACORN] = me.ammo[ACORN] !== 0 ? yield* pickPlayed(st, seat, (yield* solveAimsSteps(st, seat, target, ACORN, FAN.normal, REFINE.normal, st.wind)).slice(0, 2), ACORN) : null;
    return { idle, foes, best: null, byBread, byFoe: [] };
  }
  // Easy: no wind in its sums, and any duck will do.
  const byFoe: (BotPlan | null)[] = [];
  for (const foe of foes) {
    const sol = (yield* solveAimsSteps(st, seat, [duckTarget(st, foe)], CRUMB, FAN.easy, REFINE.easy, 0))[0];
    byFoe.push(sol === undefined ? null : { angle: sol.angle, power: sol.power, weapon: CRUMB });
  }
  return { idle, foes, best: null, byBread: [], byFoe };
}

/** The dice: which of the worked-out aims the level takes, and how far its hand wanders. Draws from `rng` in a fixed order. */
function decide(st: LobGame, seat: number, level: BotLevel, brief: Brief, rng: Rng): BotPlan {
  const me = st.ducks[seat]!;
  let plan = brief.idle;
  if (brief.foes.length > 0) {
    if (level === 'hard') {
      plan = brief.best ?? plan;
    } else if (level === 'normal') {
      // One turn in four it reaches for a seed or an acorn, without asking whether a crumb would do
      // better; whatever it throws, it aims that bread properly at the nearest duck.
      const fancy = NORMAL_FANCY.filter((w) => me.ammo[w] !== 0);
      const weapon = fancy.length > 0 && rng.int(4) === 0 ? rng.pick(fancy) : CRUMB;
      plan = brief.byBread[weapon] ?? plan;
    } else {
      plan = brief.byFoe[rng.int(brief.foes.length)] ?? plan;
    }
  }
  const noise = NOISE[level];
  // A Feather Warp is not spoiled: a bot that misses its own landing would look broken, not weak.
  if (plan.weapon === WARP) return plan;
  return {
    angle: clampInt(plan.angle + wander(rng, noise.angle), MIN_ANGLE, MAX_ANGLE),
    power: clampInt(plan.power + wander(rng, noise.power), MIN_POWER, MAX_POWER),
    weapon: WEAPONS[plan.weapon] !== undefined && me.ammo[plan.weapon] !== 0 ? plan.weapon : CRUMB,
  };
}

/**
 * The turn `level` would take for `seat` right now, noise included, worked out in one go. Does not
 * change `st`; draws from `rng` in a fixed order.
 */
export function planShot(st: LobGame, seat: number, level: BotLevel, rng: Rng): BotPlan {
  return decide(st, seat, level, finish(think(st, seat, level)), rng);
}

/**
 * Thinking in progress, per match. This is a cache and nothing more: a bot's turn is a function of
 * the match and its dice alone, and a bot asked to aim with no thinking on record (the match was
 * restored, or copied) simply does all of it on the spot and throws the very same bread at the very
 * same moment. What the cache buys is that the work is paid for a little every step instead of all
 * in one, so a bot's turn never shows up as a long frame.
 */
interface Thought {
  readonly round: number;
  readonly turnCount: number;
  readonly seat: number;
  readonly level: BotLevel;
  readonly thinking: Thinking<Brief>;
  brief: Brief | undefined;
}
const thoughts = new WeakMap<LobGame, Thought>();

/**
 * Units of thinking a bot does per step while it waits to aim (a unit: one arc refined by a few
 * flights, or one throw played out). Hard's longest turn is about fifty units and its shortest wait
 * is DEMO_AIM_AT steps, so it is nearly always done before it has to aim.
 */
export const THINK_PER_STEP = 2;

/** The thinking for `seat`'s current turn, started now when there is none on record. */
function thoughtOf(st: LobGame, seat: number, level: BotLevel): Thought {
  const t = thoughts.get(st);
  if (t !== undefined && t.round === st.round && t.turnCount === st.turnCount && t.seat === seat && t.level === level) return t;
  const fresh: Thought = { round: st.round, turnCount: st.turnCount, seat, level, thinking: think(st, seat, level), brief: undefined };
  thoughts.set(st, fresh);
  return fresh;
}

/** Does up to `units` units of `t`'s thinking. */
function ponder(t: Thought, units: number): void {
  for (let i = 0; i < units && t.brief === undefined; i++) {
    const r = t.thinking.next();
    if (r.done === true) t.brief = r.value;
  }
}

/**
 * The level a bot duck plays at: the one chosen on the match-setup card (kept in the state) for bot
 * and house ducks, else the host's (an agent seat's fallback).
 */
export function botLevelOf(st: LobGame, player: number, level: BotLevel): BotLevel {
  const c = st.ctrl[player];
  return c === CTRL_BOT || c === CTRL_HOUSE ? (LEVELS[st.levels[player]!] ?? level) : level;
}

/**
 * `GameModule.bot`: nothing while a card is up, bread is flying or it is someone else's turn; on its
 * own turn it thinks while it waits, then the aim (`set`), then the throw (`fire`). In attract mode
 * it also starts the next round, so previews play on. A bot duck plays at the level the match
 * records for it (`botLevelOf`), which is the host's unless the person changed it before the start.
 */
export function lobBot(st: LobGame, player: number, hostLevel: BotLevel, rng: Rng): LobInput | null {
  const level = botLevelOf(st, player, hostLevel);
  if (st.card !== CARD_NONE) return null;
  if (st.phase === 'over') return st.attract && st.overFrames >= DEMO_NEXT && player === (st.winner >= 0 ? st.winner : 0) ? { kind: 'next' } : null;
  if (st.phase !== 'aim' || st.turn !== player || st.walk !== 0 || st.pull !== null) return null;
  const aimAt = st.attract ? DEMO_AIM_AT : BOT_AIM_AT[level];
  const hold = st.attract ? DEMO_HOLD : BOT_HOLD;
  if (st.aimedAt < 0) {
    const t = thoughtOf(st, player, level);
    if (st.turnFrames < aimAt) {
      ponder(t, THINK_PER_STEP);
      return null;
    }
    // Time to aim: whatever is left to think is thought now.
    const brief = t.brief ?? finish(t.thinking);
    thoughts.delete(st);
    const plan = decide(st, player, level, brief, rng);
    return { kind: 'set', angle: plan.angle, power: plan.power, weapon: plan.weapon };
  }
  return st.turnFrames >= st.aimedAt + hold ? { kind: 'fire' } : null;
}

/** Steps a bot may take to throw at the latest (the host's idle check and tests use it). */
export const BOT_MAX_THINK = Math.max(BOT_AIM_AT.easy, BOT_AIM_AT.normal, BOT_AIM_AT.hard) + BOT_HOLD + 2;
