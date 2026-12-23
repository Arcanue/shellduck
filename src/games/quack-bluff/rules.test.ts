// Quack Bluff's rules as tables: bid order and legality (wild ones on and off), counting, the
// Bluff! call, the exact call, who starts next, elimination and the end of a match.
import { describe, expect, it } from 'vitest';
import {
  type Bid,
  aliveSeats,
  bidRank,
  bidWords,
  countTable,
  isRaise,
  legalBids,
  matchWinner,
  minQty,
  nextAlive,
  settleBluff,
  settleExact,
  starterAfter,
} from './rules.js';

const WILD = { wild: true } as const;
const PLAIN = { wild: false } as const;
const b = (qty: number, face: number): Bid => ({ qty, face });

describe('quack-bluff rules: raises', () => {
  // [previous, next, legal with wild ones, legal without]
  const table: [Bid | null, Bid, boolean, boolean][] = [
    [null, b(1, 2), true, true],
    [null, b(3, 6), true, true],
    [null, b(2, 1), false, true], // no opening on 1s with wild ones
    [null, b(0, 4), false, false],
    [null, b(21, 4), false, false], // more than the table (20 dice)
    [null, b(2, 7), false, false],
    [b(3, 4), b(3, 5), true, true], // same quantity, higher face
    [b(3, 4), b(3, 4), false, false],
    [b(3, 4), b(3, 3), false, false],
    [b(3, 4), b(4, 2), true, true], // higher quantity, any face
    [b(3, 6), b(4, 2), true, true],
    [b(4, 5), b(2, 1), true, false], // to 1s: half rounded up (wild); a lower quantity otherwise
    [b(5, 5), b(3, 1), true, false],
    [b(5, 5), b(2, 1), false, false],
    [b(4, 5), b(4, 1), true, false], // plain: 1 is the lowest face, so the same quantity of 1s is lower
    [b(4, 5), b(5, 1), true, true],
    [b(2, 1), b(3, 1), true, true], // 1s to 1s: more
    [b(2, 1), b(2, 1), false, false],
    [b(2, 1), b(5, 3), true, true], // from 1s: more than double (2q + 1) with wild ones
    [b(2, 1), b(4, 6), false, true],
    [b(2, 1), b(2, 6), false, true], // plain: same quantity, higher face
    [b(20, 6), b(10, 1), true, false], // the top of the table still has a raise to 1s when wild
    [b(20, 1), b(20, 6), false, true],
  ];
  for (const [prev, next, wild, plain] of table) {
    const name = `${prev === null ? 'opening' : `${prev.qty}×${prev.face}`} → ${next.qty}×${next.face}`;
    it(`${name}: wild ${wild}, plain ${plain}`, () => {
      expect(isRaise(prev, next, 20, WILD)).toBe(wild);
      expect(isRaise(prev, next, 20, PLAIN)).toBe(plain);
    });
  }

  it('minQty matches isRaise for every face and previous bid', () => {
    const prevs: (Bid | null)[] = [null, b(1, 2), b(3, 4), b(4, 1), b(7, 6), b(10, 1)];
    for (const rules of [WILD, PLAIN]) {
      for (const prev of prevs) {
        for (let face = 1; face <= 6; face++) {
          const min = minQty(prev, face, rules);
          for (let qty = 1; qty <= 20; qty++) {
            expect(isRaise(prev, b(qty, face), 20, rules), `${JSON.stringify(prev)} ${qty}×${face} wild=${rules.wild}`).toBe(min !== undefined && qty >= min);
          }
        }
      }
    }
  });

  it('lists every legal bid, and none when the top bid is on the table', () => {
    expect(legalBids(null, 3, PLAIN)).toHaveLength(18);
    expect(legalBids(null, 3, WILD)).toHaveLength(15);
    expect(legalBids(b(3, 1), 3, WILD)).toEqual([]);
    expect(legalBids(b(3, 6), 3, PLAIN)).toEqual([]);
    expect(legalBids(b(3, 6), 3, WILD)).toEqual([b(2, 1), b(3, 1)]);
    for (const bid of legalBids(b(4, 3), 12, WILD)) expect(isRaise(b(4, 3), bid, 12, WILD)).toBe(true);
  });

  it('ranks bids so every raise outranks what it raises', () => {
    for (const rules of [WILD, PLAIN]) {
      for (const prev of [b(1, 2), b(3, 4), b(5, 1), b(4, 6)]) {
        for (const next of legalBids(prev, 20, rules)) expect(bidRank(next, rules), `${prev.qty}×${prev.face} → ${next.qty}×${next.face}`).toBeGreaterThan(bidRank(prev, rules));
      }
    }
  });

  it('says bids in words', () => {
    expect(bidWords(b(4, 5))).toBe('four 5s');
    expect(bidWords(b(1, 3))).toBe('one 3');
    expect(bidWords(b(14, 6))).toBe('14 6s');
  });
});

