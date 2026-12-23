// The `ducky open` driver against real in-process hubs: focus, launch, the claim, restart, fallbacks.
// Runs against the endpoint of this platform (a Unix socket in the temp home; on Windows the named
// pipe derived from it).
//
// Skipped on Windows (`it.skipIf(!posix)`), because the thing under test does not exist there:
// - directory modes: "tightens a loose socket directory of ours and goes on to the normal launch path";
// - symbolic links: "stops at once when the socket directory is a symbolic link".
import { chmod, mkdir, rm, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OPEN_NO_TERMINAL_MESSAGE, OPEN_TIMINGS, type OpenArgs } from '../contracts/open.js';
import { claimLaunch, ensureHome, readLaunchClaim, releaseLaunch, type ClaimOutcome } from '../home/index.js';
import { runOpenFlow, type OpenFlowDeps, type WindowOpened } from './open-flow.js';
import { HubOpError, startHubServer, type HubServer } from './server.js';
import { fakeHandler, makeTempHome, type FakeHandler, type TempHome } from './testing/helpers.js';

const posix = process.platform !== 'win32';
let home: TempHome | undefined;
const servers: HubServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  await home?.cleanup();
  home = undefined;
});

async function hub(h: TempHome, handler: FakeHandler = fakeHandler(), extra: Parameters<typeof startHubServer>[0]['onShutdownRequested'] = undefined): Promise<HubServer> {
  const r = await startHubServer({ paths: h.paths, platform: process.platform, version: handler.version, handler, ...(extra !== undefined ? { onShutdownRequested: extra } : {}) });
  if (r.kind !== 'started') throw new Error(r.kind);
  servers.push(r.server);
  return r.server;
}

const args = (over: Partial<OpenArgs> = {}): OpenArgs => ({ from: 'shell', here: false, json: false, ...over });

interface Recorder {
  windows: number;
  here: number;
  claims: ClaimOutcome[];
}

function deps(h: TempHome, over: Partial<OpenFlowDeps> = {}, rec: Recorder = { windows: 0, here: 0, claims: [] }): OpenFlowDeps {
  return {
    paths: h.paths,
    owner: h.owner,
    version: '0.3.0',
    interactive: false,
    remote: false,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    async claim() {
      await ensureHome(h.paths, h.owner);
      const c = await claimLaunch(h.paths.launchLock, { pid: process.pid, now: Date.now });
      rec.claims.push(c);
      return c;
    },
    release: async () => {
      await releaseLaunch(h.paths.launchLock, process.pid);
    },
    openWindow: async () => {
      rec.windows++;
      return { ok: false, reason: 'no-adapters' };
    },
    runHere: async () => {
      rec.here++;
      return 0;
    },
    tokenWaitMs: 1_000,
    ...over,
  };
}

/** A fake clock whose sleep advances time at once (for the long waits). */
function virtualClock(): Pick<OpenFlowDeps, 'now' | 'sleep'> {
  let t = 1_000_000;
  return {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
      await new Promise((r) => setImmediate(r));
    },
  };
}

