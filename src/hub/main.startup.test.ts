// runHubMain's startup and exit paths without a pty: a fake TermIO and a fake process (signals and
// the crash monitor go to it, never to the test runner). Each test names the revert it catches.
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { CommandContext } from '../commands/io.js';
import type { TerminalProfile, TermIO } from '../engine/contracts/index.js';
import type { ProcessLike } from '../engine/term/index.js';
import { openTerminal } from '../engine/term/index.js';
import { createRegistry } from '../engine/util/index.js';
import type { CommandRunner } from './contracts/index.js';
import { HUB_DUPLICATE_EXIT_CODE } from './contracts/ipc.js';
import { createFakeWindowRunner } from './fake-runner.js';
import { currentUid, ensureHome, pathsFor } from './home/index.js';
import { startHubServer } from './ipc/index.js';
import { fakeHandler, makeTempHome } from './ipc/testing/helpers.js';
import { createPlayClock, hubTerminalOptions, runHubMain } from './main.js';
import { createHubRegistries } from './registries.js';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

/** A process stand-in: listeners are kept, `emit` delivers a signal or a crash. */
class FakeProcess extends EventEmitter implements ProcessLike {
  readonly pid = 4242;
  readonly platform = process.platform;
  /** Called with every event a listener is added for. */
  onListen: (event: string) => void = () => undefined;
  override on(event: string, listener: (...args: unknown[]) => void): this {
    super.on(event, listener);
    this.onListen(event);
    return this;
  }
  kill(): boolean {
    return true;
  }
}

interface FakeTerm {
  readonly io: TermIO;
  readonly writes: string[];
  rawCalls: number;
}

function fakeTerm(env: Record<string, string | undefined>, rawFails = true, hooks: { onRaw?: () => void } = {}): FakeTerm {
  const t: FakeTerm = {
    writes: [],
    rawCalls: 0,
    io: undefined as never,
  };
  (t as { io: TermIO }).io = {
    isTTY: true,
    platform: process.platform,
    env,
    outFd: 1,
    vtInput: true,
    size: () => ({ width: 80, height: 24 }),
    write: (b) => void t.writes.push(typeof b === 'string' ? b : Buffer.from(b).toString('latin1')),
    onData: () => () => undefined,
    onResize: () => () => undefined,
    setRawMode: () => {
      t.rawCalls++;
      hooks.onRaw?.();
      if (rawFails) throw Object.assign(new Error('setRawMode EIO'), { code: 'EIO' });
    },
  };
  return t;
}

function tempHome(): { home: string; env: Record<string, string | undefined>; paths: ReturnType<typeof pathsFor> } {
  const home = mkdtempSync(join(tmpdir(), 'sudocade-main-'));
  dirs.push(home);
  const env = { SUDOCADE_HOME: home, HOME: home, SUDOCADE_NO_WINDOWS: '1', PATH: process.env.PATH };
  const uid = currentUid();
  return { home, env, paths: pathsFor({ env, platform: process.platform, ...(uid !== undefined ? { uid } : {}) }) };
}

function context(env: Record<string, string | undefined>, home: string, errors: string[]): CommandContext {
  return { env, platform: process.platform, cwd: home, self: [], version: '9.9.9', io: { out: () => undefined, err: (l) => void errors.push(l) } };
}

