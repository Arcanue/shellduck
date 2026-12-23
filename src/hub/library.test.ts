import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createAtomicWriter } from './home/index.js';
import { LIBRARY_FILE, openGameLibrary, parseContinueSave, parseLibraryFile, type ContinueSave } from './library.js';

let dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  dirs = [];
});

async function paths() {
  const dir = await mkdtemp(join(tmpdir(), 'ducky-lib-'));
  dirs.push(dir);
  return { store: join(dir, 'store'), saves: join(dir, 'saves'), dir };
}

async function open(p: Awaited<ReturnType<typeof paths>>, now = () => 1_000) {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(p.store, { recursive: true });
  await mkdir(p.saves, { recursive: true });
  return openGameLibrary({ paths: p, writer: createAtomicWriter(), now, debounceMs: 0 });
}

const save = (gameId: string, savedAt: number, over: Partial<ContinueSave> = {}): ContinueSave => ({ v: 1, gameId, simAbi: 'abi-1', saveVersion: 1, seed: 7, frame: 30, savedAt, data: { x: 1 }, ...over });

describe('the game library (favourites, recent, stats, Continue)', () => {
  it('starts empty and persists favourites, plays and bests across opens', async () => {
    const p = await paths();
    const lib = await open(p);
    expect(lib.shelfContext()).toEqual({ favorites: new Set(), recent: [], continue: [] });
    let changes = 0;
    lib.subscribe(() => changes++);
    lib.setFavorite('snake', true);
    lib.played('snake');
    lib.played('cloud-hopper');
    lib.played('snake');
    lib.score('snake', 12);
    lib.score('snake', 9);
    expect(changes).toBe(5);
    expect(lib.shelfContext().recent).toEqual(['snake', 'cloud-hopper']);
    expect(lib.stats('snake')).toEqual({ plays: 2, best: 12 });
    expect(lib.lastPlayed('snake')).toBe('cloud-hopper');
    await lib.close();
    const again = await open(p);
    expect([...again.shelfContext().favorites]).toEqual(['snake']);
    expect(again.stats('snake')).toEqual({ plays: 2, best: 12 });
    expect(JSON.parse(await readFile(join(p.store, LIBRARY_FILE), 'utf8'))).toMatchObject({ v: 1, favorites: ['snake'] });
  });

  // Six saves were kept once: starting a seventh game deleted the oldest one, even the one being continued.
  it('keeps the Continue save of every game, newest first', async () => {
    const p = await paths();
    const lib = await open(p);
    const ids = Array.from({ length: 22 }, (_, i) => `game-${String.fromCharCode(97 + i)}`);
    for (const [i, id] of ids.entries()) await lib.saveContinue(save(id, 100 + i));
    expect(lib.shelfContext().continue).toEqual([...ids].reverse());
    expect(await lib.loadContinue('game-a', { simAbi: 'abi-1', saveVersion: 1 })).toMatchObject({ gameId: 'game-a', savedAt: 100 });
    const reopened = await open(p);
    expect(reopened.shelfContext().continue).toEqual([...ids].reverse());
  });

  it('says who a saved match is played against, also after a reopen', async () => {
    const p = await paths();
    const lib = await open(p);
    await lib.saveContinue(save('chess', 100, { opponent: { provider: 'claude', level: 'normal', model: 'haiku' } }));
    await lib.saveContinue(save('snake', 101));
    for (const l of [lib, await open(p)]) {
      expect(l.savedOpponent?.('chess')).toEqual({ provider: 'claude', level: 'normal', model: 'haiku' });
      expect(l.savedOpponent?.('snake')).toBeUndefined();
    }
    await lib.dropContinue('chess');
    expect(lib.savedOpponent?.('chess')).toBeUndefined();
  });

  it('a save that cannot be written is said, can still be continued, and is written when the library closes', async () => {
    const p = await paths();
    await (await open(p)).close();
    const real = createAtomicWriter();
    let full = true;
    const lib = await openGameLibrary({ paths: p, writer: { ...real, writeJson: async (...args) => (full ? Promise.reject(new Error('ENOSPC')) : real.writeJson(...args)) }, now: () => 1_000, debounceMs: 0 });
    await expect(lib.saveContinue(save('snake', 100, { data: { x: 9 } }))).rejects.toThrow('ENOSPC');
    expect(lib.shelfContext().continue).toEqual(['snake']);
    expect(await lib.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 1 })).toMatchObject({ data: { x: 9 } });
    // Asked before a quit: it is still not on disk.
    expect(await lib.retrySaves()).toEqual(['snake']);
    full = false;
    await lib.close();
    expect(await lib.retrySaves()).toEqual([]);
    expect(await (await open(p)).loadContinue('snake', { simAbi: 'abi-1', saveVersion: 1 })).toMatchObject({ data: { x: 9 } });
  });

  it('loads a save that fits the game and sets an outdated one aside (other simAbi or saveVersion)', async () => {
    const p = await paths();
    const lib = await open(p);
    await lib.saveContinue(save('snake', 5));
    expect(await lib.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 1 })).toMatchObject({ gameId: 'snake', frame: 30, seed: 7 });
    const bytes = await readFile(join(p.saves, 'snake.json'), 'utf8');
    expect(await lib.loadContinue('snake', { simAbi: 'abi-2', saveVersion: 1 })).toBeUndefined();
    expect(lib.shelfContext().continue).toEqual([]);
    // Set aside, not deleted: the run is still on disk, byte for byte, under a name that says why.
    expect(await readdir(p.saves)).toEqual(['snake.outdated.json']);
    expect(await readFile(join(p.saves, 'snake.outdated.json'), 'utf8')).toBe(bytes);
  });

  it('a save from another saveVersion is outdated too, and a set-aside save is never offered again', async () => {
    const p = await paths();
    const lib = await open(p);
    await lib.saveContinue(save('snake', 5, { saveVersion: 1 }));
    await lib.saveContinue(save('cloud-hopper', 6));
    const why: string[] = [];
    expect(await lib.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 2 }, (w) => why.push(w))).toBeUndefined();
    expect(why).toEqual(['stale']);
    expect(lib.shelfContext().continue).toEqual(['cloud-hopper']);
    // The next launch finds nothing: one message per outdated save.
    expect(await lib.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 2 }, (w) => why.push(w))).toBeUndefined();
    expect(why).toEqual(['stale']);
    // A new run of the game saves beside the one set aside, and a restart of the hub lists only real saves.
    await lib.saveContinue(save('snake', 9, { saveVersion: 2 }));
    expect((await readdir(p.saves)).sort()).toEqual(['cloud-hopper.json', 'snake.json', 'snake.outdated.json']);
    const reopened = await open(p);
    expect(reopened.shelfContext().continue).toEqual(['snake', 'cloud-hopper']);
    expect(await reopened.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 2 })).toMatchObject({ savedAt: 9 });
    // A later outdated save of the same game is kept beside the first one (the next test).
    expect(await reopened.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 3 })).toBeUndefined();
    expect((await readdir(p.saves)).sort()).toEqual(['cloud-hopper.json', 'snake.outdated-1970-01-01T000001Z.json', 'snake.outdated.json']);
    expect(JSON.parse(await readFile(join(p.saves, 'snake.outdated.json'), 'utf8'))).toMatchObject({ savedAt: 5, saveVersion: 1 });
  });

  // Regression (verify-duck-1): the second save of a game to be set aside was renamed onto the first
  // one's name, which deleted the first. "Set aside, never deleted" holds for every one of them.
  it('never replaces a save set aside before: a later one of the same game gets the time in its name', async () => {
    const p = await paths();
    let now = Date.UTC(2026, 11, 20, 15, 57, 49);
    const lib = await open(p, () => now);
    const files = async (): Promise<string[]> => (await readdir(p.saves)).sort();
    const savedAt = async (name: string): Promise<unknown> => (JSON.parse(await readFile(join(p.saves, name), 'utf8')) as { savedAt: unknown }).savedAt;
    // Three outdated saves of one game, one after the other: the first under the plain name...
    await lib.saveContinue(save('snake', 1));
    expect(await lib.loadContinue('snake', { simAbi: 'abi-2', saveVersion: 1 })).toBeUndefined();
    expect(await files()).toEqual(['snake.outdated.json']);
    // ...the second with the time in its name...
    await lib.saveContinue(save('snake', 2, { simAbi: 'abi-2' }));
    expect(await lib.loadContinue('snake', { simAbi: 'abi-3', saveVersion: 1 })).toBeUndefined();
    expect(await files()).toEqual(['snake.outdated-2026-12-20T155749Z.json', 'snake.outdated.json']);
    // ...and a third within the same second with a number behind it.
    await lib.saveContinue(save('snake', 3, { simAbi: 'abi-3' }));
    expect(await lib.loadContinue('snake', { simAbi: 'abi-4', saveVersion: 1 })).toBeUndefined();
    expect(await files()).toEqual(['snake.outdated-2026-12-20T155749Z-2.json', 'snake.outdated-2026-12-20T155749Z.json', 'snake.outdated.json']);
    // Each file is the save it was: none was written over.
    expect(await savedAt('snake.outdated.json')).toBe(1);
    expect(await savedAt('snake.outdated-2026-12-20T155749Z.json')).toBe(2);
    expect(await savedAt('snake.outdated-2026-12-20T155749Z-2.json')).toBe(3);
    // The same for saves that could not be restored, by either way in (the host's and the library's own).
    now += 60_000;
    await lib.saveContinue(save('snake', 4));
    await lib.setAsideContinue('snake', 'unreadable');
    await lib.saveContinue(save('snake', 5));
    await lib.setAsideContinue('snake', 'unreadable');
    expect((await files()).filter((n) => n.includes('unreadable'))).toEqual(['snake.unreadable-2026-12-20T155849Z.json', 'snake.unreadable.json']);
    expect(await savedAt('snake.unreadable.json')).toBe(4);
    expect(await savedAt('snake.unreadable-2026-12-20T155849Z.json')).toBe(5);
    // None of them is a save: the shelf is empty now and after a restart, and a new save sits beside them.
    expect(lib.shelfContext().continue).toEqual([]);
    await lib.saveContinue(save('snake', 6));
    const reopened = await open(p, () => now);
    expect(reopened.shelfContext().continue).toEqual(['snake']);
    expect(await reopened.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 1 })).toMatchObject({ savedAt: 6 });
    expect(await files()).toHaveLength(6);
  });

  // Regression: the shelf still offered the save until the file had moved (the game host read it in between).
  it('setAsideContinue takes the save off the Continue shelf at once, before the file has moved', async () => {
    const p = await paths();
    const lib = await open(p);
    await lib.saveContinue(save('snake', 3));
    expect(lib.shelfContext().continue).toEqual(['snake']);
    let changes = 0;
    lib.subscribe(() => changes++);
    const moving = lib.setAsideContinue('snake', 'unreadable');
    expect(lib.shelfContext().continue).toEqual([]);
    expect(changes).toBe(1);
    await moving;
    expect((await readdir(p.saves)).sort()).toEqual(['snake.unreadable.json']);
  });

  it('a save remembers the best from before its run began (bestBefore), null when there was none', async () => {
    const p = await paths();
    const lib = await open(p);
    await lib.saveContinue(save('snake', 3, { bestBefore: 50 }));
    await lib.saveContinue(save('chess', 4, { bestBefore: null }));
    await lib.saveContinue(save('older', 5));
    expect((await lib.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 1 }))?.bestBefore).toBe(50);
    expect((await lib.loadContinue('chess', { simAbi: 'abi-1', saveVersion: 1 }))?.bestBefore).toBeNull();
    // A save from before the field existed has none: the host then goes by the library's best.
    expect(await lib.loadContinue('older', { simAbi: 'abi-1', saveVersion: 1 })).not.toHaveProperty('bestBefore');
    expect(parseContinueSave({ ...save('snake', 3), bestBefore: 'lots' }, 'snake')).not.toHaveProperty('bestBefore');
  });

  it('a save keeps the opponent of its match through a write and a read; a malformed one is left out', async () => {
    const p = await paths();
    const lib = await open(p);
    await lib.saveContinue(save('tic-tac-toe', 3, { opponent: { provider: 'claude', level: 'normal', model: 'haiku' } }));
    expect((await lib.loadContinue('tic-tac-toe', { simAbi: 'abi-1', saveVersion: 1 }))?.opponent).toEqual({ provider: 'claude', level: 'normal', model: 'haiku' });
    expect(parseContinueSave({ ...save('chess', 1), opponent: { provider: 'acme.llama', level: 'hard' } }, 'chess')?.opponent).toEqual({ provider: 'acme.llama', level: 'hard' });
    for (const bad of [{ provider: '../x', level: 'normal' }, { provider: 'claude', level: 'max' }, { provider: 'claude', level: 'easy', model: 'a b' }, 'claude', null]) {
      expect(parseContinueSave({ ...save('chess', 1), opponent: bad }, 'chess'), JSON.stringify(bad)).not.toHaveProperty('opponent');
    }
  });

  it('setAsideContinue keeps a save the game could not restore, and dropContinue removes one the player gave up', async () => {
    const p = await paths();
    const lib = await open(p);
    await lib.saveContinue(save('snake', 5));
    await lib.saveContinue(save('chess', 6));
    let changes = 0;
    lib.subscribe(() => changes++);
    await lib.setAsideContinue('snake', 'unreadable');
    expect(lib.shelfContext().continue).toEqual(['chess']);
    expect((await readdir(p.saves)).sort()).toEqual(['chess.json', 'snake.unreadable.json']);
    await lib.dropContinue('chess');
    expect((await readdir(p.saves)).sort()).toEqual(['snake.unreadable.json']);
    expect(changes).toBe(2);
    // Nothing there: nothing happens.
    await lib.setAsideContinue('snake', 'stale');
    await lib.setAsideContinue('../evil', 'stale');
    expect((await readdir(p.saves)).sort()).toEqual(['snake.unreadable.json']);
  });

  it('tells the caller why a save was dropped: stale (another version) or unreadable', async () => {
    const p = await paths();
    const lib = await open(p);
    await lib.saveContinue(save('snake', 5));
    const why: string[] = [];
    expect(await lib.loadContinue('snake', { simAbi: 'abi-2', saveVersion: 1 }, (w) => why.push(w))).toBeUndefined();
    expect(why).toEqual(['stale']);
  });

  // GM-02: a save file that does not parse used to be skipped at open and left on disk for ever, and
  // launching the game said nothing.
  it('clears a save file that cannot be read when its game launches, and says so', async () => {
    const p = await paths();
    await (await import('node:fs/promises')).mkdir(p.saves, { recursive: true });
    await writeFile(join(p.saves, 'snake.json'), '{"v":1,"gameId":"snake","data":{"rules":');
    await writeFile(join(p.saves, 'chess.json'), JSON.stringify({ v: 1, gameId: 'chess' }));
    const lib = await open(p);
    expect(lib.shelfContext().continue).toEqual([]);
    const why: string[] = [];
    expect(await lib.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 1 }, (w) => why.push(w))).toBeUndefined();
    expect(why).toEqual(['unreadable']);
    // Set aside as it was, so nothing the player had is destroyed.
    expect((await readdir(p.saves)).sort()).toEqual(['chess.json', 'snake.unreadable.json']);
    expect(await readFile(join(p.saves, 'snake.unreadable.json'), 'utf8')).toBe('{"v":1,"gameId":"snake","data":{"rules":');
    // Once only: the next launch finds nothing to drop.
    expect(await lib.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 1 }, (w) => why.push(w))).toBeUndefined();
    expect(why).toEqual(['unreadable']);
    // A fresh start clears one too, and a new save replaces one without a notice.
    await lib.dropContinue('chess');
    expect(await readdir(p.saves)).toEqual(['snake.unreadable.json']);
  });

  it('reads junk as empty and never trusts ids or numbers from the file', async () => {
    const p = await paths();
    await (await import('node:fs/promises')).mkdir(p.store, { recursive: true });
    await writeFile(join(p.store, LIBRARY_FILE), '{not json');
    const lib = await open(p);
    expect(lib.shelfContext().recent).toEqual([]);
    // The damaged file is kept beside the new one (store/versioned.ts), and the library works.
    expect(await readdir(p.store)).toEqual(['library.damaged-1970-01-01T000001Z.json']);
    expect(await readFile(join(p.store, 'library.damaged-1970-01-01T000001Z.json'), 'utf8')).toBe('{not json');
    expect(lib.problems()[0]).toContain('library.json is not valid JSON');
    lib.played('snake');
    await lib.close();
    expect(JSON.parse(await readFile(join(p.store, LIBRARY_FILE), 'utf8'))).toMatchObject({ v: 1, recent: ['snake'] });
    expect(parseLibraryFile({ v: 1, favorites: ['ok', '../evil', 3], recent: ['a', 'a', 'b'], stats: { ok: { plays: -1, best: 'x' }, '../x': { plays: 1 } } })).toEqual({
      v: 1,
      favorites: ['ok'],
      recent: ['a', 'b'],
      stats: { ok: { plays: 0 } },
    });
    expect(parseLibraryFile({ v: 2 })).toEqual({ v: 1, favorites: [], recent: [], stats: {} });
    expect(parseContinueSave(save('snake', 1), 'chess')).toBeUndefined();
    expect(parseContinueSave({ ...save('snake', 1), frame: -1 }, 'snake')).toBeUndefined();
    expect(parseContinueSave(save('snake', 1), 'snake')).toMatchObject({ gameId: 'snake' });
  });
});

