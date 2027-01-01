/**
 * The friends list in a temporary home: add, remove, rename, last seen, persistence, and what
 * happens with hostile names and damaged files.
 */

import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sudocadePaths, TEMP_FILE_PATTERN, type AtomicWriter, type SudocadePaths } from '../../hub/contracts/home.js';
import { fromHex, toHex } from '../crypto/bytes.js';
import { testIdentity } from '../crypto/testing.js';
import { fingerprintOf } from './fingerprint.js';
import { MAX_FRIENDS, openFriendsStore, SEEN_WRITE_INTERVAL_MS, type FriendsFile, type FriendsStore } from './friends.js';

const posix = process.platform !== 'win32';
const dirs: string[] = [];

async function tempPaths(): Promise<SudocadePaths> {
  const dir = await mkdtemp(join(tmpdir(), 'sudocade-friends-'));
  dirs.push(dir);
  return sudocadePaths({ env: { SUDOCADE_HOME: dir }, platform: process.platform, homedir: dir });
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const me = testIdentity('me').publicKey;
const sam = testIdentity('sam').publicKey;
const kim = testIdentity('kim').publicKey;
const T0 = Date.UTC(2026, 11, 20, 16, 0, 0);

async function open(paths: SudocadePaths, extra: { readonly writer?: AtomicWriter } = {}): Promise<FriendsStore> {
  const opened = await openFriendsStore({ paths, self: me, now: () => T0, ...extra });
  if (!opened.ok) throw new Error(opened.message);
  return opened.store;
}

const readFileJson = async (paths: SudocadePaths): Promise<FriendsFile> => JSON.parse(await readFile(paths.friends, 'utf8')) as FriendsFile;

describe('the friends list', () => {
  it('starts empty and writes nothing until something changes', async () => {
    const paths = await tempPaths();
    const store = await open(paths);
    expect(store.list()).toEqual([]);
    expect(store.isFriend(sam)).toBe(false);
    expect(store.path).toBe(paths.friends);
    expect(await readdir(paths.home)).toEqual([]);
  });

  it('adds a friend: name, public key, fingerprint, added and last seen', async () => {
    const paths = await tempPaths();
    const store = await open(paths);
    const result = await store.add({ publicKey: sam, name: 'Sam' }, T0);
    expect(result).toMatchObject({ ok: true, added: true });
    if (!result.ok) return;
    expect(result.friend).toEqual({ publicKey: sam, fingerprint: fingerprintOf(sam), name: 'Sam', peerName: 'Sam', renamed: false, addedAt: T0, lastSeenAt: T0, record: { wins: 0, losses: 0, draws: 0 } });
    expect(store.isFriend(sam)).toBe(true);
    expect(store.isFriend(kim)).toBe(false);
    expect(store.get(sam)).toEqual(result.friend);
    expect(store.getByFingerprint(fingerprintOf(sam).toLowerCase().replace(/-/g, ''))).toEqual(result.friend);
    expect(store.getByFingerprint('nonsense')).toBeUndefined();

    const file = await readFileJson(paths);
    expect(file).toEqual({ v: 1, friends: [{ publicKey: toHex(sam), fingerprint: fingerprintOf(sam), name: 'Sam', peerName: 'Sam', renamed: false, addedAt: T0, lastSeenAt: T0 }] });
    if (posix) expect((await stat(paths.friends)).mode & 0o777).toBe(0o600);
    expect((await readdir(paths.home)).filter((n) => TEMP_FILE_PATTERN.test(n))).toEqual([]);
  });

  it('keeps a record of wins, losses and draws against each friend, across a restart; a damaged record counts as none', async () => {
    const paths = await tempPaths();
    const store = await open(paths);
    await store.add({ publicKey: sam, name: 'Sam' }, T0);
    await store.noteResult(sam, 'win');
    await store.noteResult(sam, 'win');
    await store.noteResult(sam, 'draw');
    expect(await store.noteResult(kim, 'loss')).toBeUndefined();
    expect(store.get(sam)!.record).toEqual({ wins: 2, losses: 0, draws: 1 });
    expect((await readFileJson(paths)).friends[0]!.record).toEqual({ wins: 2, losses: 0, draws: 1 });
    expect((await open(paths)).get(sam)!.record).toEqual({ wins: 2, losses: 0, draws: 1 });
    const file = await readFileJson(paths);
    await writeFile(paths.friends, JSON.stringify({ ...file, friends: [{ ...file.friends[0], record: { wins: -3, losses: 1.5, draws: 'x' } }] }));
    expect((await open(paths)).get(sam)!.record).toEqual({ wins: 0, losses: 0, draws: 0 });
  });

  it('survives a restart, in pairing order', async () => {
    const paths = await tempPaths();
    const store = await open(paths);
    await store.add({ publicKey: sam, name: 'Sam' }, T0);
    await store.add({ publicKey: kim, name: 'Kim' }, T0 + 5);
    const again = await open(paths);
    expect(again.list().map((f) => f.name)).toEqual(['Sam', 'Kim']);
    expect(again.list()).toEqual(store.list());
    expect(again.isFriend(kim)).toBe(true);
  });

  it('adding a friend again refreshes the name and last seen, and keeps the pairing date', async () => {
    const paths = await tempPaths();
    const store = await open(paths);
    await store.add({ publicKey: sam, name: 'Sam' }, T0);
    const again = await store.add({ publicKey: sam, name: 'Samantha' }, T0 + 9000);
    expect(again).toMatchObject({ ok: true, added: false, friend: { name: 'Samantha', peerName: 'Samantha', addedAt: T0, lastSeenAt: T0 + 9000 } });
    expect(store.list()).toHaveLength(1);
  });

  it('removes a friend: the key is no longer pinned, here or after a restart', async () => {
    const paths = await tempPaths();
    const store = await open(paths);
    await store.add({ publicKey: sam, name: 'Sam' }, T0);
    await store.add({ publicKey: kim, name: 'Kim' }, T0);
    expect(await store.remove(sam)).toBe(true);
    expect(await store.remove(sam)).toBe(false);
    expect(store.isFriend(sam)).toBe(false);
    expect(store.get(sam)).toBeUndefined();
    expect((await open(paths)).list().map((f) => f.name)).toEqual(['Kim']);
    expect((await readFileJson(paths)).friends).toHaveLength(1);
  });

  it('renames a friend; the player\'s name wins over what the peer says later; an empty name gives it back', async () => {
    const paths = await tempPaths();
    const store = await open(paths);
    await store.add({ publicKey: sam, name: 'Sam' }, T0);
    expect(await store.rename(sam, '  Sammy from work ')).toMatchObject({ name: 'Sammy from work', peerName: 'Sam', renamed: true });
    expect(await store.noteSeen(sam, T0 + 1000, 'xX_Sam_Xx')).toMatchObject({ name: 'Sammy from work', peerName: 'xX_Sam_Xx', renamed: true });
    expect(await store.add({ publicKey: sam, name: 'Paired Again' }, T0 + 2000)).toMatchObject({ ok: true, friend: { name: 'Sammy from work', peerName: 'Paired Again' } });
    expect((await open(paths)).get(sam)).toMatchObject({ name: 'Sammy from work', peerName: 'Paired Again', renamed: true });
    expect(await store.rename(sam, '   ')).toMatchObject({ name: 'Paired Again', renamed: false });
    expect(await store.rename(kim, 'Nobody')).toBeUndefined();
  });

  it('noteSeen moves last seen forward only, follows the peer\'s name, and does not write on every packet', async () => {
    const paths = await tempPaths();
    let writes = 0;
    const real = (await import('../../hub/home/index.js')).createAtomicWriter();
    const counting: AtomicWriter = {
      writeFile: (target, data, options) => real.writeFile(target, data, options),
      writeJson: (target, value, options) => {
        writes++;
        return real.writeJson(target, value, options);
      },
    };
    const store = await open(paths, { writer: counting });
    await store.add({ publicKey: sam, name: 'Sam' }, T0);
    expect(writes).toBe(1);
    expect(await store.noteSeen(sam, T0 + 1000)).toMatchObject({ lastSeenAt: T0 + 1000 });
    expect(await store.noteSeen(sam, T0 + 2000)).toMatchObject({ lastSeenAt: T0 + 2000 });
    expect(writes).toBe(1);
    // A clock that went backwards does not move last seen back.
    expect(await store.noteSeen(sam, T0 - 5000)).toMatchObject({ lastSeenAt: T0 + 2000 });
    expect(await store.noteSeen(sam, T0 + SEEN_WRITE_INTERVAL_MS)).toMatchObject({ lastSeenAt: T0 + SEEN_WRITE_INTERVAL_MS });
    expect(writes).toBe(2);
    // A new name is written at once.
    expect(await store.noteSeen(sam, T0 + SEEN_WRITE_INTERVAL_MS + 1, 'Sam the Duck')).toMatchObject({ name: 'Sam the Duck' });
    expect(writes).toBe(3);
    expect(await store.noteSeen(kim, T0)).toBeUndefined();
    await store.flush();
    expect((await open(paths)).get(sam)).toMatchObject({ name: 'Sam the Duck', lastSeenAt: T0 + SEEN_WRITE_INTERVAL_MS + 1 });
  });

  it('refuses our own key, keys that are not keys, and a full list', async () => {
    const paths = await tempPaths();
    const store = await open(paths);
    expect(await store.add({ publicKey: me, name: 'Me' }, T0)).toMatchObject({ ok: false, reason: 'self', message: 'That is this computer. You cannot add yourself as a friend.' });
    expect(await store.add({ publicKey: new Uint8Array(32), name: 'Zero' }, T0)).toMatchObject({ ok: false, reason: 'invalid-key' });
    expect(await store.add({ publicKey: fromHex('0100000000000000000000000000000000000000000000000000000000000000'), name: 'Identity point' }, T0)).toMatchObject({
      ok: false,
      reason: 'invalid-key',
      message: 'That identity key cannot be used: it is a small-order point.',
    });
    expect(await store.add({ publicKey: new Uint8Array(31), name: 'Short' }, T0)).toMatchObject({ ok: false, reason: 'invalid-key' });
    expect(store.list()).toEqual([]);
    expect(store.isFriend(new Uint8Array(31))).toBe(false);

    for (let i = 0; i < MAX_FRIENDS; i++) expect((await store.add({ publicKey: testIdentity(`friend ${i}`).publicKey, name: `F${i}` }, T0 + i)).ok).toBe(true);
    expect(await store.add({ publicKey: sam, name: 'One too many' }, T0)).toMatchObject({ ok: false, reason: 'full' });
    // Someone already in the list can still be refreshed.
    expect(await store.add({ publicKey: testIdentity('friend 0').publicKey, name: 'Again' }, T0)).toMatchObject({ ok: true, added: false });
    expect(store.list()).toHaveLength(MAX_FRIENDS);
  });

  it('writes from many changes at once land in order', async () => {
    const paths = await tempPaths();
    const store = await open(paths);
    const keys = Array.from({ length: 12 }, (_, i) => testIdentity(`burst ${i}`).publicKey);
    await Promise.all(keys.map((publicKey, i) => store.add({ publicKey, name: `B${i}` }, T0 + i)));
    await store.flush();
    expect((await readFileJson(paths)).friends.map((f) => f.name)).toEqual(keys.map((_, i) => `B${i}`));
  });

  it('a failed write rejects that change and the next write stores everything', async () => {
    const paths = await tempPaths();
    let fail = true;
    const real = (await import('../../hub/home/index.js')).createAtomicWriter();
    const flaky: AtomicWriter = {
      writeFile: (target, data, options) => real.writeFile(target, data, options),
      writeJson: (target, value, options) => (fail ? Promise.reject(new Error('disk full')) : real.writeJson(target, value, options)),
    };
    const store = await open(paths, { writer: flaky });
    await expect(store.add({ publicKey: sam, name: 'Sam' }, T0)).rejects.toThrow('disk full');
    expect(store.isFriend(sam)).toBe(true);
    await store.flush();
    fail = false;
    await store.add({ publicKey: kim, name: 'Kim' }, T0);
    expect((await readFileJson(paths)).friends.map((f) => f.name)).toEqual(['Sam', 'Kim']);
  });
});

describe('hostile names never reach the list or the file', () => {
  const ESC = '\u001b';
  const nasty = `${ESC}]52;c;ZXZpbA==\u0007${ESC}[2J\u202eEve\nline two\u0000`;

  it('from pairing, from a later announcement, and from the player', async () => {
    const paths = await tempPaths();
    const store = await open(paths);
    const added = await store.add({ publicKey: sam, name: nasty }, T0);
    expect(added.ok && added.friend.name).toBe(']52;c;ZXZpbA== [2JEve l…');
    await store.noteSeen(sam, T0 + 1, `${ESC}[31mRed${ESC}[0m`);
    expect(store.get(sam)?.name).toBe('[31mRed [0m');
    await store.rename(sam, `Typed${ESC}[5m\tname`);
    expect(store.get(sam)?.name).toBe('Typed [5m name');
    await store.flush();
    const text = await readFile(paths.friends, 'utf8');
    // The file holds only the cleaned forms: no escape byte, in any encoding JSON would give it.
    expect(text.includes(ESC)).toBe(false);
    expect(text).not.toMatch(/\\u001b|\\u0007|\\u202e|\\u0000/i);
    for (const friend of (await open(paths)).list()) {
      // eslint-disable-next-line no-control-regex
      expect(`${friend.name}${friend.peerName}`).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/);
    }
  });

  it('a name that cleans to nothing becomes "Duck" and the start of the fingerprint', async () => {
    const paths = await tempPaths();
    const store = await open(paths);
    const added = await store.add({ publicKey: sam, name: `${ESC}\u200b\u0000` }, T0);
    expect(added.ok && added.friend.name).toBe(`Duck ${fingerprintOf(sam).slice(0, 4)}`);
  });

  it('a friends file edited to hold escape sequences is cleaned when loaded', async () => {
    const paths = await tempPaths();
    const record = { publicKey: toHex(sam), fingerprint: `${ESC}[2Jfake`, name: `Renamed${ESC}[2J`, peerName: `Peer${ESC}]0;title\u0007`, renamed: true, addedAt: T0, lastSeenAt: null };
    await writeFile(paths.friends, JSON.stringify({ v: 1, friends: [record] }));
    const store = await open(paths);
    expect(store.list()).toEqual([{ publicKey: sam, fingerprint: fingerprintOf(sam), name: 'Renamed [2J', peerName: 'Peer ]0;title', renamed: true, addedAt: T0, lastSeenAt: null, record: { wins: 0, losses: 0, draws: 0 } }]);
  });
});