describe('runOpenFlow', () => {
  it('focuses a running hub of the same version', async () => {
    const h = (home = await makeTempHome());
    const handler = fakeHandler();
    await hub(h, handler);
    const rec = { windows: 0, here: 0, claims: [] };
    const r = await runOpenFlow(args({ session: 'sess-9' }), deps(h, {}, rec));
    expect(r).toMatchObject({ outcome: 'focused', exitCode: 0, hubVersion: '0.3.0', precision: 'window', message: 'Ducky Games is open in another window.' });
    expect(handler.calls).toEqual(['focus:shell:sess-9']);
    expect(rec).toEqual({ windows: 0, here: 0, claims: [] });
  });

  it('starts a game in a running hub with open', async () => {
    const h = (home = await makeTempHome());
    const handler = fakeHandler();
    await hub(h, handler);
    const r = await runOpenFlow(args({ game: 'snake' }), deps(h));
    expect(r).toMatchObject({ outcome: 'focused', message: 'Ducky Games: snake is starting in the hub window.' });
    expect(handler.calls).toEqual(['open:snake']);
  });

  it('opens a window when no hub runs, waits for it, and leaves no claim behind', async () => {
    const h = (home = await makeTempHome());
    const handler = fakeHandler();
    const rec = { windows: 0, here: 0, claims: [] as ClaimOutcome[] };
    const r = await runOpenFlow(
      args({ game: 'snake' }),
      deps(
        h,
        {
          openWindow: async (): Promise<WindowOpened> => {
            rec.windows++;
            // The "window" starts the hub a moment later.
            setTimeout(() => void hub(h, handler), 150);
            return { ok: true, adapter: 'fixture' };
          },
        },
        rec,
      ),
    );
    expect(r).toMatchObject({ outcome: 'launched', exitCode: 0, message: 'Ducky Games: snake is starting in the hub window.' });
    expect(r.steps).toEqual(expect.arrayContaining(['connect', 'claim', 'window', 'window:fixture', 'wait:launched', 'open']));
    expect(rec.windows).toBe(1);
    expect(rec.claims[0]?.won).toBe(true);
    expect(handler.calls).toEqual(['open:snake']);
    expect(await readLaunchClaim(h.paths.launchLock)).toBeUndefined();
  });

  it('tells an agent caller what to do when no window can open (never runs inline without a terminal)', async () => {
    const h = (home = await makeTempHome());
    const rec = { windows: 0, here: 0, claims: [] as ClaimOutcome[] };
    const r = await runOpenFlow(args({ from: 'claude' }), deps(h, {}, rec));
    expect(r).toMatchObject({ outcome: 'failed', exitCode: 1, message: OPEN_NO_TERMINAL_MESSAGE });
    expect(rec).toMatchObject({ windows: 1, here: 0 });
    expect(await readLaunchClaim(h.paths.launchLock)).toBeUndefined();
  });

  it('runs the hub here when no window opens in a terminal, or when asked, or over SSH', async () => {
    const h = (home = await makeTempHome());
    const rec = { windows: 0, here: 0, claims: [] as ClaimOutcome[] };
    const a = await runOpenFlow(args(), deps(h, { interactive: true, runHere: async () => (rec.here++, 0) }, rec));
    expect(a).toMatchObject({ outcome: 'ran-here', exitCode: 0, message: 'Ducky Games closed.' });
    expect(rec).toMatchObject({ windows: 1, here: 1 });
    const b = await runOpenFlow(args({ here: true }), deps(h, { interactive: true, runHere: async () => 3 }, rec));
    expect(b).toMatchObject({ outcome: 'failed', exitCode: 3 });
    expect(rec.windows).toBe(1);
    const c = await runOpenFlow(args(), deps(h, { interactive: true, remote: true, runHere: async () => 0 }, rec));
    expect(c.steps).toContain('here:remote');
    expect(rec.windows).toBe(1);
    const d = await runOpenFlow(args(), deps(h, { interactive: true, runHere: async () => Promise.reject(new Error('spawn failed')) }, rec));
    expect(d).toMatchObject({ outcome: 'failed', exitCode: 1 });
  });

  it('waits for the window of another launcher instead of opening a second one', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    // Someone else holds the claim and is opening the hub.
    await claimLaunch(h.paths.launchLock, { pid: process.ppid, now: Date.now });
    const handler = fakeHandler();
    setTimeout(() => void hub(h, handler), 200);
    const rec = { windows: 0, here: 0, claims: [] as ClaimOutcome[] };
    const r = await runOpenFlow(args(), deps(h, {}, rec));
    expect(r).toMatchObject({ outcome: 'focused', exitCode: 0 });
    expect(r.steps).toContain('wait:other-launcher');
    expect(rec.windows).toBe(0);
    expect(rec.claims[0]).toMatchObject({ won: false, reason: 'held' });
  });

  it('opens no window when a hub binds right after the claim is won', async () => {
    const h = (home = await makeTempHome());
    const handler = fakeHandler();
    const rec = { windows: 0, here: 0, claims: [] as ClaimOutcome[] };
    const base = deps(h, {}, rec);
    const r = await runOpenFlow(
      args(),
      deps(
        h,
        {
          claim: async () => {
            const c = await base.claim();
            await hub(h, handler); // another hub (a restart, an old launcher) binds now
            return c;
          },
        },
        rec,
      ),
    );
    expect(r).toMatchObject({ outcome: 'focused' });
    expect(rec.windows).toBe(0);
    expect(await readLaunchClaim(h.paths.launchLock)).toBeUndefined();
  });

  it('goes on without a claim when it cannot take one', async () => {
    const h = (home = await makeTempHome());
    const rec = { windows: 0, here: 0, claims: [] as ClaimOutcome[] };
    const logs: string[] = [];
    const r = await runOpenFlow(args(), deps(h, { claim: async () => ({ won: false, reason: 'error', detail: 'EACCES' }), log: (m) => logs.push(m) }, rec));
    expect(r.outcome).toBe('failed');
    expect(rec.windows).toBe(1);
    expect(logs.join('\n')).toMatch(/launch claim failed \(EACCES\)/);
  });

  it('restarts an older idle hub, then focuses the new one', async () => {
    const h = (home = await makeTempHome());
    const old = fakeHandler('0.3.0');
    const fresh = fakeHandler('0.4.0');
    await hub(h, old, (reason, server) => {
      void server.close(reason).then(() => setTimeout(() => void hub(h, fresh), 100));
    });
    const order: string[] = [];
    const seen = old.calls;
    const r = await runOpenFlow(
      args(),
      deps(h, {
        version: '0.4.0',
        // The launcher is rewritten for this ducky before the old hub is asked to restart (so it
        // comes back as 0.4.0, not as the old command the launcher still named).
        prepareRestart: async () => void order.push(`prepare after ${seen.join(',')}`),
      }),
    );
    expect(r).toMatchObject({ outcome: 'focused', hubVersion: '0.4.0' });
    expect(r.steps).toEqual(expect.arrayContaining(['restart', 'wait:restart', 'focus']));
    expect(old.calls).toEqual(['focus:shell', 'restart']);
    expect(fresh.calls).toEqual(['focus:shell']);
    expect(order).toEqual(['prepare after focus:shell']);
  });

  it('still restarts when rewriting the launcher fails (logged)', async () => {
    const h = (home = await makeTempHome());
    const old = fakeHandler('0.3.0');
    const fresh = fakeHandler('0.4.0');
    await hub(h, old, (reason, server) => {
      void server.close(reason).then(() => setTimeout(() => void hub(h, fresh), 100));
    });
    const logs: string[] = [];
    const r = await runOpenFlow(args(), deps(h, { version: '0.4.0', log: (m) => void logs.push(m), prepareRestart: async () => Promise.reject(new Error('EROFS')) }));
    expect(r).toMatchObject({ outcome: 'focused', hubVersion: '0.4.0' });
    expect(old.calls).toEqual(['focus:shell', 'restart']);
    expect(logs.join('\n')).toMatch(/could not refresh the launcher before the restart \(EROFS\)/);
  });

  it('leaves an older hub running a game alone and says it updates later', async () => {
    const h = (home = await makeTempHome());
    const old = fakeHandler('0.3.0', {
      restart: () => {
        throw new HubOpError('busy', 'a game is live');
      },
    });
    old.game = { status: 'running', gameId: 'snake', runtime: 'engine' };
    await hub(h, old);
    const r = await runOpenFlow(args(), deps(h, { version: '0.4.0' }));
    expect(r).toMatchObject({ outcome: 'focused', hubOutdated: true, hubVersion: '0.3.0' });
    expect(r.message).toMatch(/older than this ducky/);
    expect(old.calls).toEqual(['focus:shell']);
  });

  it('never restarts a newer hub', async () => {
    const h = (home = await makeTempHome());
    const newer = fakeHandler('0.5.0');
    await hub(h, newer);
    const r = await runOpenFlow(args(), deps(h, { version: '0.4.0' }));
    expect(r).toMatchObject({ outcome: 'focused', hubVersion: '0.5.0' });
    expect(newer.calls).toEqual(['focus:shell']);
  });

  it('gives up on a window that never answers, then falls back', async () => {
    const h = (home = await makeTempHome());
    const rec = { windows: 0, here: 0, claims: [] as ClaimOutcome[] };
    const r = await runOpenFlow(args(), deps(h, { ...virtualClock(), openWindow: async () => (rec.windows++, { ok: true, adapter: 'nowhere' }) }, rec));
    expect(r).toMatchObject({ outcome: 'failed', message: OPEN_NO_TERMINAL_MESSAGE });
    expect(r.steps).toEqual(expect.arrayContaining(['window:nowhere', 'wait:launched', 'timeout']));
    expect(OPEN_TIMINGS.windowWaitMs).toBeGreaterThan(1000);
    expect(await readLaunchClaim(h.paths.launchLock)).toBeUndefined();
  });

  it('cleans what a window adapter reports and survives one that throws', async () => {
    const h = (home = await makeTempHome());
    const r = await runOpenFlow(args(), deps(h, { openWindow: async () => ({ ok: false, reason: 'bad\u001b]0;title\u0007 adapter' }) }));
    expect(r.steps.join(' ')).not.toMatch(/[\u0000-\u001f]/);
    const t = await runOpenFlow(
      args(),
      deps(h, {
        openWindow: async () => {
          throw new TypeError('boom');
        },
      }),
    );
    expect(t.steps).toContain('window-failed:TypeError');
  });

  // RT-03: a loose run/ of our own (0777 after a backup restore) failed every open with "belongs to
  // someone else". It is tightened and the normal path runs; a symlink still stops at once.
  it.skipIf(!posix)('tightens a loose socket directory of ours and goes on to the normal launch path', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    await chmod(h.paths.run, 0o777);
    const rec = { windows: 0, here: 0, claims: [] as ClaimOutcome[] };
    const r = await runOpenFlow(args(), deps(h, {}, rec));
    expect(r.steps.slice(0, 3)).toEqual(['connect', 'claim', 'window']);
    expect(r.message).not.toMatch(/someone else/);
    expect(rec.windows).toBe(1);
    expect((await stat(h.paths.run)).mode & 0o777).toBe(0o700);
  });

  it.skipIf(!posix)('stops at once when the socket directory is a symbolic link', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    const real = join(h.dir, 'elsewhere');
    await mkdir(real);
    await rm(h.paths.run, { recursive: true });
    await symlink(real, h.paths.run);
    const rec = { windows: 0, here: 0, claims: [] as ClaimOutcome[] };
    const r = await runOpenFlow(args(), deps(h, {}, rec));
    expect(r).toMatchObject({ outcome: 'failed', exitCode: 1 });
    expect(r.message).toMatch(/belongs to someone else \(permission denied\)/);
    expect(rec.windows + rec.claims.length).toBe(0);
  });
});