// Regression (verify-duck-1): every launch counted as a play, so one run of Snake that was saved and
// continued showed "2 plays" in Profile and "Played 2 times" in Games.
describe('plays are runs, not launches', () => {
  it('a launch alone counts nothing: it only moves the game to the front of Recent', async () => {
    const p = await paths();
    const lib = await open(p);
    let changes = 0;
    lib.subscribe(() => changes++);
    lib.launched('snake');
    lib.launched('chess');
    lib.launched('snake');
    lib.launched('../evil');
    expect(changes).toBe(3);
    expect(lib.shelfContext().recent).toEqual(['snake', 'chess']);
    expect(lib.lastPlayed('snake')).toBe('chess');
    // Launched and never got as far as a run: no numbers, as for a game never touched.
    expect(lib.stats('snake')).toBeUndefined();
    await lib.close();
    expect(JSON.parse(await readFile(join(p.store, LIBRARY_FILE), 'utf8'))).toMatchObject({ recent: ['snake', 'chess'], stats: { snake: { plays: 0, lastPlayed: 1_000 } } });
  });

  it('a run that is saved and continued is one play, however often and across a restart of the hub', async () => {
    const p = await paths();
    const lib = await open(p);
    // Launch, the run begins, Exit game.
    lib.launched('snake');
    lib.played('snake');
    await lib.saveContinue(save('snake', 10));
    expect(lib.stats('snake')).toEqual({ plays: 1 });
    // Launch again: the saved run continues, is saved again...
    lib.launched('snake');
    lib.continued((await lib.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 1 }))!);
    await lib.saveContinue(save('snake', 20));
    expect(lib.stats('snake')).toEqual({ plays: 1 });
    await lib.close();
    // ...and after a restart of the hub it is continued and played to its end.
    const again = await open(p);
    again.launched('snake');
    again.continued((await again.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 1 }))!);
    again.score('snake', 30);
    again.finished('snake');
    expect(again.stats('snake')).toEqual({ plays: 1, best: 30 });
    // A counted run's save carries no flag.
    expect(JSON.parse(await readFile(join(p.saves, 'snake.json'), 'utf8'))).not.toHaveProperty('counted');
  });

  it('a new run the hub sees begin is a play: a fresh start, and each restart from the pause menu', async () => {
    const p = await paths();
    const lib = await open(p);
    lib.launched('snake');
    lib.played('snake');
    lib.finished('snake');
    // Restart on the game-over screen, and once more in the middle of that run.
    lib.played('snake');
    lib.played('snake');
    lib.finished('snake');
    expect(lib.stats('snake')).toEqual({ plays: 3 });
  });

  it('a run that began inside the game (its own "play again") is counted when it ends', async () => {
    const p = await paths();
    const lib = await open(p);
    lib.launched('tic-tac-toe');
    lib.played('tic-tac-toe');
    expect(lib.stats('tic-tac-toe')).toEqual({ plays: 1 });
    // Round one ends: it was counted when it began.
    lib.finished('tic-tac-toe');
    expect(lib.stats('tic-tac-toe')).toEqual({ plays: 1 });
    // The game goes on by itself: rounds two and three count as they end.
    let changes = 0;
    lib.subscribe(() => changes++);
    lib.finished('tic-tac-toe');
    lib.finished('tic-tac-toe');
    expect(lib.stats('tic-tac-toe')).toEqual({ plays: 3 });
    expect(changes).toBe(2);
    // A result nobody saw begin (no run was reported at all) is a play too.
    lib.finished('chess');
    expect(lib.stats('chess')).toEqual({ plays: 1 });
  });

  it('whether the run in a save is counted yet travels in the save: neither lost nor doubled', async () => {
    const p = await paths();
    const lib = await open(p);
    // Run one ends; run two begins inside the game and is saved before its end.
    lib.launched('snake');
    lib.played('snake');
    lib.finished('snake');
    await lib.saveContinue(save('snake', 10));
    expect(lib.stats('snake')).toEqual({ plays: 1 });
    expect(JSON.parse(await readFile(join(p.saves, 'snake.json'), 'utf8'))).toMatchObject({ counted: false });
    await lib.close();
    // After a restart it is continued, saved once more (still not counted), continued and ended: now it counts, once.
    const again = await open(p);
    for (let i = 0; i < 2; i++) {
      again.launched('snake');
      const loaded = await again.loadContinue('snake', { simAbi: 'abi-1', saveVersion: 1 });
      expect(loaded).toMatchObject({ counted: false });
      again.continued(loaded!);
      if (i === 0) await again.saveContinue(save('snake', 20));
    }
    expect(again.stats('snake')).toEqual({ plays: 1 });
    again.finished('snake');
    expect(again.stats('snake')).toEqual({ plays: 2 });
    // The run after that one, saved between two rounds, is not counted either until it ends...
    await again.saveContinue(save('snake', 30));
    expect(JSON.parse(await readFile(join(p.saves, 'snake.json'), 'utf8'))).toMatchObject({ counted: false });
    // ...but a restart from the pause menu is a play at once, and its save says nothing.
    again.played('snake');
    await again.saveContinue(save('snake', 40));
    expect(again.stats('snake')).toEqual({ plays: 3 });
    expect(JSON.parse(await readFile(join(p.saves, 'snake.json'), 'utf8'))).not.toHaveProperty('counted');
    // The flag is read strictly: anything but `false` is a counted run.
    expect(parseContinueSave({ ...save('snake', 1), counted: false }, 'snake')).toMatchObject({ counted: false });
    expect(parseContinueSave({ ...save('snake', 1), counted: 'no' }, 'snake')).not.toHaveProperty('counted');
    expect(parseContinueSave({ ...save('snake', 1), counted: true }, 'snake')).not.toHaveProperty('counted');
  });
});

