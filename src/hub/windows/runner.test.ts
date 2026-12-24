/**
 * The real CommandRunner against real (harmless) child processes: Node itself, run with `-e`.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNodeRunner, isExecutableFile, mergeEnv, type ExecutableFs } from './runner.js';

const NODE = process.execPath;
const posix = process.platform !== 'win32';
const node = (code: string, ...args: string[]): string[] => [NODE, '-e', code, ...args];

async function gone(pid: number, ms = 2000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

describe('createNodeRunner: run', () => {
  const runner = createNodeRunner({ env: { PATH: process.env.PATH, HOME: '/nonexistent-home', SECRET_TOKEN: 'shh' } });

  it('captures stdout, stderr and the exit code', async () => {
    const r = await runner.run(node('process.stdout.write("out"); process.stderr.write("err"); process.exit(3)'), { timeoutMs: 10_000 });
    expect(r).toMatchObject({ code: 3, signal: null, stdout: 'out', stderr: 'err', timedOut: false });
    expect(r.ms).toBeGreaterThanOrEqual(0);
  });

  it('feeds input and runs without a terminal on stdin', async () => {
    const r = await runner.run(node('let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(s.toUpperCase()+":"+process.stdin.isTTY))'), { timeoutMs: 10_000, input: 'quack' });
    expect(r.stdout).toBe('QUACK:undefined');
    const noInput = await runner.run(node('process.stdout.write(String(require("fs").fstatSync(0).isCharacterDevice()))'), { timeoutMs: 10_000 });
    // stdin is /dev/null (a character device, but never the hub's tty).
    expect(noInput.code).toBe(0);
  });

  it.runIf(posix)('starts the child in its own session, without a controlling tty', async () => {
    const r = await runner.run(['/bin/sh', '-c', 'ps -o tty= -p $$'], { timeoutMs: 10_000 });
    expect(r.stdout.trim()).toMatch(/^(\?\?|\?)$/);
  });

  it.runIf(posix)('kills the whole process group on timeout', async () => {
    const script = `
      const { spawn } = require('child_process');
      const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      process.stdout.write(String(g.pid) + '\\n');
      setInterval(() => {}, 1000);`;
    const r = await runner.run(node(script), { timeoutMs: 400 });
    expect(r.timedOut).toBe(true);
    expect(r.code).toBeNull();
    const grandchild = Number(r.stdout.trim());
    expect(grandchild).toBeGreaterThan(0);
    expect(await gone(grandchild)).toBe(true);
  });

  it('caps output and says so', async () => {
    const r = await runner.run(node('process.stdout.write("x".repeat(100000))'), { timeoutMs: 10_000, maxOutputBytes: 1000 });
    expect(r.stdout.length).toBe(1000);
    expect(r.truncated).toBe(true);
  });

  it('merges env (undefined deletes) and can start from the clean set', async () => {
    const show = node('process.stdout.write(JSON.stringify({ s: process.env.SECRET_TOKEN ?? null, h: process.env.HOME ?? null, x: process.env.EXTRA ?? null }))');
    const merged = await runner.run(show, { timeoutMs: 10_000, env: { EXTRA: '1', HOME: undefined } });
    expect(JSON.parse(merged.stdout)).toEqual({ s: 'shh', h: null, x: '1' });
    // Windows programs find the home in USERPROFILE: HOME is not in its clean set.
    const clean = await runner.run(show, { timeoutMs: 10_000, cleanEnv: true, env: { EXTRA: '2' } });
    expect(JSON.parse(clean.stdout)).toEqual({ s: null, h: process.platform === 'win32' ? null : '/nonexistent-home', x: '2' });
  });

  // SE-13: a timeout that is no positive number gets DEFAULT_RUN_TIMEOUT_MS (it used to be 1 ms,
  // which killed every such child at once).
  it('gives a missing or bad timeout the default instead of killing the child at once', async () => {
    for (const timeoutMs of [Number.NaN, 0, -5]) {
      const r = await createNodeRunner().run(node('setTimeout(() => process.stdout.write("done"), 50)'), { timeoutMs });
      expect(r, String(timeoutMs)).toMatchObject({ code: 0, stdout: 'done', timedOut: false });
    }
  });

  it('runs in the given directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ducky-runner-cwd-'));
    try {
      const r = await runner.run(node('process.stdout.write(process.cwd())'), { timeoutMs: 10_000, cwd: dir });
      expect(r.stdout.endsWith(dir.split(/[\\/]/).pop()!)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('resolves spawn failures instead of throwing', async () => {
    expect(await runner.run(['/definitely/not/here/ducky-nope'], { timeoutMs: 1000 })).toMatchObject({ code: null, error: 'not-found' });
    expect(await runner.run([], { timeoutMs: 1000 })).toMatchObject({ error: 'bad-argv' });
    expect(await runner.run(['a\0b'], { timeoutMs: 1000 })).toMatchObject({ error: 'bad-argv' });
    const win = createNodeRunner({ platform: 'win32', env: {} });
    expect(await win.run(['C:\\ducky\\ducky-hub.cmd'], { timeoutMs: 1000 })).toMatchObject({ error: 'bad-argv' });
    expect(await win.spawnDetached(['C:\\x\\a.bat'])).toMatchObject({ ok: false, error: 'bad-argv' });
  });
});

describe('createNodeRunner: spawnDetached', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ducky-runner-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('starts a child that runs on its own with the given env and cwd', async () => {
    const out = join(dir, 'out.txt');
    const runner = createNodeRunner({ env: { PATH: process.env.PATH, KEEP: 'no' } });
    const r = await runner.spawnDetached(node('require("fs").writeFileSync(process.argv[1], process.env.HUB + ":" + (process.env.KEEP ?? "-"))', out), { env: { HUB: '1' }, cleanEnv: true, cwd: dir });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.pid).toBeGreaterThan(0);
    let text = '';
    for (let i = 0; i < 100 && text === ''; i++) {
      await new Promise((res) => setTimeout(res, 20));
      text = await readFile(out, 'utf8').catch(() => '');
    }
    expect(text).toBe('1:-');
  });

  it('says so when the child ends with an error while it is watched', async () => {
    const runner = createNodeRunner();
    expect(await runner.spawnDetached(node('process.exit(2)'), { watchMs: 10_000 })).toEqual({ ok: false, error: 'exited', detail: 'exit code 2' });
    // One that ends well handed the window to a running copy.
    expect(await runner.spawnDetached(node('process.exit(0)'), { watchMs: 10_000 })).toMatchObject({ ok: true });
    // One still running by then started, and nobody waits for it without the option.
    expect(await runner.spawnDetached(node('setTimeout(() => process.exit(3), 1500)'), { watchMs: 50 })).toMatchObject({ ok: true });
    expect(await runner.spawnDetached(node('process.exit(2)'))).toMatchObject({ ok: true });
  });

  it('reports a missing program', async () => {
    expect(await createNodeRunner().spawnDetached(['/definitely/not/here/ducky-nope'])).toMatchObject({ ok: false, error: 'not-found' });
  });
});

describe('createNodeRunner: which', () => {
  it('finds programs on PATH and accepts only absolute paths with separators', async () => {
    const runner = createNodeRunner();
    expect(await runner.which(NODE)).toBe(NODE);
    expect(await runner.which('./node')).toBeUndefined();
    expect(await runner.which('ducky-definitely-missing')).toBeUndefined();
    expect(await runner.which('')).toBeUndefined();
  });

  it('uses PATH and PATHEXT on Windows, skipping relative PATH entries', async () => {
    // Windows file names compare case-insensitively.
    const files = new Set(['c:\\windows\\system32\\cmd.exe', 'd:\\tools\\wt.exe', 'relative\\evil.exe']);
    const isExecutable = async (f: string) => files.has(f.toLowerCase());
    const runner = createNodeRunner({ platform: 'win32', env: { Path: 'C:\\Windows\\System32;relative;D:\\tools', PATHEXT: '.COM;.EXE' }, isExecutable });
    expect(await runner.which('cmd')).toBe('C:\\Windows\\System32\\cmd.EXE');
    expect(await runner.which('wt')).toBe('D:\\tools\\wt.EXE');
    expect(await runner.which('cmd.exe')).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(await runner.which('evil')).toBeUndefined();
    expect(await runner.which('C:\\Windows\\System32\\cmd.exe')).toBe('C:\\Windows\\System32\\cmd.exe');
  });
});

// SE-02: Windows Terminal's wt.exe (and every Store program) is an app execution alias, an
// AppExecLink reparse point in %LOCALAPPDATA%\Microsoft\WindowsApps that `stat` cannot open.
describe('isExecutableFile: app execution aliases', () => {
  const ALIAS = 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe';
  const err = (code: string): Error => Object.assign(new Error(code), { code });
  function fakeFs(files: Record<string, { stat?: string | 'file' | 'dir'; lstat?: string | 'link' | 'file' | 'dir'; exec?: boolean; exists?: boolean }>): ExecutableFs & { calls: string[] } {
    const calls: string[] = [];
    const get = (f: string) => files[f] ?? {};
    return {
      calls,
      async stat(f) {
        calls.push(`stat ${f}`);
        const s = get(f).stat ?? 'ENOENT';
        if (s === 'file' || s === 'dir') return { isFile: () => s === 'file' };
        throw err(s);
      },
      async lstat(f) {
        calls.push(`lstat ${f}`);
        const s = get(f).lstat ?? 'ENOENT';
        if (s === 'link' || s === 'file' || s === 'dir') return { isFile: () => s === 'file', isSymbolicLink: () => s === 'link', isDirectory: () => s === 'dir' };
        throw err(s);
      },
      async access(f, mode) {
        calls.push(`access ${f} ${mode}`);
        const e = get(f);
        if (mode === 0 ? e.exists === true : e.exec === true) return;
        throw err('EACCES');
      },
    };
  }

  it('accepts the alias on Windows when stat fails the way reparse points make it fail', async () => {
    for (const code of ['EACCES', 'EPERM', 'UNKNOWN', 'EINVAL']) {
      expect(await isExecutableFile(ALIAS, 'win32', fakeFs({ [ALIAS]: { stat: code, lstat: 'link' } })), code).toBe(true);
    }
    // lstat fails too: the name is there (access F_OK) and CreateProcess will start it.
    expect(await isExecutableFile(ALIAS, 'win32', fakeFs({ [ALIAS]: { stat: 'UNKNOWN', lstat: 'EPERM', exists: true } }))).toBe(true);
    // A file that is not there stays not found; a directory is no program.
    expect(await isExecutableFile(ALIAS, 'win32', fakeFs({}))).toBe(false);
    expect(await isExecutableFile(ALIAS, 'win32', fakeFs({ [ALIAS]: { stat: 'dir' } }))).toBe(false);
    expect(await isExecutableFile(ALIAS, 'win32', fakeFs({ [ALIAS]: { stat: 'EACCES', lstat: 'ENOENT' } }))).toBe(false);
    // A directory that stat could not read is refused, even though the name exists.
    expect(await isExecutableFile(ALIAS, 'win32', fakeFs({ [ALIAS]: { stat: 'EACCES', lstat: 'dir', exists: true } }))).toBe(false);
  });

  it('still rejects non-executable and unreadable files on POSIX', async () => {
    expect(await isExecutableFile('/usr/bin/tool', 'linux', fakeFs({ '/usr/bin/tool': { stat: 'file', exec: true } }))).toBe(true);
    expect(await isExecutableFile('/usr/bin/tool', 'linux', fakeFs({ '/usr/bin/tool': { stat: 'file', exec: false } }))).toBe(false);
    const fs = fakeFs({ '/usr/bin/tool': { stat: 'EACCES', lstat: 'link', exists: true } });
    expect(await isExecutableFile('/usr/bin/tool', 'darwin', fs)).toBe(false);
    expect(fs.calls.some((c) => c.startsWith('lstat'))).toBe(false);
  });

  it('lets which find wt.exe in WindowsApps', async () => {
    const dir = 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps';
    const fs = fakeFs({ [`${dir}\\wt.EXE`]: { stat: 'UNKNOWN', lstat: 'link' } });
    const runner = createNodeRunner({ platform: 'win32', env: { Path: `C:\\Windows\\System32;${dir}`, PATHEXT: '.COM;.EXE' }, isExecutable: (f, p) => isExecutableFile(f, p, fs) });
    expect(await runner.which('wt')).toBe(`${dir}\\wt.EXE`);
  });
});

describe('mergeEnv', () => {
  it('overrides, deletes and ignores case on Windows only', () => {
    expect(mergeEnv({ A: '1', B: '2', C: undefined }, { B: undefined, D: '4' }, 'linux')).toEqual({ A: '1', D: '4' });
    expect(mergeEnv({ Path: 'x' }, { PATH: 'y' }, 'win32')).toEqual({ PATH: 'y' });
    expect(mergeEnv({ Path: 'x' }, { PATH: 'y' }, 'linux')).toEqual({ Path: 'x', PATH: 'y' });
    expect(mergeEnv({ A: '1' }, undefined, 'linux')).toEqual({ A: '1' });
  });
});
