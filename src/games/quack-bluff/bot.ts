/**
 * Quack Bluff's local bot. It decides from a `SeatView` only (state.ts): its own dice, the die counts,
 * the bids and the public record of past reveals. It never sees another seat's hidden dice; the
 * hidden-information tests check that changing them changes nothing it does.
 *
 * How it judges a bid: the exact binomial chance that the table holds at least that many (odds.ts),
 * given its own dice. On top of that:
 * - a **style** (characters.ts): when it calls, how sure it wants to be before raising, how often it
 *   bluffs, jumps, follows the last face, trusts the table, and makes the exact call;
 * - a **level**:
 *   - easy: a rough count that forgets wild ones, with a lot of noise; no exact calls;
 *   - normal: the exact binomial with a little noise;
 *   - hard: the exact odds plus a model of each opponent: a player who bid a face this round is
 *     taken to hold more of it, in proportion to how often their bids held up at past reveals
 *     (public: every cup is lifted on a call). No noise.
 *
 * Bots wait a short, seeded "thinking" time before they act, so the table reads like a game. Their
 * randomness comes only from the RNG they are given (the host's per-seat stream, or a house duck's
 * stream in the state).
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { hash32 } from '../../engine/contracts/index.js';
import { CHARACTERS, STYLE_PARAMS, linesFor, type Style, type StyleParams, type TalkMoment } from './characters.js';
import { binomialAtLeast, binomialPmf, chanceAtLeast, chanceExactly, distAtLeast, distExactly, matchChance, matchDist } from './odds.js';
import { type Bid, bidRank, countMatching, legalBids } from './rules.js';
import { MAX_THINK, NEXT_DELAY, seatView, type QbGame, type QbInput, type SeatView } from './state.js';

/** Base think time per level, in steps (plus up to 13 steps of jitter, capped below MAX_THINK). */
const THINK: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 16, normal: 22, hard: 28 });
/** Steps an attract match lingers on its end before the next. */
export const ATTRACT_NEXT = 60;
/** Steps after the verdict when bots react (once). */
export const REACT_AT = 5;
/** Chance a bot adds a line to a bid or call. */
const TALK_CHANCE = 0.3;

/** How long `seat` thinks over this position (seeded by the position, so a replay waits the same). */
export function thinkFrames(view: Pick<SeatView, 'round' | 'seat' | 'history'>, level: BotLevel, seed = 0): number {
  const jitter = hash32(`qb/think/${seed}/${view.round}/${view.seat}/${view.history.length}`) % 14;
  return Math.min(MAX_THINK - 2, THINK[level] + jitter);
}

/** The style a seat plays with (from its character). */
export function styleOf(state: Pick<QbGame, 'cast'>, seat: number): Style {
  return CHARACTERS[state.cast[seat] ?? 0]!.style;
}

// ─── Judging bids ────────────────────────────────────────────────────────────────────────────────

/** Chances a bot works with for one face: P(count ≥ k) and P(count = k), given its view. */
export interface FaceOdds {
  atLeast(qty: number): number;
  exactly(qty: number): number;
}

/** The plain binomial odds `view.seat` sees (what normal bots and the agent seat use). */
export function plainOdds(view: Pick<SeatView, 'own' | 'total' | 'rules'>, face: number): FaceOdds {
  const unknown = view.total - view.own.length;
  return {
    atLeast: (qty) => chanceAtLeast({ qty, face }, view.own, unknown, view.rules),
    exactly: (qty) => chanceExactly({ qty, face }, view.own, unknown, view.rules),
  };
}

/** Easy bots' rough count: every unknown die matches 1 in 6, wild ones or not. */
function roughOdds(view: SeatView, face: number): FaceOdds {
  const unknown = view.total - view.own.length;
  const known = countMatching(view.own, face, { wild: false });
  return {
    atLeast: (qty) => binomialAtLeast(unknown, qty - known, 1 / 6),
    exactly: (qty) => binomialPmf(unknown, qty - known, 1 / 6),
  };
}

/** How much a bid of `face` by `seat` this round says about its dice, from the public trust record. */
export function trustIn(view: Pick<SeatView, 'told' | 'honest'>, seat: number, prior: number): number {
  const told = view.told[seat] ?? 0;
  const honest = view.honest[seat] ?? 0;
  return (honest + prior * 4) / (told + 4);
}

