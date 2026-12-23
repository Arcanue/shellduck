// The three bots: measurably different over a seeded tournament, honest (they read the match and
// never change it, draw whole numbers only, and send nothing but legal inputs on their own turn),
// and quick enough to watch.
import { describe, expect, it } from 'vitest';
import type { BotLevel, Rng, SeatInfo, SeatInput } from '../../engine/contracts/index.js';
import { createRng, hash32, seedRng } from '../../engine/contracts/index.js';
import { canonicalHash } from '../../engine/game/sim.js';
import { BOT_AIM_AT, BOT_HOLD, BOT_MAX_THINK, NOISE, lobBot, planBest, planShot } from './bot.js';
import { arena } from './fixtures.js';
import { isLobInput } from './module-keymap.js';
import { drainLob, initLob, stepLob } from './module-state.js';
import { duckTarget, predictShot, solveAims } from './predict.js';
import { ACORN, BURROW, CRUMB, MAX_ANGLE, MAX_POWER, MIN_ANGLE, MIN_POWER, TRIPLE, WARP } from './rules.js';
import { cloneLob, type LobGame, type LobInput } from './types.js';

interface MatchStats {
  readonly winner: number;
  readonly turns: number;
  readonly steps: number;
  /** Throws per seat, and throws that hurt somebody else. */
  readonly throws: readonly number[];
  readonly hits: readonly number[];
  /** Kinds of bread thrown per seat. */
  readonly kinds: readonly Set<number>[];
}

/** One round, bots in every seat, played as the match core plays it (every bot asked every step). */
function playRound(seed: number, levels: readonly BotLevel[], mode: 'attract' | 'vs-ai' = 'attract'): MatchStats {
  const seats: SeatInfo[] = levels.map((level, i) => ({ kind: 'bot', name: `Duck ${i + 1}`, level }));
  const st = initLob(seed, { mode, seats });
  if (st.phase === 'ready') stepLob(st, [{ player: 0, input: { kind: 'next' } }]);
  const rngs = levels.map((_, i) => createRng(seedRng(hash32(`ducky/bot/${seed}/${i}`))));
  const throws = levels.map(() => 0);
  const hits = levels.map(() => 0);
  const kinds = levels.map(() => new Set<number>());
  let counted: unknown = null;
  let steps = 0;
  for (; steps < 60000 && st.phase !== 'over'; steps++) {
    const inputs: SeatInput<LobInput>[] = [];
    for (let p = 0; p < levels.length; p++) {
      const input = lobBot(st, p, levels[p]!, rngs[p]!);
      if (input !== null) inputs.push({ player: p, input });
    }
    stepLob(st, inputs);
    drainLob(st);
    const last = st.last;
    if (last !== null && last.done && last !== counted) {
      counted = last;
      throws[last.seat]!++;
      kinds[last.seat]!.add(last.weapon);
      if (last.damage.some((v, i) => v > 0 && i !== last.seat) || last.outs.some((v, i) => v !== 0 && i !== last.seat)) hits[last.seat]!++;
    }
  }
  return { winner: st.phase === 'over' ? st.winner : -3, turns: st.turnCount, steps, throws, hits, kinds };
}

/** `a` against `b` over `n` seeded rounds, sides swapped every other round. */
function duel(a: BotLevel, b: BotLevel, n: number, salt: number): { winsA: number; winsB: number; draws: number; hitA: number; hitB: number } {
  let winsA = 0;
  let winsB = 0;
  let draws = 0;
  const t = [0, 0];
  const h = [0, 0];
  for (let k = 0; k < n; k++) {
    const swap = k % 2 === 1;
    const r = playRound(salt + k * 7, swap ? [b, a] : [a, b]);
    expect(r.winner, `round ${k} never ended`).toBeGreaterThanOrEqual(-1);
    const seatA = swap ? 1 : 0;
    if (r.winner < 0) draws++;
    else if (r.winner === seatA) winsA++;
    else winsB++;
    t[0]! += r.throws[seatA]!;
    h[0]! += r.hits[seatA]!;
    t[1]! += r.throws[1 - seatA]!;
    h[1]! += r.hits[1 - seatA]!;
  }
  return { winsA, winsB, draws, hitA: h[0]! / Math.max(1, t[0]!), hitB: h[1]! / Math.max(1, t[1]!) };
}