// RT-11: the launch claim under contention, with the real claim file.
describe('runOpenFlow under contention', () => {
  it('5 concurrent clients without a terminal and with no adapter all finish in under a second', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    const recs = Array.from({ length: 5 }, () => ({ windows: 0, here: 0, claims: [] as ClaimOutcome[] }));
    const started = Date.now();
    const results = await Promise.all(recs.map((rec) => runOpenFlow(args({ from: 'codex' }), deps(h, { interactive: false }, rec))));
    expect(Date.now() - started).toBeLessThan(1000);
    for (const r of results) expect(r).toMatchObject({ outcome: 'failed', exitCode: 1, message: OPEN_NO_TERMINAL_MESSAGE });
    expect(recs.reduce((n, r) => n + r.here, 0)).toBe(0);
    expect(await readLaunchClaim(h.paths.launchLock)).toBeUndefined();
  });

  it('a second open while the first runs the hub here (before it binds) waits for that hub instead of launching another', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    const recB = { windows: 0, here: 0, claims: [] as ClaimOutcome[] };
    let second: Promise<Awaited<ReturnType<typeof runOpenFlow>>> | undefined;
    const first = runOpenFlow(
      args(),
      deps(h, {
        interactive: true,
        openWindow: async () => ({ ok: false, reason: 'no-adapters' }),
        runHere: async () => {
          // The inline hub is starting: another `ducky open` arrives before it has bound.
          second = runOpenFlow(args(), deps(h, { interactive: true }, recB));
          await new Promise((r) => setTimeout(r, 150));
          await hub(h);
          await second;
          return 0;
        },
      }),
    );
    expect((await first).outcome).toBe('ran-here');
    const b = await second!;
    expect(b.outcome).toBe('focused');
    expect(recB.windows + recB.here).toBe(0);
  });
});
