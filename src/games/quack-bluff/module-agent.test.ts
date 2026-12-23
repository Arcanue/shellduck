// Quack Bluff's agent seat: the candidates list every legal bid (not a capped few) and the calls,
// each with the engine's exact probability, best first.
import { describe, expect, it } from 'vitest';
import type { SeatInfo } from '../../engine/contracts/index.js';
import { plainOdds } from './bot.js';
import { qbCandidates } from './module-agent.js';
import { legalBids } from './rules.js';
import { seatView } from './state.js';
import { newQb, stepQb } from './step.js';

const seats = (n: number): SeatInfo[] => Array.from({ length: n }, (_, i) => (i === 0 ? { kind: 'local', name: 'You' } : { kind: 'bot', name: 'Bot', level: 'hard' }));

describe('quack-bluff agent seat', () => {
  it('offers every legal bid and the calls, each scored by its exact chance, best first', () => {
    const st = newQb(21, { mode: 'vs-ai', seats: seats(6), options: { table: 6 } });
    while (st.phase !== 'bid') stepQb(st, []);
    for (const step of [0, 1]) {
      if (step === 1) stepQb(st, [{ player: st.turn, input: { kind: 'bid', qty: 4, face: 3 } }]);
      const p = st.turn;
      const view = seatView(st, p);
      const cands = qbCandidates(st, p);
      const legal = legalBids(view.bid, view.total, view.rules);
      const bidCands = cands.filter((c) => c.input.kind === 'bid');
      // 30 dice on the table: far more than the 36 nearest raises the seat used to be offered.
      expect(legal.length).toBeGreaterThan(100);
      expect(bidCands).toHaveLength(legal.length);
      for (const b of legal) {
        const c = cands.find((x) => x.id === `bid-${b.qty}x${b.face}`);
        expect(c, `${b.qty}x${b.face}`).toBeDefined();
        expect(c!.score).toBeCloseTo(plainOdds(view, b.face).atLeast(b.qty), 3);
      }
      expect(cands.some((c) => c.id === 'bluff')).toBe(step === 1);
      for (let i = 1; i < cands.length; i++) expect(cands[i - 1]!.score).toBeGreaterThanOrEqual(cands[i]!.score);
    }
  });
});
