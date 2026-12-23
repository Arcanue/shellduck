/**
 * Pond Push's bots, and the plan search that the agent seat's candidates share (module-agent.ts).
 *
 * Fairness first: a bot never sees a rival's current plan. Everything here works on a `PublicView`
 * (`publicView(state, seat)`): the floe, every duck, who has locked in, and the seat's **own** draft;
 * rival drafts are simply not in it. `pondBot` builds that view before it thinks, so even though the
 * host hands it the whole state, nothing hidden can reach the choice (tested in hidden.test.ts).
 *
 * The search (catalog report 04 §5.4): sample K candidate plans (heuristic ones such as "go for the
 * nearest rival" or "back to the middle", their small variations, and random ones), simulate each
 * with the real fixed-point physics against a few **predicted** rival plans, and keep the plan with
 * the best expected outcome. The predictions are:
 * - stay: every rival duck stays put;
 * - mirror: every rival does what this plan does, turned to their side of the floe;
 * - aggressive: every rival duck charges the nearest duck of someone else.
 *
 * The levels differ in K, in which predictions they weigh and in how they pick (each one beats the
 * level below it clearly over a seeded tournament, bot.test.ts):
 * - easy: K = 6, against "stay" only, and a third of the time any plan from the better half.
 * - normal: K = 24, the mean over "stay" and "aggressive".
 * - hard: K = 60, the mean over all three predictions.
 *
 * All arithmetic is integer or fixed point, and randomness comes from the host's per-seat RNG, so
 * a bot standing in for a player stays in sync on both LAN peers.
 */

import type { BotLevel, Fixed, Rng } from '../../engine/contracts/index.js';
import { FIXED_ONE, fixedFromInt, fixedMul, fixedSqrt, hash32 } from '../../engine/contracts/index.js';
import { DIRECTIONS, MAX_POWER, launchVelocity, settled, stepSlide, type Duck, type Floe } from './physics.js';
import { FLOE_MIN, FLOE_SHRINK, OVER_DELAY, dirTowards, duckIndex, type Move, type Phase, type Plan, type PondInput, type PondState } from './module-state.js';

/** What one seat may know while planning: no rival drafts in here, by construction. */
export interface PublicView {
  /** The seat this view belongs to. */
  readonly me: number;
  readonly players: number;
  readonly ducksPer: number;
  readonly round: number;
  readonly phase: Phase;
  readonly phaseFrames: number;
  readonly planLimit: number;
  readonly floe: Floe;
  /** Copies of every duck (positions are public). */
  readonly ducks: readonly Duck[];
  /** Who has locked in (public: the UI shows it too). */
  readonly locked: readonly boolean[];
  /** This seat's own draft. */
  readonly myPlan: Plan;
  /** Every seat's plan, but only once revealed (empty while planning). */
  readonly revealed: readonly Plan[];
}

/** The view `seat` may plan from. Copies everything, so a planner can never write into the state. */
export function publicView(state: PondState, seat: number): PublicView {
  return {
    me: seat,
    players: state.players,
    ducksPer: state.ducksPer,
    round: state.round,
    phase: state.phase,
    phaseFrames: state.phaseFrames,
    planLimit: state.planLimit,
    floe: { ...state.floe },
    ducks: state.ducks.map((d) => ({ ...d })),
    locked: [...state.locked],
    myPlan: (state.plans[seat] ?? []).map((m) => ({ dir: m.dir, power: m.power })),
    revealed: state.phase === 'plan' ? [] : state.revealed.map((p) => p.map((m) => ({ dir: m.dir, power: m.power }))),
  };
}

/** Candidate plans sampled per level. */
export const BOT_K: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 6, normal: 24, hard: 60 });
/** Steps a bot "thinks" before it locks in, per level (plus up to 14 steps of jitter). */
const THINK: Readonly<Record<BotLevel, number>> = Object.freeze({ easy: 24, normal: 36, hard: 48 });
/** Steps an attract match lingers on its result before the next match. */
export const ATTRACT_NEXT = 60;
/** Steps a planning simulation runs at most (a slide has done its damage by then). */
const SIM_STEPS = 140;

export type Prediction = 'stay' | 'mirror' | 'aggressive';

const PREDICTIONS: Readonly<Record<BotLevel, readonly Prediction[]>> = Object.freeze({
  easy: Object.freeze(['stay'] as const),
  normal: Object.freeze(['stay', 'aggressive'] as const),
  hard: Object.freeze(['stay', 'mirror', 'aggressive'] as const),
});

/** Steps the bot in `seat` waits before locking in this round. */
export function thinkFrames(state: Pick<PondState, 'seed' | 'round' | 'match' | 'planLimit'>, seat: number, level: BotLevel): number {
  const jitter = hash32(`pond-push/think/${state.seed}/${state.match}/${state.round}/${seat}`) % 15;
  return Math.max(1, Math.min(state.planLimit - 4, THINK[level] + jitter));
}

