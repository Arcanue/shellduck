import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { LSAPPINFO_RUNNING, OSASCRIPT } from '../fixtures/recorded.js';
import { fakeContext, isScript, openSpec, pgrep, selfTarget, target } from '../testing/harness.js';
import { cdAndExec, createITerm2Adapter, ITERM_FOCUS_SCRIPT, ITERM_OPEN_SCRIPT, itermSessionGuid } from './iterm2.js';
import { appRunning, createMacAppAdapter } from './mac-app.js';
import { ACTIVATE_PID_SCRIPT, cellsForScreen } from '../mac-open.js';
import { createWarpAdapter, tomlString, WARP_WRITE_SCRIPT, warpTabConfig } from './warp.js';
import { createTerminalAppAdapter, TERMINAL_FOCUS_SCRIPT, TERMINAL_OPEN_SCRIPT, TERMINAL_WRITE_SCRIPT, terminalAppCommand } from './terminal-app.js';

const ITERM = { TERM_PROGRAM: 'iTerm.app', ITERM_SESSION_ID: 'w0t1p0:4F2B9C1D-0A3E-4B5C-8D7E-112233445566' };

describe('iterm2 adapter', () => {
  it('selects the session by its GUID or tty', async () => {
    const { ctx, runner } = fakeContext([pgrep('iTerm2', true), { match: isScript(ITERM_FOCUS_SCRIPT), result: { stdout: 'ok\n' } }]);
    const r = await createITerm2Adapter().focusTarget!(target(ITERM, { tty: '/dev/ttys007' }), ctx);
    expect(r).toMatchObject({ ok: true, precision: 'exact', resolved: { kind: 'iterm2', id: '4F2B9C1D-0A3E-4B5C-8D7E-112233445566' } });
    expect(runner.calls.find((c) => c.argv[0] === 'osascript')!.argv.slice(3)).toEqual(['4F2B9C1D-0A3E-4B5C-8D7E-112233445566', '/dev/ttys007']);
  });

  it('does not talk to iTerm2 when it is not running', async () => {
    const { ctx, runner } = fakeContext([pgrep('iTerm2', false)]);
    expect((await createITerm2Adapter().focusTarget!(target(ITERM), ctx)).detail).toBe('iTerm2 is not running');
    expect(runner.commands().some((c) => c.startsWith('osascript'))).toBe(false);
  });

  it('passes on a TCC denial as a permission hint', async () => {
    const { ctx } = fakeContext([pgrep('iTerm2', true), { match: isScript(ITERM_FOCUS_SCRIPT), result: { code: 1, stderr: OSASCRIPT.deniedIterm } }], { env: { TERM_PROGRAM: 'ghostty' } });
    const r = await createITerm2Adapter().focusTarget!(target(ITERM), ctx);
    expect(r.permission?.app).toBe('Ghostty → iTerm2');
  });

  it('reports an unmatched session and refuses bad ids', async () => {
    const { ctx } = fakeContext([pgrep('iTerm2', true), { match: isScript(ITERM_FOCUS_SCRIPT), result: { stdout: 'missing\n' } }]);
    expect((await createITerm2Adapter().focusTarget!(target(ITERM), ctx)).detail).toContain('no iTerm2 session');
    expect(itermSessionGuid('w0t0p0:not a guid')).toBeUndefined();
    expect((await createITerm2Adapter().focusSelf!(selfTarget({ TERM_PROGRAM: 'iTerm.app' }), ctx)).detail).toContain('no iTerm2 session id or tty');
  });

  it('opens a window whose command changes directory and execs the hub', async () => {
    const { ctx, runner } = fakeContext([pgrep('iTerm2', true), { match: isScript(ITERM_OPEN_SCRIPT), result: { stdout: 'ok\n' } }]);
    expect((await createITerm2Adapter().openWindow!(openSpec(ITERM), ctx)).ok).toBe(true);
    const args = runner.calls.find((c) => isScript(ITERM_OPEN_SCRIPT)(c.argv))!.argv.slice(3);
    expect(args[0]).toBe(cdAndExec('/home/u', ['/usr/bin/env', 'PATH=/usr/local/bin:/usr/bin:/bin', 'SUDOCADE_HOME=/home/u/.sudocade', 'SUDOCADE_HUB=1', '/usr/local/bin/node', '/opt/sudocade/dist/main.js', 'hub']));
    expect(args[1]).toBe('Sudocade');
    expect(cdAndExec("/it's", ['x'])).toBe(`'/bin/sh' '-c' 'cd -- "$1" 2>/dev/null; shift; exec "$@"' 'sh' '/it'\\''s' 'x'`);
  });

  it('cannot open a window while iTerm2 is closed', async () => {
    const { ctx } = fakeContext([pgrep('iTerm2', false)]);
    expect(await createITerm2Adapter().openWindow!(openSpec(), ctx)).toEqual({ ok: false, detail: 'iTerm2 is not running' });
  });
});

