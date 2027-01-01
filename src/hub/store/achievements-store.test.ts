// store/achievements.json on disk: written atomically and privately, read back, a newer file left alone,
// a damaged one set aside. All in a temporary home.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { bookStat, emptyAchievementsFile, unlock } from '../achievements/model.js';
import { createAtomicWriter } from '../home/index.js';
import { achievementsFilePath, openAchievementsStore, readAchievementsFile } from './achievements-store.js';

let store: string;
beforeEach(() => {
  store = mkdtempSync(join(tmpdir(), 'sudocade-achievements-'));
});
afterEach(() => rmSync(store, { recursive: true, force: true }));
const open = () => openAchievementsStore({ paths: { store, home: store }, writer: createAtomicWriter(), now: () => 1_000, debounceMs: 5 });

describe('the achievements store', () => {
  it('writes version 1 and reads it back', async () => {
    const file = await open();
    expect(file.origin).toBe('fresh');
    file.update((f) => unlock(bookStat(f, 'snake', 'apples', 2), ['snake/appetizer'], 9));
    await file.close();
    expect(JSON.parse(readFileSync(achievementsFilePath({ store }), 'utf8'))).toMatchObject({ v: 1, unlocked: { 'snake/appetizer': 9 }, games: { snake: { totals: { apples: 2 } } } });
    const read = await readAchievementsFile({ store });
    expect(read).toMatchObject({ origin: 'current', value: { unlocked: { 'snake/appetizer': 9 } } });
  });

  it('a file from a newer build is read, never written', async () => {
    const text = JSON.stringify({ v: 9, unlocked: { 'snake/appetizer': 9 }, medals: 'new' });
    writeFileSync(achievementsFilePath({ store }), text);
    const file = await open();
    expect(file.readOnly).toBeDefined();
    expect(file.get().unlocked).toEqual({ 'snake/appetizer': 9 });
    file.update((f) => unlock(f, ['snake/long-tail'], 10));
    await file.close();
    expect(readFileSync(achievementsFilePath({ store }), 'utf8')).toBe(text);
  });

  it('a damaged file is set aside and a new one started', async () => {
    writeFileSync(achievementsFilePath({ store }), '{ half');
    const file = await open();
    expect(file.get()).toEqual(emptyAchievementsFile());
    expect(file.setAside).toBeDefined();
    file.update((f) => unlock(f, ['snake/appetizer'], 3));
    await file.close();
    expect(readdirSync(store)).toHaveLength(2);
  });
});
