import { afterEach, describe, expect, it, vi } from 'vitest';
import { processSignalGuard, guardedSignals, type SignalTarget } from './node.js';
import { CLASSIC_CONT_RETRY_MS, CLASSIC_ENV, CLASSIC_KILL_GRACE_MS, ClassicRunner, classicArgv, sanitize, stderrDetail, type ClassicChild, type ClassicDeps, type ClassicHost, type ClassicOutcome } from './runner.js';

/** A child whose exit the test decides. */
function fakeChild(): ClassicChild & { finish(code: number | null, signal?: string | null): void; fail(e: Error): void; killed: string[]; stderr: string } {
  let resolve!: (v: { code: number | null; signal: string | null }) => void;
  let reject!: (e: Error) => void;
  const exited = new Promise<{ code: number | null; signal: string | null }>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const child = {
    exited,
    killed: [] as string[],
    stderr: '',
    stderrTail: () => child.stderr,
    kill: (signal?: string) => void child.killed.push(signal ?? 'SIGTERM'),
    finish: (code: number | null, signal: string | null = null) => resolve({ code, signal }),
    fail: (e: Error) => reject(e),
  };
  return child;
}

function setup(opts: { spawnThrows?: boolean; quiesce?: Promise<void> } = {}) {
  const log: string[] = [];
  const child = fakeChild();
  const exitHooks: (() => void)[] = [];
  /** What the guard tells the runner about signals the hub receives while held (a fake Ctrl+Z). */
  let heard: ((signal: string) => void) | undefined;
  let spawned: { argv: readonly string[]; env: Readonly<Record<string, string | undefined>>; cwd: string } | undefined;
  const host: ClassicHost = {
    terminal: { suspend: () => void log.push('suspend'), resume: () => void log.push('resume') },
    stdin: { pause: () => void log.push('stdin.pause'), resume: () => void log.push('stdin.resume') },
    quiesce: async () => {
      log.push('quiesce');
      await opts.quiesce;
    },
    afterResume: (o: ClassicOutcome) => void log.push(`afterResume:${o.kind}`),
    writeRaw: (t) => void log.push(`write:${t}`),
  };
  const deps: ClassicDeps = {
    spawn: (argv, env, cwd) => {
      if (opts.spawnThrows) throw new Error('ENOENT');
      spawned = { argv, env, cwd };
      log.push('spawn');
      return child;
    },
    signals: {
      hold: (onSignal) => {
        heard = onSignal;
        log.push('guard.on');
        // restore: false (the hub is closing): the guard is dropped, the hub's handlers not re-added.
        return (o) => void log.push(o?.restore === false ? 'guard.drop' : 'guard.off');
      },
    },
    onHubExit: (hook) => {
      exitHooks.push(hook);
      return () => void exitHooks.splice(exitHooks.indexOf(hook), 1);
    },
    teardown: 'TEARDOWN',
  };
  return { log, child, host, deps, exitHooks, spawned: () => spawned, signal: (sig: string) => heard?.(sig), runner: new ClassicRunner(host, deps) };
}

const LAUNCH = { legacyId: 'snake', self: ['/usr/bin/node', '/app/dist/main.js'], env: { HOME: '/h' }, cwd: '/w', title: 'Snake' };