/** `GameModule.bot`: plans and locks in once its think time is up; restarts attract matches. */
export function pondBot(state: PondState, player: number, seatLevel: BotLevel, rng: Rng): PondInput | null {
  if (state.setup !== null) return null;
  // The setup card's choice, when the match was set up there, else the seat's own level.
  const level = state.botLevel ?? seatLevel;
  if (state.phase === 'over') {
    return state.attract && player === 0 && state.phaseFrames >= Math.max(ATTRACT_NEXT, OVER_DELAY) ? { kind: 'next' } : null;
  }
  if (state.phase !== 'plan' || state.paused || state.locked[player] !== false) return null;
  if (state.phaseFrames < thinkFrames(state, player, level)) return null;
  const view = publicView(state, player);
  return { kind: 'plan', moves: choosePlan(view, level, rng), lock: true };
}

/** A scored plan. */
export interface ScoredPlan {
  readonly plan: Plan;
  /** Expected outcome for the planning seat, higher is better (integer points). */
  readonly score: number;
  /** How the plan was made ('stay', 'charge', 'centre', 'nudge', 'random'), for labels. */
  readonly kind: string;
}

/** The plan the bot picks at `level`. */
export function choosePlan(view: PublicView, level: BotLevel, rng: Rng): Plan {
  const ranked = rankPlans(view, BOT_K[level], PREDICTIONS[level], rng);
  if (ranked.length === 0) return view.myPlan;
  if (level === 'easy' && rng.chance(1 / 3)) return rng.pick(ranked.slice(0, Math.max(1, Math.ceil(ranked.length / 2)))).plan;
  return ranked[0]!.plan;
}

/**
 * Samples `k` candidate plans for `view.me`, scores each by its mean outcome over `predictions` and
 * returns them best first (ties keep sampling order). (Hedging towards the worst case was tried and
 * played worse: it freezes in fear of the aggressive prediction.)
 */
