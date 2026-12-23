import { describe, expect, it } from 'vitest';

import {
  BREEDS,
  COIN_AWARDS,
  DAILY_FULL_PLAYS,
  PROMPT_RETURN_WINDOW_MS,
  PROMPT_RETURN_XP,
  XP_AWARDS,
  awardFor,
  cleanName,
  countPlay,
  dayKey,
  gainXp,
  isBreed,
  legacyLevelFor,
  levelFor,
  nextStage,
  offeredBreed,
  playOutcome,
  playsOn,
  promptReturn,
  rebaseLegacyXp,
  stageFor,
  stageLabel,
  xpAtLevel,
  xpToNext,
  type AwardInput,
  type DayPlays,
  type PlayOutcome,
} from './rules.js';

describe('the XP curve: xpToNext(L) = min(60 + 40·(L−1), 600)', () => {
  it.each([
    [1, 60],
    [2, 100],
    [3, 140],
    [4, 180],
    [5, 220],
    [10, 420],
    [14, 580],
    [15, 600],
    [16, 600],
    [30, 600],
    [50, 600],
    [200, 600],
  ])('level %i costs %i XP', (level, cost) => {
    expect(xpToNext(level)).toBe(cost);
  });

  it('treats nonsense as level 1', () => {
    for (const bad of [0, -3, Number.NaN, Number.POSITIVE_INFINITY, 0.4]) expect(xpToNext(bad)).toBe(60);
    expect(xpToNext(7.9)).toBe(xpToNext(7));
  });

  it.each([
    [1, 0],
    [2, 60],
    [3, 160],
    [5, 480],
    [10, 1980],
    [15, 4480],
    [16, 5080],
    [25, 10_480],
    [30, 13_480],
    [50, 25_480],
  ])('level %i starts at %i XP in total', (level, total) => {
    expect(xpAtLevel(level)).toBe(total);
  });

  it('xpAtLevel is the running sum of xpToNext', () => {
    let sum = 0;
    for (let level = 1; level <= 120; level++) {
      expect(xpAtLevel(level)).toBe(sum);
      sum += xpToNext(level);
    }
  });

  it.each([
    [0, 1, 0, 60],
    [59, 1, 59, 60],
    [60, 2, 0, 100],
    [159, 2, 99, 100],
    [160, 3, 0, 140],
    [4479, 14, 579, 580],
    [4480, 15, 0, 600],
    [5079, 15, 599, 600],
    [5080, 16, 0, 600],
    [25_480, 50, 0, 600],
    [25_480 + 1234, 52, 34, 600],
  ])('%i XP is level %i with %i of %i', (xp, level, into, need) => {
    expect(levelFor(xp)).toEqual({ level, into, need });
  });

  it('levelFor and xpAtLevel agree at every boundary', () => {
    for (let level = 1; level <= 80; level++) {
      expect(levelFor(xpAtLevel(level)).level).toBe(level);
      if (level > 1) expect(levelFor(xpAtLevel(level) - 1).level).toBe(level - 1);
    }
  });

  it('never throws on bad totals', () => {
    for (const bad of [-5, Number.NaN, Number.NEGATIVE_INFINITY]) expect(levelFor(bad)).toEqual({ level: 1, into: 0, need: 60 });
    expect(levelFor(12.9)).toEqual({ level: 1, into: 12, need: 60 });
    expect(levelFor(Number.MAX_SAFE_INTEGER).level).toBe(999);
  });
});

describe('life stages', () => {
  it.each([
    [1, 'duckling'],
    [4, 'duckling'],
    [5, 'fledgling'],
    [14, 'fledgling'],
    [15, 'grown'],
    [29, 'grown'],
    [30, 'seasoned'],
    [49, 'seasoned'],
    [50, 'legend'],
    [99, 'legend'],
  ] as const)('level %i is a %s', (level, stage) => {
    expect(stageFor(level)).toBe(stage);
  });

  it('an unhatched duck is an egg at any level', () => {
    for (const level of [1, 7, 50]) expect(stageFor(level, false)).toBe('egg');
    expect(stageLabel('egg')).toBe('Egg');
    expect(stageLabel('seasoned')).toBe('Seasoned');
  });

  it('names the stage that comes next', () => {
    expect(nextStage(1, false)).toMatchObject({ id: 'duckling', from: 1 });
    expect(nextStage(1)).toMatchObject({ id: 'fledgling', from: 5 });
    expect(nextStage(4)).toMatchObject({ id: 'fledgling', from: 5 });
    expect(nextStage(5)).toMatchObject({ id: 'grown', from: 15 });
    expect(nextStage(29)).toMatchObject({ id: 'seasoned', from: 30 });
    expect(nextStage(49)).toMatchObject({ id: 'legend', from: 50 });
    expect(nextStage(50)).toBeUndefined();
  });
});