describe.skipIf(process.platform === 'win32')('runHubMain startup', () => {
  // RT-02 (DEC-22): catches a revert of the passive-terminal refusal (the hub then bound a socket,
  // went raw and painted a frame on a terminal that can show none of it).
  it('refuses TERM=dumb and CI with one plain line, before binding or touching the terminal', async () => {
    for (const [extra, line] of [
      [{ TERM: 'dumb' }, 'Sudocade needs a full terminal (TERM=dumb). Try `sudocade list` or `sudocade status`.'],
      [{ CI: 'true' }, 'Sudocade needs an interactive terminal (CI is set). Try `sudocade list` or `sudocade status`.'],
    ] as const) {
      const t = tempHome();
      const env = { ...t.env, ...extra };
      const term = fakeTerm(env);
      const errors: string[] = [];
      expect(await runHubMain({ window: false } as never, context(env, t.home, errors), { io: term.io, runner: createFakeWindowRunner(), writer: 'inline', process: new FakeProcess() })).toBe(1);
      expect(errors).toEqual([line]);
      expect(term.rawCalls).toBe(0);
      expect(term.writes).toEqual([]);
      expect(existsSync(t.paths.hubInfo)).toBe(false);
    }
  });

  // RT-01: catches a revert of the early signal listeners / the `closing()` checks: a signal before
  // the terminal is opened must end the hub with 128+n without ever touching the terminal.
  it('a signal between the bind and the terminal ends the hub cleanly (143) without touching the terminal', async () => {
    const t = tempHome();
    const term = fakeTerm(t.env);
    const proc = new FakeProcess();
    let sent = false;
    proc.onListen = (event) => {
      // The moment the hub listens for SIGTERM (before its bind), the signal arrives.
      if (event === 'SIGTERM' && !sent) {
        sent = true;
        queueMicrotask(() => proc.emit('SIGTERM'));
      }
    };
    const errors: string[] = [];
    expect(await runHubMain({ window: false } as never, context(t.env, t.home, errors), { io: term.io, runner: createFakeWindowRunner(), writer: 'inline', process: proc })).toBe(143);
    expect(term.rawCalls).toBe(0);
    expect(term.writes).toEqual([]);
    expect(existsSync(t.paths.hubInfo)).toBe(false);
    expect(existsSync(t.paths.endpoint.path)).toBe(false);
    const log = readFileSync(t.paths.hubLog, 'utf8');
    expect(log).toContain('closing (signal SIGTERM)');
    expect(log).toContain('hub stopped {"code":143}');
    // Every listener it added is gone again.
    expect(proc.listenerCount('SIGTERM') + proc.listenerCount('SIGINT') + proc.listenerCount('uncaughtExceptionMonitor')).toBe(0);
  }, 30_000);

  // RT-14: catches a revert of the synchronous crash line (the async queue never reaches the disk).
  it('a crash writes one synchronous, redacted `hub crashed:` line to the log', async () => {
    const t = tempHome();
    const proc = new FakeProcess();
    let onDiskAtOnce: string | undefined;
    const term = fakeTerm(t.env, true, {
      onRaw: () => {
        if (onDiskAtOnce !== undefined) return;
        proc.emit('uncaughtExceptionMonitor', new Error('boom with token=abc123secret and sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA'), 'uncaughtException');
        // Synchronous: on disk before anything else runs (the process would be gone next).
        onDiskAtOnce = readFileSync(t.paths.hubLog, 'utf8');
      },
    });
    expect(await runHubMain({ window: false } as never, context(t.env, t.home, []), { io: term.io, runner: createFakeWindowRunner(), writer: 'inline', process: proc })).toBe(1);
    const crash = (onDiskAtOnce ?? '').split('\n').find((l) => l.includes('hub crashed:'));
    expect(crash).toMatch(/ERROR hub crashed: Error: boom with token=/);
    expect(crash).not.toContain('abc123secret');
    expect(crash).not.toContain('sk-ant-api03-AAAA');
    expect(Buffer.byteLength(crash!)).toBeLessThanOrEqual(4096);
  }, 30_000);

  // RT-23: catches a revert that awaits resolveSelfTarget (`ps`, osascript) before the bind: the
  // first command the window chain runs must find the hub already bound.
  it('binds the socket before it resolves its own window (ps and osascript never delay the bind)', async () => {
    const t = tempHome();
    const term = fakeTerm(t.env);
    let boundAtFirstCommand: boolean | undefined;
    const fake = createFakeWindowRunner();
    const runner: CommandRunner = {
      ...fake,
      run: (argv, opts) => {
        boundAtFirstCommand ??= existsSync(t.paths.hubInfo);
        return fake.run(argv, opts);
      },
    };
    await runHubMain({ window: false } as never, context(t.env, t.home, []), { io: term.io, runner, writer: 'inline', process: new FakeProcess() });
    expect(boundAtFirstCommand).toBe(true);
  }, 30_000);

  // RT-18 and RT-09: catches a revert of the start-up housekeeping (leftovers of writers killed
  // mid-write in sessions/, store/, saves/; raise requests nobody picked up).
  it('removes old atomic-write leftovers and expired raise requests at start, keeping fresh ones', async () => {
    const t = tempHome();
    const old = (Date.now() - 10 * 60_000) / 1000;
    const planted: Record<string, { readonly path: string; readonly stays: boolean }> = {};
    for (const key of ['sessions', 'store', 'saves', 'raise'] as const) {
      const dir = t.paths[key];
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stale = join(dir, '.x.json.123.abc.tmp');
      const fresh = join(dir, '.y.json.456.def.tmp');
      writeFileSync(stale, '{');
      writeFileSync(fresh, '{');
      utimesSync(stale, old, old);
      planted[`${key}-stale`] = { path: stale, stays: false };
      planted[`${key}-fresh`] = { path: fresh, stays: true };
    }
    const expired = join(t.paths.raise, 'claude-abc.json');
    writeFileSync(expired, JSON.stringify({ v: 1, agent: 'claude', id: 'abc', at: Date.now() - 24 * 3600_000, nonce: 'n' }));
    planted['raise-expired'] = { path: expired, stays: false };
    const term = fakeTerm(t.env);
    await runHubMain({ window: false } as never, context(t.env, t.home, []), { io: term.io, runner: createFakeWindowRunner(), writer: 'inline', process: new FakeProcess() });
    for (const [name, p] of Object.entries(planted)) expect(existsSync(p.path), name).toBe(p.stays);
  }, 30_000);
});

