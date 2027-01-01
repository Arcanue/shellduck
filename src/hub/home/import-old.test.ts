import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { oldDefaultHome, resolveSudocadeHome, type HomeEnv } from '../contracts/home.js';
import { IMPORT_DIR, IMPORT_MARKER, importOldHome, RUN_ENTRIES } from './import-old.js';

const WIN = process.platform === 'win32';
let dir: string;
let env: HomeEnv;
let old: string;
let home: string;

/** Every file under `root` with its text. */
async function files(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!e.isFile()) continue;
    const path = join(e.parentPath, e.name);
    out[path.slice(root.length + 1).replaceAll('\\', '/')] = await readFile(path, 'utf8');
  }
  return out;
}

async function put(root: string, tree: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(tree)) {
    await mkdir(join(root, name, '..'), { recursive: true });
    await writeFile(join(root, name), text);
  }
}

const PLAYER = {
  'store/duck.json': '{"v":1,"name":"Pip","coins":42}',
  'store/achievements.json': '{"v":1,"unlocked":{"ducky/out-of-the-shell":1}}',
  'store/claude-game-0.2/profile.json': '{"xp":7}',
  'saves/snake.json': '{"v":1,"state":"…"}',
  'identity/ed25519.json': '{"v":1,"kind":"ducky-identity"}',
  'friends.json': '{"v":1,"friends":[]}',
  'config.json': '{"v":3}',
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sudocade-import-'));
  env = { env: WIN ? { LOCALAPPDATA: join(dir, 'AppData', 'Local') } : {}, platform: process.platform, homedir: dir };
  old = oldDefaultHome(env);
  home = resolveSudocadeHome(env).path;
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('importOldHome', () => {
  it('brings every file of the player and leaves the old folder as it was', async () => {
    await put(old, PLAYER);
    const before = await files(old);
    expect(await importOldHome(env)).toEqual({ kind: 'imported', from: old });
    const { [IMPORT_MARKER]: marker, ...rest } = await files(home);
    expect(rest).toEqual(PLAYER);
    expect(JSON.parse(marker!)).toMatchObject({ v: 1, from: old });
    expect(await files(old)).toEqual(before);
  });

  it('leaves what belonged to one run of the old app behind, and its temp files', async () => {
    await put(old, { ...PLAYER, 'store/.duck.json.12.abc.tmp': 'half', '.hidden': 'x', ...Object.fromEntries(RUN_ENTRIES.map((n) => [`${n}/x`, 'old'])) });
    await importOldHome(env);
    expect(Object.keys(await files(home)).sort()).toEqual([...Object.keys(PLAYER), IMPORT_MARKER].sort());
  });

  it('copies once: what the player does afterwards, in either app, stays apart', async () => {
    await put(old, PLAYER);
    await importOldHome(env);
    await writeFile(join(home, 'store', 'duck.json'), 'new');
    await writeFile(join(old, 'store', 'duck.json'), 'older app');
    expect(await importOldHome(env)).toEqual({ kind: 'none' });
    expect(await readFile(join(home, 'store', 'duck.json'), 'utf8')).toBe('new');
  });

  it('does nothing for a new player, and creates nothing', async () => {
    expect(await importOldHome(env)).toEqual({ kind: 'none' });
    expect(await files(dir)).toEqual({});
    expect(await readdir(WIN ? join(dir, 'AppData') : dir).catch(() => [])).toEqual([]);
  });

  it('never replaces a duck that is here already', async () => {
    await put(old, PLAYER);
    await put(home, { 'store/duck.json': 'mine' });
    expect(await importOldHome(env)).toEqual({ kind: 'none' });
    expect(await files(home)).toEqual({ 'store/duck.json': 'mine' });
  });

  it('is not stopped by what a hook or the terminal check made first', async () => {
    await put(old, PLAYER);
    await put(home, { 'inbox/1.evt': 'event', 'terminals.json': '{}' });
    for (const empty of ['store', 'saves', 'identity']) await mkdir(join(home, empty), { recursive: true });
    expect((await importOldHome(env)).kind).toBe('imported');
    expect(await files(home)).toMatchObject({ ...PLAYER, 'inbox/1.evt': 'event', 'terminals.json': '{}' });
  });

  it('leaves an explicit home alone, under the new and the old variable', async () => {
    await put(old, PLAYER);
    for (const name of ['SUDOCADE_HOME', 'DUCKY_HOME']) {
      expect(await importOldHome({ ...env, env: { ...env.env, [name]: join(dir, 'mine') } })).toEqual({ kind: 'none' });
    }
    expect(await files(home)).toEqual({});
  });

  it('says so when the copy fails, leaves no half duck, and works the next time', async () => {
    await put(old, PLAYER);
    let n = 0;
    const full = async (from: string, to: string): Promise<void> => {
      if (++n === 3) throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      await cp(from, to, { recursive: true });
    };
    const r = await importOldHome(env, { copy: full });
    expect(r.kind).toBe('failed');
    expect(r.kind === 'failed' && r.message).toMatch(/could not copy your duck and saves.*the disk is full.*unchanged/);
    expect(await files(home)).toEqual({});
    expect(await files(old)).toEqual(PLAYER);
    expect((await importOldHome(env)).kind).toBe('imported');
    expect(await files(home)).toMatchObject(PLAYER);
  });

  it('starts over after a crash while copying', async () => {
    await put(old, PLAYER);
    await put(home, { [`${IMPORT_DIR}/pid`]: '4242\n', [`${IMPORT_DIR}/data/store/duck.json`]: '{"v":1,"na' });
    expect((await importOldHome(env, { pidAlive: () => false })).kind).toBe('imported');
    const { [IMPORT_MARKER]: _marker, ...rest } = await files(home);
    expect(rest).toEqual(PLAYER);
  });

  it('goes on after a crash while moving a complete copy into place', async () => {
    await put(old, PLAYER);
    const { 'store/duck.json': duck, ...others } = PLAYER;
    await put(home, { 'store/duck.json': duck, [`${IMPORT_DIR}/pid`]: '4242\n', [`${IMPORT_DIR}/ready`]: '' });
    await put(join(home, IMPORT_DIR, 'data'), Object.fromEntries(Object.entries(others).filter(([k]) => !k.startsWith('store/'))));
    expect((await importOldHome(env, { pidAlive: () => false })).kind).toBe('imported');
    const got = await files(home);
    expect(got['store/duck.json']).toBe(duck);
    expect(got['saves/snake.json']).toBe(PLAYER['saves/snake.json']);
    expect(Object.keys(got).some((k) => k.startsWith(IMPORT_DIR))).toBe(false);
  });

  it('two starts at the same moment both end with the whole duck', async () => {
    await put(old, PLAYER);
    const alive = { pidAlive: () => true };
    const all = await Promise.all([1001, 1002, 1003].map((pid) => importOldHome(env, { pid, ...alive })));
    expect(all.map((r) => r.kind)).not.toContain('failed');
    expect(all.map((r) => r.kind)).toContain('imported');
    const { [IMPORT_MARKER]: _marker, ...rest } = await files(home);
    expect(rest).toEqual(PLAYER);
  });

  it('gives up politely when another process never finishes', async () => {
    await put(old, PLAYER);
    await put(home, { [`${IMPORT_DIR}/pid`]: '4242\n' });
    let t = Date.now();
    const r = await importOldHome(env, { pidAlive: () => true, now: () => t, sleep: async () => void (t += 1000), waitMs: 5000 });
    expect(r).toEqual({ kind: 'failed', message: expect.stringContaining('still copying') });
  });

  it.skipIf(WIN)('brings the text of a settings file that is a link', async () => {
    await put(old, { 'store/duck.json': '{}' });
    await writeFile(join(dir, 'dotfile.json'), '{"v":3}');
    await symlink(join(dir, 'dotfile.json'), join(old, 'config.json'));
    await importOldHome(env);
    await rm(join(dir, 'dotfile.json'));
    expect(await readFile(join(home, 'config.json'), 'utf8')).toBe('{"v":3}');
  });
});