/** Lets pending microtasks (the runner's awaits) run. */
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('ClassicRunner', () => {
  it('hands the terminal over in order and takes it back after a clean exit', async () => {
    const t = setup();
    const done = t.runner.run(LAUNCH);
    await tick();
    expect(t.runner.running).toBe('snake');
    expect(t.log).toEqual(['quiesce', 'suspend', 'stdin.pause', 'guard.on', 'spawn']);
    expect(t.spawned()).toEqual({ argv: ['/usr/bin/node', '/app/dist/main.js', 'classic', 'snake'], env: { HOME: '/h', [CLASSIC_ENV]: '1' }, cwd: '/w' });
    t.child.finish(0);
    expect(await done).toEqual({ kind: 'exited' });
    expect(t.log.slice(5)).toEqual(['guard.off', 'stdin.resume', 'resume', 'afterResume:exited']);
    expect(t.runner.running).toBeUndefined();
    expect(t.exitHooks).toHaveLength(0);
  });

  it('reports a crash with the stderr tail, and resets the terminal before resuming', async () => {
    const t = setup();
    const done = t.runner.run(LAUNCH);
    await tick();
    t.child.stderr = 'boom\n\x1b[31mTypeError: x is not a function\x1b[0m\n    at Game (Snake.tsx:1)\n';
    t.child.finish(1);
    const out = await done;
    expect(out).toMatchObject({ kind: 'failed', code: 1, signal: null, message: 'Snake quit unexpectedly (exit code 1).' });
    expect(out.kind === 'failed' && out.detail).toContain('TypeError: x is not a function');
    expect(out.kind === 'failed' && out.detail).not.toContain('\x1b');
    expect(t.log.slice(5)).toEqual(['guard.off', 'write:TEARDOWN', 'stdin.resume', 'resume', 'afterResume:failed']);
  });

  it('names the signal that killed the child', async () => {
    const t = setup();
    const done = t.runner.run(LAUNCH);
    await tick();
    t.child.finish(null, 'SIGKILL');
    expect(await done).toMatchObject({ kind: 'failed', signal: 'SIGKILL', message: 'Snake was stopped by SIGKILL.' });
  });

  it('gets the terminal back when the child cannot start', async () => {
    const t = setup({ spawnThrows: true });
    const out = await t.runner.run(LAUNCH);
    expect(out).toMatchObject({ kind: 'spawn-error', message: 'Snake could not start: ENOENT' });
    expect(t.log).toEqual(['quiesce', 'suspend', 'stdin.pause', 'guard.on', 'guard.off', 'write:TEARDOWN', 'stdin.resume', 'resume', 'afterResume:spawn-error']);
    const t2 = setup();
    const done = t2.runner.run(LAUNCH);
    await tick();
    t2.child.fail(new Error('EACCES'));
    expect(await done).toMatchObject({ kind: 'spawn-error', message: 'Snake could not start: EACCES' });
    expect(t2.log.at(-1)).toBe('afterResume:spawn-error');
  });

  it('never rejects when a host step fails, and still repaints', async () => {
    const t = setup();
    const host: ClassicHost = { ...t.host, terminal: { suspend: () => { throw new Error('EIO'); }, resume: () => void t.log.push('resume') } };
    const out = await new ClassicRunner(host, t.deps).run(LAUNCH);
    expect(out).toMatchObject({ kind: 'spawn-error', message: 'Snake could not start: EIO' });
    expect(t.log).toEqual(['quiesce', 'afterResume:spawn-error']);
  });

  it('runs one classic game at a time', async () => {
    const t = setup();
    const first = t.runner.run(LAUNCH);
    await tick();
    expect(await t.runner.run({ ...LAUNCH, legacyId: 'tetris' })).toEqual({ kind: 'busy', message: 'snake is already running.' });
    t.child.finish(0);
    await first;
  });

  it('kills the child if the hub exits under it', async () => {
    const t = setup();
    const done = t.runner.run(LAUNCH);
    await tick();
    expect(t.exitHooks).toHaveLength(1);
    t.exitHooks[0]!();
    // SIGCONT first: a child stopped by Ctrl+Z only dies once it runs again.
    expect(t.child.killed).toEqual(['SIGCONT', 'SIGTERM']);
    t.child.finish(null, 'SIGTERM');
    await done;
  });

  describe('Ctrl+Z while the child runs (regression: the hub waited forever on a stopped child)', () => {
    afterEach(() => void vi.useRealTimers());

    it('answers SIGTSTP with SIGCONT to the child, now and once more a moment later', async () => {
      vi.useFakeTimers();
      const t = setup();
      const done = t.runner.run(LAUNCH);
      await vi.advanceTimersByTimeAsync(0);
      t.signal('SIGTSTP');
      expect(t.child.killed).toEqual(['SIGCONT']);
      await vi.advanceTimersByTimeAsync(CLASSIC_CONT_RETRY_MS);
      expect(t.child.killed).toEqual(['SIGCONT', 'SIGCONT']);
      // Ctrl+C and Ctrl+\ are the child's business: the hub sends nothing.
      t.signal('SIGINT');
      t.signal('SIGQUIT');
      expect(t.child.killed).toEqual(['SIGCONT', 'SIGCONT']);
      t.child.finish(0);
      expect(await done).toEqual({ kind: 'exited' });
    });

    it('does not signal a child that already exited', async () => {
      vi.useFakeTimers();
      const t = setup();
      const done = t.runner.run(LAUNCH);
      await vi.advanceTimersByTimeAsync(0);
      t.signal('SIGTSTP');
      t.child.finish(0);
      await done;
      await vi.advanceTimersByTimeAsync(CLASSIC_CONT_RETRY_MS * 2);
      expect(t.child.killed).toEqual(['SIGCONT']);
      t.signal('SIGTSTP');
      expect(t.child.killed).toEqual(['SIGCONT']);
    });
  });

  describe('close() (the hub is ending)', () => {
    afterEach(() => void vi.useRealTimers());

    it('ends the child and does not hand the terminal back to the hub, which is going away', async () => {
      const t = setup();
      const done = t.runner.run(LAUNCH);
      await tick();
      const closing = t.runner.close();
      expect(t.child.killed).toEqual(['SIGCONT', 'SIGTERM']);
      t.child.finish(null, 'SIGTERM');
      await closing;
      expect(await done).toMatchObject({ kind: 'failed', signal: 'SIGTERM' });
      expect(t.log.slice(5)).toEqual(['guard.drop', 'write:TEARDOWN']);
      expect(t.runner.running).toBeUndefined();
      expect(await t.runner.run(LAUNCH)).toEqual({ kind: 'spawn-error', message: 'The hub is closing.' });
    });

    // CR-10: a classic child told to end exits 0 (or did: it now exits 128 + signal), sometimes with
    // its own restore still queued behind a frame and dropped by the exit. The runner wrote its
    // teardown only after an abnormal exit, and nothing repaints a closing hub: the terminal stayed
    // on the alternate screen with the cursor hidden.
    it('writes the defensive teardown on a closing hub even when the child reports a clean exit', async () => {
      const t = setup();
      const done = t.runner.run(LAUNCH);
      await tick();
      const closing = t.runner.close();
      t.child.finish(0);
      await closing;
      expect(await done).toEqual({ kind: 'exited' });
      expect(t.log.slice(5)).toEqual(['guard.drop', 'write:TEARDOWN']);
      // Not closing: a clean exit hands the terminal back and writes no teardown (the hub repaints).
      const open = setup();
      const ran = open.runner.run(LAUNCH);
      await tick();
      open.child.finish(0);
      await ran;
      expect(open.log.filter((l) => l.startsWith('write:'))).toEqual([]);
    });

    it('signals the child once: a second close() waits for the first and sends nothing', async () => {
      const t = setup();
      const done = t.runner.run(LAUNCH);
      await tick();
      const first = t.runner.close();
      const second = t.runner.close();
      expect(t.child.killed).toEqual(['SIGCONT', 'SIGTERM']);
      let secondDone = false;
      void second.then(() => (secondDone = true));
      await tick();
      // Still waiting for the child: the second call has not resolved early.
      expect(secondDone).toBe(false);
      t.child.finish(143);
      await Promise.all([first, second, done]);
      // A close after the child is gone signals nothing either.
      await t.runner.close();
      expect(t.child.killed).toEqual(['SIGCONT', 'SIGTERM']);
    });

    it('escalates to SIGKILL when the child ignores SIGTERM, and returns even if it never exits', async () => {
      vi.useFakeTimers();
      const t = setup();
      void t.runner.run(LAUNCH);
      await vi.advanceTimersByTimeAsync(0);
      let closed = false;
      void t.runner.close().then(() => (closed = true));
      await vi.advanceTimersByTimeAsync(CLASSIC_KILL_GRACE_MS - 1);
      expect(t.child.killed).toEqual(['SIGCONT', 'SIGTERM']);
      await vi.advanceTimersByTimeAsync(1);
      expect(t.child.killed).toEqual(['SIGCONT', 'SIGTERM', 'SIGKILL']);
      expect(closed).toBe(false);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(closed).toBe(true);
    });

    it('a close while the hub is still quiescing starts nothing and never suspends the terminal', async () => {
      let release!: () => void;
      const t = setup({ quiesce: new Promise((r) => (release = r)) });
      const done = t.runner.run(LAUNCH);
      await tick();
      const closing = t.runner.close();
      release();
      expect(await done).toMatchObject({ kind: 'spawn-error', message: 'The hub is closing.' });
      await closing;
      expect(t.log).toEqual(['quiesce']);
      expect(t.spawned()).toBeUndefined();
    });

    it('is a no-op with nothing running', async () => {
      const t = setup();
      await t.runner.close();
      expect(t.runner.closed).toBe(true);
      expect(t.log).toEqual([]);
    });
  });

  it('refuses bad ids and an empty self without touching the terminal', async () => {
    const t = setup();
    expect(await t.runner.run({ ...LAUNCH, legacyId: '../../etc' })).toMatchObject({ kind: 'spawn-error' });
    expect(await t.runner.run({ ...LAUNCH, self: [] })).toMatchObject({ kind: 'spawn-error' });
    expect(t.log).toEqual([]);
    expect(() => classicArgv(['node', 'main.js'], 'Snake')).toThrow(/bad game id/);
    expect(classicArgv(['node', 'main.js'], 'tic-tac-toe')).toEqual(['node', 'main.js', 'classic', 'tic-tac-toe']);
  });
});

