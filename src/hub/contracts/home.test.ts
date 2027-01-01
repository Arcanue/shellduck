import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { SUDOCADE_HOME_SH, privateDirProblems, redactText } from './home.js';
import {
  atomicTempPath,
  basenameOf,
  cleanLogText,
  dirnameOf,
  sudocadePaths,
  hubEndpoint,
  isAbsolutePath,
  isClaimStale,
  joinPath,
  oldDefaultHome,
  redact,
  resolveSudocadeHome,
  rotationPlan,
  socketPathLimit,
  TEMP_FILE_PATTERN,
  utf8Length,
  type HomeEnv,
} from './home.js';

const mac = (env: Record<string, string> = {}, homedir = '/Users/duck'): HomeEnv => ({ env, platform: 'darwin', homedir, uid: 501 });
const linux = (env: Record<string, string> = {}, homedir = '/home/duck'): HomeEnv => ({ env, platform: 'linux', homedir, uid: 1000 });
const win = (env: Record<string, string> = {}): HomeEnv => ({ env, platform: 'win32', homedir: 'C:\\Users\\Duck', username: 'Duck' });

describe('paths', () => {
  it('joins without doubling or losing separators', () => {
    expect(joinPath('linux', '/a/', 'b', '/c/')).toBe('/a/b/c');
    expect(joinPath('linux', '/', 'tmp')).toBe('/tmp');
    expect(joinPath('linux', '/tmp/x/')).toBe('/tmp/x');
    expect(joinPath('linux', '/')).toBe('/');
    expect(joinPath('linux', '/a', '', 'b')).toBe('/a/b');
    expect(joinPath('win32', 'C:\\Users\\Duck', 'AppData', 'Local')).toBe('C:\\Users\\Duck\\AppData\\Local');
  });

  it('knows absolute paths per platform', () => {
    expect(isAbsolutePath('/x', 'darwin')).toBe(true);
    expect(isAbsolutePath('x/y', 'linux')).toBe(false);
    expect(isAbsolutePath('C:\\x', 'win32')).toBe(true);
    expect(isAbsolutePath('\\\\server\\share', 'win32')).toBe(true);
    expect(isAbsolutePath('/x', 'win32')).toBe(false);
  });

  it('splits dirname and basename', () => {
    expect(dirnameOf('/a/b/c.json')).toBe('/a/b');
    expect(dirnameOf('/c.json')).toBe('/');
    expect(dirnameOf('c.json')).toBe('.');
    expect(basenameOf('C:\\a\\b.txt')).toBe('b.txt');
    expect(basenameOf('/a/b/')).toBe('b');
  });

  it('counts UTF-8 bytes', () => {
    expect(utf8Length('abc')).toBe(3);
    expect(utf8Length('é')).toBe(2);
    expect(utf8Length('🦆')).toBe(4);
  });
});

