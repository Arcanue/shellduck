import { describe, expect, it } from 'vitest';
import { cleanEnvFor, cmdArgProblems, isWindowsBatch, quoteCmdArg } from './runner.js';
import { commandOk, DEFAULT_RUN_TIMEOUT_MS, describeResult, errnoCode, spawnFailure, validateArgv } from './runner.js';
import { ANY_REST, createFakeRunner } from './testing.js';

describe('runner helpers', () => {
  it('validates argv', () => {
    expect(validateArgv(['osascript', '-e', 'x'])).toEqual([]);
    expect(validateArgv([])).toEqual(['argv is empty']);
    expect(validateArgv(['', 'x'])).toContain('argv[0] (the program) is empty');
    expect(validateArgv(['a', 'b\0c'])).toEqual(['argv[1] contains a NUL byte']);
    expect(validateArgv(['a', 3])).toEqual(['argv[1] is not a string']);
  });

  it('describes results without output bodies', () => {
    expect(commandOk({ code: 0, signal: null, stdout: 'secret', stderr: '', timedOut: false })).toBe(true);
    expect(commandOk({ code: 0, signal: null, stdout: '', stderr: '', timedOut: true })).toBe(false);
    expect(describeResult(['kitten', '@', 'focus-window'], { code: 1, signal: null, stdout: 'tok', stderr: '', timedOut: false })).toBe('kitten: exit 1');
    expect(describeResult(['x'], spawnFailure('not-found'))).toBe('x: not-found');
    expect(describeResult(['x'], { code: null, signal: 'SIGKILL', stdout: '', stderr: '', timedOut: true })).toBe('x: timed out');
  });
});

describe('createFakeRunner', () => {
  it('answers from fixtures in order and records calls', async () => {
    const runner = createFakeRunner(
      [
        { match: ['osascript', ANY_REST], result: { stdout: 'ok\n' }, times: 1 },
        { match: ['osascript', ANY_REST], result: { code: 1, stderr: 'Not authorized to send Apple events (-1743)' } },
        { match: (argv) => argv[0] === 'tmux', result: { stdout: '%3' } },
      ],
      { programs: { tmux: '/usr/bin/tmux' } },
    );
    expect((await runner.run(['osascript', '-e', 'a'], { timeoutMs: 5000 })).stdout).toBe('ok\n');
    expect((await runner.run(['osascript', '-e', 'b'], { timeoutMs: 5000 })).code).toBe(1);
    expect((await runner.run(['tmux', 'display', '-p'], { timeoutMs: 1000 })).stdout).toBe('%3');
    expect((await runner.run(['nope'], { timeoutMs: 1000 })).error).toBe('not-found');
    expect(await runner.which('tmux')).toBe('/usr/bin/tmux');
    expect(await runner.which('kitten')).toBeUndefined();
    expect(runner.commands()).toEqual(['osascript -e a', 'osascript -e b', 'tmux display -p', 'nope']);
    expect(runner.calls.filter((c) => c.kind === 'which')).toHaveLength(2);
  });

  it('refuses bad argv like a real runner and can be strict', async () => {
    const runner = createFakeRunner([], { strict: true });
    expect((await runner.run([''], { timeoutMs: 1 })).error).toBe('bad-argv');
    await expect(runner.run(['x'], { timeoutMs: 1 })).rejects.toThrow(/no fixture/);
    runner.add({ match: ['open', '-na', ANY_REST], detached: { ok: true, pid: 4 } });
    expect(await runner.spawnDetached(['open', '-na', 'Ghostty.app'])).toEqual({ ok: true, pid: 4 });
  });
});

describe('Windows rules', () => {
  it('refuses batch files as programs on Windows only', () => {
    expect(isWindowsBatch('C:\\x\\ducky.CMD')).toBe(true);
    expect(validateArgv(['ducky.cmd', 'open'], 'win32')).toHaveLength(1);
    expect(validateArgv(['ducky.cmd', 'open'], 'darwin')).toEqual([]);
    expect(validateArgv(['wt.exe', '-w', 'shellduck'], 'win32')).toEqual([]);
  });

  it('checks arguments bound for cmd.exe and quotes launcher values', () => {
    expect(cmdArgProblems('C:\\Users\\me\\AppData\\Local\\ducky')).toBeUndefined();
    for (const bad of ['a"b', '100%', 'hi!', 'a&b', 'a|b', 'x^y', 'a\nb']) expect(cmdArgProblems(bad), bad).toBeDefined();
    expect(quoteCmdArg('C:\\A & B\\50%')).toBe('"C:\\A & B\\50%%"');
    expect(quoteCmdArg('a"b')).toBeUndefined();
  });

  it('a fake runner can enforce the Windows argv rules', async () => {
    const fake = createFakeRunner([{ match: [ANY_REST] }], { platform: 'win32' });
    expect((await fake.run(['launcher.bat'], { timeoutMs: 10 })).error).toBe('bad-argv');
    expect((await fake.run(['wt.exe'], { timeoutMs: 10 })).code).toBe(0);
  });
});

describe('cleanEnvFor', () => {
  it('keeps what CLIs need to find the session and drops the rest', () => {
    const env = { PATH: '/bin', HOME: '/h', DBUS_SESSION_BUS_ADDRESS: 'unix:x', ANTHROPIC_API_KEY: 'sk-x', CLAUDECODE: '1', SWAYSOCK: '/s' };
    expect(cleanEnvFor(env, 'linux')).toEqual({ PATH: '/bin', HOME: '/h', DBUS_SESSION_BUS_ADDRESS: 'unix:x', SWAYSOCK: '/s' });
  });

  it('keeps the X cookie path, so X11 tools and new windows can reach the display under GDM', () => {
    // kdotool does not run without the first.
    expect(cleanEnvFor({ KDE_SESSION_VERSION: '6', KDE_FULL_SESSION: 'true', KDE_X: '1' }, 'linux')).toEqual({ KDE_SESSION_VERSION: '6', KDE_FULL_SESSION: 'true' });
    expect(cleanEnvFor({ DISPLAY: ':0', XAUTHORITY: '/run/user/1000/gdm/Xauthority', PATH: '/bin' }, 'linux')).toEqual({ DISPLAY: ':0', XAUTHORITY: '/run/user/1000/gdm/Xauthority', PATH: '/bin' });
  });

  it('matches Windows names case-insensitively', () => {
    expect(cleanEnvFor({ Path: 'C:\\w', SystemRoot: 'C:\\Windows', OPENAI_API_KEY: 'x' }, 'win32')).toEqual({ Path: 'C:\\w', SystemRoot: 'C:\\Windows' });
  });
});

// SE-13: one errno reading for hub code.
describe('errnoCode', () => {
  const err = (code?: unknown): Error => Object.assign(new Error('x'), code === undefined ? {} : { code });
  it('reads the code of a system error, and nothing else', () => {
    expect(errnoCode(err('ENOENT'))).toBe('ENOENT');
    expect(errnoCode(err(5))).toBeUndefined();
    expect(errnoCode(err())).toBeUndefined();
    expect(errnoCode(null)).toBeUndefined();
    expect(errnoCode('EPERM')).toBeUndefined();
    expect(DEFAULT_RUN_TIMEOUT_MS).toBeGreaterThan(1_000);
  });
});
