/**
 * What an agent seat (Claude or Codex through the hub's provider layer) sees and may do, the way
 * tic-tac-toe/module-agent.ts does it: `candidates` lists every legal move with the engine's
 * probability, `publicState` describes the table in plain text. The model answers with ONE
 * candidate id, so it can never bid out of turn or below the bid on the table.
 *
 * Both read the table through `seatView` only: the seat's own dice, the die counts, the bids and the
 * public reveals. Another seat's hidden dice never reach a prompt (module-agent.test.ts checks that
 * swapping them changes neither output, in hidden.test.ts).
 *
 * Scores: for a bid, the chance it holds if called (binomial over the hidden dice, given the seat's
 * own); for Bluff!, the chance the last bid fails; for the exact call, the chance the count is exact
 * (what the call wins). Higher is better for the seat, 0..1. A model's quip travels separately (the
 * `quip` input, cleaned by the provider layer and again by the step) and never changes play.
 */

import type { Candidate } from '../../engine/contracts/index.js';
import { plainOdds } from './bot.js';
import { CHARACTERS } from './characters.js';
import { bidRank, bidWords, legalBids } from './rules.js';
import { type QbGame, type QbInput, seatView } from './state.js';
import { cleanQuip } from './step.js';

const pct = (p: number): string => `${Math.round(p * 100)}%`;

/** `GameModule.candidates`: the legal moves for `player`, best first (empty when it is not their turn). */
export function qbCandidates(state: QbGame, player: number): readonly Candidate<QbInput>[] {
  if (player < 0 || player >= state.n) return [];
  if (state.phase !== 'bid' || state.turn !== player || state.counts[player]! <= 0) return [];
  const view = seatView(state, player);
  const odds = Array.from({ length: 6 }, (_, f) => plainOdds(view, f + 1));
  const out: Candidate<QbInput>[] = [];
  const prev = view.bid;
  if (prev !== null && prev.by !== player) {
    const holds = odds[prev.face - 1]!.atLeast(prev.qty);
    out.push({ id: 'bluff', label: `Call Bluff! on ${bidWords(prev)} (it fails ${pct(1 - holds)} of the time)`, score: round(1 - holds), input: { kind: 'call' } });
    if (view.rules.exact) {
      const exact = odds[prev.face - 1]!.exactly(prev.qty);
      const gain = view.own.length < view.rules.startDice ? 'win a die back' : 'lose nobody a die';
      out.push({ id: 'spot-on', label: `Spot on: exactly ${bidWords(prev)} (${pct(exact)}; right: ${gain}, wrong: lose a die)`, score: round(exact), input: { kind: 'exact' } });
    }
  }
  // Every legal raise (nearest first, so equal scores keep that order), each scored by the chance it
  // holds. The host may send a model only the best few by score; the list itself is complete.
  const bids = legalBids(prev, view.total, view.rules).sort((a, b) => bidRank(a, view.rules) - bidRank(b, view.rules));
  for (const b of bids) {
    const p = odds[b.face - 1]!.atLeast(b.qty);
    out.push({ id: `bid-${b.qty}x${b.face}`, label: `Bid ${bidWords(b)} (holds ${pct(p)} if called)`, score: round(p), input: { kind: 'bid', qty: b.qty, face: b.face } });
  }
  return out.sort((a, b) => b.score - a.score);
}

function round(p: number): number {
  return Math.round(Math.max(0, Math.min(1, p)) * 1000) / 1000;
}

/** `GameModule.publicState`: the table as `player` sees it. */
export function qbPublicState(state: QbGame, player: number): string {
  const view = seatView(state, player);
  const name = (s: number): string => (s === player ? 'You' : `${CHARACTERS[state.cast[s] ?? 0]!.name} (seat ${s + 1})`);
  const lines: string[] = [];
  lines.push(`Quack Bluff (liar's dice), round ${view.round}. You are seat ${player + 1} of ${view.n}.`);
  lines.push(`Rules: ${view.rules.wild ? '1s are wild (they count as every face; bids on 1s need half the quantity, back from 1s more than double)' : '1s are an ordinary face'}; ${view.rules.exact ? 'the exact call ("spot on") is allowed' : 'no exact call'}. A raise is more dice, or the same number of a higher face.`);
  lines.push(`Your dice: ${view.own.length > 0 ? view.own.join(' ') : 'none (you are out)'}.`);
  lines.push(`Dice on the table: ${view.total} (${view.counts.map((c, s) => `${name(s)} ${c}`).join(', ')}).`);
  if (view.history.length > 0) lines.push(`Bids this round: ${view.history.map((b) => `${name(b.by)} ${bidWords(b)}`).join('; ')}.`);
  else lines.push('No bid yet this round.');
  const trust = view.told.map((t, s) => (s === player || t === 0 ? '' : `${name(s)} ${view.honest[s]}/${t}`)).filter((x) => x !== '');
  if (trust.length > 0) lines.push(`Bids that held the face at past reveals: ${trust.join(', ')}.`);
  if (view.reveal !== null) lines.push(`Last call: ${name(view.reveal.by)} on ${name(view.reveal.against)}'s ${bidWords(view.reveal.bid)}, ${view.reveal.count} found.`);
  if (view.phase === 'over') lines.push(view.winner === player ? 'You won the match.' : `${name(view.winner)} won the match.`);
  else if (view.phase === 'bid') lines.push(view.turn === player ? 'It is your turn: raise the bid, or call.' : `It is ${name(view.turn)}'s turn.`);
  return lines.join('\n');
}

/** `GameModule.quip`: puts a provider's own words in its seat's bubble. Cleaned here as well; empty → null. */
export function quipInput(text: string): QbInput | null {
  const clean = cleanQuip(text);
  return clean === '' ? null : { kind: 'quip', text: clean };
}