describe('terminal-app adapter', () => {
  const TERM_ENV = { TERM_PROGRAM: 'Apple_Terminal' };

  it('selects the tab by tty at tab precision', async () => {
    const { ctx, runner } = fakeContext([pgrep('Terminal', true), { match: isScript(TERMINAL_FOCUS_SCRIPT), result: { stdout: 'ok\n' } }]);
    const r = await createTerminalAppAdapter().focusTarget!(target(TERM_ENV, { tty: '/dev/ttys002' }), ctx);
    expect(r).toMatchObject({ ok: true, precision: 'tab', resolved: { kind: 'terminal-app', id: '/dev/ttys002' } });
    expect(runner.calls.find((c) => c.argv[0] === 'osascript')!.argv.slice(3)).toEqual(['/dev/ttys002']);
  });

  it('fails without a tty and when Terminal is closed', async () => {
    const { ctx } = fakeContext([pgrep('Terminal', false)]);
    expect((await createTerminalAppAdapter().focusTarget!(target(TERM_ENV), ctx)).detail).toBe('no known tty');
    expect((await createTerminalAppAdapter().focusTarget!(target(TERM_ENV, { tty: '/dev/ttys002' }), ctx)).detail).toBe('Terminal is not running');
  });

  it('maps a denial and a not-running answer', async () => {
    const { ctx } = fakeContext([pgrep('Terminal', true), { match: isScript(TERMINAL_FOCUS_SCRIPT), result: { code: 1, stderr: OSASCRIPT.denied } }]);
    expect((await createTerminalAppAdapter().focusTarget!(target(TERM_ENV, { tty: '/dev/ttys002' }), ctx)).permission).toBeDefined();
    const gone = fakeContext([pgrep('Terminal', true), { match: isScript(TERMINAL_FOCUS_SCRIPT), result: { code: 1, stderr: OSASCRIPT.notRunning } }]);
    const r = await createTerminalAppAdapter().focusTarget!(target(TERM_ENV, { tty: '/dev/ttys002' }), gone.ctx);
    expect(r).toMatchObject({ ok: false, detail: 'osascript error -600' });
    expect(r.permission).toBeUndefined();
  });

  it('opens a window with do script', async () => {
    const { ctx, runner } = fakeContext([{ match: isScript(TERMINAL_OPEN_SCRIPT), result: { stdout: 'ok\n' } }]);
    expect((await createTerminalAppAdapter().openWindow!(openSpec(), ctx)).ok).toBe(true);
    // Without the file (this runner writes none) the whole command is typed, as it always was.
    const command = runner.calls.find((c) => isScript(TERMINAL_OPEN_SCRIPT)(c.argv))!.argv[3]!;
    expect(command.startsWith("cd '/home/u' && exec '/usr/bin/env'")).toBe(true);
    expect(command).not.toContain('sk-secret');
    expect(terminalAppCommand('/a b', ['x y'])).toBe("cd '/a b' && exec 'x y'");
  });

  // macOS drops what is past 1024 bytes of a line typed before the shell is ready.
  it('types a short line however long the PATH is', async () => {
    const { ctx, runner } = fakeContext([
      { match: (a) => a[2] === TERMINAL_WRITE_SCRIPT, result: { stdout: "/var/folders/x y/T/sudocade-window.a1B2c3" } },
      { match: isScript(TERMINAL_OPEN_SCRIPT), result: { stdout: 'ok\n' } },
    ]);
    const long = Array.from({ length: 90 }, (_, i) => `/opt/tools/number-${i}/bin`).join(':');
    expect((await createTerminalAppAdapter().openWindow!(openSpec({}, { env: { PATH: long } }), ctx)).ok).toBe(true);
    expect(runner.calls.find((c) => c.argv[2] === TERMINAL_WRITE_SCRIPT)!.argv[4]).toContain(long);
    expect(runner.calls.find((c) => isScript(TERMINAL_OPEN_SCRIPT)(c.argv))!.argv[3]).toBe("exec /bin/sh '/var/folders/x y/T/sudocade-window.a1B2c3'");
  });

  it.skipIf(process.platform !== 'darwin')('the file is private, runs the command as it is, and is gone afterwards', () => {
    const command = terminalAppCommand('/usr', ['/usr/bin/printf', '%s|', "it's", 'a "b" $HOME \\n %s', process.cwd()]);
    const file = execFileSync('/bin/sh', ['-c', TERMINAL_WRITE_SCRIPT, 'sh', command], { encoding: 'utf8' });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(execFileSync('/bin/sh', [file], { encoding: 'utf8' })).toBe(`it's|a "b" $HOME \\n %s|${process.cwd()}|`);
    expect(existsSync(file)).toBe(false);
  });
});

