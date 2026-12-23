// The achievements service: rules measured on the events of real sessions, one unlock at a time,
// medals paid once, what earlier numbers prove credited silently, and views that hold still.
import { describe, expect, it } from 'vitest';

import type { AchievementSpec, GameEvent, GameResultEvent } from '../../engine/contracts/index.js';
import type { AchievementView } from '../contracts/index.js';
import { createDuckProgress, emptyDuckFile, hatch, memoryDuckStore, setZen, xpAtLevel, type DuckFile } from '../duck/index.js';
import { HUB_ACHIEVEMENTS } from './hub-set.js';
import { emptyAchievementsFile, memoryAchievementsStore, type AchievementsFile } from './model.js';
import { MEDAL_COINS, MEDAL_XP, createAchievements, type ProviderRival } from './service.js';

const T0 = Date.UTC(2026, 11, 20, 10);
const DAY = 86_400_000;

const POND: readonly AchievementSpec[] = [
  { id: 'three-crumbs', title: 'Three Crumbs', description: 'Eat 3 crumbs in one run.', medal: 'bronze', rule: { kind: 'run', stat: 'crumbs', goal: 3 } },
  { id: 'ten-crumbs', title: 'Ten Crumbs', description: 'Eat 10 crumbs in all.', medal: 'silver', rule: { kind: 'total', stat: 'crumbs', goal: 10 } },
  { id: 'fifty', title: 'Fifty', description: 'Score 50 points in one run.', medal: 'gold', rule: { kind: 'score', goal: 50 } },
  { id: 'winner', title: 'Winner', description: 'Win 2 matches.', rule: { kind: 'ends', goal: 2, outcome: 'win' } },
  { id: 'hard-win', title: 'Hard Win', description: 'Beat the Hard bot.', rule: { kind: 'ends', goal: 1, outcome: 'win', level: 'hard' } },
  { id: 'shutout', title: 'Shutout', description: 'Win without giving up a point.', rule: { kind: 'ends', goal: 1, outcome: 'win', where: [{ stat: '@against', max: 0 }] } },
  { id: 'streak', title: 'Streak', description: 'Win 3 in a row.', rule: { kind: 'streak', goal: 3 } },
  { id: 'regular', title: 'Regular', description: 'Play on 2 days.', rule: { kind: 'days', goal: 2 } },
  { id: 'pond/secret', title: 'The Secret', description: 'Find the secret pond.', medal: 'silver', hidden: true, tease: 'There is more water than you think.' },
  { id: 'solver', title: 'Solver', description: 'Solve one yourself.', onWin: true },
];

interface Options {
  readonly file?: AchievementsFile;
  readonly readOnly?: string;
  readonly duck?: DuckFile;
  readonly plays?: Readonly<Record<string, { plays: number; best?: number }>>;
}
function setup(options: Options = {}) {
  let now = T0;
  const store = memoryAchievementsStore(options.file, options.readOnly);
  const duckStore = memoryDuckStore(options.duck ?? emptyDuckFile());
  const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
  const duck = createDuckProgress({ store: duckStore, now: () => now, day });
  const plays: Record<string, { plays: number; best?: number }> = { ...options.plays };
  const libraryListeners = new Set<() => void>();
  const unlocked: string[] = [];
  const seen: AchievementView[] = [];
  const logged: string[] = [];
  const service = createAchievements({
    store,
    games: () => ['pond', 'lake', 'river', 'brook', 'marsh'].map((id) => ({ id, title: id[0]!.toUpperCase() + id.slice(1) })),
    sets: { pond: POND, lake: [{ id: 'splash', title: 'Splash', description: 'Win a match.', rule: { kind: 'ends', goal: 1, outcome: 'win' } }] },
    duck,
    library: { stats: (id) => plays[id], subscribe: (l) => (libraryListeners.add(l), () => void libraryListeners.delete(l)) },
    onUnlock: (a, title) => {
      unlocked.push(`${title}: ${a.id}`);
      seen.push(a);
    },
    now: () => now,
    day,
    log: (m) => logged.push(m),
  });
  let notified = 0;
  service.subscribe(() => notified++);
  const start = (over: Partial<Parameters<typeof service.start>[0]> = {}) => service.start({ gameId: 'pond', seed: 1, continued: false, ...over });
  const id = (name: string): AchievementView => service.list('pond').find((v) => v.id === name)!;
  return { store, duck, duckStore, service, unlocked, seen, logged, start, id, notified: () => notified, advance: (ms: number) => void (now += ms), played: (g: string) => ((plays[g] = { plays: (plays[g]?.plays ?? 0) + 1 }), libraryListeners.forEach((l) => l())) };
}
const crumb: GameEvent = { type: 'stat', key: 'crumbs', delta: 1 };
const result = (over: Partial<GameResultEvent> = {}): GameResultEvent => ({ type: 'result', outcome: 'win', winner: 0, scores: [2, 1], ...over });
const gameUnlocks = (t: ReturnType<typeof setup>): string[] => t.unlocked.filter((u) => u.startsWith('Pond')).map((u) => u.slice(6));