describe('message helpers', () => {
  it('strips escape sequences and control characters', () => {
    expect(sanitize('a\x1b[1;31mb\x1b[0m\x07c\x1b]0;title\x07d\te\n')).toBe('abcd\te\n');
  });

  it('keeps the end of a long stderr', () => {
    const d = stderrDetail('x'.repeat(2000) + 'END');
    expect(d.endsWith('END')).toBe(true);
    expect(d.length).toBeLessThanOrEqual(600);
    expect(d.startsWith('…')).toBe(true);
  });
});

describe('process signal guard', () => {
  function fakeProcess(): SignalTarget & { map: Map<string, ((...a: unknown[]) => void)[]> } {
    const map = new Map<string, ((...a: unknown[]) => void)[]>();
    return {
      map,
      listeners: (s) => [...(map.get(s) ?? [])],
      removeAllListeners: (s) => void map.delete(s),
      on: (s, l) => void map.set(s, [...(map.get(s) ?? []), l]),
      removeListener: (s, l) => void map.set(s, (map.get(s) ?? []).filter((x) => x !== l)),
    };
  }

  it('sets the hub’s handlers aside while held and puts them back in order', () => {
    const p = fakeProcess();
    const a = (): void => undefined;
    const b = (): void => undefined;
    p.on('SIGINT', a);
    p.on('SIGINT', b);
    p.on('SIGTERM', a);
    const release = processSignalGuard(p, 'darwin').hold();
    expect(p.map.get('SIGINT')).toHaveLength(1);
    expect(p.map.get('SIGINT')![0]).not.toBe(a);
    expect(p.map.get('SIGQUIT')).toHaveLength(1);
    expect(p.map.get('SIGTERM')).toEqual([a]);
    release();
    release();
    expect(p.map.get('SIGINT')).toEqual([a, b]);
    expect(p.map.get('SIGQUIT')).toEqual([]);
  });

  it('a release with restore: false (the hub is closing) drops the guard without re-adding the hub’s handlers', () => {
    const p = fakeProcess();
    const a = (): void => undefined;
    p.on('SIGINT', a);
    const release = processSignalGuard(p, 'darwin').hold();
    release({ restore: false });
    expect(p.map.get('SIGINT')).toEqual([]);
    expect(p.map.get('SIGQUIT')).toEqual([]);
    expect(p.map.get('SIGTSTP')).toEqual([]);
  });

  it('tells onSignal about each guarded signal while held, and stops after the release', () => {
    const p = fakeProcess();
    const heard: string[] = [];
    const release = processSignalGuard(p, 'darwin').hold((sig) => {
      heard.push(sig);
      if (sig === 'SIGQUIT') throw new Error('listener failed');
    });
    for (const sig of ['SIGINT', 'SIGQUIT', 'SIGTSTP'] as const) for (const l of p.map.get(sig) ?? []) l(sig);
    expect(heard).toEqual(['SIGINT', 'SIGQUIT', 'SIGTSTP']);
    release();
    expect(p.map.get('SIGTSTP')).toEqual([]);
  });

  it('guards only SIGINT on Windows', () => {
    expect(guardedSignals('win32')).toEqual(['SIGINT']);
    expect(guardedSignals('linux')).toEqual(['SIGINT', 'SIGQUIT', 'SIGTSTP']);
  });
});