describe('what a result means for the local player', () => {
  it.each([
    [{ outcome: 'win' }, 'win'],
    [{ outcome: 'win', winner: 0 }, 'win'],
    // A versus round is reported neutrally: the bot's win is this player's loss.
    [{ outcome: 'win', winner: 1 }, 'loss'],
    [{ outcome: 'loss' }, 'loss'],
    [{ outcome: 'draw' }, 'draw'],
    [{ outcome: 'complete' }, 'finish'],
    [{ outcome: 'abandoned' }, 'abandoned'],
  ] as const)('%j is a %s', (result, outcome) => {
    expect(playOutcome(result, 0)).toBe(outcome);
  });

  // Regression: an outcome this build does not know made the award `undefined` XP.
  it('an unknown outcome is an abandoned run: it earns nothing', () => {
    const odd = playOutcome({ outcome: 'timeout' as unknown as 'win' }, 0);
    expect(odd).toBe('abandoned');
    expect(awardFor({ outcome: 'forfeit' as unknown as PlayOutcome, playsToday: 0 })).toMatchObject({ xp: 0, why: 'abandoned', counts: false });
  });

  it('takes the side of the seat asked about', () => {
    expect(playOutcome({ outcome: 'win', winner: 1 }, 1)).toBe('win');
    expect(playOutcome({ outcome: 'win', winner: 0 }, 1)).toBe('loss');
  });
});

