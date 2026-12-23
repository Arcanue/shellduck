// The achievements file: lenient reading, unknown keys carried through, limits, and the back-fill.
import { describe, expect, it } from 'vitest';

import { beginRun, bookEnd, bookScore, bookStat, creditPast, emptyAchievementsFile, keyOf, parseAchievementsFile, progressOf, serializeAchievementsFile, unlock } from './model.js';

const round = (v: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;

describe('the file', () => {
  it('reads back what it wrote, a run under way included', () => {
    let f = beginRun(emptyAchievementsFile(), 'snake', 7, false);
    f = bookStat(f, 'snake', 'apples', 4);
    f = bookScore(f, 'snake', 120);
    f = unlock(f, ['snake/appetizer'], 1_000);
    expect(parseAchievementsFile(round(serializeAchievementsFile(f)))).toEqual(f);
    const ended = bookEnd(f, 'snake', [], { outcome: 'finish', day: '2026-12-22', stats: { length: 12 } });
    expect(progressOf(ended, 'snake')).toMatchObject({ days: 1, lastDay: '2026-12-22', totals: { apples: 4 }, best: { apples: 4, length: 12 }, run: { seed: 7, stats: {} } });
    expect(parseAchievementsFile(round(serializeAchievementsFile(ended)))).toEqual(ended);
  });

  it('carries keys it does not know through a rewrite', () => {
    const f = parseAchievementsFile({ v: 1, unlocked: {}, pinned: ['snake/appetizer'] })!;
    expect(serializeAchievementsFile(unlock(f, ['snake/long-tail'], 5))).toMatchObject({ pinned: ['snake/appetizer'], unlocked: { 'snake/long-tail': 5 } });
  });

  it('drops what is damaged and keeps the rest; another file is refused', () => {
    const f = parseAchievementsFile({
      v: 1,
      since: 'yesterday',
      unlocked: { 'snake/appetizer': 5, 'no key': 6, 'snake/long-tail': 'soon', '__proto__/x': 1 },
      games: { snake: { score: 9, streak: -2, days: 2.7, lastDay: 'monday', totals: { apples: 3, bad: null, worse: -1 }, run: { seed: 'x' } }, 'Not a game': {}, chess: 5 },
      hub: 'gone',
    })!;
    expect(f.since).toBeUndefined();
    expect(f.unlocked).toEqual({ 'snake/appetizer': 5 });
    expect(Object.keys(f.games)).toEqual(['snake']);
    expect(f.games['snake']).toEqual({ score: 9, streak: 0, days: 2, totals: { apples: 3 }, best: {}, counts: {}, shares: {} });
    expect(f.hub).toEqual({ days: 0, lan: 0, beaten: {} });
    expect(parseAchievementsFile({ v: 1 })).toEqual(emptyAchievementsFile());
    expect(parseAchievementsFile({ v: 1, favorites: [], stats: {} })).toBeUndefined();
  });

  it('a chatty game cannot grow it without bound', () => {
    let f = emptyAchievementsFile();
    for (let i = 0; i < 500; i++) f = bookStat(f, 'snake', `stat-${i}`, 1);
    expect(Object.keys(progressOf(f, 'snake').totals)).toHaveLength(128);
    expect(bookStat(f, 'snake', 'stat-0', 1).games['snake']!.totals['stat-0']).toBe(2);
    expect(bookStat(f, 'snake', 'x', Number.NaN)).toBe(f);
    expect(bookStat(f, '../evil', 'x', 1)).toBe(f);
  });

  it('keys leave the game\'s own prefix out', () => {
    expect(keyOf('featherstorm', 'featherstorm/quick-drain')).toBe('featherstorm/quick-drain');
    expect(keyOf('snake', 'appetizer')).toBe('snake/appetizer');
  });
});

describe('what earlier numbers prove', () => {
  const specs = [
    { id: 'wins', title: 'W', description: 'w', rule: { kind: 'ends', goal: 3, outcome: 'win' } },
    { id: 'plays', title: 'P', description: 'p', rule: { kind: 'ends', goal: 9 } },
    { id: 'quick', title: 'Q', description: 'q', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: 'moves', max: 5 }] } },
  ] as const;

  it('credits plays, wins and the best once, and nothing about how they went', () => {
    const past = { plays: 9, best: 40, wins: 3, draws: 0 };
    const f = creditPast(emptyAchievementsFile(), { chess: specs }, () => past, 77);
    expect(f.since).toBe(77);
    expect(progressOf(f, 'chess')).toMatchObject({ score: 40, streak: 0, days: 0, counts: { wins: 3, plays: 9 } });
    expect(progressOf(f, 'chess').counts).not.toHaveProperty('quick');
    expect(creditPast(f, { chess: specs }, () => ({ ...past, wins: 50 }), 99)).toBe(f);
  });
});

describe('days', () => {
  const days = (...all: string[]): number => progressOf(all.reduce((f, day) => bookEnd(f, 'snake', [], { outcome: 'finish', day }), emptyAchievementsFile()), 'snake').days;

  it('count once each, whichever way a time zone moves the clock', () => {
    expect(days('2026-12-22', '2026-12-22', '2026-12-21', '2026-12-22', '2026-12-23')).toBe(2);
  });

  it('go on after a clock that was far ahead once is put right', () => {
    expect(days('2027-12-22', '2026-12-10', '2026-12-11', '2026-12-12')).toBe(3);
  });
});