// Gate §11 O9: a hub had left the alternate screen and was still a process 10 s later. Everything
// after the terminal restore (the socket, the session registry, the stores, the log) was awaited
// with no limit, so one step that waited kept the hub, and the backstop only starts once
// runHubMain has returned.
describe.skipIf(process.platform === 'win32')('runHubMain exit: the work after the terminal restore has a time limit', () => {
  it('returns although a session source never finishes stopping, and the log names the step', async () => {
    const t = tempHome();
    const term = fakeTerm(t.env);
    const registries = createHubRegistries();
    let stopCalled = false;
    registries.sessionSources.register({
      id: 'test.stuck',
      label: 'A source whose stop never ends',
      agents: ['claude'],
      start: async () => ({
        refresh: async () => undefined,
        // What a write that waits for the disk looks like from here: a promise that stays open.
        stop: () => {
          stopCalled = true;
          return new Promise<void>(() => undefined);
        },
      }),
    });
    const errors: string[] = [];
    const t0 = performance.now();
    // The terminal cannot be opened (raw mode fails), so the hub goes straight to its exit path.
    const code = await runHubMain({ window: false } as never, context(t.env, t.home, errors), { io: term.io, runner: createFakeWindowRunner(), writer: 'inline', process: new FakeProcess(), registries, exitDrainMs: 300 });
    const took = performance.now() - t0;
    expect(code).toBe(1);
    expect(stopCalled).toBe(true);
    expect(took).toBeLessThan(5_000);
    // The socket went first, as always: a new hub can start while this one is still leaving.
    expect(existsSync(t.paths.hubInfo)).toBe(false);
    expect(existsSync(t.paths.endpoint.path)).toBe(false);
    const log = readFileSync(t.paths.hubLog, 'utf8');
    expect(log).toMatch(/WARN\s+exit waited \d+ ms: ipc \d+ ms, sessions gave up \(limit 300 ms\); not waited for: [a-z, ]*settings[a-z, ]*library[a-z, ]*/);
    expect(log).toContain('hub stopped {"code":1}');
  }, 20_000);

  it('a normal exit is not slowed and says nothing about waiting', async () => {
    const t = tempHome();
    const term = fakeTerm(t.env);
    const t0 = performance.now();
    expect(await runHubMain({ window: false } as never, context(t.env, t.home, []), { io: term.io, runner: createFakeWindowRunner(), writer: 'inline', process: new FakeProcess() })).toBe(1);
    expect(performance.now() - t0).toBeLessThan(2_000);
    const log = readFileSync(t.paths.hubLog, 'utf8');
    expect(log).not.toContain('exit waited');
    expect(log).toContain('hub stopped {"code":1}');
  }, 20_000);
});

