import { describe, expect, it } from 'vitest';

import { applyBonus, applyImport, applyPromptReturn, applyResult, buyItem, celebrate, coinsOf, emptyDuckFile, hatch, levelOf, memoryDuckStore, openPurse, owedLevelUp, parseDuckFile, rename, serializeDuckFile, setBreed, setZen, wearItem, wearOf, type DuckFile } from './model.js';
import { awardFor, xpAtLevel } from './rules.js';

const roundTrip = (file: DuckFile): DuckFile => parseDuckFile(JSON.parse(JSON.stringify({ v: 1, ...serializeDuckFile(file) })) as Record<string, unknown>)!;
const win = awardFor({ outcome: 'win', playsToday: 0 });

describe('the duck file', () => {
  it('starts as an egg with nothing earned', () => {
    const f = emptyDuckFile();
    expect(f.duck).toBeUndefined();
    expect(f.xp).toBe(0);
    expect(f.zen).toBe(false);
    expect(roundTrip(f)).toEqual(f);
  });

  it('round-trips a played duck', () => {
    let f = hatch(emptyDuckFile(), 'Pip', 'mallard', 1_797_000_000_000);
    f = applyResult(f, { gameId: 'snake', outcome: 'win', award: win, day: '2026-12-20' });
    f = applyPromptReturn(f, 5);
    f = setZen(f, true);
    expect(roundTrip(f)).toEqual(f);
  });

  it('is lenient field by field: one bad value never costs the rest', () => {
    const f = parseDuckFile({
      v: 1,
      duck: { name: '  Sir\nQuacks ', breed: 'dragon', hatchedAt: 'yesterday' },
      xp: 480.9,
      celebrated: 'seven',
      zen: 'yes',
      today: { day: 'tomorrow', plays: { snake: 3 } },
      games: { snake: { wins: -4, losses: 'x', finishes: 7.9, xp: 90 }, 'Not An Id': { wins: 1 }, chess: 5 },
      tally: null,
      imports: [],
    })!;
    expect(f.duck).toEqual({ name: 'Sir Quacks', breed: 'pekin', hatchedAt: 0 });
    expect(f.xp).toBe(480);
    expect(f.celebrated).toBe(1);
    expect(f.zen).toBe(false);
    expect(f.today).toEqual({ day: '', plays: {} });
    expect(f.games).toEqual({ snake: { wins: 0, losses: 0, draws: 0, finishes: 7, bests: 0, xp: 90 } });
    expect(f.tally).toEqual({ games: 0, returns: 0, promptReturns: 0, imported: 0 });
    expect(f.imports).toEqual({});
  });

  it('a duck without a usable name is an egg again, with its XP kept', () => {
    const f = parseDuckFile({ v: 1, duck: { name: '\u0000', breed: 'cayuga' }, xp: 900 })!;
    expect(f.duck).toBeUndefined();
    expect(f.xp).toBe(900);
  });

  it('never claims a banner for a level the duck is not at, and caps absurd XP', () => {
    expect(parseDuckFile({ v: 1, xp: 100, celebrated: 40 })!.celebrated).toBe(2);
    expect(parseDuckFile({ v: 1, xp: 1e300 })!.xp).toBe(xpAtLevel(999) + 600);
    expect(parseDuckFile({ v: 1, xp: -50 })!.xp).toBe(0);
    expect(parseDuckFile({ v: 1, xp: Number.NaN })!.xp).toBe(0);
  });

  it('refuses JSON that is some other file', () => {
    expect(parseDuckFile({ v: 1, favorites: ['snake'], recent: [] })).toBeUndefined();
    expect(parseDuckFile({ v: 1 })).toEqual(emptyDuckFile());
  });

  // The data model lets later systems slot in without a migration (Phase 2 scope note).
  it('carries the slots of later systems and unknown keys through untouched', () => {
    const raw = {
      v: 1,
      duck: { name: 'Pip', breed: 'call', hatchedAt: 5 },
      xp: 700,
      celebrated: 5,
      zen: false,
      today: { day: '2026-12-20', plays: { snake: 2 } },
      games: {},
      tally: { games: 700, returns: 0, promptReturns: 0, imported: 0 },
      imports: {},
      traits: { reflex: 12, wits: 3 },
      skills: ['second-wind'],
      skillPoints: 2,
      breadcrumbs: 140,
      achievements: { 'snake/first-apple': { at: 1_797_000_000_000 } },
      daily: { day: '2026-12-20', tasks: [{ id: 'play-3', progress: 1, done: false }] },
      streak: { current: 4, best: 9, lastDay: '2026-12-19' },
      pondShop: { seen: ['hat.sailor'] },
      rested: { pool: 60 },
    };
    const f = parseDuckFile(raw)!;
    expect(f.later.skills).toEqual(['second-wind']);
    expect(f.extra).toEqual({ breadcrumbs: 140, pondShop: { seen: ['hat.sailor'] }, rested: { pool: 60 } });
    // A change by this build keeps every one of them.
    const changed = applyResult(f, { gameId: 'snake', outcome: 'win', award: win, day: '2026-12-20' });
    const written = { v: 1, ...serializeDuckFile(changed) } as Record<string, unknown>;
    for (const key of ['traits', 'skills', 'skillPoints', 'breadcrumbs', 'achievements', 'daily', 'streak', 'pondShop', 'rested'] as const) expect(written[key], key).toEqual(raw[key]);
    expect(written.xp).toBe(730);
  });

  it('an unknown key can never overwrite a known one', () => {
    const f = { ...emptyDuckFile(), extra: { xp: 99_999, zen: true } } as unknown as DuckFile;
    expect(serializeDuckFile(f)).toMatchObject({ xp: 0, zen: false });
  });
});