describe('unlocking', () => {
  it('a run rule unlocks at the event that meets it, is announced once and pays its medal', () => {
    const t = setup();
    const run = t.start();
    run.event(crumb);
    run.event(crumb);
    expect(t.unlocked).toEqual([]);
    expect(t.id('three-crumbs')).toMatchObject({ key: 'pond/three-crumbs', have: 2, goal: 3 });
    run.event(crumb);
    expect(t.unlocked).toEqual(['Pond: three-crumbs']);
    expect(t.seen[0]).toMatchObject({ key: 'pond/three-crumbs', medal: 'bronze', unlockedAt: T0, have: 3, goal: 3 });
    expect(t.duck.view().totalXp).toBe(MEDAL_XP.bronze);
    for (let i = 0; i < 3; i++) run.event(crumb);
    expect(t.unlocked).toHaveLength(1);
    expect(t.duck.view().totalXp).toBe(10);
  });

  it('lifetime totals add up over runs; a single run does not', () => {
    const t = setup();
    for (let r = 0; r < 5; r++) {
      const run = t.start({ seed: r });
      run.event(crumb);
      run.event(crumb);
      run.event(result({ outcome: 'complete' }));
    }
    expect(gameUnlocks(t)).toEqual(['ten-crumbs']);
    expect(t.id('three-crumbs')).toMatchObject({ have: 2 });
  });

  it('the score rule hears only the local seat, and the final score', () => {
    const t = setup();
    const run = t.start();
    run.event({ type: 'score', player: 1, score: 900 });
    expect(t.id('fifty')).toMatchObject({ have: 0 });
    run.event({ type: 'score', player: 0, score: 40 });
    run.event(result({ outcome: 'complete', scores: [50] }));
    expect(gameUnlocks(t)).toContain('fifty');
  });

  it('counts wins of the local seat; a rival\'s win, a draw and an abandoned match are none', () => {
    const t = setup();
    t.start().event(result({ winner: 1, scores: [0, 2] }));
    t.start().event(result({ outcome: 'draw', winner: undefined as never }));
    t.start().event(result({ outcome: 'abandoned' }));
    expect(t.id('winner')).toMatchObject({ have: 0, goal: 2 });
    t.start().event(result());
    t.start().event(result());
    expect(gameUnlocks(t)).toEqual(['winner']);
  });

  it('the bot level and the other side\'s score decide where a rule says so', () => {
    const t = setup();
    t.start({ level: 'normal' }).event(result());
    expect(t.id('hard-win').unlockedAt).toBeUndefined();
    t.start({ level: 'hard' }).event(result({ scores: [3, 0] }));
    expect(gameUnlocks(t)).toEqual(expect.arrayContaining(['hard-win', 'shutout']));
  });

  it('a streak ends with a loss, not with a match left early', () => {
    const t = setup();
    const play = (r: GameResultEvent): void => t.start().event(r);
    play(result());
    play(result());
    play(result({ winner: 1 }));
    play(result());
    play(result({ outcome: 'abandoned' }));
    play(result());
    expect(t.id('streak')).toMatchObject({ have: 2 });
    play(result());
    expect(gameUnlocks(t)).toContain('streak');
  });

  it('days are different days, whatever the clock does in between', () => {
    const t = setup();
    t.start().event(result({ winner: 1 }));
    t.start().event(result({ winner: 1 }));
    expect(t.id('regular')).toMatchObject({ have: 1 });
    t.advance(-DAY);
    t.start().event(result({ winner: 1 }));
    expect(t.id('regular')).toMatchObject({ have: 1 });
    t.advance(2 * DAY);
    t.start().event(result({ winner: 1 }));
    expect(gameUnlocks(t)).toEqual(['regular']);
  });

  it('what the game says itself unlocks at once; partial progress shows and does not', () => {
    const t = setup();
    const run = t.start();
    run.event({ type: 'achievement', id: 'pond/secret', progress: 0.4 });
    expect(t.unlocked).toEqual([]);
    run.event({ type: 'achievement', id: 'pond/secret' });
    expect(t.unlocked).toEqual(['Pond: secret']);
    run.event({ type: 'achievement', id: 'pond/secret' });
    run.event({ type: 'achievement', id: 'nobody-knows' });
    expect(t.unlocked).toHaveLength(1);
  });

  it('an onWin achievement waits for the result, and counts for the local seat only', () => {
    const t = setup();
    t.start().event({ type: 'achievement', id: 'solver' });
    expect(t.unlocked).toEqual([]);
    const lost = t.start();
    lost.event({ type: 'achievement', id: 'solver' });
    lost.event(result({ winner: 1 }));
    lost.event(result());
    expect(gameUnlocks(t)).not.toContain('solver');
    const won = t.start();
    won.event({ type: 'achievement', id: 'solver' });
    won.event(result());
    expect(gameUnlocks(t)).toContain('solver');
  });
});

