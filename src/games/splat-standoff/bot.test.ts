// Splat Standoff's bots: three levels that are measurably different (a seeded tournament), that
// decide from their seat's view alone (never the rival's locked plan), and whose play leaves no
// single action dominant. The numbers here are the playtest the design asked for; the tuned
// constants live in bot.ts and rules.ts.
import { describe, expect, it } from 'vitest';
import type { BotLevel, Rng } from '../../engine/contracts/index.js';
import { createRng } from '../../engine/contracts/index.js';
import { MAX_THINK, NEXT_DELAY, drainSplat, initSplat, stepSplat, type SplatGame } from './module-state.js';
import { choosePlan, learn, scorePlans, splatBot, thinkFrames } from './bot.js';
import { arenaOf, isLegalPlan, legalPlans, spotsOf, type ActionKind, type Plan } from './rules.js';
import { viewOf, type SeatView } from './view.js';

type Decider = (view: SeatView, rng: Rng) => Plan;
const bot =
  (level: BotLevel): Decider =>
  (view, rng) =>
    choosePlan(view, level, rng);

interface Tally {
  winner: number;
  rounds: number;
  sets: number;
  lastFeathers: number;
  hits: [number, number];
  actions: [Record<string, number>, Record<string, number>];
}

/** One whole match, round by round (no waiting: both plans go in on the same step). */
function duel(seed: number, deciders: readonly [Decider, Decider], swapRngs = false): Tally {
  const st = initSplat(seed, { mode: 'lan', options: { planSeconds: 0 } });
  const rngs = swapRngs ? [createRng(seed * 2 + 2), createRng(seed * 2 + 1)] : [createRng(seed * 2 + 1), createRng(seed * 2 + 2)];
  const tally: Tally = { winner: -1, rounds: 0, sets: 0, lastFeathers: 0, hits: [0, 0], actions: [{}, {}] };
  for (let guard = 0; st.phase !== 'match-over' && guard < 100_000; guard++) {
    if (st.phase === 'place' || st.phase === 'plan') {
      const plans = [0, 1].map((p) => deciders[p]!(viewOf(st, p), rngs[p]!));
      const before = st.history.length;
      stepSplat(st, [
        { player: 0, input: { kind: 'commit', plan: plans[0]! } },
        { player: 1, input: { kind: 'commit', plan: plans[1]! } },
      ]);
      if (st.history.length > before) {
        const rec = st.history[st.history.length - 1]!;
        tally.rounds++;
        if (rec.lastFeather && rec.round === 1) tally.lastFeathers++;
        rec.sides.forEach((s, i) => {
          tally.actions[i]![s.action] = (tally.actions[i]![s.action] ?? 0) + 1;
          if (s.result === 'hit') tally.hits[i]!++;
        });
      }
    } else stepSplat(st, st.phase === 'reveal' || st.phaseFrames >= NEXT_DELAY ? [{ player: 0, input: { kind: 'next' } }] : []);
    for (const e of drainSplat(st)) if (e.type === 'stat' && e.key === 'sets') tally.sets++;
  }
  tally.winner = st.matchWinner;
  return tally;
}

interface Series {
  /** Share of matches the first decider won, seats swapped every other match. */
  winRate: number;
  roundsPerSet: number;
  hitsPerRound: number;
  lastFeatherPerSet: number;
  /** Share of each action among the first decider's rounds, and the second's. */
  shares: [Record<string, number>, Record<string, number>];
}

function series(a: Decider, b: Decider, matches: number, seed0: number): Series {
  let wins = 0;
  let rounds = 0;
  let sets = 0;
  let hits = 0;
  let lastFeathers = 0;
  const acts: [Record<string, number>, Record<string, number>] = [{}, {}];
  for (let i = 0; i < matches; i++) {
    const flip = i % 2 === 1;
    const t = duel(seed0 + i, flip ? [b, a] : [a, b]);
    if ((t.winner === 0) !== flip) wins++;
    rounds += t.rounds;
    sets += t.sets;
    hits += t.hits[0] + t.hits[1];
    lastFeathers += t.lastFeathers;
    t.actions.forEach((counts, seat) => {
      const who = acts[flip ? 1 - seat : seat]!;
      for (const k of Object.keys(counts)) who[k] = (who[k] ?? 0) + counts[k]!;
    });
  }
  const share = (c: Record<string, number>): Record<string, number> => {
    const total = Object.values(c).reduce((x, y) => x + y, 0);
    return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v / total]));
  };
  return { winRate: wins / matches, roundsPerSet: rounds / sets, hitsPerRound: hits / rounds, lastFeatherPerSet: lastFeathers / sets, shares: [share(acts[0]), share(acts[1])] };
}

const MATCHES = 120;
const ACTIONS: readonly ActionKind[] = ['shoot', 'brace', 'reload', 'lob', 'dive'];

