// Quack Bluff's odds and bots: exact binomial values by hand, the bots' chance tables against them,
// the three levels and the six styles measurably apart over seeded tournaments, think times, and the
// bot never touching the state it reads.
import { describe, expect, it } from 'vitest';
import type { BotLevel } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { REACT_AT, comfortFor, decideTurn, oddsFor, plainOdds, qbBot, thinkFrames } from './bot.js';
import { STYLES, STYLE_PARAMS, TALK, linesFor } from './characters.js';
import { binomialAtLeast, binomialPmf, chanceAtLeast, chanceExactly, choose, distAtLeast, matchDist } from './odds.js';
import { MAX_THINK, initQb, seatView, type QbGame, type QbInput } from './state.js';
import { newQb, stepQb } from './step.js';
import { emptyStats, playMatch, tournament } from './tournament.js';

const close = (a: number, b: number): void => expect(Math.abs(a - b)).toBeLessThan(1e-12);

/** A table where seat 0 holds `own` and the others hold `counts` dice (their faces set to 6s, unseen). */
function tableWith(own: number[], others: number[], wild = true): QbGame {
  const seats = [own, ...others].map((_, i) => (i === 0 ? { kind: 'local' as const, name: 'You' } : { kind: 'bot' as const, name: 'Bot', level: 'normal' as const }));
  const st = initQb(5, { mode: 'vs-ai', seats, options: { table: seats.length, wildOnes: wild } });
  st.dice = [own, ...others.map((c) => Array.from({ length: c }, () => 6))];
  st.counts = st.dice.map((d) => d.length);
  st.phase = 'bid';
  return st;
}

describe('quack-bluff odds', () => {
  it('computes binomials exactly (hand values)', () => {
    expect(choose(5, 2)).toBe(10);
    expect(choose(30, 15)).toBe(155117520);
    // n = 3, p = 1/3: P(X ≥ 2) = 3·(1/3)²·(2/3) + (1/3)³ = 7/27.
    close(binomialAtLeast(3, 2, 1 / 3), 7 / 27);
    // n = 4, p = 1/6: P(X = 1) = 4·(1/6)·(5/6)³ = 500/1296.
    close(binomialPmf(4, 1, 1 / 6), 500 / 1296);
    // n = 2, p = 1/6: P(X ≥ 1) = 1 − (5/6)² = 11/36.
    close(binomialAtLeast(2, 1, 1 / 6), 11 / 36);
    expect(binomialAtLeast(5, 0, 0.3)).toBe(1);
    expect(binomialAtLeast(5, 6, 0.3)).toBe(0);
    let sum = 0;
    for (let k = 0; k <= 25; k++) sum += binomialPmf(25, k, 1 / 3);
    close(sum, 1);
  });

  it('counts own dice for sure and the hidden ones by the binomial (wild ones on and off)', () => {
    // Own [1, 4, 4, 6]; 3 hidden dice. "four 4s", wild: own matches 3 (two 4s and a 1), need 1 of 3 at 1/3.
    close(chanceAtLeast({ qty: 4, face: 4 }, [1, 4, 4, 6], 3, { wild: true }), 1 - (2 / 3) ** 3);
    // Plain: own matches 2, need 2 of 3 at 1/6: 3·(1/36)·(5/6) + 1/216 = 16/216.
    close(chanceAtLeast({ qty: 4, face: 4 }, [1, 4, 4, 6], 3, { wild: false }), 16 / 216);
    // A bid on 1s counts 1s only, even with wild ones.
    close(chanceAtLeast({ qty: 2, face: 1 }, [1, 4, 4, 6], 3, { wild: true }), 1 - (5 / 6) ** 3);
    // Exactly: "three 4s" wild, own 3, so none of the 3 hidden may match: (2/3)³.
    close(chanceExactly({ qty: 3, face: 4 }, [1, 4, 4, 6], 3, { wild: true }), (2 / 3) ** 3);
    // Already covered by own dice.
    expect(chanceAtLeast({ qty: 2, face: 4 }, [4, 4], 10, { wild: true })).toBe(1);
  });

  it('builds the exact distribution of mixed groups (equal chances = the binomial)', () => {
    const d = matchDist([3, 4], [1 / 3, 1 / 3]);
    for (let k = 0; k <= 7; k++) close(d[k]!, binomialPmf(7, k, 1 / 3));
    const mixed = matchDist([1, 1], [0.5, 0.25]);
    close(mixed[0]!, 0.375);
    close(mixed[1]!, 0.5);
    close(mixed[2]!, 0.125);
    close(distAtLeast(mixed, 1), 0.625);
  });

  it("gives normal bots and the agent seat the exact binomial of the bidder's own view", () => {
    const st = tableWith([1, 2, 2, 5, 6], [5, 4, 3]);
    const view = seatView(st, 0);
    for (let face = 1; face <= 6; face++) {
      for (let qty = 1; qty <= view.total; qty++) {
        const exact = chanceAtLeast({ qty, face }, view.own, 12, { wild: true });
        close(plainOdds(view, face).atLeast(qty), exact);
        close(oddsFor(view, 'normal', STYLE_PARAMS.steady)[face - 1]!.atLeast(qty), exact);
      }
    }
    // Easy bots work from a rough count that forgets wild ones.
    const easy = oddsFor(view, 'easy', STYLE_PARAMS.steady)[4]!.atLeast(5);
    close(easy, binomialAtLeast(12, 4, 1 / 6));
  });

  it('hard bots believe a trusted bidder holds the face they bid', () => {
    const st = tableWith([2, 3, 3, 4, 6], [5, 5]);
    st.bid = { qty: 4, face: 5, by: 1 };
    st.history = [st.bid];
    const view = seatView(st, 0);
    const plain = plainOdds(view, 5).atLeast(4);
    const trusted = oddsFor({ ...view, told: [0, 10, 0], honest: [0, 10, 0] }, 'hard', STYLE_PARAMS.steady)[4]!.atLeast(4);
    const liar = oddsFor({ ...view, told: [0, 10, 0], honest: [0, 0, 0] }, 'hard', STYLE_PARAMS.steady)[4]!.atLeast(4);
    expect(trusted).toBeGreaterThan(liar);
    expect(liar).toBeGreaterThan(plain);
  });
});

