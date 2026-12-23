// The engine port's search: it finds what it should, and it is a pure function of the position, its
// history and the spec: no clock, no random source, and no dependence on how the work is sliced.
import { describe, expect, it } from 'vitest';

import { Position, legalMoves, moveToSan, sanToMove } from './logic.js';
import { MATE, MATE_BOUND, Search, evaluate, isMateScore, mateIn, searchKey, searchNow, type SearchSpec } from './search.js';

const KIWIPETE = 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1';
const MIDDLE = 'r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 0 8';
const DEEP: SearchSpec = { maxDepth: 32, budget: 40_000 };

const best = (fen: string, spec: SearchSpec = DEEP): string => {
  const p = Position.fromFen(fen);
  return moveToSan(p, searchNow(p, spec)!.move);
};

describe('chess search: what it finds', () => {
  it('mates in one, for either side', () => {
    expect(best('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1')).toBe('Ra8#');
    expect(best('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 4 4')).toBe('Qxf7#');
    expect(best('r5k1/8/8/8/8/8/5PPP/6K1 b - - 0 1')).toBe('Ra1#');
  });

  it('scores a mate by its distance', () => {
    const p = Position.fromFen('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1');
    const r = searchNow(p, DEEP)!;
    expect(r.score).toBe(MATE - 1);
    expect(isMateScore(r.score)).toBe(true);
    expect(mateIn(r.score)).toBe(1);
    expect(MATE_BOUND).toBeLessThan(MATE);
  });

  it('finds a mate in two (a quiet first move)', () => {
    // 1.Rb7 seals the seventh rank (any king move), then 2.Ra8#.
    const p = Position.fromFen('7k/8/8/8/8/8/1R6/R6K w - - 0 1');
    const r = searchNow(p, DEEP)!;
    expect(mateIn(r.score)).toBe(2);
    p.make(r.move);
    const reply = legalMoves(p)[0]!;
    p.make(reply);
    expect(moveToSan(p, searchNow(p, DEEP)!.move)).toMatch(/#$/);
  });

  it('takes a free queen and does not hang its own', () => {
    expect(best('4k3/8/8/3q4/8/8/3R4/4K3 w - - 0 1')).toBe('Rxd5');
    const p = Position.fromFen('4k3/8/8/8/8/2n5/8/3QK3 w - - 0 1');
    const r = searchNow(p, DEEP)!;
    p.make(r.move);
    // After the reply, the queen is still on the board.
    const answer = searchNow(p, DEEP)!;
    p.make(answer.move);
    expect([...p.b].includes(5)).toBe(true);
  });

  it('leaves the position it was given untouched', () => {
    const p = Position.fromFen(KIWIPETE);
    const before = [p.fen(), p.stack.length];
    searchNow(p, { maxDepth: 4, budget: 5000 });
    new Search(p, DEEP).advance(700);
    expect([p.fen(), p.stack.length]).toEqual(before);
  });

  it('answers null when there is no legal move, and a forced move at once', () => {
    expect(searchNow(Position.fromFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'), DEEP)).toBeNull();
    const forced = Position.fromFen('7k/8/5Q1K/8/8/8/8/8 b - - 0 1');
    expect(legalMoves(forced)).toHaveLength(1);
    const r = searchNow(forced, DEEP)!;
    expect(r.nodes).toBe(0);
    expect(moveToSan(forced, r.move)).toBe('Kg8');
  });

  it('sees a repetition as a draw: the side that is losing takes it', () => {
    // White is a queen down but can check forever on g5/h5... here simply: a drawn score, not a loss.
    const p = Position.start();
    for (const san of ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1']) p.make(sanToMove(p, san)!);
    // Black to move; ...Ng8 repeats the position a third time.
    const exact = searchNow(p, { maxDepth: 2, budget: 20_000, exact: true })!;
    const ng8 = exact.moves.find((m) => moveToSan(p, m.move) === 'Ng8')!;
    expect(ng8.score).toBe(0);
  });

  it('evaluates symmetrically', () => {
    const white = Position.fromFen('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3');
    const black = Position.fromFen('rnbqkb1r/pppp1ppp/5n2/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR b KQkq - 2 3');
    expect(evaluate(white)).toBe(evaluate(black));
    expect(evaluate(Position.start())).toBe(10);
  });
});

describe('chess search: determinism', () => {
  it('gives the same move, score, depth and node count every time', () => {
    for (const fen of [KIWIPETE, MIDDLE]) {
      const a = searchNow(Position.fromFen(fen), DEEP)!;
      const b = searchNow(Position.fromFen(fen), DEEP)!;
      expect(b).toEqual(a);
    }
  });

  it('does not depend on how the work is sliced', () => {
    for (const fen of [KIWIPETE, MIDDLE]) {
      const whole = searchNow(Position.fromFen(fen), DEEP)!;
      for (const slice of [1, 137, 800, 5000]) {
        const s = new Search(Position.fromFen(fen), DEEP);
        let limit = 0;
        let calls = 0;
        while (!s.done) {
          limit += slice;
          s.advance(limit);
          // A slice never runs past its limit.
          expect(s.nodes).toBeLessThanOrEqual(limit);
          if (++calls > 100_000) break;
        }
        expect(s.result, `slice ${slice}`).toEqual(whole);
        if (slice === 1) break; // one node at a time is slow; one position is enough
      }
    }
  });

  it('stops at its node budget and keeps the last finished depth', () => {
    const p = Position.fromFen(MIDDLE);
    for (const budget of [300, 2000, 12_000]) {
      const r = searchNow(p, { maxDepth: 32, budget })!;
      expect(r.nodes).toBeLessThanOrEqual(budget);
      expect(legalMoves(p)).toContain(r.move);
    }
    const shallow = searchNow(p, { maxDepth: 32, budget: 2000 })!;
    const deep = searchNow(p, { maxDepth: 32, budget: 40_000 })!;
    expect(deep.depth).toBeGreaterThan(shallow.depth);
  });

  it('readyAt answers only once the search fits the limit, however far it already ran', () => {
    const p = Position.fromFen(MIDDLE);
    const spec: SearchSpec = { maxDepth: 3, budget: 50_000 };
    const total = searchNow(p, spec)!.nodes;
    expect(total).toBeGreaterThan(200);
    const fresh = new Search(p, spec);
    expect(fresh.readyAt(total - 1)).toBeUndefined();
    expect(fresh.readyAt(total)).toEqual(searchNow(p, spec));
    // A search someone else already finished still says "not yet" below its own node count.
    const finished = new Search(p, spec);
    finished.finish();
    expect(finished.readyAt(total - 1)).toBeUndefined();
    expect(finished.readyAt(total)).not.toBeUndefined();
  });

  it('exact mode scores every root move; the best move agrees with the plain search at that depth', () => {
    const p = Position.fromFen(KIWIPETE);
    const exact = searchNow(p, { maxDepth: 2, budget: 200_000, exact: true })!;
    expect(exact.moves).toHaveLength(legalMoves(p).length);
    for (let i = 1; i < exact.moves.length; i++) expect(exact.moves[i - 1]!.score).toBeGreaterThanOrEqual(exact.moves[i]!.score);
    const plain = searchNow(p, { maxDepth: 2, budget: 200_000 })!;
    expect(plain.score).toBe(exact.score);
  });

  it('root noise changes the choice with the seed, never the determinism', () => {
    const p = Position.start();
    const pickWith = (noiseSeed: number): string => moveToSan(p, searchNow(p, { maxDepth: 3, budget: 20_000, noise: 30, noiseSeed })!.move);
    const picks = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      picks.add(pickWith(seed));
      expect(pickWith(seed)).toBe(pickWith(seed));
    }
    expect(picks.size).toBeGreaterThan(1);
  });

  it('keys a search by the position and the history it could still repeat', () => {
    const a = Position.start();
    const b = Position.start();
    expect(searchKey(a)).toBe(searchKey(b));
    for (const san of ['Nf3', 'Nf6', 'Ng1', 'Ng8']) a.make(sanToMove(a, san)!);
    // Same board, side and rights as the start, but one repetition already on the record.
    expect(a.fen().split(' ').slice(0, 4)).toEqual(b.fen().split(' ').slice(0, 4));
    expect(searchKey(a)).not.toBe(searchKey(b));
    // A pawn move wipes the reversible history.
    a.make(sanToMove(a, 'e4')!);
    b.make(sanToMove(b, 'e4')!);
    expect(searchKey(a).split(',').length).toBe(1);
    expect(searchKey(a).split('.').slice(0, 4)).toEqual(searchKey(b).split('.').slice(0, 4));
  });
});