describe('damaged friends files', () => {
  it('a file that is not a friends list is set aside and the list starts empty, with a message', async () => {
    for (const content of ['', '{"v":1,"friends":', '[]', '{"v":1}', '{"v":1,"friends":"none"}', '{"friends":[]}', '\u0000\u0001\u0002']) {
      const paths = await tempPaths();
      await writeFile(paths.friends, content);
      const opened = await openFriendsStore({ paths, self: me, now: () => T0 });
      expect(opened.ok, JSON.stringify(content)).toBe(true);
      if (!opened.ok) continue;
      const kept = `${paths.friends}.corrupt-20261220T160000Z`;
      expect(opened.setAside?.path).toBe(kept);
      expect(await readFile(kept, 'utf8')).toBe(content);
      expect(opened.message).toBe(`The friends list could not be used (${opened.setAside!.reason}), so it starts empty. Pair with your friends again. The old file was kept as ${kept}.`);
      expect(opened.store.list()).toEqual([]);
      // And it works from here on.
      expect((await opened.store.add({ publicKey: sam, name: 'Sam' }, T0)).ok).toBe(true);
      expect((await open(paths)).list()).toHaveLength(1);
    }
  });

  it('bad entries are dropped and counted; good ones stay', async () => {
    const paths = await tempPaths();
    const good = { publicKey: toHex(sam), name: 'Sam', peerName: 'Sam', renamed: false, addedAt: T0, lastSeenAt: T0 };
    const friends = [
      good,
      null,
      'a string',
      { publicKey: 'abcd', name: 'Short key' },
      { publicKey: '00'.repeat(32), name: 'Small-order key' },
      { publicKey: toHex(me), name: 'Myself' },
      { ...good, name: 'Sam again (duplicate key)' },
      { publicKey: toHex(kim).toUpperCase(), name: 42, addedAt: 'x', lastSeenAt: 'y' },
    ];
    await writeFile(paths.friends, JSON.stringify({ v: 1, friends }));
    const opened = await openFriendsStore({ paths, self: me });
    expect(opened.ok && opened.dropped).toBe(6);
    if (!opened.ok) return;
    expect(opened.setAside).toBeUndefined();
    expect(opened.store.list()).toEqual([
      { publicKey: sam, fingerprint: fingerprintOf(sam), name: 'Sam', peerName: 'Sam', renamed: false, addedAt: T0, lastSeenAt: T0, record: { wins: 0, losses: 0, draws: 0 } },
      // Upper-case hex is read; missing or wrong fields get safe values.
      { publicKey: kim, fingerprint: fingerprintOf(kim), name: `Duck ${fingerprintOf(kim).slice(0, 4)}`, peerName: `Duck ${fingerprintOf(kim).slice(0, 4)}`, renamed: false, addedAt: 0, lastSeenAt: 0, record: { wins: 0, losses: 0, draws: 0 } },
    ]);
  });

  it('a file from a newer Sudocade is left untouched and the store does not open', async () => {
    const paths = await tempPaths();
    const newer = '{"v":7,"people":{}}';
    await writeFile(paths.friends, newer);
    const opened = await openFriendsStore({ paths });
    expect(opened).toMatchObject({ ok: false, reason: 'newer-version' });
    expect(!opened.ok && opened.message).toContain('newer Sudocade (version 7 of the file; this build reads version 1)');
    expect(await readFile(paths.friends, 'utf8')).toBe(newer);
  });
});