describe('runs that go on', () => {
  it('a continued run keeps its counters; the same game started anew does not', () => {
    const t = setup();
    const first = t.start({ seed: 7 });
    first.event(crumb);
    first.event(crumb);
    t.start({ seed: 7, continued: true }).event(crumb);
    expect(gameUnlocks(t)).toEqual(['three-crumbs']);
    expect(t.store.get().games.pond!.totals).toEqual({ crumbs: 3 });
    const u = setup();
    const fresh = u.start({ seed: 7 });
    fresh.event(crumb);
    fresh.event(crumb);
    u.start({ seed: 7 }).event(crumb);
    u.start({ seed: 8, continued: true }).event(crumb);
    expect(u.unlocked).toEqual([]);
  });

  it('a restart and a result both begin a new run', () => {
    const t = setup();
    const run = t.start();
    run.event(crumb);
    run.event(crumb);
    run.restart(2);
    run.event(crumb);
    run.event(result({ outcome: 'complete' }));
    run.event(crumb);
    run.event(crumb);
    expect(gameUnlocks(t)).toEqual([]);
    run.event(crumb);
    expect(gameUnlocks(t)).toEqual(['three-crumbs']);
  });
});

describe('the hub-wide set', () => {
  it('hatching, playing five games and a Prompt Return unlock when they happen', () => {
    const t = setup();
    t.duck.hatch('Pip', 'mallard');
    expect(t.unlocked).toEqual(['Ducky Games: out-of-the-shell']);
    for (const g of ['pond', 'lake', 'river', 'brook']) t.played(g);
    expect(t.unlocked).toHaveLength(1);
    t.played('pond');
    expect(t.unlocked).toHaveLength(1);
    t.played('marsh');
    // Five of five: this catalog has no more.
    expect(t.unlocked.slice(1).sort()).toEqual(['Ducky Games: grand-tour', 'Ducky Games: pond-hopper']);
    t.duck.promptReturn(T0 - 1000, T0);
    expect(t.unlocked).toContain('Ducky Games: back-to-work');
  });

  it('one unlock can bring the next: its XP a level, its medal a full set', () => {
    const t = setup({ duck: { ...emptyDuckFile(), xp: xpAtLevel(5) - 5 } });
    t.start({ gameId: 'lake' }).event(result());
    expect(t.unlocked).toEqual(expect.arrayContaining(['Lake: splash', 'Ducky Games: leaving-the-nest', 'Ducky Games: full-set']));
    expect(new Set(t.unlocked).size).toBe(t.unlocked.length);
  });

  it('a win against a provider counts only when it made a move and kept its seat', () => {
    const t = setup();
    const match = (rival: ProviderRival, r = result()): void => {
      let moves = 0;
      const run = t.start({ gameId: 'lake', rival: () => ({ ...rival, moves }) });
      moves = rival.moves;
      run.event(r);
    };
    match({ id: 'claude', moves: 0, benched: false });
    match({ id: 'claude', moves: 3, benched: true });
    match({ id: 'claude', moves: 3, benched: false }, result({ winner: 1 }));
    expect(t.unlocked.filter((u) => /model|codex/.test(u))).toEqual([]);
    match({ id: 'claude', moves: 3, benched: false });
    match({ id: 'codex', moves: 1, benched: false });
    expect(t.unlocked).toEqual(expect.arrayContaining(['Ducky Games: model-behavior', 'Ducky Games: cracked-the-codex']));
  });

  it('a rematch counts the rival\'s moves of that match only', () => {
    const t = setup();
    let moves = 0;
    const run = t.start({ gameId: 'lake', rival: () => ({ id: 'claude', moves, benched: false }) });
    moves = 4;
    run.event(result({ winner: 1 }));
    run.event(result());
    moves = 6;
    run.restart(2);
    run.event(result());
    expect(t.unlocked).not.toContain('Ducky Games: model-behavior');
    moves = 7;
    run.event(result());
    expect(t.unlocked).toContain('Ducky Games: model-behavior');
  });

  it('a LAN match counts its outcome from the local seat, never its numbers', () => {
    const t = setup();
    const lan = (r: GameResultEvent, localSeat: number): void => t.service.lanResult({ gameId: 'pond', result: r, localSeat });
    lan(result({ winner: 1, scores: [0, 99] }), 0);
    expect(t.unlocked).toEqual(['Ducky Games: same-pond']);
    lan(result({ winner: 1, scores: [0, 99] }), 1);
    lan(result({ winner: 1, scores: [0, 99] }), 1);
    expect(gameUnlocks(t)).toEqual(['winner']);
    expect(t.store.get().games.pond!.score).toBeUndefined();
  });
});