describe('splat-standoff bots: a seeded tournament', () => {
  // 120 matches a pairing, seats swapped every other match. Measured over 400 matches a pairing:
  // normal beats easy 72%, hard beats normal 80%, hard beats easy 89%; a set runs 7.9 to 8.6 rounds
  // with 0.30 to 0.37 splats a round, and 26 to 37% of sets go to Last Feather.
  const normalEasy = series(bot('normal'), bot('easy'), MATCHES, 1000);
  const hardNormal = series(bot('hard'), bot('normal'), MATCHES, 2000);
  const hardEasy = series(bot('hard'), bot('easy'), MATCHES, 3000);

  it('normal beats easy', () => {
    expect(normalEasy.winRate).toBeGreaterThan(0.62);
  });
  it('hard beats normal', () => {
    expect(hardNormal.winRate).toBeGreaterThan(0.62);
  });
  it('hard beats easy', () => {
    expect(hardEasy.winRate).toBeGreaterThan(0.65);
  });

  it('a set lasts about eight rounds and is decided by splats, not by waiting', () => {
    for (const s of [normalEasy, hardNormal, hardEasy]) {
      expect(s.roundsPerSet).toBeGreaterThan(5);
      expect(s.roundsPerSet).toBeLessThan(10.5);
      expect(s.hitsPerRound).toBeGreaterThan(0.2);
      // Last Feather is a tiebreak, not the usual ending.
      expect(s.lastFeatherPerSet).toBeLessThan(0.6);
    }
  });

  it('no action dominates and every action is used: reads and resources matter', () => {
    const byLevel: Record<BotLevel, Record<string, number>[]> = { easy: [normalEasy.shares[1], hardEasy.shares[1]], normal: [normalEasy.shares[0], hardNormal.shares[1]], hard: [hardNormal.shares[0], hardEasy.shares[0]] };
    for (const level of ['easy', 'normal', 'hard'] as const) {
      for (const shares of byLevel[level]) {
        for (const action of ACTIONS) {
          expect(shares[action] ?? 0, `${level} ${action}`).toBeLessThan(0.6);
          if (level !== 'easy') expect(shares[action] ?? 0, `${level} ${action}`).toBeGreaterThan(0.02);
        }
      }
    }
  });

  it('the levels play differently, not just better', () => {
    // Easy mostly stands where it is and seldom lobs; normal and hard spend the Charge.
    const easy = normalEasy.shares[1];
    const normal = normalEasy.shares[0];
    const hard = hardNormal.shares[0];
    expect((normal['lob'] ?? 0) - (easy['lob'] ?? 0)).toBeGreaterThan(0.03);
    expect(Math.abs((hard['shoot'] ?? 0) - (easy['shoot'] ?? 0)) + Math.abs((hard['brace'] ?? 0) - (easy['brace'] ?? 0)) + Math.abs((hard['lob'] ?? 0) - (easy['lob'] ?? 0))).toBeGreaterThan(0.08);
  });

  it('neither seat is favoured: a mirror match with the dice swapped is the same match mirrored', () => {
    for (const level of ['easy', 'normal', 'hard'] as const) {
      for (let i = 0; i < 12; i++) {
        const a = duel(5000 + i, [bot(level), bot(level)]);
        const b = duel(5000 + i, [bot(level), bot(level)], true);
        expect(b.winner, `${level} ${i}`).toBe(1 - a.winner);
        expect(b.hits).toEqual([a.hits[1], a.hits[0]]);
        expect(b.rounds).toBe(a.rounds);
        expect(b.actions).toEqual([a.actions[1], a.actions[0]]);
      }
    }
  });
});

describe('splat-standoff bots: hard reads habits', () => {
  /** A creature of habit: it never leaves its spot and fires at the last spot it saw its rival on. */
  const statue: Decider = (view) => {
    if (view.me.pos < 0) return { spot: 2, action: 'place', target: -1 };
    if (view.me.pellets <= 0) return { spot: view.me.pos, action: 'reload', target: -1 };
    const seen = spotsOf(view.rival.mask);
    return { spot: view.me.pos, action: 'shoot', target: seen[seen.length >> 1]! };
  };

  it('learns a rival that never moves and punishes it harder than normal does', () => {
    const rate = (level: BotLevel): number => {
      let hits = 0;
      let rounds = 0;
      for (let i = 0; i < 60; i++) {
        const t = duel(7000 + i, [bot(level), statue]);
        hits += t.hits[0];
        rounds += t.rounds;
      }
      return hits / rounds;
    };
    const normal = rate('normal');
    const hard = rate('hard');
    expect(hard).toBeGreaterThan(normal * 1.15);
  });

  it('keeps score of what a rival does after it is seen and when it is not', () => {
    const st = initSplat(3, { mode: 'lan', options: { planSeconds: 0 } });
    const go = (a: Plan, b: Plan): void => {
      stepSplat(st, [
        { player: 0, input: { kind: 'commit', plan: a } },
        { player: 1, input: { kind: 'commit', plan: b } },
      ]);
      while (st.phase === 'reveal') stepSplat(st, [{ player: 0, input: { kind: 'next' } }]);
    };
    go({ spot: 0, action: 'place', target: -1 }, { spot: 4, action: 'place', target: -1 });
    // Seat 1 fires from 4 round after round: seen, and it stays.
    for (let i = 0; i < 3; i++) go({ spot: 0, action: 'brace', target: -1 }, { spot: 4, action: 'shoot', target: 2 });
    const learned = learn(st.history, 1);
    const blank = learn([], 1);
    expect(learned.rounds).toBeGreaterThanOrEqual(2);
    expect(blank.rounds).toBe(0);
    expect(learned.habits.staySeen).toBeGreaterThan(blank.habits.staySeen);
  });
});

