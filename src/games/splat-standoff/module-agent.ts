/**
 * What an agent seat (a provider such as Claude or Codex playing through the hub) sees and may do.
 * `candidates` lists every legal plan with the engine's expected worth (normal's scoring, bot.ts)
 * and `publicState` describes the match in plain text. Both are built from `viewOf(state, player)`
 * alone, so neither can hold the other seat's locked plan, draft or hidden spot: the agent is asked
 * at the start of a round and commits blind, like everybody else.
 */

import type { Candidate } from '../../engine/contracts/index.js';
import { arenaRecords, publicBelief, scorePlans } from './bot.js';
import { NEXT_DELAY, pacesShow, revealLength, type SplatGame, type SplatInput } from './module-state.js';
import { FEATHERS, PELLETS, ROUND_LIMIT, SETS_TO_WIN, spotsOf, type Plan } from './rules.js';
import { RULES, tellPlan, tellSide, tellSpots } from './text.js';
import { viewOf } from './view.js';

/** A short stable id for a plan: 'start-3', 'dive-5', 'stay-brace', 'left-shoot-4'. */
export function planId(plan: Plan, from: number): string {
  if (plan.action === 'place') return `start-${plan.spot + 1}`;
  if (plan.action === 'dive') return `dive-${plan.spot + 1}`;
  const move = plan.spot === from ? 'stay' : plan.spot < from ? 'left' : 'right';
  return plan.target >= 0 ? `${move}-${plan.action}-${plan.target + 1}` : `${move}-${plan.action}`;
}

const NEXT: readonly Candidate<SplatInput>[] = Object.freeze([Object.freeze({ id: 'next', label: 'Continue', score: 0, input: Object.freeze({ kind: 'next' as const }) })]);

/** `GameModule.candidates`: the legal plans for `player`, best first (empty when it has nothing to decide). */
export function splatCandidates(state: SplatGame, player: number): readonly Candidate<SplatInput>[] {
  if (player !== 0 && player !== 1) return [];
  if (state.howto >= 0) return [];
  // Going on past a reveal or a card is the human's call against the computer (module-state `pacesShow`).
  if ((state.phase === 'reveal' || state.phase === 'set-over' || state.phase === 'match-over') && !pacesShow(state, player)) return [];
  if (state.phase === 'reveal') return state.phaseFrames >= revealLength(state.last) ? NEXT : [];
  if (state.phase === 'set-over' || state.phase === 'match-over') return state.phaseFrames >= NEXT_DELAY ? NEXT : [];
  if (state.phase !== 'place' && state.phase !== 'plan') return [];
  if (state.commits[player] !== null || state.sealed[player]) return [];
  const view = viewOf(state, player);
  const scored = scorePlans(view);
  const out = scored.plans.map((plan, i): Candidate<SplatInput> => {
    const text = tellPlan(plan, view.me.pos);
    return {
      id: planId(plan, view.me.pos),
      label: text.charAt(0).toUpperCase() + text.slice(1),
      // Expected worth in feathers, about -2.5 … 2.5; scaled to -1 … 1.
      score: Math.max(-1, Math.min(1, scored.ev[i]! / 2.5)) || 0,
      input: { kind: 'commit', plan },
    };
  });
  return out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const pct = (v: number): string => `${Math.round(v * 100)}%`;

/** `GameModule.publicState`: the match as text, from `player`'s side. */
export function splatPublicState(state: SplatGame, player: number): string {
  const view = viewOf(state, player === 1 ? 1 : 0);
  const me = view.me;
  const rv = view.rival;
  const lines: string[] = [];
  lines.push(`Splat Standoff: a blind paintball duel, best of ${SETS_TO_WIN * 2 - 1} sets. Sets won: you ${view.sets[0]}, rival ${view.sets[1]}.`);
  lines.push(view.lastFeather ? `Set ${view.set + 1}, Last Feather (sudden death on spots 2-4, one feather each, no Brace), round ${Math.max(1, view.round)}.` : `Set ${view.set + 1}, round ${Math.max(1, view.round)} of ${ROUND_LIMIT}.`);
  lines.push(`Spots are numbered 1-5 on both banks; in play now: ${view.arena.lo + 1}-${view.arena.hi + 1}.`);
  const cover = (c: readonly number[]): string => c.map((hp) => String(hp)).join(' ');
  lines.push(`You: ${me.pos < 0 ? 'no start spot yet' : `on spot ${me.pos + 1}`}, feathers ${me.feathers}/${view.lastFeather ? 1 : FEATHERS}, pellets ${me.pellets}/${PELLETS}, Charge ${me.charge}. Your cover (hit points, spots 1-5): ${cover(me.cover)}.`);
  lines.push(`Rival: feathers ${rv.feathers}/${view.lastFeather ? 1 : FEATHERS}, pellets ${rv.pellets}/${PELLETS}, Charge ${rv.charge}. Its cover: ${cover(rv.cover)}.`);
  if (me.pos >= 0) {
    const records = arenaRecords(view);
    const belief = publicBelief(records, 1 - view.seat, view.arena, rv.mask);
    const spots = spotsOf(rv.mask);
    // Masks say where a duck stands now; it still moves (or not) in the round being planned.
    if (spots.length === 1) lines.push(`The rival is on spot ${spots[0]! + 1} now (it was seen there); this round it can stay, step to a neighbouring spot or Dive.`);
    else lines.push(`The rival is on one of these spots now: ${spots.map((s) => `${s + 1} (${pct(belief[s]!)})`).join(', ')}; this round it can stay, step or Dive.`);
    const mine = spotsOf(view.myMask);
    lines.push(mine.length === 1 ? `The rival knows you are on spot ${mine[0]! + 1} now.` : `The rival only knows you are on one of: ${tellSpots(mine)}.`);
    const recent = records.slice(-4);
    if (recent.length > 0) {
      lines.push('Recent rounds:');
      for (const rec of recent) {
        const own = rec.sides[view.seat]!;
        const theirs = rec.sides[1 - view.seat]!;
        lines.push(` Round ${rec.round}: ${tellSide(rec, view.seat, 'You', true, own.at)} ${tellSide(rec, 1 - view.seat, 'The rival', false, theirs.at)}`);
      }
    }
  }
  switch (view.phase) {
    case 'place':
      lines.push(view.myPlan !== null ? 'You have picked your start spot.' : 'Pick your start spot in secret.');
      break;
    case 'plan':
      lines.push(view.myPlan !== null ? `You have locked in: ${tellPlan(view.myPlan, me.pos)}.` : `Plan this round in secret.${rv.locked ? ' The rival has locked in.' : ''}`);
      break;
    case 'reveal':
      lines.push('The round is being revealed.');
      break;
    case 'set-over':
      lines.push(view.setWinner === view.seat ? 'You won the set.' : 'The rival won the set.');
      break;
    case 'match-over':
      lines.push(view.matchWinner === view.seat ? 'You won the match.' : 'The rival won the match.');
      break;
    default:
      lines.push('The practice drill is running.');
  }
  lines.push('Rules:', ...RULES.map((r) => ` - ${r}`));
  return lines.join('\n');
}
