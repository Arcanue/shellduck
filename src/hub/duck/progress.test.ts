import { describe, expect, it } from 'vitest';

import type { GameResultEvent } from '../../engine/contracts/index.js';
import { emptyDuckFile, hatch, memoryDuckStore, type DuckFile } from './model.js';
import { awardNote, createDuckProgress, localDay, viewOf, type DuckEvent, type DuckProgress } from './progress.js';
import { awardFor, dayKey, xpAtLevel } from './rules.js';
import { SHOP } from './shop.js';

const T0 = Date.UTC(2026, 11, 20, 10, 0, 0);

function setup(file: DuckFile = hatch(emptyDuckFile(), 'Pip', 'mallard', T0), readOnly?: string) {
  let now = T0;
  const store = memoryDuckStore(file, readOnly);
  const events: DuckEvent[] = [];
  let notified = 0;
  const progress: DuckProgress = createDuckProgress({ store, now: () => now, day: (ms) => dayKey(ms, 0) });
  progress.onEvent((e) => events.push(e));
  progress.subscribe(() => notified++);
  return { store, progress, events, notified: () => notified, at: (ms: number) => void (now = ms), advance: (ms: number) => void (now += ms) };
}

const complete = (score: number): GameResultEvent => ({ type: 'result', outcome: 'complete', scores: [score] });