describe('resolveSudocadeHome', () => {
  it('uses ~/.sudocade on macOS', () => {
    expect(resolveSudocadeHome(mac())).toEqual({ path: '/Users/duck/.sudocade', source: 'default' });
  });

  it('uses XDG_STATE_HOME on Linux, ignoring relative values', () => {
    expect(resolveSudocadeHome(linux()).path).toBe('/home/duck/.local/state/sudocade');
    expect(resolveSudocadeHome(linux({ XDG_STATE_HOME: '/var/st' })).path).toBe('/var/st/sudocade');
    expect(resolveSudocadeHome(linux({ XDG_STATE_HOME: 'rel' })).path).toBe('/home/duck/.local/state/sudocade');
  });

  it('uses LOCALAPPDATA on Windows', () => {
    expect(resolveSudocadeHome(win({ LOCALAPPDATA: 'C:\\Users\\Duck\\AppData\\Local' })).path).toBe('C:\\Users\\Duck\\AppData\\Local\\sudocade');
    expect(resolveSudocadeHome(win()).path).toBe('C:\\Users\\Duck\\AppData\\Local\\sudocade');
  });

  it('still honours DUCKY_HOME when SUDOCADE_HOME is not set', () => {
    expect(resolveSudocadeHome(mac({ DUCKY_HOME: '/tmp/old/' }))).toEqual({ path: '/tmp/old', source: 'env' });
    expect(resolveSudocadeHome(mac({ DUCKY_HOME: '/tmp/old', SUDOCADE_HOME: '' })).path).toBe('/tmp/old');
    expect(resolveSudocadeHome(mac({ DUCKY_HOME: '/tmp/old', SUDOCADE_HOME: '/tmp/new' })).path).toBe('/tmp/new');
    // A new value that is wrong is told, not covered up by the old one.
    expect(resolveSudocadeHome(mac({ DUCKY_HOME: '/tmp/old', SUDOCADE_HOME: 'rel' }))).toMatchObject({ source: 'default', warning: expect.stringContaining('SUDOCADE_HOME') });
    expect(resolveSudocadeHome(mac({ DUCKY_HOME: 'rel' })).warning).toContain('DUCKY_HOME');
  });

  it('knows where the home was under the old name', () => {
    expect(oldDefaultHome(mac())).toBe('/Users/duck/.ducky');
    expect(oldDefaultHome(linux({ XDG_STATE_HOME: '/var/st' }))).toBe('/var/st/ducky');
    expect(oldDefaultHome(win())).toBe('C:\\Users\\Duck\\AppData\\Local\\ducky');
  });

  it('honours an absolute SUDOCADE_HOME and warns about a relative one', () => {
    expect(resolveSudocadeHome(mac({ SUDOCADE_HOME: '/tmp/dh/' }))).toEqual({ path: '/tmp/dh', source: 'env' });
    const r = resolveSudocadeHome(mac({ SUDOCADE_HOME: 'dh' }));
    expect(r.source).toBe('default');
    expect(r.warning).toMatch(/absolute/);
  });

  // RT-16: an empty SUDOCADE_HOME (`SUDOCADE_HOME= sudocade …`) used the default silently.
  it('warns about an empty SUDOCADE_HOME too', () => {
    const r = resolveSudocadeHome(mac({ SUDOCADE_HOME: '' }));
    expect(r).toMatchObject({ path: '/Users/duck/.sudocade', source: 'default' });
    expect(r.warning).toBe('SUDOCADE_HOME is set but empty; using the default home');
  });
});

describe('hubEndpoint', () => {
  it('puts the socket in run/ on macOS', () => {
    const p = sudocadePaths(mac());
    expect(p.endpoint).toEqual({ kind: 'unix', path: '/Users/duck/.sudocade/run/hub.sock', dir: '/Users/duck/.sudocade/run', fallback: false });
  });

  it('prefers XDG_RUNTIME_DIR on Linux for the default home only', () => {
    expect(sudocadePaths(linux({ XDG_RUNTIME_DIR: '/run/user/1000' })).endpoint).toMatchObject({ path: '/run/user/1000/sudocade/hub.sock', fallback: false });
    expect(sudocadePaths(linux({ XDG_RUNTIME_DIR: '/run/user/1000', SUDOCADE_HOME: '/tmp/t' })).endpoint).toMatchObject({ path: '/tmp/t/run/hub.sock' });
  });

  it('falls back to a short /tmp path when the socket path is too long', () => {
    const long = `/Users/${'d'.repeat(120)}`;
    const e = hubEndpoint(mac({}, long), resolveSudocadeHome(mac({}, long)));
    expect(e.kind).toBe('unix');
    if (e.kind !== 'unix') return;
    expect(e.fallback).toBe(true);
    expect(e.dir).toBe('/tmp/sudocade-501');
    expect(utf8Length(e.path)).toBeLessThanOrEqual(socketPathLimit('darwin'));
    expect(e.path).toMatch(/^\/tmp\/sudocade-501\/[0-9a-f]{8}\.sock$/);
  });

  it('uses a per-user named pipe on Windows', () => {
    const a = sudocadePaths(win());
    const b = sudocadePaths({ ...win(), username: 'Other' });
    expect(a.endpoint.kind).toBe('pipe');
    expect(a.endpoint.path).toMatch(/^\\\\\.\\pipe\\sudocade-[0-9a-f]{8}$/);
    expect(a.endpoint.path).not.toBe(b.endpoint.path);
    expect(a.launcher.endsWith('sudocade-hub.cmd')).toBe(true);
  });

  it('has the documented limits', () => {
    expect(socketPathLimit('darwin')).toBe(103);
    expect(socketPathLimit('linux')).toBe(107);
    expect(socketPathLimit('freebsd')).toBe(103);
  });
});