/** A tournament is hundreds of whole rounds: seconds of work, more on a busy machine. */
const TOURNAMENT_MS = 120_000;

describe('bread-lobbers bots: a seeded tournament tells the three apart', () => {
  const N = 60;

  it(`Normal beats Easy over ${N} rounds, and lands far more of its throws`, () => {
    const r = duel('normal', 'easy', N, 1000);
    expect(r.winsA).toBeGreaterThanOrEqual(Math.round(N * 0.62));
    expect(r.winsA).toBeGreaterThan(Math.round(r.winsB * 1.8));
    expect(r.hitA - r.hitB).toBeGreaterThan(0.12);
  }, TOURNAMENT_MS);

  it(`Hard beats Normal over ${N} rounds, and hardly misses`, () => {
    const r = duel('hard', 'normal', N, 2000);
    expect(r.winsA).toBeGreaterThanOrEqual(Math.round(N * 0.75));
    expect(r.hitA).toBeGreaterThan(0.75);
    expect(r.hitA - r.hitB).toBeGreaterThan(0.15);
  }, TOURNAMENT_MS);

  it(`Hard beats Easy over ${N} rounds nearly every time`, () => {
    const r = duel('hard', 'easy', N, 3000);
    expect(r.winsA).toBeGreaterThanOrEqual(Math.round(N * 0.85));
    expect(r.hitB).toBeLessThan(0.5);
  }, TOURNAMENT_MS);

  it.each(['easy', 'normal', 'hard'] as const)('%s against itself is a fair fight, whichever side it starts on', (level) => {
    const r = duel(level, level, 40, 4000);
    expect(Math.abs(r.winsA - r.winsB), level).toBeLessThanOrEqual(16);
  }, TOURNAMENT_MS);

  it('the tournament is reproducible: the same seeds give the same rounds', () => {
    const a = playRound(4242, ['hard', 'normal', 'easy']);
    const b = playRound(4242, ['hard', 'normal', 'easy']);
    expect({ ...b, kinds: b.kinds.map((k) => [...k]) }).toEqual({ ...a, kinds: a.kinds.map((k) => [...k]) });
    expect(a.winner).toBeGreaterThanOrEqual(-1);
  });

  it('rounds with three and four bots play through to a winner', () => {
    const levels: BotLevel[] = ['easy', 'normal', 'hard', 'normal'];
    for (let seed = 1; seed <= 12; seed++) {
      for (const n of [3, 4]) {
        const r = playRound(seed * 13, levels.slice(0, n));
        expect(r.winner, `seed ${seed * 13}, ${n} ducks`).toBeGreaterThanOrEqual(-1);
        expect(r.turns).toBeGreaterThan(2);
      }
    }
  }, TOURNAMENT_MS);

  it('Easy only ever throws crumbs; Hard picks its bread by the lie of the land', () => {
    const easy = new Set<number>();
    const hard = new Set<number>();
    for (let seed = 1; seed <= 60; seed++) {
      const r = playRound(seed * 101, ['easy', 'hard', 'hard']);
      for (const k of r.kinds[0]!) easy.add(k);
      for (const k of r.kinds[1]!) hard.add(k);
      for (const k of r.kinds[2]!) hard.add(k);
    }
    expect([...easy]).toEqual([CRUMB]);
    expect(hard.size).toBeGreaterThanOrEqual(3);
  }, TOURNAMENT_MS);
});