describe('the view', () => {
  it('an egg: no name of its own, stage Egg, the Duckling look next', () => {
    const { progress } = setup(emptyDuckFile());
    expect(progress.view()).toMatchObject({ hatched: false, name: 'Egg', stage: 'Egg', stageId: 'egg', level: 1, xp: 0, xpToNext: 60, zen: false, suggestedName: 'Pip' });
    expect(progress.view().next).toEqual({ level: 2, xpLeft: 60, stage: { id: 'duckling', label: 'Duckling', from: 1 } });
    expect(progress.view().breeds).toHaveLength(9);
  });

  it('a hatched duck: name, breed, level, stage and what comes next', () => {
    const { progress } = setup({ ...hatch(emptyDuckFile(), 'Pip', 'mallard', T0), xp: 600, celebrated: 5 });
    expect(progress.view()).toMatchObject({ hatched: true, name: 'Pip', breed: 'mallard', breedLabel: 'Mallard', level: 5, stage: 'Fledgling', stageId: 'fledgling', xp: 120, xpToNext: 220, totalXp: 600 });
    expect(progress.view().next).toEqual({ level: 6, xpLeft: 100, stage: { id: 'grown', label: 'Grown', from: 15 } });
  });

  it('is the same object until something changes', () => {
    const { progress, notified } = setup();
    const a = progress.view();
    expect(progress.view()).toBe(a);
    progress.setZen(true);
    expect(progress.view()).not.toBe(a);
    expect(notified()).toBe(1);
    progress.setZen(true);
    expect(notified()).toBe(1);
  });

  it('says why progress is not saved', () => {
    const { progress } = setup(emptyDuckFile(), 'duck.json was written by a newer Ducky Games');
    expect(progress.view().notice).toBe('duck.json was written by a newer Ducky Games');
  });

  it('localDay follows the machine time zone', () => {
    const d = new Date(T0);
    expect(localDay(T0)).toBe(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  });
});

describe('hatching and editing', () => {
  it('hatches with a name and a breed, once', () => {
    const { progress, store } = setup(emptyDuckFile());
    expect(progress.hatch('   ', 'cayuga')).toBe(false);
    expect(progress.hatch('Waddles', 'cayuga')).toBe(true);
    expect(store.get().duck).toMatchObject({ name: 'Waddles', breed: 'cayuga', hatchedAt: T0 });
    expect(progress.hatch('Again', 'pekin')).toBe(false);
    expect(progress.view()).toMatchObject({ hatched: true, name: 'Waddles', stage: 'Duckling' });
  });

  it('renames and re-picks the breed', () => {
    const { progress } = setup();
    expect(progress.rename('')).toBe(false);
    expect(progress.rename('Sir Quacks')).toBe(true);
    progress.setBreed('swedish-blue');
    progress.setBreed('dragon');
    expect(progress.view()).toMatchObject({ name: 'Sir Quacks', breed: 'swedish-blue', breedLabel: 'Swedish Blue' });
  });
});

describe('results', () => {
  it('a finished run earns 12 XP and is on the record', () => {
    const { progress } = setup();
    const out = progress.gameResult({ gameId: 'snake', result: complete(7), previousBest: 50 });
    expect(out).toMatchObject({ xp: 12, note: '+12 XP · +4 coins', coins: 4 });
    expect(progress.view()).toMatchObject({ xp: 12, totalXp: 12 });
    expect(progress.view().games.snake).toEqual({ wins: 0, losses: 0, draws: 0, finishes: 1, bests: 0, xp: 12, playsToday: 1, halved: false });
  });

  it('a personal best earns 40: the first score ever, and any score above the old best', () => {
    const { progress } = setup();
    expect(progress.gameResult({ gameId: 'snake', result: complete(7) })).toMatchObject({ xp: 40, note: 'new best · +40 XP · +13 coins' });
    expect(progress.gameResult({ gameId: 'snake', result: complete(7), previousBest: 7 }).xp).toBe(12);
    expect(progress.gameResult({ gameId: 'snake', result: complete(8), previousBest: 7 }).xp).toBe(40);
    // A job in a run that goes on (Puddleton Caper) tells the total so far, which only grows.
    expect(progress.gameResult({ gameId: 'puddleton-caper', result: { type: 'result', outcome: 'win', scores: [500], continues: true }, previousBest: 200 }).xp).toBe(30);
  });

  it('a 0-score run and an abandoned run earn nothing; the first says why', () => {
    const { progress } = setup();
    expect(progress.gameResult({ gameId: 'snake', result: complete(0) })).toMatchObject({ xp: 0 });
    expect(progress.gameResult({ gameId: 'snake', result: complete(0) }).note).toBe('no points, no XP');
    expect(progress.gameResult({ gameId: 'snake', result: { type: 'result', outcome: 'abandoned', scores: [90] } })).not.toHaveProperty('note');
    expect(progress.gameResult({ gameId: 'snake', result: { type: 'result', outcome: 'abandoned', scores: [90] } }).xp).toBe(0);
    expect(progress.view().totalXp).toBe(0);
  });

  it('versus rounds: a win 30, a draw 15, the bot\'s win is a loss for 8', () => {
    const { progress } = setup();
    expect(progress.gameResult({ gameId: 'tic-tac-toe', result: { type: 'result', outcome: 'win', winner: 0 }, rating: 12 }).xp).toBe(30);
    expect(progress.gameResult({ gameId: 'tic-tac-toe', result: { type: 'result', outcome: 'draw' }, rating: 6 }).xp).toBe(15);
    expect(progress.gameResult({ gameId: 'tic-tac-toe', result: { type: 'result', outcome: 'win', winner: 1 }, rating: 2 }).xp).toBe(8);
    // A round the game rates at 0 (nobody really played it) earns nothing.
    expect(progress.gameResult({ gameId: 'tic-tac-toe', result: { type: 'result', outcome: 'win', winner: 0 }, rating: 0 }).xp).toBe(0);
    expect(progress.view().games['tic-tac-toe']).toMatchObject({ wins: 2, draws: 1, losses: 1, xp: 53, playsToday: 3 });
  });

  // Four in a Row paid nothing for a loss before the first win (0 rounds won read as a score of 0), and a
  // best for the first win; Hangman's running total was a new best with every word.
  it('the tally of rounds against somebody is no score: a loss at 0 pays, a first win is no best', () => {
    // A new day's purse each time, far from the next level: only this round's own pay is in the note.
    const round = (outcome: 'win' | 'draw', winner: number | undefined, scores: readonly number[], previousBest?: number) =>
      setup().progress.gameResult({ gameId: 'four-in-a-row', result: { type: 'result', outcome, ...(winner !== undefined ? { winner } : {}), scores }, ...(previousBest !== undefined ? { previousBest } : {}), rating: 5 });
    expect(round('win', 1, [0, 1]).note).toBe('+8 XP · +3 coins');
    expect(round('draw', undefined, [0, 1]).note).toBe('+15 XP · +5 coins');
    expect(round('win', 0, [1, 1]).note).toBe('+30 XP · +10 coins');
    expect(round('win', 0, [2, 1], 1).note).toBe('+30 XP · +10 coins');
  });

  it('halves a game after 10 earning plays in a day, and starts over the next day', () => {
    const { progress, at } = setup();
    const earned: number[] = [];
    for (let i = 0; i < 12; i++) earned.push(progress.gameResult({ gameId: 'snake', result: complete(5), previousBest: 99 }).xp);
    expect(earned).toEqual([12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 6, 6]);
    expect(progress.view().games.snake).toMatchObject({ playsToday: 12, halved: true });
    expect(progress.gameResult({ gameId: 'snake', result: complete(5), previousBest: 99 }).note).toBe('+6 XP · +2 coins (half: over 10 plays today)');
    // Another game is not halved.
    expect(progress.gameResult({ gameId: 'cloud-hopper', result: complete(5), previousBest: 99 }).xp).toBe(12);
    // One second before midnight it is still halved; one second after, the day is new.
    at(Date.UTC(2026, 11, 20, 23, 59, 59));
    expect(progress.gameResult({ gameId: 'snake', result: complete(5), previousBest: 99 }).xp).toBe(6);
    at(Date.UTC(2026, 11, 21, 0, 0, 1));
    expect(progress.view().games.snake).toMatchObject({ playsToday: 0, halved: false });
    expect(progress.gameResult({ gameId: 'snake', result: complete(5), previousBest: 99 }).xp).toBe(12);
    expect(progress.view().games.snake).toMatchObject({ playsToday: 1, halved: false });
  });

  it('Zen mode: no XP, no note, no banner; the record still counts the game, and the coins come in', () => {
    const { progress, events } = setup();
    progress.setZen(true);
    for (let i = 0; i < 5; i++) expect(progress.gameResult({ gameId: 'snake', result: complete(90) })).toMatchObject({ xp: 0 });
    expect(progress.gameResult({ gameId: 'snake', result: complete(90) }).note).toBeUndefined();
    expect(progress.view()).toMatchObject({ zen: true, totalXp: 0, level: 1, coins: 6 * 13 });
    expect(progress.view().levelUp).toBeUndefined();
    expect(progress.view().games.snake).toMatchObject({ finishes: 6, xp: 0, playsToday: 6 });
    expect(progress.promptReturn(T0, T0 + 1000)).toBe(0);
    progress.levelUpShown();
    expect(events).toEqual([]);
  });

  it('an egg banks its XP', () => {
    const { progress } = setup(emptyDuckFile());
    expect(progress.gameResult({ gameId: 'snake', result: complete(3) }).xp).toBe(40);
    expect(progress.view()).toMatchObject({ hatched: false, totalXp: 40 });
    expect(progress.view().levelUp).toBeUndefined();
  });

  it('never throws on a damaged result', () => {
    const { progress } = setup();
    expect(progress.gameResult({ gameId: 'snake', result: { type: 'result', outcome: 'nonsense' } as unknown as GameResultEvent })).toMatchObject({ xp: 0 });
    expect(progress.gameResult({ gameId: 'snake', result: undefined as unknown as GameResultEvent })).toMatchObject({ xp: 0 });
  });

  it('awardNote', () => {
    expect(awardNote(awardFor({ outcome: 'win', playsToday: 0 }))).toBe('+30 XP · +10 coins');
    expect(awardNote(awardFor({ outcome: 'win', playsToday: 10 }))).toBe('+15 XP · +5 coins (half: over 10 plays today)');
    expect(awardNote(awardFor({ outcome: 'loss', playsToday: 10 }))).toBe('+4 XP · +1 coin (half: over 10 plays today)');
    // Nothing earned is said too, with the reason; a run that was given up needs no word.
    expect(awardNote(awardFor({ outcome: 'finish', score: 0, playsToday: 0 }))).toBe('no points, no XP');
    expect(awardNote(awardFor({ outcome: 'finish', gameRating: 0, playsToday: 0 }))).toBe('too short for XP');
    expect(awardNote(awardFor({ outcome: 'abandoned', playsToday: 0 }))).toBeUndefined();
    expect(awardNote(awardFor({ outcome: 'win', playsToday: 0, zen: true }))).toBeUndefined();
  });
});

describe('the level-up banner', () => {
  it('is owed after a level is crossed, cues once when shown, and is gone once seen', () => {
    const { progress, events } = setup();
    progress.gameResult({ gameId: 'tic-tac-toe', result: { type: 'result', outcome: 'win', winner: 0 } });
    expect(progress.view().levelUp).toBeUndefined();
    progress.gameResult({ gameId: 'tic-tac-toe', result: { type: 'result', outcome: 'win', winner: 0 } });
    expect(progress.view().levelUp).toEqual({ from: 1, level: 2 });
    // The cue plays when the banner comes on screen, once.
    expect(events).toEqual([]);
    progress.levelUpShown();
    progress.levelUpShown();
    expect(events).toEqual([{ type: 'cue', cue: 'progress.levelup' }]);
    progress.ackLevelUp();
    expect(progress.view().levelUp).toBeUndefined();
    progress.levelUpShown();
    expect(events).toHaveLength(1);
  });

  it('names the new stage when a boundary is crossed, and several levels are one banner', () => {
    const file = { ...hatch(emptyDuckFile(), 'Pip', 'pekin', T0), xp: xpAtLevel(5) - 20, celebrated: 4 };
    const { progress, events } = setup(file);
    progress.gameResult({ gameId: 'snake', result: complete(9) });
    expect(progress.view()).toMatchObject({ level: 5, stage: 'Fledgling', stageId: 'fledgling' });
    expect(progress.view().levelUp).toEqual({ from: 4, level: 5, stage: 'Fledgling', stageId: 'fledgling' });
    progress.levelUpShown();
    // Another level before the banner was seen: still one banner, with a new cue for the new level.
    for (let i = 0; i < 8; i++) progress.gameResult({ gameId: 'tic-tac-toe', result: { type: 'result', outcome: 'win', winner: 0 } });
    expect(progress.view().levelUp).toMatchObject({ from: 4, level: 6, stage: 'Fledgling' });
    progress.levelUpShown();
    expect(events.filter((e) => e.type === 'cue')).toHaveLength(2);
    progress.ackLevelUp();
    expect(progress.view().levelUp).toBeUndefined();
  });

  it('is still owed after a restart when it was never seen', () => {
    const first = setup();
    for (let i = 0; i < 2; i++) first.progress.gameResult({ gameId: 'tic-tac-toe', result: { type: 'result', outcome: 'win', winner: 0 } });
    const second = setup(first.store.get());
    expect(second.progress.view().levelUp).toEqual({ from: 1, level: 2 });
  });

  it('a file that cannot be saved owes nothing for the levels it came with, on any start: seeing the banner could never be recorded', () => {
    // A level 5 duck whose file says the last banner seen was for level 1, in a file this hub may not write.
    const file = { ...hatch(emptyDuckFile(), 'Futura', 'pekin', T0), xp: xpAtLevel(5) + 20, celebrated: 1 };
    // The same file in a store that saves: the banner is owed, as it should be.
    expect(setup(file).progress.view().levelUp).toMatchObject({ from: 1, level: 5 });
    for (let start = 1; start <= 3; start++) {
      const { progress, events } = setup(file, 'duck.json was written by a newer Ducky Games (v9): changes made here are not saved to it');
      expect(progress.view(), `start ${start}`).toMatchObject({ level: 5, notice: 'duck.json was written by a newer Ducky Games (v9): changes made here are not saved to it' });
      expect(progress.view().levelUp, `start ${start}`).toBeUndefined();
      progress.levelUpShown();
      expect(events, `start ${start}`).toEqual([]);
    }
  });

  it('a level reached while the hub runs on a file that cannot be saved still gets its banner, once', () => {
    const file = { ...hatch(emptyDuckFile(), 'Futura', 'pekin', T0), xp: xpAtLevel(5) - 20, celebrated: 1 };
    const { progress, events } = setup(file, 'duck.json already has a writer: changes made here are not saved');
    expect(progress.view()).toMatchObject({ level: 4 });
    expect(progress.view().levelUp).toBeUndefined();
    progress.gameResult({ gameId: 'snake', result: complete(9) });
    expect(progress.view().levelUp).toEqual({ from: 4, level: 5, stage: 'Fledgling', stageId: 'fledgling' });
    progress.levelUpShown();
    expect(events).toEqual([{ type: 'cue', cue: 'progress.levelup' }]);
    progress.ackLevelUp();
    expect(progress.view().levelUp).toBeUndefined();
    progress.levelUpShown();
    expect(events).toHaveLength(1);
  });
});

describe('Prompt Return', () => {
  it('pays 5 XP with a toast, inside the minute only', () => {
    const { progress, events } = setup();
    expect(progress.promptReturn(T0, T0 + 20_000, 'web-app')).toBe(5);
    expect(progress.promptReturn(T0, T0 + 60_001, 'web-app')).toBe(0);
    expect(progress.promptReturn(undefined, T0 + 5)).toBe(0);
    expect(progress.view().totalXp).toBe(5);
    expect(progress.view().tally).toMatchObject({ returns: 5, promptReturns: 1 });
    expect(events).toEqual([{ type: 'toast', id: 'duck:prompt-return', level: 'success', text: 'Prompt Return to web-app · +5 XP' }]);
  });
});

describe('reactions', () => {
  it('shows and clears a reaction, telling listeners only on a change', () => {
    const { progress, notified } = setup();
    const r = { kind: 'needs-you' as const, key: 'claude-a', project: 'web-app', line: 'web-app is waiting on you. J hops over.' };
    progress.setReaction(r);
    progress.setReaction({ ...r });
    expect(progress.view().reaction).toEqual(r);
    expect(notified()).toBe(1);
    progress.setReaction(undefined);
    expect(progress.view().reaction).toBeUndefined();
    expect(notified()).toBe(2);
  });

  it('viewOf is pure', () => {
    const file = hatch(emptyDuckFile(), 'Pip', 'pekin', T0);
    expect(viewOf(file, '2026-12-20')).toEqual(viewOf(file, '2026-12-20'));
  });

  it('stops listening when disposed', () => {
    const { progress, store, notified } = setup();
    progress.dispose();
    store.update((f) => ({ ...f, xp: 5 }));
    expect(notified()).toBe(0);
  });
});

describe('coins and the shop', () => {
  const xpOf = (level: number): DuckFile => ({ ...hatch(emptyDuckFile(), 'Pip', 'pekin', T0), xp: xpAtLevel(level), celebrated: level });

  it('a level brings coins of its own, and the note adds them up', () => {
    const { progress } = setup({ ...xpOf(5), xp: xpAtLevel(5) - 10, celebrated: 4, coins: 0 });
    expect(progress.gameResult({ gameId: 'chess', result: { type: 'result', outcome: 'win', winner: 0 } })).toMatchObject({ coins: 20, note: '+30 XP · +20 coins · level 5!' });
    expect(progress.view().coins).toBe(20);
    // A prompt jump brings none itself; a trophy brings its own.
    expect(progress.promptReturn(T0, T0 + 1000)).toBe(5);
    expect(progress.view().coins).toBe(20);
    expect(progress.bonus(10, 3)).toBe(10);
    expect(progress.view().coins).toBe(23);
  });

  it('gives a duck from before the coins one purse for its levels, and only one', () => {
    const first = setup(xpOf(12));
    expect(first.progress.welcomePurse).toBe(110);
    expect(first.progress.view().coins).toBe(110);
    // Even spent to the last coin: the next start brings none.
    for (const id of ['party-hat', 'beanie', '3d-glasses', 'red-scarf']) expect(first.progress.buy(id), id).toBe(true);
    const next = setup(first.store.get());
    expect(next.progress.welcomePurse).toBe(0);
    expect(next.progress.view().coins).toBe(25);
  });

  it('has no purse for a new duck, and none to announce for a file it cannot save', () => {
    expect(setup().progress.welcomePurse).toBe(0);
    expect(setup().progress.view().coins).toBe(0);
    const held = setup(xpOf(12), 'duck.json is held by another hub');
    expect(held.progress.welcomePurse).toBe(0);
    expect(held.progress.view().coins).toBe(110);
  });

  it('buys a thing once, puts it on, and says no when the coins are short', () => {
    const { progress, notified } = setup({ ...xpOf(1), coins: 45 });
    expect(progress.view()).toMatchObject({ coins: 45, wear: {}, owned: [], shop: SHOP });
    expect(progress.buy('crown')).toBe(false);
    expect(progress.buy('no-such-hat')).toBe(false);
    expect(notified()).toBe(0);
    expect(progress.buy('beanie')).toBe(true);
    expect(progress.view()).toMatchObject({ coins: 15, wear: { head: 'beanie' }, owned: ['beanie'] });
    expect(progress.buy('beanie')).toBe(false);
    expect(progress.buy('party-hat')).toBe(true);
    expect(progress.view()).toMatchObject({ coins: 0, wear: { head: 'party-hat' }, owned: ['beanie', 'party-hat'] });
    expect(progress.wear('head', 'beanie')).toBe(true);
    expect(progress.wear('head', 'crown')).toBe(false);
    expect(progress.wear('head', undefined)).toBe(true);
    expect(progress.wear('head', undefined)).toBe(false);
    expect(progress.view()).toMatchObject({ coins: 0, wear: {}, owned: ['beanie', 'party-hat'] });
  });
});