describe('mac-app adapter', () => {
  const lsappinfo = (bundle: string, out: string) => ({ match: ['lsappinfo', 'find', `bundleid=${bundle}`], result: { stdout: out } });

  it('activates the terminal app at app precision without stopping the chain', async () => {
    const { ctx, runner } = fakeContext([lsappinfo('com.mitchellh.ghostty', LSAPPINFO_RUNNING), { match: ['open', '-b', 'com.mitchellh.ghostty'] }]);
    const r = await createMacAppAdapter().focusTarget!(target({ TERM_PROGRAM: 'ghostty' }), ctx);
    expect(r).toMatchObject({ ok: true, precision: 'app', stop: false, resolved: { kind: 'app', id: 'com.mitchellh.ghostty' } });
    expect(runner.commands()).toEqual(['lsappinfo find bundleid=com.mitchellh.ghostty', 'open -b com.mitchellh.ghostty']);
  });

  it('counts as a window raise when the terminal has one window', async () => {
    const { ctx } = fakeContext([lsappinfo('com.github.wez.wezterm', LSAPPINFO_RUNNING), { match: ['open', '-b', 'com.github.wez.wezterm'] }]);
    const t = { ...target({ TERM_PROGRAM: 'WezTerm' }), appWindows: 1 };
    expect(await createMacAppAdapter().focusTarget!(t, ctx)).toMatchObject({ ok: true, precision: 'window', stop: true });
  });

  it('never launches an app that is not running', async () => {
    const { ctx, runner } = fakeContext([lsappinfo('com.googlecode.iterm2', '')]);
    expect((await createMacAppAdapter().focusTarget!(target({ TERM_PROGRAM: 'iTerm.app' }), ctx)).detail).toBe('iTerm2 is not running');
    expect(runner.commands().some((c) => c.startsWith('open'))).toBe(false);
  });

  it('stops after raising the hub itself', async () => {
    const { ctx } = fakeContext([lsappinfo('com.mitchellh.ghostty', LSAPPINFO_RUNNING), { match: ['open', '-b', 'com.mitchellh.ghostty'] }]);
    expect(await createMacAppAdapter().focusSelf!(selfTarget({ TERM_PROGRAM: 'ghostty' }), ctx)).toMatchObject({ ok: true, stop: true });
  });

  // `open -n` starts a copy, and `open -b` brings any copy forward: the session's own is asked for by pid.
  it('raises the copy the session runs in, and says so only when it came to the front', async () => {
    const two = `${LSAPPINFO_RUNNING.trim()} ASN:0x0-0x9999-"Alacritty":\n`;
    const table = ' 700 1 /Applications/Alacritty.app/Contents/MacOS/alacritty\n 800 1 /Applications/Alacritty.app/Contents/MacOS/alacritty\n 950 800 -zsh\n';
    const setup = (front: number) =>
      fakeContext([
        lsappinfo('org.alacritty', two),
        { match: ['ps', '-A', '-o', 'pid=,ppid=,comm='], result: { stdout: table } },
        { match: ['osascript', '-l', 'JavaScript', '-e', ACTIVATE_PID_SCRIPT, '800'], result: { stdout: 'ok\n' } },
        { match: ['lsappinfo', 'front'], result: { stdout: 'ASN:0x0-0x2c02c:\n' } },
        { match: ['lsappinfo', 'info', '-only', 'pid', 'ASN:0x0-0x2c02c:'], result: { stdout: `[ NULL ]  [ NULL ]  \n    bundleID=[ NULL ] \n    pid = ${front} !cgsConnection !signalled type=[ NULL ]\n` } },
        { match: ['open', '-b', 'org.alacritty'] },
      ]);
    const t = target({ TERM: 'alacritty' }, { agentPid: 950 });
    const good = setup(800);
    expect(await createMacAppAdapter().focusTarget!(t, good.ctx)).toMatchObject({ ok: true, precision: 'app', detail: 'activated the copy of Alacritty it runs in' });
    expect(good.runner.commands()).not.toContain('open -b org.alacritty');
    const refused = setup(700);
    expect(await createMacAppAdapter().focusTarget!(t, refused.ctx)).toMatchObject({ ok: true, precision: 'app', detail: 'activated one of 2 copies of Alacritty' });
    expect(refused.runner.commands()).toContain('open -b org.alacritty');
  });

  it('uses __CFBundleIdentifier for unknown terminals and rejects odd ones', async () => {
    const a = createMacAppAdapter();
    expect(a.matches!(target({ __CFBundleIdentifier: 'com.example.Term' }))).toBe(true);
    expect(a.matches!(target({ __CFBundleIdentifier: '-a evil' }))).toBe(false);
    expect(a.matches!(target({}))).toBe(false);
    const { ctx } = fakeContext([]);
    expect(await appRunning(ctx, 'com.example.Term')).toBeUndefined();
  });
});