describe('sudocadePaths', () => {
  it('lays out every file under the home', () => {
    const p = sudocadePaths(mac({ SUDOCADE_HOME: '/tmp/dh' }));
    expect(p.hubInfo).toBe('/tmp/dh/run/hub.json');
    expect(p.launchLock).toBe('/tmp/dh/run/launch-hub.lock');
    expect(p.sessions).toBe('/tmp/dh/sessions');
    expect(p.inbox).toBe('/tmp/dh/inbox');
    expect(p.config).toBe('/tmp/dh/config.json');
    expect(p.launcher).toBe('/tmp/dh/bin/sudocade-hub');
    expect(p.hubLog).toBe('/tmp/dh/log/hub.log');
    expect(Object.isFrozen(p)).toBe(true);
  });
});

describe('atomic writes, claims and logs', () => {
  it('names temp files beside the target and matches them', () => {
    const t = atomicTempPath('/tmp/dh/sessions/claude-abc.json', 42, 'A1-b2');
    expect(t).toBe('/tmp/dh/sessions/.claude-abc.json.42.a1b2.tmp');
    expect(TEMP_FILE_PATTERN.test(basenameOf(t))).toBe(true);
    expect(TEMP_FILE_PATTERN.test('claude-abc.json')).toBe(false);
    expect(atomicTempPath('C:\\d\\x.json', 1, 'z')).toBe('C:\\d\\.x.json.1.z.tmp');
  });

  it('treats old, future-dated or dead-owner claims as stale', () => {
    const claim = { v: 1 as const, pid: 7, at: 1_000_000, scope: 'hub' as const };
    expect(isClaimStale(claim, 1_000_000 + 1_000)).toBe(false);
    expect(isClaimStale(claim, 1_000_000 + 15_000)).toBe(true);
    expect(isClaimStale(claim, 1_000_000 + 1_000, undefined, false)).toBe(true);
    expect(isClaimStale(claim, 1_000_000 - 120_000)).toBe(true);
  });

  it('rotates logs oldest first', () => {
    expect(rotationPlan('/l/hub.log', 3)).toEqual([
      { from: '/l/hub.log.2', to: '/l/hub.log.3' },
      { from: '/l/hub.log.1', to: '/l/hub.log.2' },
      { from: '/l/hub.log', to: '/l/hub.log.1' },
    ]);
    expect(rotationPlan('/l/hub.log', 0)).toEqual([]);
  });

  it('redacts secret-looking keys and control characters', () => {
    const out = redact({ token: 'abc', nested: { apiKey: 'x', ok: 'a\u001b[31mb' }, list: [1, { password: 'p' }] });
    expect(out).toEqual({ token: '[redacted]', nested: { apiKey: '[redacted]', ok: 'a [31mb' }, list: [1, { password: '[redacted]' }] });
    expect(cleanLogText('x'.repeat(10), 5)).toBe('xxxx…');
  });
});

describe('SUDOCADE_HOME_SH', () => {
  // The sh resolver the hook shims use must agree with resolveSudocadeHome (runs the real /bin/sh; never touches a home).
  const run = process.platform === 'win32' ? it.skip : it;
  run('resolves the same home as resolveSudocadeHome', () => {
    const cases: Record<string, string>[] = [
      {},
      { SUDOCADE_HOME: '/tmp/sudocade-test-home/' },
      { SUDOCADE_HOME: '/tmp/sudocade-test-home//' },
      { SUDOCADE_HOME: 'relative/home' },
      { SUDOCADE_HOME: '' },
      { DUCKY_HOME: '/tmp/old-home/' },
      { DUCKY_HOME: '/tmp/old-home', SUDOCADE_HOME: '' },
      { DUCKY_HOME: '/tmp/old-home', SUDOCADE_HOME: '/tmp/new-home' },
      { DUCKY_HOME: '/tmp/old-home', SUDOCADE_HOME: 'relative' },
      { XDG_STATE_HOME: '/tmp/xdg-state/' },
      { XDG_STATE_HOME: 'relative-state' },
    ];
    for (const extra of cases) {
      const home = '/tmp/sudocade home test';
      const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, ...extra };
      const out = execFileSync('/bin/sh', ['-c', `${SUDOCADE_HOME_SH}\nprintf '%s' "$sudocade_home"`], { env, encoding: 'utf8' });
      expect(out, JSON.stringify(extra)).toBe(resolveSudocadeHome({ env, platform: process.platform, homedir: home }).path);
    }
  });
});