describe('hatching, naming, breeds', () => {
  it('hatches once, with a cleaned name and a known breed', () => {
    const f = hatch(emptyDuckFile(), '  Pip  ', 'cayuga', 1234.9);
    expect(f.duck).toEqual({ name: 'Pip', breed: 'cayuga', hatchedAt: 1234 });
    expect(hatch(f, 'Other', 'pekin', 9)).toBe(f);
    expect(hatch(emptyDuckFile(), '   ', 'cayuga', 1)).toEqual(emptyDuckFile());
    expect(hatch(emptyDuckFile(), 'Pip', 'dragon', 1).duck?.breed).toBe('pekin');
  });

  it('XP earned as an egg comes along, without a banner for each level', () => {
    let f = emptyDuckFile();
    for (let i = 0; i < 10; i++) f = applyResult(f, { gameId: 'snake', outcome: 'win', award: win, day: '2026-12-20' });
    expect(f.xp).toBe(300);
    expect(owedLevelUp(f)).toBeUndefined();
    f = hatch(f, 'Pip', 'pekin', 1);
    expect(levelOf(f)).toBe(4);
    expect(f.celebrated).toBe(4);
    expect(owedLevelUp(f)).toBeUndefined();
  });

  it('renames and re-picks the breed at any time; an egg has neither', () => {
    const f = hatch(emptyDuckFile(), 'Pip', 'pekin', 1);
    expect(rename(f, 'Waddles').duck?.name).toBe('Waddles');
    expect(rename(f, 'Pip')).toBe(f);
    expect(rename(f, '  ')).toBe(f);
    expect(setBreed(f, 'swedish-blue').duck?.breed).toBe('swedish-blue');
    expect(setBreed(f, 'dragon')).toBe(f);
    expect(setBreed(f, 'pekin')).toBe(f);
    expect(rename(emptyDuckFile(), 'Pip')).toEqual(emptyDuckFile());
    expect(setBreed(emptyDuckFile(), 'cayuga')).toEqual(emptyDuckFile());
  });
});

