// What `sudocade open` launches: the hub arguments, the window spec (through the launcher) and inline runs.
// The launcher is this platform's: the sh script on POSIX, the .cmd run through cmd.exe on Windows
// (`expectedArgv`).
//
// Skipped on Windows (`it.skipIf(!posix)`), because the thing under test does not exist there:
// POSIX signals sent to a /bin/sh child (the three "signal" tests of runInline, the SIGTSTP one
// included). The exit status, the "cannot start" status and the listener bookkeeping of runInline
// are tested on every platform with node as the child.
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { constants } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { sudocadePaths } from '../contracts/home.js';
import type { OpenArgs } from '../contracts/open.js';
import { createAtomicWriter, ensureHome, launcherArgv } from '../home/index.js';
import { hubArgsFor, hubCommand, hubHomeEnv, hubWindowSpec, runInline, type InlineProcess, type LaunchContext } from './launch.js';
import { makeTempHome, type TempHome } from './testing/helpers.js';

const posix = process.platform !== 'win32';
let home: TempHome | undefined;

afterEach(async () => {
  await home?.cleanup();
  home = undefined;
});

const args = (over: Partial<OpenArgs> = {}): OpenArgs => ({ from: 'claude', here: false, json: false, ...over });

function ctx(h: TempHome, over: Partial<LaunchContext> = {}): LaunchContext {
  return {
    paths: h.paths,
    platform: process.platform,
    env: { PATH: '/usr/bin', TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'abc', SUDOCADE_HOME: h.dir },
    self: ['/opt/node', '/opt/sudocade/main.js'],
    writer: createAtomicWriter(),
    cwd: '/home/d',
    ...over,
  };
}

/**
 * The command a launch uses on this platform (launch.ts `hubCommand`). POSIX: the launcher itself
 * for a window, through sh when it runs inline. Windows: cmd.exe on the launcher, or sudocade itself
 * when the temp home's path is not safe on a cmd.exe line.
 */
function expectedArgv(h: TempHome, hubArgs: readonly string[], inline: boolean): string[] {
  if (posix) return inline ? ['/bin/sh', h.paths.launcher, ...hubArgs] : [h.paths.launcher, ...hubArgs];
  return launcherArgv(h.paths, 'win32', hubArgs, ctx(h).env) ?? ['/opt/node', '/opt/sudocade/main.js', ...hubArgs];
}

describe('hubArgsFor', () => {
  it('passes the game only to an inline hub (a window gets it in the open request)', () => {
    expect(hubArgsFor(args({ session: 's-1', game: 'snake' }), false)).toEqual(['hub', '--window', '--from', 'claude', '--session', 's-1']);
    expect(hubArgsFor(args({ session: 's-1', game: 'snake' }), true)).toEqual(['hub', '--from', 'claude', '--session', 's-1', '--game', 'snake']);
    expect(hubArgsFor(args({ from: 'shell' }), true)).toEqual(['hub', '--from', 'shell']);
  });
});

describe('hubHomeEnv', () => {
  it('passes SUDOCADE_HOME on only when it was set', () => {
    expect(hubHomeEnv(sudocadePaths({ env: { SUDOCADE_HOME: '/h' }, platform: 'linux', homedir: '/home/d', uid: 1 }))).toEqual({ SUDOCADE_HOME: '/h' });
    expect(hubHomeEnv(sudocadePaths({ env: { XDG_RUNTIME_DIR: '/run/user/1' }, platform: 'linux', homedir: '/home/d', uid: 1 }))).toEqual({});
  });
});

describe('hubCommand and hubWindowSpec', () => {
  it('runs the hub through the installed launcher, which carries SUDOCADE_HOME', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    const window = await hubCommand(ctx(h), ['hub', '--window'], false);
    expect(window.launcher).toMatchObject({ ok: true, path: h.paths.launcher });
    expect(window.argv).toEqual(expectedArgv(h, ['hub', '--window'], false));
    const inline = await hubCommand(ctx(h), ['hub'], true);
    expect(inline.argv).toEqual(expectedArgv(h, ['hub'], true));
    const script = await readFile(h.paths.launcher, 'utf8');
    if (posix) {
      expect(script).toContain(`'/opt/node' '/opt/sudocade/main.js' "$@"`);
      expect(script).toContain(`SUDOCADE_HOME='${h.dir}'`);
    } else {
      // The .cmd: the same command with cmd.exe quoting, its arguments as %*, and the home.
      expect(script).toContain('"/opt/node" "/opt/sudocade/main.js" %*');
      expect(script).toContain('SUDOCADE_HOME=');
      expect(script).toContain('\r\n');
    }
  });

  it('runs sudocade directly when the launcher cannot be written', async () => {
    const h = (home = await makeTempHome());
    const r = await hubCommand(ctx(h), ['hub', '--window'], false);
    expect(r.launcher.ok).toBe(false);
    expect(r.argv).toEqual(['/opt/node', '/opt/sudocade/main.js', 'hub', '--window']);
  });

  it('builds the window spec: title, app id, clean env, the invoking terminal', async () => {
    const h = (home = await makeTempHome());
    await ensureHome(h.paths, h.owner);
    const r = await hubWindowSpec(ctx(h), args({ session: 's-1', game: 'snake' }));
    if (!r.ok) throw new Error(r.reason);
    expect(r.spec).toMatchObject({ argv: expectedArgv(h, ['hub', '--window', '--from', 'claude', '--session', 's-1'], false), title: 'Sudocade', appId: 'dev.sudocade.hub', cwd: '/home/d' });
    expect(r.spec.env).toMatchObject({ PATH: '/usr/bin', SUDOCADE_HUB: '1', SUDOCADE_HOME: h.dir, TERM: 'xterm-ghostty' });
    expect(r.spec.env).not.toHaveProperty('CLAUDECODE');
    expect(r.spec.env).not.toHaveProperty('CLAUDE_CODE_SESSION_ID');
    expect(r.spec.env).not.toHaveProperty('TERM_PROGRAM');
    expect(r.spec.invoking).toMatchObject({ TERM_PROGRAM: 'ghostty' });
    expect(await hubWindowSpec(ctx(h, { self: [] }), args())).toEqual({ ok: false, reason: 'unknown-command' });
  });
});