describe('the library file is part of the single-writer store', () => {
  it('a file from a newer Shellduck is shown and never rewritten', async () => {
    const p = await paths();
    await (await import('node:fs/promises')).mkdir(p.store, { recursive: true });
    const newer = JSON.stringify({ v: 3, favorites: ['snake'], recent: ['snake'], stats: { snake: { plays: 4, best: 90 } }, shelves: { custom: ['chess'] } });
    await writeFile(join(p.store, LIBRARY_FILE), newer);
    const lib = await open(p);
    expect([...lib.shelfContext().favorites]).toEqual(['snake']);
    expect(lib.stats('snake')).toEqual({ plays: 4, best: 90 });
    expect(lib.readOnly).toContain('written by a newer Shellduck (v3)');
    // The session still works in memory.
    lib.played('snake');
    lib.score('snake', 120);
    expect(lib.stats('snake')).toEqual({ plays: 5, best: 120 });
    await lib.close();
    expect(await readFile(join(p.store, LIBRARY_FILE), 'utf8')).toBe(newer);
    expect(await readdir(p.store)).toEqual([LIBRARY_FILE]);
  });

  it('keeps keys it does not know when it writes', async () => {
    const p = await paths();
    await (await import('node:fs/promises')).mkdir(p.store, { recursive: true });
    await writeFile(join(p.store, LIBRARY_FILE), JSON.stringify({ v: 1, favorites: [], recent: [], stats: {}, pins: ['snake'], sort: { by: 'recent' } }));
    const lib = await open(p);
    lib.setFavorite('chess', true);
    await lib.close();
    expect(JSON.parse(await readFile(join(p.store, LIBRARY_FILE), 'utf8'))).toEqual({ v: 1, favorites: ['chess'], recent: [], stats: {}, pins: ['snake'], sort: { by: 'recent' } });
  });

  it('a JSON file that is not a library is set aside', async () => {
    const p = await paths();
    await (await import('node:fs/promises')).mkdir(p.store, { recursive: true });
    await writeFile(join(p.store, LIBRARY_FILE), JSON.stringify({ v: 1, xp: 500, duck: { name: 'Pip' } }));
    const lib = await open(p);
    expect(lib.shelfContext().recent).toEqual([]);
    expect((await readdir(p.store)).some((n) => n.startsWith('library.damaged-'))).toBe(true);
    await lib.close();
  });

  it('refuses to write a library outside the home it was given', async () => {
    const p = await paths();
    const lib = await openGameLibrary({ paths: { store: p.store, saves: p.saves, home: join(p.dir, 'somewhere-else') }, writer: createAtomicWriter(), now: () => 1_000, debounceMs: 0 });
    expect(lib.readOnly).toContain('outside the Shellduck home');
    lib.played('snake');
    await lib.close();
    await expect(readdir(p.store)).rejects.toThrow();
  });

  it('mergeStats adds imported plays and keeps the higher best, once per import', async () => {
    const p = await paths();
    const lib = await open(p);
    lib.played('snake');
    lib.score('snake', 50);
    let changes = 0;
    lib.subscribe(() => changes++);
    expect(lib.imported('old-home')).toBe(false);
    expect(lib.mergeStats({ snake: { plays: 30, best: 412 }, chess: { plays: 9 }, 'cloud-hopper': { plays: 2, best: 3 }, '../evil': { plays: 5 }, sudoku: { plays: -3, best: Number.NaN } }, 'old-home')).toBe(true);
    expect(changes).toBe(1);
    expect(lib.imported('old-home')).toBe(true);
    expect(lib.stats('snake')).toEqual({ plays: 31, best: 412 });
    expect(lib.stats('chess')).toEqual({ plays: 9 });
    expect(lib.stats('cloud-hopper')).toEqual({ plays: 2, best: 3 });
    expect(lib.stats('sudoku')).toBeUndefined();
    // Idempotent: the same import again adds nothing.
    expect(lib.mergeStats({ snake: { plays: 30, best: 999 } }, 'old-home')).toBe(false);
    expect(changes).toBe(1);
    expect(lib.stats('snake')).toEqual({ plays: 31, best: 412 });
    // A lower imported best never replaces a higher one.
    expect(lib.mergeStats({ snake: { best: 100 } }, 'another')).toBe(true);
    expect(lib.stats('snake')).toEqual({ plays: 31, best: 412 });
    // Imported games are not "recently played".
    expect(lib.shelfContext().recent).toEqual(['snake']);
    await lib.close();
    const again = await open(p);
    expect(again.stats('chess')).toEqual({ plays: 9 });
    // The marker survives a restart, so a second hub start imports nothing twice.
    expect(again.imported('old-home')).toBe(true);
    expect(again.mergeStats({ chess: { plays: 9 } }, 'old-home')).toBe(false);
    expect(again.stats('chess')).toEqual({ plays: 9 });
    expect(JSON.parse(await readFile(join(p.store, LIBRARY_FILE), 'utf8'))).toMatchObject({ imports: ['old-home', 'another'] });
  });
});