describe('awards', () => {
  const run = (input: Partial<AwardInput> & { outcome: PlayOutcome }): AwardInput => ({ playsToday: 0, ...input });

  it('the table: loss 8, draw 15, finish 12, win 30, personal best 40', () => {
    expect(XP_AWARDS).toEqual({ loss: 8, draw: 15, finish: 12, win: 30, best: 40 });
  });

  it.each([
    ['loss', 8],
    ['draw', 15],
    ['finish', 12],
    ['win', 30],
  ] as const)('a %s earns %i XP', (outcome, xp) => {
    expect(awardFor(run({ outcome }))).toEqual({ xp, base: xp, coins: COIN_AWARDS[outcome], kind: outcome, halved: false, counts: true });
    // With a score above 0 it earns the same.
    expect(awardFor(run({ outcome, score: 7 })).xp).toBe(xp);
  });

  it.each(['loss', 'draw', 'finish', 'win'] as const)('a personal best turns a %s into 40 XP, never more', (outcome) => {
    expect(awardFor(run({ outcome, score: 120, personalBest: true }))).toEqual({ xp: 40, base: 40, coins: 13, kind: 'best', halved: false, counts: true });
  });

  it('a 0-score run earns 0, whatever the outcome, and is not one of the day\'s plays', () => {
    for (const outcome of ['loss', 'draw', 'finish', 'win'] as const) {
      for (const score of [0, -4, Number.NaN]) {
        expect(awardFor(run({ outcome, score, personalBest: true }))).toEqual({ xp: 0, base: 0, coins: 0, kind: 'none', halved: false, why: 'zero-score', counts: false });
      }
    }
  });

  it('an abandoned run earns 0', () => {
    expect(awardFor(run({ outcome: 'abandoned', score: 500, personalBest: true }))).toMatchObject({ xp: 0, why: 'abandoned', counts: false });
  });

  it('a run the game itself rates at 0 earns 0 (a round nobody really played)', () => {
    expect(awardFor(run({ outcome: 'win', gameRating: 0 }))).toMatchObject({ xp: 0, why: 'not-played', counts: false });
    expect(awardFor(run({ outcome: 'win', gameRating: 12 })).xp).toBe(30);
  });

  it('the game rating only gates: the amounts are the hub\'s', () => {
    expect(awardFor(run({ outcome: 'loss', gameRating: 2 })).xp).toBe(8);
    expect(awardFor(run({ outcome: 'finish', score: 3, gameRating: 999 })).xp).toBe(12);
  });

  describe('half XP after 10 plays of one game in a day', () => {
    it.each([
      [0, 30, false],
      [9, 30, false],
      [10, 15, true],
      [11, 15, true],
      [250, 15, true],
    ])('with %i plays today a win earns %i', (playsToday, xp, halved) => {
      expect(awardFor(run({ outcome: 'win', playsToday }))).toMatchObject({ xp, base: 30, halved, counts: true });
    });

    it.each([
      ['loss', 4],
      ['draw', 7],
      ['finish', 6],
      ['win', 15],
    ] as const)('a halved %s earns %i (rounded down)', (outcome, xp) => {
      expect(awardFor(run({ outcome, playsToday: DAILY_FULL_PLAYS })).xp).toBe(xp);
    });

    it('a halved personal best earns 20', () => {
      expect(awardFor(run({ outcome: 'finish', score: 9, personalBest: true, playsToday: 10 }))).toMatchObject({ xp: 20, base: 40, kind: 'best', halved: true });
    });

    it('counts per game and per day: the day boundary starts every game from zero', () => {
      let today: DayPlays = { day: '2026-12-01', plays: {} };
      const earned: number[] = [];
      // 12 wins of Snake on 1 December: ten full, two halved.
      for (let i = 0; i < 12; i++) {
        const a = awardFor(run({ outcome: 'win', playsToday: playsOn(today, '2026-12-01', 'snake') }));
        earned.push(a.xp);
        if (a.counts) today = countPlay(today, '2026-12-01', 'snake');
      }
      expect(earned).toEqual([30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 15, 15]);
      expect(today).toEqual({ day: '2026-12-01', plays: { snake: 12 } });
      // Another game the same day is untouched.
      expect(awardFor(run({ outcome: 'win', playsToday: playsOn(today, '2026-12-01', 'tic-tac-toe') })).xp).toBe(30);
      // The next day Snake earns in full again, and the old counts are gone.
      expect(playsOn(today, '2026-12-02', 'snake')).toBe(0);
      expect(awardFor(run({ outcome: 'win', playsToday: playsOn(today, '2026-12-02', 'snake') })).xp).toBe(30);
      today = countPlay(today, '2026-12-02', 'snake');
      expect(today).toEqual({ day: '2026-12-02', plays: { snake: 1 } });
    });

    it('runs that earn nothing do not use up the ten', () => {
      let today: DayPlays = { day: '2026-12-01', plays: {} };
      for (let i = 0; i < 30; i++) {
        const a = awardFor(run({ outcome: 'finish', score: 0, playsToday: playsOn(today, '2026-12-01', 'snake') }));
        if (a.counts) today = countPlay(today, '2026-12-01', 'snake');
      }
      expect(playsOn(today, '2026-12-01', 'snake')).toBe(0);
      expect(awardFor(run({ outcome: 'finish', score: 5, playsToday: playsOn(today, '2026-12-01', 'snake') })).xp).toBe(12);
    });
  });

  describe('coins', () => {
    it.each([
      ['loss', 3, 1],
      ['finish', 4, 2],
      ['draw', 5, 2],
      ['win', 10, 5],
    ] as const)('a %s earns %i, and %i over the daily cap', (outcome, coins, capped) => {
      expect(awardFor(run({ outcome })).coins).toBe(coins);
      expect(awardFor(run({ outcome, playsToday: DAILY_FULL_PLAYS })).coins).toBe(capped);
      expect(awardFor(run({ outcome, score: 9, personalBest: true })).coins).toBe(COIN_AWARDS.best);
    });

    it('come with XP or not at all, at about a third of it', () => {
      expect(awardFor(run({ outcome: 'abandoned', score: 500 })).coins).toBe(0);
      expect(awardFor(run({ outcome: 'finish', score: 0 })).coins).toBe(0);
      expect(awardFor(run({ outcome: 'win', gameRating: 0 })).coins).toBe(0);
      for (const kind of ['loss', 'finish', 'draw', 'win', 'best'] as const) expect(COIN_AWARDS[kind], kind).toBe(Math.round(XP_AWARDS[kind] / 3));
    });
  });

  describe('Zen mode', () => {
    it.each(['loss', 'draw', 'finish', 'win'] as const)('a %s earns no XP; its coins still come in, under the same cap', (outcome) => {
      expect(awardFor(run({ outcome, zen: true }))).toEqual({ xp: 0, base: 0, coins: COIN_AWARDS[outcome], kind: 'none', halved: false, why: 'zen', counts: true });
      expect(awardFor(run({ outcome, zen: true, playsToday: 10 }))).toMatchObject({ xp: 0, coins: Math.floor(COIN_AWARDS[outcome] / 2), halved: true });
    });

    it('an abandoned run earns nothing at all', () => {
      expect(awardFor(run({ outcome: 'abandoned', score: 900, zen: true }))).toMatchObject({ xp: 0, coins: 0, counts: false });
    });
  });
});

