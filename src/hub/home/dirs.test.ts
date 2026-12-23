import { chmod, lstat, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HOME_DIRS } from '../contracts/home.js';
import { makeTempHome, type TempHome } from '../ipc/testing/helpers.js';
import { checkPrivateDir, ensureHome, ensurePrivateDir } from './dirs.js';

const posix = process.platform !== 'win32';
let home: TempHome | undefined;

afterEach(async () => {
  await home?.cleanup();
  home = undefined;
});

describe('ensureHome', () => {
  it('creates the home and every directory with mode 0700', async () => {
    home = await makeTempHome();
    const r = await ensureHome(home.paths, home.owner);
    expect(r).toEqual({ ok: true, problems: [] });
    for (const key of HOME_DIRS) {
      const st = await lstat(home.paths[key] as string);
      expect(st.isDirectory(), key).toBe(true);
      if (posix) expect(st.mode & 0o777, key).toBe(0o700);
    }
    // Idempotent.
    expect((await ensureHome(home.paths, home.owner)).ok).toBe(true);
  });

  it.skipIf(!posix)('tightens a directory of ours that others could enter', async () => {
    home = await makeTempHome();
    await mkdir(home.paths.run, { recursive: true });
    await chmod(home.paths.run, 0o755);
    const r = await ensurePrivateDir(home.paths.run, home.owner);
    expect(r.ok).toBe(true);
    expect((await lstat(home.paths.run)).mode & 0o777).toBe(0o700);
  });

  it.skipIf(!posix)('refuses a symlinked directory and does not follow it', async () => {
    home = await makeTempHome();
    const elsewhere = join(home.dir, 'elsewhere');
    await mkdir(elsewhere, { mode: 0o755 });
    await chmod(elsewhere, 0o755);
    await mkdir(home.paths.home, { recursive: true });
    await symlink(elsewhere, home.paths.run);
    const r = await ensureHome(home.paths, home.owner);
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/run is a symbolic link/);
    // The target was not chmod'ed through the link.
    expect((await lstat(elsewhere)).mode & 0o777).toBe(0o755);
  });

  it('reports a file where a directory should be', async () => {
    home = await makeTempHome();
    await mkdir(home.paths.home, { recursive: true });
    await writeFile(home.paths.log, 'x');
    const r = await ensureHome(home.paths, home.owner);
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.includes('log') && /not a directory|cannot be created/.test(p))).toBe(true);
  });

  it.skipIf(!posix)('refuses a directory owned by another uid without touching it', async () => {
    home = await makeTempHome();
    await mkdir(home.paths.run, { recursive: true, mode: 0o700 });
    const other = { platform: process.platform, uid: (home.owner.uid ?? 0) + 4242 };
    const r = await ensurePrivateDir(home.paths.run, other);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/owned by uid/);
  });
});

describe('checkPrivateDir', () => {
  it('says whether a directory exists, without creating it', async () => {
    home = await makeTempHome();
    const missing = await checkPrivateDir(home.paths.run, home.owner);
    expect(missing).toEqual({ ok: false, exists: false, problems: ['does not exist'] });
    await expect(lstat(home.paths.run)).rejects.toThrow();
  });

  it('does not check modes on Windows', async () => {
    home = await makeTempHome();
    await mkdir(home.paths.run, { recursive: true });
    if (posix) await chmod(home.paths.run, 0o777);
    expect((await checkPrivateDir(home.paths.run, { platform: 'win32' })).ok).toBe(true);
  });
});