export function rankPlans(view: PublicView, k: number, predictions: readonly Prediction[], rng: Rng): ScoredPlan[] {
  const sampled = samplePlans(view, k, rng);
  const scored = sampled.map(({ plan, kind }, order) => {
    const outcomes = predictions.map((p) => evaluate(view, plan, predict(view, plan, p)));
    const sum = outcomes.reduce((a, b) => a + b, 0);
    return { plan, kind, order, score: Math.floor(sum / outcomes.length) };
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.map(({ plan, kind, score }) => ({ plan, kind, score }));
}

/** My ducks' indexes, the rival ducks' indexes (both only those on the ice). */
function sides(view: PublicView): { readonly mine: number[]; readonly rivals: number[] } {
  const mine: number[] = [];
  const rivals: number[] = [];
  view.ducks.forEach((d, i) => {
    if (!d.alive) return;
    (d.owner === view.me ? mine : rivals).push(i);
  });
  return { mine, rivals };
}

/** The duck nearest `from` among `pool` (by squared distance), or −1. */
function nearest(ducks: readonly Duck[], from: Duck, pool: readonly number[]): number {
  let best = -1;
  let bestD = 0;
  for (const i of pool) {
    const d = ducks[i]!;
    const dx = d.x - from.x;
    const dy = d.y - from.y;
    const dist = fixedMul(dx, dx) + fixedMul(dy, dy);
    if (best < 0 || dist < bestD) {
      best = i;
      bestD = dist;
    }
  }
  return best;
}

/** Distance of a point from the floe's centre. */
function radial(floe: Floe, x: Fixed, y: Fixed): Fixed {
  const dx = x - floe.cx;
  const dy = y - floe.cy;
  return fixedSqrt(fixedMul(dx, dx) + fixedMul(dy, dy));
}

/** Plans of every kind, `k` of them: the deterministic heuristics first, then variations and random ones. */
function samplePlans(view: PublicView, k: number, rng: Rng): { plan: Plan; kind: string }[] {
  const n = view.ducksPer;
  const { rivals } = sides(view);
  const alive = (j: number): boolean => view.ducks[duckIndex(view, view.me, j)]!.alive;
  const stay: Move[] = [];
  const charge: Move[] = [];
  const centre: Move[] = [];
  for (let j = 0; j < n; j++) {
    const d = view.ducks[duckIndex(view, view.me, j)]!;
    stay.push({ dir: view.myPlan[j]?.dir ?? 0, power: 0 });
    const target = alive(j) ? nearest(view.ducks, d, rivals) : -1;
    if (target >= 0) {
      const t = view.ducks[target]!;
      const dist = radial({ cx: d.x, cy: d.y, r: 0 }, t.x, t.y);
      // Enough push to arrive with speed: alone a duck slides about 4 units a power level.
      charge.push({ dir: dirTowards(t.x - d.x, t.y - d.y), power: clampPower(2 + Math.floor(dist / fixedFromInt(4))) });
    } else charge.push({ dir: 0, power: 0 });
    const out = radial(view.floe, d.x, d.y);
    centre.push(out < fixedFromInt(3) ? { dir: 0, power: 0 } : { dir: dirTowards(view.floe.cx - d.x, view.floe.cy - d.y), power: clampPower(Math.floor(out / fixedFromInt(5))) });
  }
  const out: { plan: Plan; kind: string }[] = [
    { plan: stay, kind: 'stay' },
    { plan: charge, kind: 'charge' },
    { plan: centre, kind: 'centre' },
  ];
  // Mixed: half the ducks charge, the others hold the middle.
  out.push({ plan: charge.map((m, j) => (j % 2 === 0 ? m : centre[j]!)), kind: 'mixed' });
  while (out.length < k) {
    const r = rng.int(3);
    if (r < 2) {
      // A nudge of a heuristic plan: each duck's direction ±1 and power ±1 at random.
      const base = r === 0 ? charge : centre;
      out.push({
        plan: base.map((m) => ({ dir: (m.dir + rng.int(3) - 1 + DIRECTIONS) % DIRECTIONS, power: clampPower(m.power + rng.int(3) - 1) })),
        kind: r === 0 ? 'charge' : 'centre',
      });
    } else {
      out.push({ plan: Array.from({ length: n }, () => ({ dir: rng.int(DIRECTIONS), power: rng.int(MAX_POWER + 1) })), kind: 'random' });
    }
  }
  // Ducks in the water never move.
  return out.slice(0, Math.max(1, k)).map(({ plan, kind }) => ({ plan: plan.map((m, j) => (alive(j) ? m : { dir: m.dir, power: 0 })), kind }));
}

function clampPower(p: number): number {
  return p < 0 ? 0 : p > MAX_POWER ? MAX_POWER : p;
}

/** Every seat's plan under a prediction (mine is `plan`). Never reads a rival's draft. */
export function predict(view: PublicView, plan: Plan, how: Prediction): Plan[] {
  const out: Plan[] = [];
  for (let q = 0; q < view.players; q++) {
    if (q === view.me) {
      out.push(plan);
      continue;
    }
    const moves: Move[] = [];
    for (let j = 0; j < view.ducksPer; j++) {
      const d = view.ducks[duckIndex(view, q, j)]!;
      if (!d.alive || how === 'stay') {
        moves.push({ dir: 0, power: 0 });
        continue;
      }
      if (how === 'mirror') {
        // My move for the same duck slot, turned by the angle between our starting sides.
        const mine = plan[j] ?? { dir: 0, power: 0 };
        const turn = Math.floor(((q - view.me + view.players) % view.players) * DIRECTIONS / view.players);
        moves.push({ dir: (mine.dir + turn) % DIRECTIONS, power: mine.power });
        continue;
      }
      const others: number[] = [];
      view.ducks.forEach((o, i) => {
        if (o.alive && o.owner !== q) others.push(i);
      });
      const t = nearest(view.ducks, d, others);
      moves.push(t < 0 ? { dir: 0, power: 0 } : { dir: dirTowards(view.ducks[t]!.x - d.x, view.ducks[t]!.y - d.y), power: 4 });
    }
    out.push(moves);
  }
  return out;
}

/** Runs one round's slide from the view with these plans, on copies. */
export function simulatePlans(view: Pick<PublicView, 'ducks' | 'floe' | 'ducksPer'>, plans: readonly Plan[], maxSteps = SIM_STEPS): Duck[] {
  const ducks = view.ducks.map((d) => ({ ...d }));
  ducks.forEach((d, i) => {
    if (!d.alive) return;
    const m = plans[Math.floor(i / view.ducksPer)]?.[i % view.ducksPer];
    if (m === undefined) return;
    const v = launchVelocity(m.dir, m.power);
    d.vx = v.vx;
    d.vy = v.vy;
  });
  for (let s = 0; s < maxSteps && !settled(ducks); s++) stepSlide(ducks, view.floe);
  return ducks;
}

/** Points for ducks on the ice, against rival ducks on the ice, and for room to spare at the edge. */
const ALIVE_POINTS = 1000;
const RIVAL_POINTS = 700;
const SAFE_POINTS = 40;

/**
 * How good the slide is for `view.me`: my ducks still on the ice, rival ducks knocked off (shared
 * between rivals in a crowd), and every surviving duck's margin from the edge after the next crack.
 */
export function evaluate(view: PublicView, plan: Plan, plans: readonly Plan[]): number {
  const after = simulatePlans(view, plans.map((p, q) => (q === view.me ? plan : p)));
  const nextR = view.floe.r - FLOE_SHRINK < FLOE_MIN ? FLOE_MIN : view.floe.r - FLOE_SHRINK;
  let mine = 0;
  let rivals = 0;
  let safety = 0;
  for (const d of after) {
    if (!d.alive) continue;
    const margin = nextR - radial(view.floe, d.x, d.y);
    // Margin in quarter units, from −8 (well past the next edge) to 16 (four units in).
    const q = Math.max(-8, Math.min(16, Math.floor((margin * 4) / FIXED_ONE)));
    if (d.owner === view.me) {
      mine++;
      safety += q;
    } else {
      rivals++;
      safety -= Math.floor(q / 2);
    }
  }
  const rivalSeats = Math.max(1, view.players - 1);
  return mine * ALIVE_POINTS - Math.floor((rivals * RIVAL_POINTS * 2) / (rivalSeats + 1)) + safety * SAFE_POINTS;
}