describe('bread-lobbers bots: honest and legal', () => {
  /** An RNG that only hands out whole numbers: any float draw fails the test. */
  const wholeOnly = (seed: number): Rng => {
    const rng = createRng(seedRng(seed));
    return {
      ...rng,
      u32: () => rng.u32(),
      int: (n) => rng.int(n),
      range: (a, b) => rng.range(a, b),
      pick: (items) => rng.pick(items),
      shuffle: (items) => rng.shuffle(items),
      snapshot: () => rng.snapshot(),
      restore: (s) => rng.restore(s),
      next: () => {
        throw new Error('a bot drew a float');
      },
      chance: () => {
        throw new Error('a bot drew a float');
      },
    };
  };

  it('a bot never changes the match it looks at, sends only legal inputs on its own turn, and draws whole numbers only', () => {
    const levels: BotLevel[] = ['easy', 'normal', 'hard'];
    for (let seed = 1; seed <= 6; seed++) {
      const st = initLob(seed * 3, { mode: 'vs-ai', seats: levels.map((level, i) => ({ kind: 'bot' as const, name: `Duck ${i}`, level })) });
      stepLob(st, [{ player: 0, input: { kind: 'next' } }]);
      const rngs = levels.map((_, i) => wholeOnly(seed * 10 + i));
      for (let step = 0; step < 4000 && st.phase !== 'over'; step++) {
        const inputs: SeatInput<LobInput>[] = [];
        for (let p = 0; p < levels.length; p++) {
          // Hashing every step is slow: check the steps where a bot speaks, and a sample of the rest.
          const check = step % 37 === 0 || (st.phase === 'aim' && st.turn === p);
          const before = check ? canonicalHash(st) : 0;
          const input = lobBot(st, p, levels[p]!, rngs[p]!);
          if (check) expect(canonicalHash(st), `seed ${seed} step ${step} seat ${p}`).toBe(before);
          if (input === null) continue;
          expect(isLobInput(input)).toBe(true);
          expect(st.phase).toBe('aim');
          expect(st.turn).toBe(p);
          expect(['set', 'fire']).toContain(input.kind);
          if (input.kind === 'set') {
            expect(input.angle).toBeGreaterThanOrEqual(MIN_ANGLE);
            expect(input.angle).toBeLessThanOrEqual(MAX_ANGLE);
            expect(input.power).toBeGreaterThanOrEqual(MIN_POWER);
            expect(input.power).toBeLessThanOrEqual(MAX_POWER);
            expect(st.ducks[p]!.ammo[input.weapon!]).not.toBe(0);
          }
          inputs.push({ player: p, input });
        }
        stepLob(st, inputs);
        drainLob(st);
      }
    }
  }, TOURNAMENT_MS);

  it('a bot shows its aim first and throws a moment later, inside the time it is allowed', () => {
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const st = arena({ ducks: [30, 120] });
      const rng = createRng(seedRng(5));
      let aimed = -1;
      let fired = -1;
      for (let step = 0; step < 200 && fired < 0; step++) {
        const input = lobBot(st, 0, level, rng);
        if (input?.kind === 'set') aimed = st.turnFrames;
        if (input?.kind === 'fire') fired = st.turnFrames;
        stepLob(st, input === null ? [] : [{ player: 0, input }]);
      }
      expect(aimed, level).toBe(BOT_AIM_AT[level]);
      expect(fired - aimed, level).toBe(BOT_HOLD);
      expect(fired).toBeLessThanOrEqual(BOT_MAX_THINK);
      expect(st.phase).toBe('flight');
    }
  });

  it('a bot waits while a card is up, while bread is flying, and when it is not its turn', () => {
    const st = arena({ ducks: [30, 120] });
    const rng = createRng(seedRng(5));
    st.turnFrames = 500;
    expect(lobBot(st, 1, 'hard', rng)).toBeNull();
    st.card = 1;
    expect(lobBot(st, 0, 'hard', rng)).toBeNull();
    st.card = 0;
    st.phase = 'flight';
    expect(lobBot(st, 0, 'hard', rng)).toBeNull();
    st.phase = 'over';
    st.overFrames = 9999;
    expect(lobBot(st, 0, 'hard', rng)).toBeNull(); // only previews start the next round by themselves
  });

  it('noise shrinks with the level, and the same seed gives the same plan', () => {
    expect(NOISE.easy.angle).toBeGreaterThan(NOISE.normal.angle);
    expect(NOISE.normal.angle).toBeGreaterThan(NOISE.hard.angle);
    expect(NOISE.easy.power).toBeGreaterThan(NOISE.normal.power);
    expect(NOISE.normal.power).toBeGreaterThan(NOISE.hard.power);
    const st = arena({ ducks: [30, 120], wind: 4 });
    const spread = (level: BotLevel): number => {
      const angles = new Set<number>();
      for (let seed = 1; seed <= 40; seed++) angles.add(planShot(st, 0, level, createRng(seedRng(seed))).angle);
      return Math.max(...angles) - Math.min(...angles);
    };
    expect(spread('easy')).toBeGreaterThan(spread('normal'));
    expect(spread('normal')).toBeGreaterThan(spread('hard'));
    expect(planShot(st, 0, 'normal', createRng(seedRng(9)))).toEqual(planShot(st, 0, 'normal', createRng(seedRng(9))));
  });

  it('Easy forgets the wind; Hard reads it', () => {
    const st = arena({ ducks: [30, 120], wind: 10 });
    const hard = planBest(st, 0);
    expect(predictShot(st, 0, hard.angle, hard.power, hard.weapon)!.damage[1]).toBeGreaterThan(15);
    // Easy's sums are for calm air: with a gale behind it, its bread sails long.
    let long = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const plan = planShot(st, 0, 'easy', createRng(seedRng(seed)));
      const rec = predictShot(st, 0, plan.angle, plan.power, plan.weapon)!;
      if (rec.hitX < 0 || rec.hitX > 126) long++;
    }
    expect(long).toBeGreaterThan(15);
  });

  it('Hard goes through or over a hill it cannot throw across, and warps when it can hit nothing', () => {
    // A wall between the ducks, too tall for any arc that also comes down on the far duck.
    const wall = (x: number): number => (x >= 60 && x <= 76 ? 14 : 60);
    const st = arena({ ducks: [40, 84], ground: wall });
    const plan = planBest(st, 0);
    const rec = predictShot(st, 0, plan.angle, plan.power, plan.weapon)!;
    expect([BURROW, ACORN, WARP, CRUMB]).toContain(plan.weapon);
    // Whatever it picked, it found a way to do something useful from behind the wall.
    expect(rec.damage[1]! > 0 || rec.warped).toBe(true);
  });
});