describe('the local day', () => {
  it('changes at local midnight, not at UTC midnight', () => {
    const justBefore = Date.UTC(2026, 11, 1, 22, 59, 59);
    const justAfter = Date.UTC(2026, 11, 1, 23, 0, 0);
    // UTC+1: local midnight is 23:00 UTC.
    expect(dayKey(justBefore, 60)).toBe('2026-12-01');
    expect(dayKey(justAfter, 60)).toBe('2026-12-02');
    expect(dayKey(justAfter, 0)).toBe('2026-12-01');
    // UTC-8: still the evening before.
    expect(dayKey(Date.UTC(2026, 11, 2, 7, 59, 59), -480)).toBe('2026-12-01');
    expect(dayKey(Date.UTC(2026, 11, 2, 8, 0, 0), -480)).toBe('2026-12-02');
  });

  it('pads the parts', () => {
    expect(dayKey(Date.UTC(2027, 0, 5, 12), 0)).toBe('2027-01-05');
  });
});

describe('Prompt Return', () => {
  it('pays 5 XP for a jump within 60 s of the alert', () => {
    expect(PROMPT_RETURN_XP).toBe(5);
    expect(PROMPT_RETURN_WINDOW_MS).toBe(60_000);
    expect(promptReturn({ alertAt: 1000, jumpAt: 1000 })).toBe(5);
    expect(promptReturn({ alertAt: 1000, jumpAt: 31_000 })).toBe(5);
    expect(promptReturn({ alertAt: 1000, jumpAt: 61_000 })).toBe(5);
  });

  it('pays nothing later, before the alert, or with no alert', () => {
    expect(promptReturn({ alertAt: 1000, jumpAt: 61_001 })).toBe(0);
    expect(promptReturn({ alertAt: 1000, jumpAt: 999 })).toBe(0);
    expect(promptReturn({ alertAt: undefined, jumpAt: 5000 })).toBe(0);
  });

  it('pays once per alert, and never in Zen mode', () => {
    expect(promptReturn({ alertAt: 1000, jumpAt: 2000, awarded: true })).toBe(0);
    expect(promptReturn({ alertAt: 1000, jumpAt: 2000, zen: true })).toBe(0);
  });
});

describe('adding XP', () => {
  it('reports the levels gained', () => {
    expect(gainXp(0, 30)).toMatchObject({ xp: 30, levels: 0, before: { level: 1 }, after: { level: 1, into: 30 } });
    expect(gainXp(50, 30)).toMatchObject({ xp: 80, levels: 1, after: { level: 2, into: 20, need: 100 } });
    expect(gainXp(0, 480)).toMatchObject({ levels: 4, after: { level: 5 } });
  });

  it('says when the duck grew into a new stage', () => {
    expect(gainXp(50, 30).newStage).toBeUndefined();
    expect(gainXp(xpAtLevel(5) - 1, 1).newStage).toBe('fledgling');
    expect(gainXp(xpAtLevel(15) - 10, 40).newStage).toBe('grown');
    expect(gainXp(xpAtLevel(30) - 1, 1).newStage).toBe('seasoned');
    expect(gainXp(xpAtLevel(50) - 1, 1).newStage).toBe('legend');
    // An egg stays an egg.
    expect(gainXp(xpAtLevel(5) - 1, 1, false).newStage).toBeUndefined();
  });

  it('ignores bad gains', () => {
    for (const bad of [-10, Number.NaN, Number.NEGATIVE_INFINITY]) expect(gainXp(100, bad).xp).toBe(100);
    expect(gainXp(Number.NaN, 5).xp).toBe(5);
  });
});