describe('warp adapter', () => {
  const WARP = { TERM_PROGRAM: 'WarpTerminal', WARP_FOCUS_URL: 'warp://session/0123456789abcdef0123456789abcdef' };

  it('opens only a well-formed link of its own, and only while Warp runs', async () => {
    const a = createWarpAdapter();
    for (const bad of ['https://example.com/', 'warp://launch/x', 'file:///etc/passwd', 'warp://session/../x', '-a Calculator']) {
      const { ctx, runner } = fakeContext([]);
      expect((await a.focusTarget!(target({ ...WARP, WARP_FOCUS_URL: bad }), ctx)).ok, bad).toBe(false);
      expect(runner.commands(), bad).toEqual([]);
    }
    const closed = fakeContext([{ match: ['lsappinfo', 'find', 'bundleid=dev.warp.Warp-Stable'], result: { stdout: '' } }]);
    expect((await a.focusTarget!(target(WARP), closed.ctx)).detail).toBe('Warp is not running');
    expect(closed.runner.commands().some((c) => c.startsWith('open'))).toBe(false);
  });

  it('writes a tab config whose values stay strings', () => {
    expect(tomlString('a "b" \\ c\n')).toBe('"a \\"b\\" \\\\ c\\u000a"');
    const config = warpTabConfig(openSpec(WARP, { cwd: "/it's" }))!;
    expect(config).toContain('directory = "/it\'s"');
    expect(config).toContain('commands = ["cd ');
    expect(config).not.toContain('sk-secret');
    expect(warpTabConfig(openSpec(WARP, { cwd: '/x/{{branch}}' }))).toBeUndefined();
  });

  it('needs a home directory, and passes every value as an argument of a constant script', async () => {
    const none = fakeContext([]);
    expect((await createWarpAdapter().openWindow!(openSpec(WARP), none.ctx)).ok).toBe(false);
    expect(none.runner.commands()).toEqual([]);
    const { ctx, runner } = fakeContext([{ match: ['/bin/sh', '…'] }, { match: ['open', '…'] }], { env: { HOME: '/home/u' } });
    expect((await createWarpAdapter().openWindow!(openSpec(WARP), ctx)).ok).toBe(true);
    expect(runner.calls[0]!.argv.slice(0, 6)).toEqual(['/bin/sh', '-c', WARP_WRITE_SCRIPT, 'sh', '/home/u/.warp/tab_configs', 'sudocade.toml']);
  });
});

describe('the hub window size', () => {
  it('fits the screen in use', () => {
    expect(cellsForScreen('0 25 1920 1080')).toEqual({ columns: 160, rows: 48, screen: '0 25 1920 1080' });
    expect(cellsForScreen('0 25 1440 900')).toMatchObject({ columns: 160, rows: 46 });
    expect(cellsForScreen('-1280 0 0 720')).toMatchObject({ columns: 150, rows: 37 });
    expect(cellsForScreen('')).toEqual({ columns: 160, rows: 48, screen: '' });
    expect(cellsForScreen('0 0 1 1')).toEqual({ columns: 160, rows: 48, screen: '' });
  });
});