// RT-11: catches a revert to exit 0 for a hand-over, which `sudocade open` then reported as "closed".
describe.skipIf(process.platform === 'win32')('a hub that finds another one running', () => {
  it(`exits ${HUB_DUPLICATE_EXIT_CODE} after handing it the request (0 in its own window)`, async () => {
    const h = await makeTempHome('sudocade-dup-');
    await ensureHome(h.paths, h.owner);
    const handler = fakeHandler('9.9.9');
    const r = await startHubServer({ paths: h.paths, platform: process.platform, version: '9.9.9', handler, ...(h.owner.uid !== undefined ? { uid: h.owner.uid } : {}) });
    if (r.kind !== 'started') throw new Error(r.kind);
    try {
      const env = { ...h.env, HOME: h.dir, SUDOCADE_NO_WINDOWS: '1', PATH: process.env.PATH };
      for (const [window, code] of [[false, HUB_DUPLICATE_EXIT_CODE], [true, 0]] as const) {
        const term = fakeTerm(env, false);
        const proc = new FakeProcess();
        expect(await runHubMain({ window, from: 'shell' } as never, context(env, h.dir, []), { io: term.io, runner: createFakeWindowRunner(), writer: 'inline', process: proc })).toBe(code);
        expect(term.rawCalls).toBe(0);
        expect(proc.eventNames()).toEqual([]);
      }
    } finally {
      await r.server.close();
      await h.cleanup();
    }
  }, 30_000);
});

// RT-22: catches a revert to openTerminal without `profiles` (a plug-in profile then changed nothing).
describe('hubTerminalOptions', () => {
  it('hands the registry\'s terminal profiles to the session, so a registered profile names the terminal', async () => {
    const registries = createHubRegistries();
    const profile: TerminalProfile = {
      id: 'duckterm',
      quirks: Object.freeze({}) as TerminalProfile['quirks'],
      matches: (_identity, env) => env.TERM_PROGRAM === 'DuckTerm',
    } as TerminalProfile;
    registries.terminals.register(profile);
    const options = hubTerminalOptions({ registries, clock: { now: () => 0, at: () => () => undefined } as never, log: () => undefined, onSignal: () => true });
    expect(options.profiles).toContain(profile);
    const io: TermIO = { isTTY: true, platform: 'linux', env: { TERM: 'xterm-256color', TERM_PROGRAM: 'DuckTerm' }, outFd: 1, vtInput: true, size: () => ({ width: 80, height: 24 }), write: () => undefined, onData: () => () => undefined, onResize: () => () => undefined, setRawMode: () => undefined };
    const session = await openTerminal(io, { ...options, process: null, cache: null, source: 'env' });
    try {
      expect(session.profile?.id).toBe('duckterm');
    } finally {
      session.restoreNow();
    }
    // And the default registry list is what a plain hub uses (built-ins only).
    expect(hubTerminalOptions({ registries: { terminals: createRegistry<TerminalProfile>('t', (p) => p.id) }, clock: { now: () => 0 } as never, log: () => undefined, onSignal: () => true }).profiles).toEqual([]);
  });
});

// RT-10: catches a revert to wall-clock play time (`now - startedAt`), which counted pauses.
describe('createPlayClock', () => {
  it('counts only running time, and starts again for a new game', () => {
    let now = 1_000;
    const clock = createPlayClock(() => now);
    const running = { status: 'running', gameId: 'cloud-hopper', runtime: 'engine', startedAt: 1_000 } as const;
    clock.onSlot(running);
    now += 3_000;
    clock.onSlot({ ...running, status: 'paused', pausedBy: 'menu', menuOpen: true });
    now += 10_000;
    expect(clock.playedMs()).toBe(3_000);
    clock.onSlot(running);
    now += 2_000;
    expect(clock.playedMs()).toBe(5_000);
    clock.onSlot({ status: 'running', gameId: 'snake', runtime: 'engine', startedAt: now });
    now += 500;
    expect(clock.playedMs()).toBe(500);
    clock.onSlot({ status: 'idle' });
    expect(clock.playedMs()).toBe(0);
  });
});