describe('splat-standoff bots: nobody reads the hidden plan', () => {
  /** Mid-match planning states (both seats still to plan), from bot play. */
  function positions(count: number): SplatGame[] {
    const out: SplatGame[] = [];
    for (let seed = 1; out.length < count && seed < 200; seed++) {
      const st = initSplat(seed, { mode: 'lan', options: { planSeconds: 0 } });
      const rngs = [createRng(seed), createRng(seed + 99)];
      const stopAt = 2 + (seed % 9);
      for (let guard = 0; guard < 400 && st.phase !== 'match-over'; guard++) {
        if (st.phase === 'plan' && st.history.length >= stopAt) {
          out.push(JSON.parse(JSON.stringify(st)) as SplatGame);
          break;
        }
        if (st.phase === 'place' || st.phase === 'plan') {
          stepSplat(st, [0, 1].map((p) => ({ player: p, input: { kind: 'commit' as const, plan: choosePlan(viewOf(st, p), 'normal', rngs[p]!) } })));
        } else stepSplat(st, st.phase === 'reveal' || st.phaseFrames >= NEXT_DELAY ? [{ player: 0, input: { kind: 'next' } }] : []);
        drainSplat(st);
      }
    }
    return out;
  }

  it('a bot chooses the same plan whatever the rival has locked in, drafted, or wherever it hides', () => {
    let compared = 0;
    let moved = 0;
    for (const base of positions(60)) {
      for (const seat of [0, 1]) {
        const other = 1 - seat;
        const arena = arenaOf(base.lastFeather);
        const options = legalPlans(base.ducks[other]!, arena);
        // Variants of the same public position: every plan the rival could have locked in, another
        // draft, and (when its spot is not known) another spot for it to stand on.
        const variants: SplatGame[] = options.slice(0, 12).map((p, i) => {
          const v = JSON.parse(JSON.stringify(base)) as SplatGame;
          v.commits[other] = p;
          v.drafts[other] = { spot: p.spot, action: 'lob', target: i % 5, far: i % 2 === 0 };
          const hidden = spotsOf(v.masks[other]!).filter((s) => s !== v.ducks[other]!.pos);
          if (hidden.length > 0) {
            v.ducks[other]!.pos = hidden[i % hidden.length]!;
            moved++;
          }
          return v;
        });
        for (const level of ['easy', 'normal', 'hard'] as const) {
          const frames = MAX_THINK + 1;
          const want = splatBot({ ...base, phaseFrames: frames }, seat, level, createRng(77));
          expect(want?.kind).toBe('commit');
          for (const v of variants) {
            expect(splatBot({ ...v, phaseFrames: frames }, seat, level, createRng(77)), `${level} seat ${seat}`).toEqual(want);
            compared++;
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(2000);
    expect(moved).toBeGreaterThan(200);
  });

  it('what a bot is given holds no plan of the rival', () => {
    const [st] = positions(1);
    st!.commits[1] = legalPlans(st!.ducks[1], arenaOf(st!.lastFeather))[3]!;
    const view = viewOf(st!, 0);
    // `choosePlan` takes the view and an rng: that is all a bot's decision is made of.
    expect(choosePlan.length).toBe(3);
    expect(JSON.stringify(view)).not.toContain('"commits"');
    expect(view.myPlan).toBeNull();
    expect(view.rival).not.toHaveProperty('plan');
    expect(view.rival).not.toHaveProperty('draft');
    expect(view.rival.locked).toBe(true);
  });

  it('always chooses a legal plan, at every level, and waits its think time first', () => {
    for (const st of positions(40)) {
      for (const seat of [0, 1]) {
        for (const level of ['easy', 'normal', 'hard'] as const) {
          const plan = choosePlan(viewOf(st, seat), level, createRng(st.seed + seat));
          expect(isLegalPlan(st.ducks[seat]!, arenaOf(st.lastFeather), plan), `${level} ${JSON.stringify(plan)}`).toBe(true);
          const think = thinkFrames(st, seat, level);
          expect(think).toBeLessThanOrEqual(MAX_THINK);
          expect(splatBot({ ...st, phaseFrames: think - 1 }, seat, level, createRng(1))).toBeNull();
          expect(splatBot({ ...st, phaseFrames: think }, seat, level, createRng(1))).not.toBeNull();
        }
      }
      const scored = scorePlans(viewOf(st, 0));
      expect(scored.plans).toEqual(legalPlans(st.ducks[0], arenaOf(st.lastFeather)));
      for (const ev of scored.ev) expect(Number.isFinite(ev)).toBe(true);
    }
    // Start spots too.
    const st = initSplat(1, { mode: 'lan' });
    for (const level of ['easy', 'normal', 'hard'] as const) expect(choosePlan(viewOf(st, 1), level, createRng(2)).action).toBe('place');
  });
});