/** Hard bots' odds: each opponent's dice skewed toward the faces they bid this round. */
function modelOdds(view: SeatView, face: number, style: StyleParams): FaceOdds {
  const base = matchChance(face, view.rules);
  const groups: number[] = [];
  const chances: number[] = [];
  for (let o = 0; o < view.n; o++) {
    if (o === view.seat || view.counts[o]! <= 0) continue;
    let p = base;
    // Their latest bid this round on this face (or on 1s, which count for every face when wild).
    for (let k = view.history.length - 1; k >= 0; k--) {
      const b = view.history[k]!;
      if (b.by !== o) continue;
      if (b.face === face || (view.rules.wild && b.face === 1 && face !== 1)) p = base + trustIn(view, o, style.trust) * (1 - base) * 0.35;
      break;
    }
    groups.push(view.counts[o]!);
    chances.push(p);
  }
  const dist = matchDist(groups, chances);
  const known = countMatching(view.own, face, view.rules);
  return {
    atLeast: (qty) => distAtLeast(dist, qty - known),
    exactly: (qty) => distExactly(dist, qty - known),
  };
}

/** The odds a bot of `level` works with, one table per face. */
export function oddsFor(view: SeatView, level: BotLevel, style: StyleParams): FaceOdds[] {
  const out: FaceOdds[] = [];
  for (let face = 1; face <= 6; face++) out.push(level === 'easy' ? roughOdds(view, face) : level === 'hard' ? modelOdds(view, face, style) : plainOdds(view, face));
  return out;
}

const NOISE: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 0.2, normal: 0.06, hard: 0 });

// ─── Deciding ────────────────────────────────────────────────────────────────────────────────────

/** What the bot does on its turn (no timing): a raise, Bluff! or the exact call. */
export function decideTurn(view: SeatView, level: BotLevel, styleId: Style, rng: Rng): QbInput {
  const style = STYLE_PARAMS[styleId];
  const odds = oddsFor(view, level, style);
  const noise = NOISE[level];
  const jitter = (): number => (noise > 0 ? (rng.next() * 2 - 1) * noise : 0);
  const prev = view.bid;
  const said = (moment: TalkMoment): { line?: number } => {
    if (!rng.chance(TALK_CHANCE)) return {};
    const lines = linesFor(styleId, moment);
    return lines.length > 0 ? { line: rng.pick(lines) } : {};
  };

  if (prev !== null && prev.by !== view.seat) {
    const pPrev = odds[prev.face - 1]!.atLeast(prev.qty) + jitter();
    if (view.rules.exact && level !== 'easy' && view.own.length < view.rules.startDice) {
      const pExact = odds[prev.face - 1]!.exactly(prev.qty);
      if (pExact >= style.exactAbove && pExact > 1 - pPrev - 0.05) return { kind: 'exact', ...said('exact') };
    }
    if (pPrev < style.callBelow) return { kind: 'call', ...said('call') };
  }

  const bids = legalBids(prev, view.total, view.rules);
  if (bids.length === 0) return prev !== null && view.rules.exact && level !== 'easy' && odds[prev.face - 1]!.exactly(prev.qty) > 0.5 ? { kind: 'exact' } : { kind: 'call', ...said('call') };
  const minRank = bidRank(bids.reduce((a, b) => (bidRank(b, view.rules) < bidRank(a, view.rules) ? b : a)), view.rules);
  // Only the raises up to about a third of the table above the minimum: room to open near the
  // expected count, while a bid far above that is never better and costs time to score.
  const near = bids.filter((b) => bidRank(b, view.rules) - minRank <= 7 * Math.max(4, Math.ceil(view.total / 3)));
  const scored = near.map((b) => ({ bid: b, p: odds[b.face - 1]!.atLeast(b.qty) + jitter(), rank: bidRank(b, view.rules) - minRank }));
  const ok = scored.filter((s) => s.p >= style.bidAbove);
  const moment: TalkMoment = prev === null ? 'open' : 'raise';

  // A deliberate bluff: a bid on a face it holds none of, still plausible to the table.
  if (rng.chance(style.bluffRate)) {
    const lies = scored.filter((s) => s.p >= 0.1 && s.rank <= 14 && countMatching(view.own, s.bid.face, view.rules) === 0);
    if (lies.length > 0) {
      const lie = lies.reduce((a, b) => (b.rank < a.rank ? b : a));
      return { kind: 'bid', qty: lie.bid.qty, face: lie.bid.face, ...said('bluff') };
    }
  }
  if (ok.length === 0) {
    if (prev !== null) return { kind: 'call', ...said('call') };
    const best = scored.reduce((a, b) => (b.p > a.p ? b : a));
    return { kind: 'bid', qty: best.bid.qty, face: best.bid.face, ...said(moment) };
  }
  // Copycat: the last bid's face, when that raise is acceptable.
  if (prev !== null && rng.chance(style.follow)) {
    const same = ok.filter((s) => s.bid.face === prev.face || (view.rules.wild && prev.face === 1 && s.bid.face !== 1));
    if (same.length > 0) {
      const pick = aim(same, comfortFor(style, false), view);
      return { kind: 'bid', qty: pick.bid.qty, face: pick.bid.face, ...said(moment) };
    }
  }
  if (level === 'easy') {
    const pick = rng.pick(ok);
    return { kind: 'bid', qty: pick.bid.qty, face: pick.bid.face, ...said(moment) };
  }
  // Aim high: the strongest raise it is still comfortable with (a jump settles for less comfort),
  // so a round opens near the expected count and climbs in real steps instead of crawling by one.
  const best = aim(ok, comfortFor(style, rng.chance(style.jump)), view);
  return { kind: 'bid', qty: best.bid.qty, face: best.bid.face, ...said(moment) };
}

