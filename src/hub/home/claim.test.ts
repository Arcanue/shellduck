import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { LAUNCH_CLAIM_GRACE_MS } from '../contracts/home.js';
import { makeTempHome, type TempHome } from '../ipc/testing/helpers.js';
import { claimLaunch, clearLaunchClaim, isProcessAlive, parseLaunchClaim, readLaunchClaim, releaseLaunch } from './claim.js';

let home: TempHome | undefined;

afterEach(async () => {
  await home?.cleanup();
  home = undefined;
});

async function setup(): Promise<TempHome> {
  home = await makeTempHome('sudocade-claim-');
  await mkdir(home.paths.run, { recursive: true });
  return home;
}

const alive = (): boolean => true;

describe('claimLaunch', () => {
  it('wins once, then loses to the live claim', async () => {
    const h = await setup();
    const t = 1_000_000;
    const a = await claimLaunch(h.paths.launchLock, { pid: 11, now: () => t, pidAlive: alive });
    expect(a).toEqual({ won: true, claim: { v: 1, pid: 11, at: t, scope: 'hub' } });
    const b = await claimLaunch(h.paths.launchLock, { pid: 12, now: () => t + 1000, pidAlive: alive });
    expect(b).toEqual({ won: false, reason: 'held', holder: { v: 1, pid: 11, at: t, scope: 'hub' } });
    expect(JSON.parse(await readFile(h.paths.launchLock, 'utf8'))).toMatchObject({ pid: 11 });
  });

  it('takes over a claim past the grace period or whose pid is gone', async () => {
    const h = await setup();
    await claimLaunch(h.paths.launchLock, { pid: 11, now: () => 0, pidAlive: alive });
    const late = await claimLaunch(h.paths.launchLock, { pid: 12, now: () => LAUNCH_CLAIM_GRACE_MS, pidAlive: alive });
    expect(late.won).toBe(true);
    const dead = await claimLaunch(h.paths.launchLock, { pid: 13, now: () => LAUNCH_CLAIM_GRACE_MS + 1, pidAlive: (pid) => pid !== 12 });
    expect(dead.won).toBe(true);
    expect((await readLaunchClaim(h.paths.launchLock))?.pid).toBe(13);
  });

  it('waits on an unreadable claim while it may still be being written, then breaks it', async () => {
    const h = await setup();
    await writeFile(h.paths.launchLock, '');
    const now = Date.now();
    expect((await claimLaunch(h.paths.launchLock, { pid: 5, now: () => now, pidAlive: alive })).won).toBe(false);
    const past = new Date(now - 10_000);
    await utimes(h.paths.launchLock, past, past);
    expect((await claimLaunch(h.paths.launchLock, { pid: 5, now: () => now, pidAlive: alive })).won).toBe(true);
  });

  it('gives exactly one winner among many simultaneous claimers', async () => {
    const h = await setup();
    const results = await Promise.all(Array.from({ length: 16 }, (_, i) => claimLaunch(h.paths.launchLock, { pid: 100 + i, now: Date.now, pidAlive: alive })));
    expect(results.filter((r) => r.won)).toHaveLength(1);
  });

  it('gives exactly one winner when many find the same stale claim', async () => {
    const h = await setup();
    await writeFile(h.paths.launchLock, JSON.stringify({ v: 1, pid: 99, at: 0, scope: 'hub' }));
    for (let round = 0; round < 5; round++) {
      if (round > 0) await writeFile(h.paths.launchLock, JSON.stringify({ v: 1, pid: 99, at: round, scope: 'hub' }));
      const results = await Promise.all(Array.from({ length: 12 }, (_, i) => claimLaunch(h.paths.launchLock, { pid: 200 + i, now: Date.now, pidAlive: (pid) => pid !== 99 })));
      expect(results.filter((r) => r.won), `round ${round}`).toHaveLength(1);
      const winner = results.find((r) => r.won);
      expect((await readLaunchClaim(h.paths.launchLock))?.pid).toBe(winner?.won === true ? winner.claim.pid : -1);
    }
  });

  it('reports an error instead of throwing when the directory is missing', async () => {
    home = await makeTempHome('sudocade-claim-');
    const r = await claimLaunch(home.paths.launchLock, { pid: 1, now: Date.now });
    expect(r).toMatchObject({ won: false, reason: 'error' });
  });
});

describe('releaseLaunch and clearLaunchClaim', () => {
  it('releases only its own claim', async () => {
    const h = await setup();
    await claimLaunch(h.paths.launchLock, { pid: 21, now: Date.now, pidAlive: alive });
    expect(await releaseLaunch(h.paths.launchLock, 22)).toBe(false);
    expect((await readLaunchClaim(h.paths.launchLock))?.pid).toBe(21);
    expect(await releaseLaunch(h.paths.launchLock, 21)).toBe(true);
    expect(await readLaunchClaim(h.paths.launchLock)).toBeUndefined();
    expect(await releaseLaunch(h.paths.launchLock, 21)).toBe(false);
  });

  it('clears any claim (the hub, once bound)', async () => {
    const h = await setup();
    await claimLaunch(h.paths.launchLock, { pid: 21, now: Date.now, pidAlive: alive });
    await clearLaunchClaim(h.paths.launchLock);
    expect(await readLaunchClaim(h.paths.launchLock)).toBeUndefined();
    await clearLaunchClaim(h.paths.launchLock);
  });
});

describe('helpers', () => {
  it('validates claims', () => {
    expect(parseLaunchClaim({ v: 1, pid: 3, at: 5, scope: 'hub' })).toEqual({ v: 1, pid: 3, at: 5, scope: 'hub' });
    for (const bad of [null, [], { v: 2, pid: 3, at: 5, scope: 'hub' }, { v: 1, pid: -1, at: 5, scope: 'hub' }, { v: 1, pid: 3, at: 'x', scope: 'hub' }, { v: 1, pid: 3, at: 5, scope: 'x' }]) {
      expect(parseLaunchClaim(bad)).toBeUndefined();
    }
  });

  it('knows whether a pid runs', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(0)).toBe(false);
    expect(isProcessAlive(2 ** 22 + 12345)).toBe(false);
  });
});