describe('bread-lobbers bots: thinking is spread over the wait, and is the same turn however it is spread', () => {
  /** Every input the bots send in a match, with the step it was sent on. `forget`: the match is copied every step, so no thinking is ever on record. */
  function transcript(seed: number, levels: readonly BotLevel[], forget: boolean, mode: 'attract' | 'vs-ai'): { sent: string[]; hash: number; steps: number } {
    let st = initLob(seed, { mode, seats: levels.map((level, i) => ({ kind: 'bot' as const, name: `Duck ${i}`, level })) });
    if (st.phase === 'ready') stepLob(st, [{ player: 0, input: { kind: 'next' } }]);
    const rngs = levels.map((_, i) => createRng(seedRng(hash32(`spread/${seed}/${i}`))));
    const sent: string[] = [];
    let steps = 0;
    for (; steps < 20000 && st.phase !== 'over'; steps++) {
      const inputs: SeatInput<LobInput>[] = [];
      for (let p = 0; p < levels.length; p++) {
        const input = lobBot(st, p, levels[p]!, rngs[p]!);
        if (input === null) continue;
        inputs.push({ player: p, input });
        sent.push(`${steps} ${p} ${JSON.stringify(input)}`);
      }
      stepLob(st, inputs);
      drainLob(st);
      if (forget) st = cloneLob(st);
    }
    return { sent, hash: canonicalHash(st), steps };
  }

  it.each<[string, readonly BotLevel[], 'attract' | 'vs-ai']>([
    ['a duel in a live match', ['hard', 'normal'], 'vs-ai'],
    ['three ducks in a live match', ['easy', 'hard', 'normal'], 'vs-ai'],
    ['four ducks in a preview', ['normal', 'hard', 'hard', 'easy'], 'attract'],
  ])('%s: a bot with its thinking on record and one that must think it all at the last moment send the same inputs on the same steps', (_name, levels, mode) => {
    for (const seed of [3, 14, 159]) {
      const spread = transcript(seed, levels, false, mode);
      const atOnce = transcript(seed, levels, true, mode);
      expect(atOnce.sent, `seed ${seed}`).toEqual(spread.sent);
      expect(atOnce.hash).toBe(spread.hash);
      expect(spread.sent.length).toBeGreaterThan(6);
    }
  }, TOURNAMENT_MS);

  it('a bot asked on a copy of the match, mid-thought, still takes the same turn (a restored save, a spectator\'s replay)', () => {
    const levels: BotLevel[] = ['hard', 'hard'];
    const st = initLob(77, { mode: 'vs-ai', seats: levels.map((level) => ({ kind: 'bot' as const, name: 'Duck', level })) });
    stepLob(st, [{ player: 0, input: { kind: 'next' } }]);
    const turn = st.turn;
    for (let i = 0; i < 10; i++) {
      expect(lobBot(st, turn, 'hard', createRng(seedRng(1)))).toBeNull();
      stepLob(st, []);
    }
    const copy = cloneLob(st);
    const play = (g: LobGame): LobInput => {
      const rng = createRng(seedRng(8));
      for (let i = 0; i < 100; i++) {
        const input = lobBot(g, turn, 'hard', rng);
        if (input !== null) return input;
        stepLob(g, []);
      }
      throw new Error('the bot never aimed');
    };
    const a = play(st);
    const b = play(copy);
    expect(b).toEqual(a);
    expect(copy.turnFrames).toBe(st.turnFrames);
    expect(a.kind).toBe('set');
  });

  it('a Triple Seed\'s middle seed flies as a crumb does, so Normal aims both with the same arcs', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const st = initLob(seed, { mode: 'attract', seats: [1, 2, 3].map(() => ({ kind: 'bot' as const, name: 'Duck', level: 'normal' as const })) });
      const target = [duckTarget(st, (st.turn + 1) % 3)];
      const aims = (weapon: number): string => solveAims(st, st.turn, target, weapon, [70, 55, 40, 25], 3, st.wind).map((s) => `${s.angle}/${s.power}/${s.miss}`).join(' ');
      expect(aims(TRIPLE), `seed ${seed}`).toBe(aims(CRUMB));
    }
  });

  it('thinking for one turn is not carried into another: a new turn, another seat or another level starts over', () => {
    const st = arena({ ducks: [30, 120] });
    const rng = (): Rng => createRng(seedRng(4));
    // Half a thought as Easy, then asked as Hard: the answer is Hard's.
    for (let i = 0; i < 5; i++) lobBot(st, 0, 'easy', rng());
    st.turnFrames = BOT_AIM_AT.hard;
    const hard = lobBot(st, 0, 'hard', rng());
    expect(hard).toEqual({ kind: 'set', ...planShot(st, 0, 'hard', rng()) });
    // The same duck's next turn, on a map that has changed since.
    const later = arena({ ducks: [30, 120], ground: (x) => (x > 60 && x < 90 ? 30 : 60) });
    for (let i = 0; i < 5; i++) lobBot(later, 0, 'hard', rng());
    later.turnCount += 2;
    later.ducks[1]!.x = 140;
    later.turnFrames = BOT_AIM_AT.hard;
    expect(lobBot(later, 0, 'hard', rng())).toEqual({ kind: 'set', ...planShot(later, 0, 'hard', rng()) });
  });
});

describe('bread-lobbers bots: in the match core', () => {
  it('previews run themselves: the winner starts the next round', () => {
    const levels: BotLevel[] = ['hard', 'hard'];
    const st: LobGame = initLob(31, { mode: 'attract', seats: levels.map((level) => ({ kind: 'bot' as const, name: 'Duck', level })) });
    const rngs = levels.map((_, i) => createRng(seedRng(i + 1)));
    for (let step = 0; step < 30000 && st.round < 2; step++) {
      const inputs: SeatInput<LobInput>[] = [];
      for (let p = 0; p < 2; p++) {
        const input = lobBot(st, p, levels[p]!, rngs[p]!);
        if (input !== null) inputs.push({ player: p, input });
      }
      stepLob(st, inputs);
      drainLob(st);
    }
    expect(st.round).toBe(2);
    expect(st.wins[0]! + st.wins[1]! + st.draws).toBe(2);
  });
});