describe('the 0.2 import: the level is kept, the XP moves to the new curve', () => {
  it('the 0.2 curve was never capped', () => {
    expect(legacyLevelFor(0)).toEqual({ level: 1, into: 0, need: 60 });
    expect(legacyLevelFor(1980)).toEqual({ level: 10, into: 0, need: 420 });
    expect(legacyLevelFor(12_480)).toEqual({ level: 25, into: 0, need: 1020 });
    expect(legacyLevelFor(49_980)).toEqual({ level: 50, into: 0, need: 2020 });
  });

  it.each([
    [0, 1],
    [59, 1],
    [60, 2],
    [1980, 10],
    [2100, 10],
    [4480, 15],
    [12_480, 25],
    [13_000, 25],
    [49_980, 50],
    [49_979, 49],
  ])('%i XP of 0.2 keeps level %i', (legacy, level) => {
    expect(legacyLevelFor(legacy).level).toBe(level);
    expect(levelFor(rebaseLegacyXp(legacy)).level).toBe(level);
  });

  it('keeps the share of the level already earned', () => {
    // Below the cap the curves are the same: nothing moves.
    for (const xp of [0, 59, 61, 1234, 4479]) expect(rebaseLegacyXp(xp)).toBe(xp);
    // Half way through 0.2's level 25 (1020 XP) is half way through the new one (600 XP).
    expect(rebaseLegacyXp(12_480 + 510)).toBe(10_480 + 300);
    // One XP short of the next level never rounds up into it.
    const almost = rebaseLegacyXp(12_480 + 1019);
    expect(levelFor(almost)).toEqual({ level: 25, into: 599, need: 600 });
  });

  it('never throws on a damaged total', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) expect(Number.isFinite(rebaseLegacyXp(bad))).toBe(true);
    expect(rebaseLegacyXp(-1)).toBe(0);
  });
});

describe('breeds and names', () => {
  it('offers nine real breeds with unique ids', () => {
    expect(BREEDS.map((b) => b.label)).toEqual(['Pekin', 'Mallard', 'Rouen', 'Khaki Campbell', 'Cayuga', 'Indian Runner', 'Call duck', 'Muscovy', 'Swedish Blue']);
    expect(new Set(BREEDS.map((b) => b.id)).size).toBe(BREEDS.length);
    expect(isBreed('cayuga')).toBe(true);
    expect(isBreed('dragon')).toBe(false);
    expect(isBreed(7)).toBe(false);
  });

  it('the hatch offers a breed from the random number given', () => {
    expect(offeredBreed(0)).toBe('pekin');
    expect(offeredBreed(0.5)).toBe('cayuga');
    expect(offeredBreed(0.999999)).toBe('swedish-blue');
    expect(offeredBreed(1)).toBe('swedish-blue');
    expect(offeredBreed(Number.NaN)).toBe('pekin');
    const seen = new Set<string>();
    for (let i = 0; i < 90; i++) seen.add(offeredBreed(i / 90));
    expect(seen.size).toBe(BREEDS.length);
  });

  it.each([
    ['Pip', 'Pip'],
    ['  Sir   Quacks  ', 'Sir Quacks'],
    ['a\nb\tc', 'a b c'],
    ['\u001b[31mRed', '[31mRed'],
    ['Quackimus Maximus the Third', 'Quackimus Maximu'],
    ['鸭鸭', '鸭鸭'],
    ['🦆'.repeat(20), '🦆'.repeat(16)],
  ])('%j is kept as %j', (raw, name) => {
    expect(cleanName(raw)).toBe(name);
  });

  it.each(['', '   ', '\n\t', '\u0000\u0007', 5, null, undefined, {}])('%j is no name', (raw) => {
    expect(cleanName(raw)).toBeUndefined();
  });
});