describe('booking results', () => {
  const day = '2026-12-20';
  const start = hatch(emptyDuckFile(), 'Pip', 'pekin', 1);

  it('adds the XP, the record and the day count', () => {
    let f = applyResult(start, { gameId: 'snake', outcome: 'finish', award: awardFor({ outcome: 'finish', score: 12, personalBest: true, playsToday: 0 }), day });
    f = applyResult(f, { gameId: 'tic-tac-toe', outcome: 'loss', award: awardFor({ outcome: 'loss', playsToday: 0 }), day });
    f = applyResult(f, { gameId: 'tic-tac-toe', outcome: 'draw', award: awardFor({ outcome: 'draw', playsToday: 1 }), day });
    expect(f.xp).toBe(40 + 8 + 15);
    expect(f.games).toEqual({
      snake: { wins: 0, losses: 0, draws: 0, finishes: 1, bests: 1, xp: 40 },
      'tic-tac-toe': { wins: 0, losses: 1, draws: 1, finishes: 0, bests: 0, xp: 23 },
    });
    expect(f.today).toEqual({ day, plays: { snake: 1, 'tic-tac-toe': 2 } });
    expect(f.tally.games).toBe(63);
  });

  it('a run that earned nothing is still on the record, but not in the day count', () => {
    const f = applyResult(start, { gameId: 'snake', outcome: 'finish', award: awardFor({ outcome: 'finish', score: 0, playsToday: 0 }), day });
    expect(f.xp).toBe(0);
    expect(f.games.snake?.finishes).toBe(1);
    expect(f.today.plays).toEqual({});
  });

  it('an abandoned run and a bad game id change nothing', () => {
    expect(applyResult(start, { gameId: 'snake', outcome: 'abandoned', award: awardFor({ outcome: 'abandoned', playsToday: 0 }), day })).toBe(start);
    expect(applyResult(start, { gameId: '../etc', outcome: 'win', award: win, day })).toBe(start);
  });

  it('owes a banner when a level is crossed, until it is celebrated', () => {
    let f = applyResult(start, { gameId: 'snake', outcome: 'win', award: win, day });
    expect(owedLevelUp(f)).toBeUndefined();
    f = applyResult(f, { gameId: 'snake', outcome: 'win', award: win, day });
    expect(owedLevelUp(f)).toEqual({ from: 1, level: 2 });
    f = celebrate(f);
    expect(owedLevelUp(f)).toBeUndefined();
    expect(celebrate(f)).toBe(f);
  });

  it('Zen mode owes nothing, also for levels reached before it was turned off again', () => {
    let f = applyResult(start, { gameId: 'snake', outcome: 'win', award: win, day });
    f = applyResult(f, { gameId: 'snake', outcome: 'win', award: win, day });
    f = setZen(f, true);
    expect(owedLevelUp(f)).toBeUndefined();
    f = setZen(f, false);
    expect(owedLevelUp(f)).toBeUndefined();
  });

  it('a Prompt Return adds its XP and is counted', () => {
    const f = applyPromptReturn(applyPromptReturn(start, 5), 5);
    expect(f.xp).toBe(10);
    expect(f.tally).toMatchObject({ returns: 10, promptReturns: 2 });
    expect(applyPromptReturn(start, 0)).toBe(start);
  });
});

describe('imports', () => {
  const input = { id: 'claude-game-0.2', at: 99, xp: 2100, sourceXp: 2100, sourceLevel: 10, games: { snake: { wins: 0, losses: 0, draws: 0 }, chess: { wins: 3, losses: 4, draws: 1 } } };

  it('adds the XP and the records once, without banners', () => {
    const f = applyImport(emptyDuckFile(), input);
    expect(f.xp).toBe(2100);
    expect(levelOf(f)).toBe(10);
    expect(f.celebrated).toBe(10);
    expect(f.games.chess).toEqual({ wins: 3, losses: 4, draws: 1, finishes: 0, bests: 0, xp: 0 });
    expect(f.imports).toEqual({ 'claude-game-0.2': { at: 99, level: 10, xp: 2100, games: 2 } });
    expect(f.tally.imported).toBe(2100);
    // Idempotent: the same import again changes nothing.
    expect(applyImport(f, input)).toBe(f);
    expect(applyImport(f, { ...input, xp: 9999 })).toBe(f);
  });

  it('merges with what the duck already earned here', () => {
    let f = hatch(emptyDuckFile(), 'Pip', 'pekin', 1);
    f = applyResult(f, { gameId: 'chess', outcome: 'win', award: win, day: '2026-12-20' });
    f = applyImport(f, input);
    expect(f.xp).toBe(2130);
    expect(f.games.chess).toEqual({ wins: 4, losses: 4, draws: 1, finishes: 0, bests: 0, xp: 30 });
    expect(owedLevelUp(f)).toBeUndefined();
  });
});

describe('coins', () => {
  const at = (level: number): DuckFile => ({ ...emptyDuckFile(), xp: xpAtLevel(level) });

  it('a new duck has none; one with levels is owed ten for each, once', () => {
    expect(coinsOf(emptyDuckFile())).toBe(0);
    expect(openPurse(emptyDuckFile())).toEqual(emptyDuckFile());
    const opened = openPurse(at(8));
    expect(opened.coins).toBe(70);
    expect(openPurse(opened)).toBe(opened);
    expect(openPurse({ ...opened, coins: 0 }).coins).toBe(0);
  });

  it('the purse is in the file from then on, whatever happens to its number', () => {
    const written: Record<string, unknown> = { v: 1, ...serializeDuckFile(openPurse(at(8))) };
    expect(written).toMatchObject({ coins: 70 });
    expect(openPurse(parseDuckFile(written)!).coins).toBe(70);
    // A damaged number is an empty purse, not a second one.
    for (const coins of ['many', -5, null, Number.NaN]) expect(openPurse(parseDuckFile({ ...written, coins })!).coins, String(coins)).toBe(0);
    expect(parseDuckFile({ ...written, coins: 1e12 })!.coins).toBe(999_999);
    // A file from before the coins says nothing about them.
    const { coins: _coins, ...old } = written;
    expect(parseDuckFile(old)!.coins).toBeUndefined();
    expect('coins' in serializeDuckFile(parseDuckFile(old)!)).toBe(false);
  });

  it('what comes in before the purse was opened loses nothing of it', () => {
    const f = applyResult(at(8), { gameId: 'chess', outcome: 'win', award: win, day: '2026-12-20' });
    expect(f.coins).toBe(80);
    expect(applyBonus(at(8), 0, 3).coins).toBe(73);
    expect(applyBonus(at(8), 0, 0).coins).toBeUndefined();
  });

  it('every level reached adds ten, also several at once and those of an import', () => {
    expect(applyBonus({ ...at(3), coins: 5 }, xpAtLevel(6) - xpAtLevel(3), 0).coins).toBe(35);
    const input = { id: 'claude-game-0.2', at: 99, xp: xpAtLevel(10), sourceXp: 1, sourceLevel: 10, games: {} };
    expect(applyImport({ ...emptyDuckFile(), coins: 4 }, input).coins).toBe(94);
    expect(openPurse(applyImport(emptyDuckFile(), input)).coins).toBe(90);
  });
});