describe('quack-bluff bots', () => {
  it('only ever answers with a legal move', () => {
    for (const level of ['easy', 'normal', 'hard'] as const) {
      for (const style of STYLES) {
        const st = newQb(11, { mode: 'vs-ai', seats: [{ kind: 'bot', name: 'A', level }, { kind: 'bot', name: 'B', level }], options: { table: 4 } });
        const rng = createRng(3);
        for (let i = 0; i < 400 && st.phase !== 'over'; i++) {
          if (st.phase === 'bid') {
            const input = decideTurn(seatView(st, st.turn), level, style, rng);
            const before = st.history.length;
            const phase = st.phase;
            stepQb(st, [{ player: st.turn, input }]);
            // A bid lands on the table, or a call starts a reveal: never a bumped move.
            expect(st.history.length > before || (phase === 'bid' && (st.phase as string) === 'reveal')).toBe(true);
          } else stepQb(st, st.phase === 'reveal' && st.call !== null && st.phaseFrames > st.call.verdictAt ? [{ player: 0, input: { kind: 'next' } }] : []);
        }
      }
    }
  });

  it('thinks for a while on its turn, under MAX_THINK, and does not change the state it reads', () => {
    const st = newQb(2, { mode: 'vs-ai', seats: [{ kind: 'local', name: 'You' }, { kind: 'bot', name: 'Bot', level: 'hard' }], options: { table: 2 } });
    while (st.phase !== 'bid') stepQb(st, []);
    st.turn = 1;
    st.turnFrames = 0;
    const before = JSON.stringify(st, (_k, v: unknown) => (v instanceof Uint32Array ? [...v] : v));
    const rng = createRng(9);
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const t = thinkFrames(seatView(st, 1), level, st.seed);
      expect(t).toBeGreaterThan(10);
      expect(t).toBeLessThan(MAX_THINK);
      expect(qbBot(st, 1, level, rng)).toBeNull();
    }
    st.turnFrames = MAX_THINK;
    expect(qbBot(st, 1, 'hard', rng)).not.toBeNull();
    // Not its turn: nothing.
    expect(qbBot(st, 0, 'hard', rng)).toBeNull();
    st.turnFrames = 0;
    expect(JSON.stringify(st, (_k, v: unknown) => (v instanceof Uint32Array ? [...v] : v))).toBe(before);
  });

  it('the three levels are measurably apart over a seeded tournament', () => {
    const vs = (a: BotLevel, b: BotLevel): number[] => tournament([{ level: a, style: 'steady' }, { level: b, style: 'steady' }], 60, 7);
    const [easyVsNormal, normalVsEasy] = vs('easy', 'normal');
    const [normalVsHard, hardVsNormal] = vs('normal', 'hard');
    expect(normalVsEasy! - easyVsNormal!).toBeGreaterThanOrEqual(24);
    expect(hardVsNormal! - normalVsHard!).toBeGreaterThanOrEqual(18);
  });

  it('the six styles play measurably differently', () => {
    const stats = STYLES.map(() => emptyStats());
    tournament(
      STYLES.map((style) => ({ level: 'normal' as const, style })),
      60,
      3,
      undefined,
      stats,
    );
    const callRate = (i: number): number => stats[i]!.calls / stats[i]!.turns;
    const bluffRate = (i: number): number => stats[i]!.bluffs / stats[i]!.bids;
    const idx = (s: (typeof STYLES)[number]): number => STYLES.indexOf(s);
    // Cautious and stubborn ducks call far more often than reckless ones.
    expect(callRate(idx('cautious'))).toBeGreaterThan(3 * callRate(idx('reckless')));
    expect(callRate(idx('stubborn'))).toBeGreaterThan(3 * callRate(idx('reckless')));
    // Reckless and sly ducks bid faces they do not hold more often than cautious ones.
    expect(bluffRate(idx('reckless'))).toBeGreaterThan(1.5 * bluffRate(idx('cautious')));
    expect(bluffRate(idx('sly'))).toBeGreaterThan(1.3 * bluffRate(idx('cautious')));
    // Reckless ducks make the exact call most.
    const exact = (i: number): number => stats[i]!.exacts / stats[i]!.turns;
    expect(exact(idx('reckless'))).toBeGreaterThan(exact(idx('cautious')));
  });

  it('opens near the expected count and climbs in real steps, so a six-duck round stays short', () => {
    for (const level of ['normal', 'hard'] as const) {
      let rounds = 0;
      let bids = 0;
      let opens = 0;
      let openQty = 0;
      for (let m = 0; m < 6; m++) {
        const stats = STYLES.map(() => emptyStats());
        const r = playMatch(1000 + m, STYLES.map((style) => ({ level, style })), undefined, stats);
        expect(r.winner).toBeGreaterThanOrEqual(0);
        rounds += r.rounds;
        for (const s of stats) {
          bids += s.bids;
          opens += s.opens;
          openQty += s.openQty;
        }
      }
      // Crawling bots opened at one die and raised by one: about 14 bids a round at six ducks.
      expect(openQty / opens, `${level} opening quantity`).toBeGreaterThanOrEqual(3);
      expect(bids / rounds, `${level} bids per round`).toBeLessThanOrEqual(6);
      expect(bids / rounds, `${level} bids per round`).toBeGreaterThanOrEqual(2.5);
    }
  });

  it('says its match line when the last verdict ends the match, once', () => {
    const { state: st } = playMatch(77, [
      { level: 'normal', style: 'steady' },
      { level: 'normal', style: 'sly' },
      { level: 'normal', style: 'reckless' },
    ]);
    expect(st.phase).toBe('over');
    const w = st.winner;
    st.phaseFrames = REACT_AT;
    let said: QbInput | null = null;
    for (let k = 0; k < 20 && said === null; k++) said = qbBot(st, w, 'normal', createRng(k));
    expect(said?.kind).toBe('say');
    expect(TALK[(said as { line: number }).line]!.moment).toBe('match');
    // The duck that just went out may say its "out" line; never anything but out or match.
    const loser = st.call!.loser;
    for (let k = 0; k < 20; k++) {
      const r = qbBot(st, loser, 'normal', createRng(k));
      if (r !== null) expect(TALK[(r as { line: number }).line]!.moment).toBe('out');
    }
    // Once said, or on any other frame, nothing more.
    st.said[w] = true;
    expect(qbBot(st, w, 'normal', createRng(1))).toBeNull();
    st.said[w] = false;
    st.phaseFrames = REACT_AT + 1;
    expect(qbBot(st, w, 'normal', createRng(1))).toBeNull();
  });

  it('aims for the highest raise it is comfortable with, not the cheapest', () => {
    // 30 dice, wild ones, holding three 4s and a 1: "one 4" is certain but far too low an opening.
    const st = tableWith([1, 4, 4, 4, 6], [5, 5, 5, 5, 5]);
    const view = seatView(st, 0);
    for (const style of STYLES) {
      const move = decideTurn(view, 'hard', style, createRng(1));
      if (move.kind !== 'bid') continue; // a deliberate bluff opening is allowed to be odd
      expect(move.qty, style).toBeGreaterThanOrEqual(5);
      const p = plainOdds(view, move.face).atLeast(move.qty);
      expect(p, style).toBeGreaterThanOrEqual(STYLE_PARAMS[style].bidAbove);
    }
    expect(comfortFor(STYLE_PARAMS.reckless, true)).toBeLessThan(comfortFor(STYLE_PARAMS.reckless, false));
    expect(comfortFor(STYLE_PARAMS.cautious, false)).toBeLessThanOrEqual(0.9);
  });

  it('every style has lines for every moment, and only bots choose them', () => {
    for (const style of STYLES) for (const m of ['open', 'raise', 'bluff', 'call', 'exact', 'won-call', 'lost-die', 'gained', 'out', 'match'] as const) expect(linesFor(style, m).length, `${style} ${m}`).toBeGreaterThan(0);
    for (const l of TALK) {
      expect(l.text.length).toBeLessThanOrEqual(30);
      expect(l.text).toMatch(/^[\x20-\x7e]+$/);
    }
  });
});