describe('rewards', () => {
  it('pays 10, 25 and 60 XP with coins, and only the coins in Zen mode (the unlock stays)', () => {
    expect(MEDAL_XP).toEqual({ bronze: 10, silver: 25, gold: 60 });
    expect(MEDAL_COINS).toEqual({ bronze: 3, silver: 8, gold: 20 });
    const t = setup({ duck: setZen(emptyDuckFile(), true) });
    t.start().event({ type: 'score', player: 0, score: 60 });
    expect(gameUnlocks(t)).toEqual(['fifty']);
    expect(t.duck.view().totalXp).toBe(0);
    expect(t.duck.view().coins).toBe(MEDAL_COINS.gold);
    t.duck.setZen(false);
    expect(t.duck.view().totalXp).toBe(0);
  });
});

describe('what was earned before', () => {
  const duckOf = (): DuckFile => {
    const file = hatch({ ...emptyDuckFile(), xp: xpAtLevel(6) }, 'Pip', 'mallard', T0);
    const store = memoryDuckStore(file);
    const duck = createDuckProgress({ store, now: () => T0, day: () => '2026-12-19' });
    for (let i = 0; i < 2; i++) duck.gameResult({ gameId: 'pond', result: result() });
    return store.get();
  };

  it('is credited silently, once, without XP', () => {
    const duck = duckOf();
    const t = setup({ duck, plays: { pond: { plays: 4, best: 80 } } });
    expect(t.unlocked).toEqual([]);
    expect(t.duck.view().totalXp).toBe(duck.xp);
    const got = [...t.service.list('pond'), ...t.service.list('ducky')].filter((v) => v.unlockedAt !== undefined).map((v) => v.key);
    expect(got).toEqual(['pond/fifty', 'pond/winner', 'ducky/out-of-the-shell', 'ducky/leaving-the-nest']);
    expect(t.service.credited).toBe(4);
    // The level, the numbers and the days of those wins are not on record.
    expect(t.id('hard-win').unlockedAt).toBeUndefined();
    const again = setup({ file: t.store.get(), duck, plays: { pond: { plays: 40, best: 80 } } });
    expect(again.service.credited).toBe(0);
    expect(again.store.get().games.pond!.counts).toEqual({ winner: 2 });
  });

  it('a new player gets nothing and no summary', () => {
    const t = setup();
    expect(t.service.credited).toBe(0);
    expect(t.store.get().since).toBe(T0);
    expect(t.service.totals()).toEqual({ unlocked: 0, total: POND.length + 1 + HUB_ACHIEVEMENTS.length, bronze: 0, silver: 0, gold: 0 });
  });
});