describe('privateDirProblems', () => {
  it('refuses symlinks, other owners and group or world access', () => {
    expect(privateDirProblems({ uid: 501, mode: 0o40700, isDirectory: true, isSymbolicLink: false }, 501, 'darwin')).toEqual([]);
    expect(privateDirProblems({ uid: 0, mode: 0o40700, isDirectory: true, isSymbolicLink: false }, 501, 'linux')).toHaveLength(1);
    expect(privateDirProblems({ uid: 501, mode: 0o40755, isDirectory: true, isSymbolicLink: false }, 501, 'linux')[0]).toMatch(/755/);
    expect(privateDirProblems({ uid: 501, mode: 0o120777, isDirectory: false, isSymbolicLink: true }, 501, 'linux')[0]).toMatch(/symbolic link/);
    expect(privateDirProblems({ mode: 0o40777, isDirectory: true, isSymbolicLink: false }, undefined, 'win32')).toEqual([]);
  });
});

describe('redactText', () => {
  it('masks tokens, keys and URL secrets in free text', () => {
    const token = 'ab'.repeat(32);
    expect(redactText(`token ${token} sent`)).toBe('token [token] sent');
    expect(redactText('key sk-ant-REDACTME0123456789abcdef')).toBe('key [key]');
    expect(redactText('Authorization: Bearer abc.def.ghi-123')).toBe('Authorization: Bearer [redacted]');
    // RT-17 nit: a short credential in a header is one too; short words in running text are not.
    expect(redactText('Authorization: Bearer xyz')).toBe('Authorization: Bearer [redacted]');
    expect(redactText('proxy-authorization=Basic dXNlcg')).toBe('proxy-authorization=[redacted] [redacted]');
    expect(redactText('authorization: Token t0k')).toBe('authorization: Token [redacted]');
    // The key=value rule took 'Basic' for the value and left the credential behind it.
    expect(redactText('authorization=Basic dXNlcjpodW50ZXIy&x=1')).toBe('authorization=[redacted] [redacted]&x=1');
    expect(redactText('authorization=Basic dXNlcjpodW50ZXIy')).not.toContain('dXNlcjpodW50ZXIy');
    expect(redactText('the bearer of news and a basic idea')).toBe('the bearer of news and a basic idea');
    expect(redactText('https://x/y?token=s3cr3t&page=2')).toBe('https://x/y?token=[redacted]&page=2');
    expect(redactText('a normal line about /dev/ttys004')).toBe('a normal line about /dev/ttys004');
    expect(redact({ msg: `hello ${token}` })).toEqual({ msg: 'hello [token]' });
  });

  // RT-17: URL passwords and query secrets under other key names (api_key, access_token) leaked.
  it('masks URL passwords and any secret-named key=value pair', () => {
    const out = redactText('https://user:hunter2@h/x?api_key=KEY456&access_token=T1&client_secret=S');
    for (const secret of ['hunter2', 'KEY456', 'T1', '=S']) expect(out).not.toContain(secret);
    expect(out).toBe('https://user:[redacted]@h/x?api_key=[redacted]&access_token=[redacted]&client_secret=[redacted]');
    expect(redactText('GITHUB_TOKEN=abc PATH=/usr/bin x-api-key=k1 sig=s1')).toBe('GITHUB_TOKEN=[redacted] PATH=/usr/bin x-api-key=[redacted] sig=[redacted]');
    // Ordinary words that merely contain "key" stay, and so does a URL user without a password.
    expect(redactText('monkey=banana keyboard=qwerty ssh://git@github.com/x.git')).toBe('monkey=banana keyboard=qwerty ssh://git@github.com/x.git');
  });

  it('gives the raise directory its own path', () => {
    expect(sudocadePaths(mac()).raise).toBe('/Users/duck/.sudocade/run/raise');
  });
});