/** A scored raise. */
interface Scored {
  readonly bid: Bid;
  readonly p: number;
  readonly rank: number;
}

/**
 * How sure a bot wants to be of the bid it aims for: four fifths of the way from its bidding floor
 * to certainty (half-way when it jumps), never above 0.9.
 */
export function comfortFor(style: StyleParams, jumping: boolean): number {
  return Math.min(0.9, style.bidAbove + (1 - style.bidAbove) * (jumping ? 0.5 : 0.8));
}

/**
 * The raise a bot aims for among `list` (all acceptable): the highest one it still believes at
 * `comfort` or better, preferring a face it holds on a tie; when none is that sure, the likeliest
 * of the cheapest (the old careful step).
 */
function aim(list: readonly Scored[], comfort: number, view: SeatView): Scored {
  const held = (s: Scored): number => Math.min(2, countMatching(view.own, s.bid.face, view.rules));
  const sure = list.filter((s) => s.p >= comfort);
  if (sure.length > 0) return sure.reduce((a, b) => (b.rank > a.rank || (b.rank === a.rank && held(b) > held(a)) ? b : a));
  const value = (s: Scored): number => s.p - 0.02 * s.rank + 0.05 * held(s);
  return list.reduce((a, b) => (value(b) > value(a) ? b : a));
}

/** A bot's one line after a verdict, or null. */
export function reaction(view: SeatView, style: Style, rng: Rng): QbInput | null {
  const call = view.reveal;
  if (call === null) return null;
  const me = view.seat;
  let moment: TalkMoment | undefined;
  let chance = 0.5;
  if (view.winner === me) {
    moment = 'match';
    chance = 0.9;
  } else if (call.loser === me) moment = view.counts[me] === 0 ? 'out' : 'lost-die';
  else if (call.gainer === me) moment = 'gained';
  else if ((call.by === me && call.loser === call.against) || (call.against === me && call.loser === call.by)) moment = 'won-call';
  if (moment === undefined || !rng.chance(chance)) return null;
  const lines = linesFor(style, moment);
  return lines.length > 0 ? { kind: 'say', line: rng.pick(lines) } : null;
}

/**
 * `GameModule.bot` (also what plays house ducks): acts on its turn after its think time, reacts once
 * to a verdict, and in attract matches starts the next match. Reads the state only through
 * `seatView`, and never changes it.
 */
export function qbBot(state: QbGame, player: number, seatLevel: BotLevel, rng: Rng): QbInput | null {
  if (player < 0 || player >= state.n || state.setup !== null) return null;
  // The setup card's choice, when the match was set up there, else the seat's own level.
  const level = state.botLevel ?? seatLevel;
  if (state.phase === 'over') {
    // The last verdict ends the match at once, so the reaction to it (the winner's "match" line, the
    // loser's "out" line) is said here.
    if (state.call !== null && !state.said[player] && state.phaseFrames === REACT_AT) return reaction(seatView(state, player), styleOf(state, player), rng);
    const lead = state.winner >= 0 ? state.winner : 0;
    return state.attract && player === lead && state.phaseFrames >= Math.max(ATTRACT_NEXT, NEXT_DELAY) ? { kind: 'next' } : null;
  }
  if (state.phase === 'reveal') {
    const call = state.call;
    if (call === null || state.said[player] || state.phaseFrames !== call.verdictAt + REACT_AT) return null;
    return reaction(seatView(state, player), styleOf(state, player), rng);
  }
  if (state.phase !== 'bid' || state.turn !== player || state.counts[player]! <= 0) return null;
  const view = seatView(state, player);
  if (state.turnFrames < thinkFrames(view, level, state.seed)) return null;
  return decideTurn(view, level, styleOf(state, player), rng);
}

/** The bid a seat's chance table rates for an agent seat (exported for module-agent.ts). */
export function bidChance(view: SeatView, bid: Bid): number {
  return plainOdds(view, bid.face).atLeast(bid.qty);
}
