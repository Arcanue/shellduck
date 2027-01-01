import { mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TEMP_FILE_PATTERN } from '../contracts/home.js';
import { makeTempHome, type TempHome } from '../ipc/testing/helpers.js';
import { cleanupTempFiles, createAtomicWriter, readJsonFile } from './atomic.js';

const posix = process.platform !== 'win32';
let home: TempHome | undefined;

afterEach(async () => {
  await home?.cleanup();
  home = undefined;
});

async function setup(): Promise<TempHome> {
  home = await makeTempHome('sudocade-atomic-');
  await mkdir(home.paths.store, { recursive: true });
  return home;
}

describe('createAtomicWriter', () => {
  it('writes versioned JSON with mode 0600 and leaves no temp file', async () => {
    const h = await setup();
    const target = join(h.paths.store, 'profile.json');
    await createAtomicWriter().writeJson(target, { v: 1, name: 'Pip' } as { v: number });
    expect(JSON.parse(await readFile(target, 'utf8'))).toEqual({ v: 1, name: 'Pip' });
    if (posix) expect((await stat(target)).mode & 0o777).toBe(0o600);
    expect((await readdir(h.paths.store)).filter((n) => TEMP_FILE_PATTERN.test(n))).toEqual([]);
  });

  it.skipIf(!posix)('applies the exact mode whatever the umask (fchmod after create)', async () => {
    const h = await setup();
    const target = join(h.paths.store, 'x');
    await createAtomicWriter().writeFile(target, 'x', { mode: 0o666, fsync: false });
    expect((await stat(target)).mode & 0o777).toBe(0o666);
  });

  it('refuses a value without a numeric v', async () => {
    const h = await setup();
    const w = createAtomicWriter();
    await expect(w.writeJson(join(h.paths.store, 'a.json'), { name: 'x' } as unknown as { v: number })).rejects.toThrow(/numeric "v"/);
    await expect(w.writeJson(join(h.paths.store, 'a.json'), { v: 1.5 } as { v: number })).rejects.toThrow();
  });

  it('removes the temp file when the rename fails', async () => {
    const h = await setup();
    const target = join(h.paths.store, 'dir-in-the-way');
    await mkdir(join(target, 'child'), { recursive: true });
    await expect(createAtomicWriter().writeFile(target, 'x')).rejects.toThrow();
    expect((await readdir(h.paths.store)).filter((n) => TEMP_FILE_PATTERN.test(n))).toEqual([]);
  });

  it('keeps the file whole under concurrent writers', async () => {
    const h = await setup();
    const target = join(h.paths.store, 'stats.json');
    const big = 'x'.repeat(20_000);
    await Promise.all(Array.from({ length: 24 }, (_, i) => createAtomicWriter({ pid: 1000 + i }).writeJson(target, { v: 1, i, big } as { v: number })));
    const value = JSON.parse(await readFile(target, 'utf8')) as { v: number; i: number; big: string };
    expect(value.v).toBe(1);
    expect(value.big).toBe(big);
    expect((await readdir(h.paths.store)).filter((n) => TEMP_FILE_PATTERN.test(n))).toEqual([]);
  });
});

describe('readJsonFile', () => {
  it('tells missing, junk, too large and not-a-file apart', async () => {
    const h = await setup();
    expect(await readJsonFile(join(h.paths.store, 'none.json'))).toEqual({ ok: false, reason: 'missing' });
    await writeFile(join(h.paths.store, 'bad.json'), '{nope');
    expect(await readJsonFile(join(h.paths.store, 'bad.json'))).toEqual({ ok: false, reason: 'bad-json' });
    await writeFile(join(h.paths.store, 'big.json'), JSON.stringify({ v: 1, s: 'y'.repeat(100) }));
    expect(await readJsonFile(join(h.paths.store, 'big.json'), 50)).toEqual({ ok: false, reason: 'too-large' });
    expect(await readJsonFile(h.paths.store)).toEqual({ ok: false, reason: 'unreadable' });
    const ok = await readJsonFile(join(h.paths.store, 'big.json'));
    expect(ok.ok && (ok.value as { v: number }).v).toBe(1);
  });
});

describe('cleanupTempFiles', () => {
  it('removes only old atomic-write leftovers', async () => {
    const h = await setup();
    const now = Date.now();
    const old = join(h.paths.store, '.profile.json.123.abc.tmp');
    const fresh = join(h.paths.store, '.stats.json.123.def.tmp');
    const keep = join(h.paths.store, 'profile.json');
    for (const f of [old, fresh, keep]) await writeFile(f, '{}');
    const past = new Date(now - 5 * 60_000);
    await utimes(old, past, past);
    await utimes(keep, past, past);
    expect(await cleanupTempFiles(h.paths.store, now)).toBe(1);
    expect((await readdir(h.paths.store)).sort()).toEqual(['.stats.json.123.def.tmp', 'profile.json']);
    expect(await cleanupTempFiles(join(h.paths.store, 'missing'), now)).toBe(0);
  });
});