describe('the wardrobe', () => {
  const rich: DuckFile = { ...emptyDuckFile(), coins: 1000 };

  it('buys and wears by place', () => {
    let f = buyItem(buyItem(rich, 'beanie'), 'shades');
    expect(f.coins).toBe(1000 - 30 - 90);
    expect(wearOf(f)).toEqual({ head: 'beanie', eyes: 'shades' });
    f = wearItem(f, 'eyes', undefined);
    expect(wearOf(f)).toEqual({ head: 'beanie' });
    expect(f.cosmetics.owned).toEqual(['beanie', 'shades']);
    // Not owned, not in that place, not a place.
    expect(wearItem(f, 'head', 'crown')).toBe(f);
    expect(wearItem(f, 'head', 'shades')).toBe(f);
    expect(wearItem(f, 'feet' as 'head', 'beanie')).toBe(f);
  });

  it('survives a round trip', () => {
    const f = buyItem(buyItem(rich, 'beanie'), 'cape');
    expect(parseDuckFile({ v: 1, ...serializeDuckFile(f) })).toEqual(f);
  });

  it('keeps what a newer build sells, owned and worn, through changes here', () => {
    const raw = { xp: 10, coins: 500, cosmetics: { owned: ['jet-pack', 'beanie'], equipped: { body: 'jet-pack', feet: 'red-boots' } } };
    const f = parseDuckFile(raw)!;
    expect(f.cosmetics).toEqual({ owned: ['jet-pack', 'beanie', 'red-boots'], equipped: { body: 'jet-pack', feet: 'red-boots' } });
    expect(wearOf(f)).toEqual({ body: 'jet-pack' });
    const written = serializeDuckFile(wearItem(buyItem(f, 'crown'), 'head', 'beanie'));
    expect(written.cosmetics).toEqual({ owned: ['jet-pack', 'beanie', 'red-boots'], equipped: { body: 'jet-pack', feet: 'red-boots', head: 'beanie' } });
    expect(serializeDuckFile(wearItem(f, 'body', undefined)).cosmetics).toMatchObject({ owned: ['jet-pack', 'beanie', 'red-boots'], equipped: { feet: 'red-boots' } });
  });

  it('repairs what is damaged', () => {
    const parse = (cosmetics: unknown): DuckFile['cosmetics'] => parseDuckFile({ xp: 10, cosmetics })!.cosmetics;
    expect(parse('hats')).toEqual({ owned: [], equipped: {} });
    expect(parse({ owned: 'beanie', equipped: ['beanie'] })).toEqual({ owned: [], equipped: {} });
    // Twice the same thing, things that are no ids, a hat on the eyes, and one worn that nobody bought.
    expect(parse({ owned: ['beanie', 'beanie', 7, 'x'.repeat(80)], equipped: { eyes: 'crown', head: 'party-hat', neck: 3 } })).toEqual({ owned: ['beanie', 'party-hat'], equipped: { head: 'party-hat' } });
  });
});

describe('memoryDuckStore', () => {
  it('holds a file, tells listeners and reports why it is read-only', () => {
    const store = memoryDuckStore();
    const seen: number[] = [];
    const off = store.subscribe((f) => seen.push(f.xp));
    store.update((f) => applyPromptReturn(f, 5));
    store.update((f) => f);
    off();
    store.update((f) => applyPromptReturn(f, 5));
    expect(seen).toEqual([5]);
    expect(store.get().xp).toBe(10);
    expect(store.readOnly).toBeUndefined();
    expect(memoryDuckStore(emptyDuckFile(), 'newer file').problems()).toEqual(['newer file']);
  });
});
