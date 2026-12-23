/**
 * What an agent seat (a provider such as Claude or Codex playing through the hub) sees and may do,
 * the way tic-tac-toe/module-agent.ts does it:
 * - `candidates`: a handful of whole plans for the seat's ducks, each scored by the engine (the same
 *   search the hard bot runs, against predicted rival plans), so the model picks ONE by id and can
 *   never send an illegal plan. Choosing one locks it in.
 * - `publicState`: the floe and every duck as text, the seat's own draft, who has locked in, and,
 *   once revealed, everyone's plans.
 *
 * Blind commit (report 04 §0.3): both are built from `publicView`, which holds no rival draft, so a
 * rival's plan cannot reach a prompt before the reveal (hidden.test.ts varies the rival drafts and
 * checks that neither output changes). Both are pure: the candidates' sampling RNG is seeded from
 * the match seed, round and seat, never from the host.
 */

import type { Candidate } from '../../engine/contracts/index.js';
import { createRng, fixedMul, fixedSqrt, fromFixed, hash32 } from '../../engine/contracts/index.js';
import { publicView, rankPlans, type PublicView } from './bot.js';
import { FLOE_MIN, FLOE_SHRINK, OVER_DELAY, canPlan, duckIndex, ducksLeft, type Plan, type PondInput, type PondState } from './module-state.js';

/** Compass names of the 16 directions (0 = east, turning clockwise on screen: 4 = south). */
export const COMPASS: readonly string[] = Object.freeze(['E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW', 'N', 'NNE', 'NE', 'ENE']);

/** Most candidates offered to a model. */
export const MAX_CANDIDATES = 6;
/** Plans sampled to find them. */
const SAMPLES = 40;

/** A plan as words: "duck 1 NE power 4, duck 2 stays, …" (ducks in the water are left out). */
export function describePlan(view: Pick<PublicView, 'ducks' | 'ducksPer' | 'me'>, plan: Plan): string {
  const parts: string[] = [];
  plan.forEach((m, k) => {
    if (!view.ducks[duckIndex(view, view.me, k)]!.alive) return;
    parts.push(m.power === 0 ? `duck ${k + 1} stays` : `duck ${k + 1} ${COMPASS[m.dir & 15]!} power ${m.power}`);
  });
  return parts.join(', ');
}

/** `GameModule.candidates`: up to six distinct engine-scored plans (best first), or "next match". */
export function pondCandidates(state: PondState, player: number): readonly Candidate<PondInput>[] {
  if (!Number.isInteger(player) || player < 0 || player >= state.players) return [];
  if (state.phase === 'over') {
    return state.phaseFrames >= OVER_DELAY ? [{ id: 'next', label: 'Start the next match', score: 0, input: { kind: 'next' } }] : [];
  }
  if (!canPlan(state, player)) return [];
  const view = publicView(state, player);
  const rng = createRng(hash32(`pond-push/agent/${state.seed}/${state.match}/${state.round}/${player}`));
  const ranked = rankPlans(view, SAMPLES, ['stay', 'mirror', 'aggressive'], rng);
  const seen = new Set<string>();
  const picked: (typeof ranked)[number][] = [];
  for (const r of ranked) {
    const key = r.plan.map((m) => (m.power === 0 ? '0' : `${m.dir}:${m.power}`)).join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(r);
    if (picked.length >= MAX_CANDIDATES) break;
  }
  // Always offer standing still, so a careful model has the option.
  if (!picked.some((r) => r.plan.every((m) => m.power === 0))) {
    const still = ranked.find((r) => r.plan.every((m) => m.power === 0));
    if (still !== undefined) picked[picked.length >= MAX_CANDIDATES ? MAX_CANDIDATES - 1 : picked.length] = still;
  }
  const top = Math.max(1, ...picked.map((r) => Math.abs(r.score)));
  return picked.map((r, i) => ({
    id: `plan-${i + 1}`,
    label: `${styleLabel(r.kind, r.plan)}: ${describePlan(view, r.plan)}`,
    score: Math.round((r.score / top) * 1000) / 1000 || 0,
    input: { kind: 'plan', moves: r.plan.map((m) => ({ dir: m.dir, power: m.power })), lock: true },
  }));
}

function styleLabel(kind: string, plan: Plan): string {
  if (plan.every((m) => m.power === 0)) return 'Hold still';
  switch (kind) {
    case 'charge':
      return 'Charge the nearest rivals';
    case 'centre':
      return 'Fall back to the middle';
    case 'mixed':
      return 'Half charge, half hold the middle';
    default:
      return 'A wild mix';
  }
}

/** Formats a fixed-point number with one decimal (text only). */
function num(v: number): string {
  return (Math.round(fromFixed(v) * 10) / 10).toFixed(1);
}

/** `GameModule.publicState`: what `player` may know, as text. Rival drafts are never in it. */
export function pondPublicState(state: PondState, player: number): string {
  const view = publicView(state, player);
  const f = view.floe;
  const lines: string[] = [
    `Pond Push, match ${state.match + 1}, round ${view.round + 1}. ${view.players} players; you are seat ${player + 1}.`,
    'Rubber ducks (radius 1) on an ice floe that shrinks every round; a duck whose centre leaves the floe is out.',
    'Each round every player secretly gives each duck a direction (16 compass points, y grows southwards) and a power 0-5 (0 stays; alone, a duck slides about 4 units per power level), then all ducks slide at once and bump.',
    `Floe: centre (${num(f.cx)}, ${num(f.cy)}), radius ${num(f.r)}. The next crack takes it to about ${num(Math.max(f.r - FLOE_SHRINK, FLOE_MIN))}.`,
  ];
  for (let q = 0; q < view.players; q++) {
    const who = q === player ? 'Your' : `Seat ${q + 1}'s`;
    const ducks: string[] = [];
    for (let k = 0; k < view.ducksPer; k++) {
      const d = view.ducks[duckIndex(view, q, k)]!;
      if (!d.alive) {
        ducks.push(`duck ${k + 1} is out`);
        continue;
      }
      const dx = d.x - f.cx;
      const dy = d.y - f.cy;
      const edge = f.r - fixedSqrt(fixedMul(dx, dx) + fixedMul(dy, dy));
      ducks.push(`duck ${k + 1} at (${num(d.x)}, ${num(d.y)}), ${num(edge)} from the edge`);
    }
    const status = view.phase === 'plan' ? (view.locked[q] === true ? ' [locked in]' : ' [planning]') : '';
    lines.push(`${who} ducks (${ducksLeft(state, q)} left)${status}: ${ducks.join('; ')}.`);
  }
  if (view.phase === 'plan') {
    lines.push(`Your current plan: ${describePlan(view, view.myPlan) || 'nothing to move'}.`);
    lines.push('Rival plans stay hidden until everyone has locked in.');
    const left = Math.max(0, Math.ceil((view.planLimit - view.phaseFrames) / 30));
    lines.push(`Planning time left: about ${left} s.`);
  } else if (view.revealed.length > 0) {
    view.revealed.forEach((plan, q) => lines.push(`Seat ${q + 1}${q === player ? ' (you)' : ''} played: ${describePlan({ ducks: view.ducks, ducksPer: view.ducksPer, me: q }, plan) || 'nothing'}.`));
  }
  if (state.phase === 'over') lines.push(state.winner >= 0 ? `Seat ${state.winner + 1}${state.winner === player ? ' (you)' : ''} won the match.` : 'The match is a draw.');
  lines.push(`Matches won: ${state.wins.map((w, q) => `seat ${q + 1} ${w}`).join(', ')}.`);
  return lines.join('\n');
}
