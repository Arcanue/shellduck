/**
 * Seeded bot tournaments, for the strength tests (bot.test.ts) and for tuning: whole matches through
 * the real step, with every seat played by `decideTurn` at a chosen level and style. Think times are
 * skipped (the seat to move acts at once) so a match costs a few thousand cheap steps.
 */

import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { createRng, hash32 } from '../../engine/contracts/index.js';
import { decideTurn } from './bot.js';
import type { Style } from './characters.js';
import { type Rules, countMatching, minQty } from './rules.js';
import { OPTION, seatView, type QbGame, type QbInput } from './state.js';
import { drainQb, newQb, stepQb } from './step.js';

/** One seat of a tournament table. */
export interface Entrant {
  readonly level: BotLevel;
  readonly style: Style;
}

/** How a seat played: turns, Bluff! calls, exact calls, bids it held none of the face for. */
export interface PlayStats {
  turns: number;
  calls: number;
  exacts: number;
  bluffs: number;
  bids: number;
  /** Sum over bids of how far above the smallest raise they went (in quantity). */
  jumps: number;
  /** Opening bids (the first of a round), and the sum of their quantities. */
  opens: number;
  openQty: number;
}

export function emptyStats(): PlayStats {
  return { turns: 0, calls: 0, exacts: 0, bluffs: 0, bids: 0, jumps: 0, opens: 0, openQty: 0 };
}

/** Plays one match to the end and returns the winning seat (or -1 if it ran too long). */
export function playMatch(seed: number, entrants: readonly Entrant[], rules?: Partial<Rules>, stats?: PlayStats[]): { winner: number; rounds: number; state: QbGame } {
  const seats = entrants.map((e) => ({ kind: 'bot' as const, name: 'Bot', level: e.level }));
  const options: Record<string, boolean | number> = { [OPTION.table]: entrants.length };
  if (rules?.wild !== undefined) options[OPTION.wild] = rules.wild;
  if (rules?.exact !== undefined) options[OPTION.exact] = rules.exact;
  const st = newQb(seed, { mode: 'vs-ai', seats, options });
  const rngs: Rng[] = entrants.map((_, p) => createRng(hash32(`qb/tour/${seed}/${p}`)));
  for (let guard = 0; guard < 200_000; guard++) {
    if (st.phase === 'over') break;
    const inputs: { player: number; input: QbInput }[] = [];
    if (st.phase === 'bid') {
      const p = st.turn;
      const view = seatView(st, p);
      const input = decideTurn(view, entrants[p]!.level, entrants[p]!.style, rngs[p]!);
      const s = stats?.[p];
      if (s !== undefined) {
        s.turns++;
        if (input.kind === 'call') s.calls++;
        else if (input.kind === 'exact') s.exacts++;
        else if (input.kind === 'bid') {
          s.bids++;
          if (countMatching(view.own, input.face, view.rules) === 0) s.bluffs++;
          s.jumps += Math.max(0, input.qty - (minQty(view.bid, input.face, view.rules) ?? input.qty));
          if (view.bid === null) {
            s.opens++;
            s.openQty += input.qty;
          }
        }
      }
      inputs.push({ player: p, input });
    } else if (st.phase === 'reveal' && st.call !== null && st.phaseFrames > st.call.verdictAt) {
      inputs.push({ player: 0, input: { kind: 'next' } });
    }
    stepQb(st, inputs);
    drainQb(st);
  }
  return { winner: st.winner, rounds: st.round, state: st };
}

/**
 * Wins per entrant over `matches` seeded matches, seats rotated every match so no seat is favoured.
 * `stats`, when given, collects how each entrant played.
 */
export function tournament(entrants: readonly Entrant[], matches: number, seed = 1, rules?: Partial<Rules>, stats?: PlayStats[]): number[] {
  const wins = entrants.map(() => 0);
  const n = entrants.length;
  for (let m = 0; m < matches; m++) {
    const shift = m % n;
    const table = entrants.map((_, i) => entrants[(i + shift) % n]!);
    const seatStats = stats === undefined ? undefined : table.map(() => emptyStats());
    const { winner } = playMatch(hash32(`qb/tour/${seed}/${m}`), table, rules, seatStats);
    if (winner >= 0) wins[(winner + shift) % n]!++;
    if (stats !== undefined && seatStats !== undefined) {
      seatStats.forEach((s, seat) => {
        const t = stats[(seat + shift) % n]!;
        t.turns += s.turns;
        t.calls += s.calls;
        t.exacts += s.exacts;
        t.bluffs += s.bluffs;
        t.bids += s.bids;
        t.jumps += s.jumps;
        t.opens += s.opens;
        t.openQty += s.openQty;
      });
    }
  }
  return wins;
}