class FakeProc extends EventEmitter implements InlineProcess {
  override on(signal: NodeJS.Signals, listener: () => void): this {
    return super.on(signal, listener);
  }
  override removeListener(signal: NodeJS.Signals, listener: () => void): this {
    return super.removeListener(signal, listener);
  }
}

describe('runInline', () => {
  it('resolves to the child\'s exit status, 127 when it cannot start, 1 with nothing to run, and leaves no listener behind', async () => {
    const proc = new FakeProc();
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
    expect(await runInline([process.execPath, '-e', 'process.exit(3)'], env, proc)).toBe(3);
    expect(await runInline([process.execPath, '-e', ''], env, proc)).toBe(0);
    expect(await runInline([posix ? '/nonexistent/sudocade' : 'C:\\nonexistent\\sudocade.exe'], {}, proc)).toBe(127);
    expect(await runInline([], {}, proc)).toBe(1);
    expect(proc.eventNames()).toEqual([]);
    // While the hub runs, the keyboard signals are this process's to ignore; they are gone afterwards.
    const running = runInline([process.execPath, '-e', 'setTimeout(() => process.exit(5), 300)'], env, proc);
    await new Promise((r) => setTimeout(r, 100));
    expect(proc.listenerCount('SIGINT')).toBe(1);
    proc.emit('SIGINT');
    expect(await running).toBe(5);
    expect(proc.eventNames()).toEqual([]);
  });

  it.skipIf(!posix)('resolves to the exit status, or 128+n after a signal, or 127 when it cannot start', async () => {
    const proc = new FakeProc();
    expect(await runInline(['/bin/sh', '-c', 'exit 3'], { PATH: '/usr/bin:/bin' }, proc)).toBe(3);
    expect(await runInline(['/bin/sh', '-c', 'kill -9 $$'], { PATH: '/usr/bin:/bin' }, proc)).toBe(137);
    // Every signal maps to 128 + its number on this platform (SIGPIPE 141, SIGUSR1 138 or 158), never a guess.
    for (const sig of ['PIPE', 'USR1', 'XCPU', 'BUS'] as const) {
      expect(await runInline(['/bin/sh', '-c', `kill -${sig} $$`], { PATH: '/usr/bin:/bin' }, proc), sig).toBe(128 + constants.signals[`SIG${sig}`]);
    }
    expect(await runInline(['/nonexistent/sudocade'], {}, proc)).toBe(127);
    expect(await runInline([], {}, proc)).toBe(1);
    expect(proc.eventNames()).toEqual([]);
  });

  it.skipIf(!posix)('ignores keyboard signals while the hub runs and passes TERM and HUP on', async () => {
    const proc = new FakeProc();
    const running = runInline(['/bin/sh', '-c', 'trap "exit 42" TERM; while :; do sleep 0.05; done'], { PATH: '/usr/bin:/bin' }, proc);
    await new Promise((r) => setTimeout(r, 150));
    expect(proc.listenerCount('SIGINT')).toBe(1);
    proc.emit('SIGINT');
    await new Promise((r) => setTimeout(r, 100));
    proc.emit('SIGTERM');
    expect(await running).toBe(42);
    expect(proc.eventNames()).toEqual([]);
  });

  // RT-06: catches a revert that drops the SIGTSTP handler (a Ctrl+Z in a classic hand-over gap then
  // stops `sudocade open --here` and leaves the hub in a stopped job).
  it.skipIf(!posix)('ignores SIGTSTP (Ctrl+Z) for as long as the hub runs, on POSIX', async () => {
    const proc = new FakeProc();
    const running = runInline(['/bin/sh', '-c', 'trap "exit 7" TERM; while :; do sleep 0.05; done'], { PATH: '/usr/bin:/bin' }, proc);
    await new Promise((r) => setTimeout(r, 100));
    expect(proc.listenerCount('SIGTSTP')).toBe(1);
    proc.emit('SIGTSTP');
    proc.emit('SIGTERM');
    expect(await running).toBe(7);
    expect(proc.listenerCount('SIGTSTP')).toBe(0);
    // Windows has no job control: nothing to watch there.
    const win = Object.assign(new FakeProc(), { platform: 'win32' });
    const quick = runInline(['/bin/sh', '-c', 'sleep 0.1; exit 0'], { PATH: '/usr/bin:/bin' }, win);
    expect(win.listenerCount('SIGTSTP')).toBe(0);
    expect(await quick).toBe(0);
  });

  it.skipIf(!posix)('a child killed by an exit signal reports the hub\'s own exit codes (the engine table)', async () => {
    const proc = new FakeProc();
    // (INT and QUIT may be ignored by the test runner, and a non-interactive sh cannot reset those.)
    for (const [sig, code] of [['HUP', 129], ['TERM', 143]] as const) {
      expect(await runInline(['/bin/sh', '-c', `kill -${sig} $$`], { PATH: '/usr/bin:/bin' }, proc), sig).toBe(code);
    }
  });
});