describe('the views', () => {
  it('lists in order, hidden ones last; a locked secret says no more than its tease', () => {
    const t = setup();
    expect(t.service.list('pond').map((v) => v.id)).toEqual(['three-crumbs', 'ten-crumbs', 'fifty', 'winner', 'hard-win', 'shutout', 'streak', 'regular', 'solver', 'secret']);
    expect(t.id('secret')).toEqual({ key: 'pond/secret', gameId: 'pond', id: 'secret', title: '???', description: 'There is more water than you think.', medal: 'silver', hidden: true });
    t.start().event({ type: 'achievement', id: 'pond/secret' });
    expect(t.id('secret')).toMatchObject({ title: 'The Secret', description: 'Find the secret pond.', unlockedAt: T0 });
    expect(t.id('hard-win')).not.toHaveProperty('goal');
    expect(t.id('winner').medal).toBe('bronze');
    expect(t.service.list('nowhere')).toEqual([]);
  });

  it('the same objects until something changes, and only what changed is new', () => {
    const t = setup();
    const take = () => [t.service.list('pond'), t.service.totals(), t.service.totals('pond'), t.service.recent(5), t.service.nearest(), t.service.list('nowhere')];
    const before = take();
    take().forEach((v, i) => expect(v).toBe(before[i]));
    const run = t.start();
    take().forEach((v, i) => expect(v, String(i)).toBe(before[i]));
    run.event(crumb);
    const after = t.service.list('pond');
    expect(after).not.toBe(before[0]);
    expect(after.filter((v, i) => v !== (before[0] as readonly AchievementView[])[i]).map((v) => v.id)).toEqual(['three-crumbs', 'ten-crumbs']);
    expect(t.service.totals()).toBe(before[1]);
  });

  it('tells listeners of an unlock at once, of progress when the run ends', () => {
    const t = setup();
    const run = t.start();
    run.event(crumb);
    expect(t.notified()).toBe(0);
    run.event(crumb);
    run.event(crumb);
    expect(t.notified()).toBe(1);
    run.event(crumb);
    expect(t.notified()).toBe(1);
    run.event(result({ winner: 1 }));
    expect(t.notified()).toBe(2);
  });

  it('recent is newest first; nearest is the locked one closest to done', () => {
    const t = setup();
    expect(t.service.nearest('pond')).toBeUndefined();
    const run = t.start();
    run.event({ type: 'score', player: 0, score: 10 });
    run.event(crumb);
    expect(t.service.nearest('pond')?.id).toBe('three-crumbs');
    run.event(crumb);
    run.event(crumb);
    t.advance(1000);
    run.event({ type: 'score', player: 0, score: 50 });
    expect(t.service.recent(10).map((v) => v.id)).toEqual(['fifty', 'three-crumbs']);
    expect(t.service.recent(1).map((v) => v.id)).toEqual(['fifty']);
    expect(t.service.nearest('pond')?.id).toBe('ten-crumbs');
    expect(t.service.totals('pond')).toEqual({ unlocked: 2, total: POND.length, bronze: 1, silver: 0, gold: 1 });
  });

  it('a game without a set in the hub brings its own when it is played', () => {
    const t = setup();
    expect(t.service.list('river')).toEqual([]);
    const run = t.start({ gameId: 'river', specs: [{ id: 'river/ford', title: 'Ford', description: 'Cross the river.' }] });
    expect(t.service.list('river').map((v) => v.key)).toEqual(['river/ford']);
    run.event({ type: 'achievement', id: 'river/ford' });
    expect(t.unlocked).toEqual(['River: ford', 'Ducky Games: full-set']);
  });
});

describe('when things go wrong', () => {
  it('a file it cannot save is shown and nothing unlocks, pays or is announced', () => {
    const file: AchievementsFile = { ...emptyAchievementsFile(), unlocked: { 'pond/fifty': 5 } };
    const t = setup({ file, readOnly: 'written by a newer build', plays: { pond: { plays: 9, best: 99 } } });
    const run = t.start();
    for (let i = 0; i < 5; i++) run.event(crumb);
    run.event(result());
    t.duck.hatch('Pip', 'mallard');
    t.service.lanResult({ gameId: 'pond', result: result(), localSeat: 0 });
    expect(t.unlocked).toEqual([]);
    expect(t.duck.view().totalXp).toBe(0);
    expect(t.store.get()).toBe(file);
    expect(t.id('fifty').unlockedAt).toBe(5);
    expect(t.logged.join()).toContain('written by a newer build');
  });

  it('a listener, a notice or a store that throws never reaches the game, and is logged', () => {
    const t = setup();
    t.service.subscribe(() => {
      throw new Error('broken screen');
    });
    const run = t.start();
    expect(() => [crumb, crumb, crumb].forEach((e) => run.event(e))).not.toThrow();
    expect(t.unlocked).toEqual(['Pond: three-crumbs']);
    expect(t.logged.join()).toContain('broken screen');
    (t.store as { update: unknown }).update = () => {
      throw new Error('no store');
    };
    expect(() => {
      run.event(crumb);
      run.event(result());
      run.restart(3);
      t.start();
      t.service.lanResult({ gameId: 'pond', result: result(), localSeat: 0 });
    }).not.toThrow();
    expect(t.logged.join()).toContain('no store');
  });
});