describe('quack-bluff rules: calls', () => {
  const hands = [
    [1, 2, 5, 5, 6],
    [3, 5, 6, 6, 6],
    [1, 1, 4],
  ];

  it('counts wild ones toward every face but 1', () => {
    expect(countTable(hands, 5, WILD)).toBe(6);
    expect(countTable(hands, 5, PLAIN)).toBe(3);
    expect(countTable(hands, 1, WILD)).toBe(3);
    expect(countTable(hands, 6, WILD)).toBe(7);
    expect(countTable(hands, 4, PLAIN)).toBe(1);
  });

  // [bid, rules, count, bid stood, loser]: seat 0 bid, seat 1 calls.
  const calls: [Bid, typeof WILD | typeof PLAIN, number, boolean, number][] = [
    [b(6, 5), WILD, 6, true, 1], // exactly enough: the caller loses
    [b(5, 5), WILD, 6, true, 1],
    [b(7, 5), WILD, 6, false, 0], // one short: the bidder loses
    [b(4, 5), PLAIN, 3, false, 0],
    [b(3, 5), PLAIN, 3, true, 1],
    [b(3, 1), WILD, 3, true, 1],
  ];
  for (const [bid, rules, count, stood, loser] of calls) {
    it(`Bluff! on ${bid.qty}×${bid.face} (wild ${rules.wild}): ${count} counted, seat ${loser} loses`, () => {
      expect(settleBluff(hands, bid, 0, 1, rules)).toEqual({ count, bidStood: stood, loser, gainer: -1 });
    });
  }

  it('the exact call: right gains the caller a die (up to the start), wrong loses one', () => {
    const rules = { wild: true, exact: true, startDice: 5 };
    // Seat 2 holds 3 dice: a right call gives one back.
    expect(settleExact(hands, b(6, 5), 2, rules)).toEqual({ count: 6, bidStood: true, loser: -1, gainer: 2 });
    // Seat 1 holds all 5: right, but nothing to gain.
    expect(settleExact(hands, b(6, 5), 1, rules)).toEqual({ count: 6, bidStood: true, loser: -1, gainer: -1 });
    // Wrong both ways: too few or too many.
    expect(settleExact(hands, b(5, 5), 2, rules)).toEqual({ count: 6, bidStood: false, loser: 2, gainer: -1 });
    expect(settleExact(hands, b(7, 5), 2, rules)).toEqual({ count: 6, bidStood: false, loser: 2, gainer: -1 });
  });
});

describe('quack-bluff rules: turns, elimination and the end', () => {
  it('passes the turn clockwise, skipping players who are out', () => {
    expect(nextAlive([5, 5, 5, 5], 0)).toBe(1);
    expect(nextAlive([5, 5, 5, 5], 3)).toBe(0);
    expect(nextAlive([5, 0, 0, 2], 0)).toBe(3);
    expect(nextAlive([5, 0, 0, 2], 3)).toBe(0);
    expect(nextAlive([0, 0, 0, 0], 1)).toBe(-1);
  });

  it('the loser of a die starts the next round, or the next player still in when they went out', () => {
    expect(starterAfter([4, 2, 5], 1)).toBe(1);
    expect(starterAfter([4, 0, 5], 1)).toBe(2);
    expect(starterAfter([4, 5, 0], 2)).toBe(0);
  });

  it('a player with no dice is out; the last player with dice wins', () => {
    expect(aliveSeats([3, 0, 1, 0])).toEqual([0, 2]);
    expect(matchWinner([3, 0, 1, 0])).toBe(-1);
    expect(matchWinner([0, 0, 1, 0])).toBe(2);
    expect(matchWinner([0, 0, 0, 0])).toBe(-1);
  });
});
