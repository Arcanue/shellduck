import { describe, expect, it } from 'vitest';
import { automationHint, classifyOsascript, parseVersion, posixCommandLine, posixQuote, runAppleScript, runningAppVersion, senderAppName, versionAtLeast } from './applescript.js';
import { GHOSTTY_VERSIONS, OSASCRIPT, PS_LINUX, PS_MAC } from './fixtures/recorded.js';
import { appUnknown, bundleIdFor, envForTerminal, identifyTerminal, identifyTmuxClient, isSafeBundleId, terminalDisplayName } from './identify.js';
import { argvEnvPairs, detachedOptions, envPrefixedArgv, findProgram, spawnWindow } from './launch.js';
import { emulatorOf, findEmulator, normalizeTty, parsePs, parsePsTable, PS_COLUMNS, ttyOfPid } from './procinfo.js';
import { appVersion, fakeContext, openSpec, pgrep } from './testing/harness.js';
import { adapterEnv, errorText } from './types.js';

const result = (more: Partial<Parameters<typeof classifyOsascript>[0]>) => ({ code: 1, signal: null, stdout: '', stderr: '', timedOut: false, ...more });

describe('identify', () => {
  it('names the terminal from its variables', () => {
    expect(identifyTerminal({ TERM_PROGRAM: 'ghostty' })).toBe('ghostty');
    expect(identifyTerminal({ TERM_PROGRAM: 'tmux', KITTY_WINDOW_ID: '1' })).toBe('kitty');
    expect(identifyTerminal({ WT_SESSION: 'x' })).toBe('wt');
    expect(identifyTerminal({ TERM: 'alacritty' })).toBe('alacritty');
    expect(identifyTerminal({ GHOSTTY_SURFACE_ID: '0x1' })).toBe('ghostty');
    expect(identifyTerminal({ __CFBundleIdentifier: 'com.googlecode.iterm2' })).toBe('iterm2');
    expect(identifyTerminal({ TERM: 'xterm-256color' })).toBeUndefined();
  });

  it('identifies tmux clients from XTVERSION or the terminfo name', () => {
    expect(identifyTmuxClient('xterm-256color', 'ghostty 1.4.0')).toBe('ghostty');
    expect(identifyTmuxClient('xterm-kitty', '')).toBe('kitty');
    expect(identifyTmuxClient('screen', '')).toBeUndefined();
    for (const id of ['ghostty', 'iterm2', 'terminal-app', 'wezterm', 'kitty', 'alacritty', 'foot', 'vscode', 'cursor', 'windsurf', 'zed', 'jetbrains', 'warp', 'rio', 'tabby', 'hyper', 'cmux'] as const) expect(identifyTerminal(envForTerminal(id))).toBe(id);
  });

  // Terminals inherit the variables of the shell they were started from; the innermost one counts.
  it('is not fooled by variables inherited from another terminal', () => {
    expect(identifyTerminal({ TERM: 'alacritty', TERM_PROGRAM: 'ghostty' })).toBe('alacritty');
    expect(identifyTerminal({ TERM: 'xterm-kitty', TERM_PROGRAM: 'WezTerm' })).toBe('kitty');
    expect(identifyTerminal({ TERM: 'xterm-256color', TERM_PROGRAM: 'WezTerm', KITTY_WINDOW_ID: '1' })).toBe('wezterm');
    expect(identifyTerminal({ TERM_PROGRAM: 'ghostty', TERMINAL_EMULATOR: 'JetBrains-JediTerm', __CFBundleIdentifier: 'com.jetbrains.pycharm' })).toBe('jetbrains');
    expect(identifyTerminal({ TERM_PROGRAM: 'ghostty', TERMINAL_EMULATOR: 'JetBrains-JediTerm', __CFBundleIdentifier: 'com.mitchellh.ghostty' })).toBe('ghostty');
  });

  // A jump raised VS Code for every session in a VS Code based editor.
  it('raises the editor a session is in, not VS Code', () => {
    expect(bundleIdFor({ TERM_PROGRAM: 'vscode', __CFBundleIdentifier: 'com.todesktop.230313mzl4w4u92' })).toBe('com.todesktop.230313mzl4w4u92');
    expect(bundleIdFor({ TERM_PROGRAM: 'vscode', __CFBundleIdentifier: 'com.example.new-editor' })).toBe('com.example.new-editor');
    expect(bundleIdFor({ TERM_PROGRAM: 'vscode', __CFBundleIdentifier: 'com.mitchellh.ghostty' })).toBe('com.microsoft.VSCode');
    expect(bundleIdFor({ TERM_PROGRAM: 'vscode' })).toBe('com.microsoft.VSCode');
    expect(bundleIdFor({ TERMINAL_EMULATOR: 'JetBrains-JediTerm', __CFBundleIdentifier: 'com.jetbrains.aqua' })).toBe('com.jetbrains.aqua');
    expect(bundleIdFor({ TERMINAL_EMULATOR: 'JetBrains-JediTerm' })).toBeUndefined();
    expect(appUnknown({ TERM_PROGRAM: 'vscode' })).toBe(true);
    expect(appUnknown({ TERM_PROGRAM: 'vscode', __CFBundleIdentifier: 'com.vscodium' })).toBe(false);
    expect(appUnknown({ TERM_PROGRAM: 'ghostty' })).toBe(false);
  });

  it('finds bundle ids and display names safely', () => {
    expect(bundleIdFor({ TERM_PROGRAM: 'tmux', __CFBundleIdentifier: 'com.mitchellh.ghostty' })).toBe('com.mitchellh.ghostty');
    expect(bundleIdFor({ TERM_PROGRAM: 'WezTerm', __CFBundleIdentifier: 'com.apple.Terminal' })).toBe('com.github.wez.wezterm');
    expect(isSafeBundleId('com.example.app')).toBe(true);
    expect(isSafeBundleId('-n')).toBe(false);
    expect(terminalDisplayName({ TERM_PROGRAM: 'Hyper' })).toBe('Hyper');
    expect(terminalDisplayName({ TERM_PROGRAM: '\u001b[2J' })).toBeUndefined();
  });
});

describe('procinfo', () => {
  it('normalizes ps tty columns', () => {
    expect(normalizeTty('ttys004')).toBe('/dev/ttys004');
    expect(normalizeTty('pts/3 ')).toBe('/dev/pts/3');
    expect(normalizeTty('??')).toBeUndefined();
    expect(normalizeTty('?')).toBeUndefined();
    expect(normalizeTty('../etc')).toBeUndefined();
  });

  // SE-13: one ps parser for the hub (the emulator walk here, sessions liveness through parsePsOutput).
  it('parses both column lists with one parser, validating the tty column', () => {
    expect(PS_COLUMNS).toEqual({ tree: 'pid=,ppid=,comm=', process: 'pid=,ppid=,tty=,lstart=,comm=' });
    expect([...parsePs('  10     1 /Applications/Some App.app/Contents/MacOS/some app\ngarbage\n 11 10 zsh\n', 'tree').values()]).toEqual([
      { pid: 10, ppid: 1, comm: '/Applications/Some App.app/Contents/MacOS/some app' },
      { pid: 11, ppid: 10, comm: 'zsh' },
    ]);
    const line = (pid: number, tty: string): string => `  ${pid}   500 ${tty} Fri Dec  4 08:01:59 2026     /usr/local/bin/claude code\n`;
    const rows = parsePs(`${line(501, 'ttys004')}${line(502, '??')}${line(503, '../../etc/passwd')}not a row\n`, 'process');
    expect(rows.get(501)).toEqual({ pid: 501, ppid: 500, tty: '/dev/ttys004', start: 'Fri Dec 4 08:01:59 2026', comm: '/usr/local/bin/claude code' });
    expect(rows.get(502)).toEqual({ pid: 502, ppid: 500, start: 'Fri Dec 4 08:01:59 2026', comm: '/usr/local/bin/claude code' });
    expect(rows.get(503)?.tty).toBeUndefined();
    expect(rows.size).toBe(3);
    // A tree-columns line is no process row: the column list decides, never a guess per line.
    expect(parsePs(' 11 10 zsh\n', 'process').size).toBe(0);
    expect(parsePsTable(' 11 10 zsh\n')).toEqual(parsePs(' 11 10 zsh\n', 'tree'));
  });

  it('asks ps for a tty and tells a gone process apart', async () => {
    const { ctx } = fakeContext([
      { match: ['ps', '-o', 'tty=', '-p', '10'], result: { stdout: 'ttys002\n' } },
      { match: ['ps', '-o', 'tty=', '-p', '11'], result: { stdout: '??\n' } },
      { match: ['ps', '-o', 'tty=', '-p', '12'], result: { code: 1 } },
    ]);
    expect(await ttyOfPid(ctx, 10)).toBe('/dev/ttys002');
    expect(await ttyOfPid(ctx, 11)).toBeUndefined();
    expect(await ttyOfPid(ctx, 12)).toBeNull();
    expect(await ttyOfPid(ctx, -1)).toBeUndefined();
    expect(await ttyOfPid({ ...ctx, platform: 'win32' }, 10)).toBeUndefined();
  });

  it('walks to the emulator and stops at a tmux server', async () => {
    const linux = parsePsTable(PS_LINUX);
    expect(findEmulator(linux, 4321)).toEqual({ pid: 4242, terminal: 'ghostty' });
    expect(findEmulator(linux, 5020)).toEqual({ pid: 5000, terminal: 'alacritty' });
    expect(findEmulator(linux, 6020)).toBeUndefined();
    expect(findEmulator(linux, 7010)).toEqual({ pid: 7000, terminal: 'gnome-terminal' });
    expect(findEmulator(parsePsTable(PS_MAC), 950)).toEqual({ pid: 812, terminal: 'ghostty', bundleId: 'com.mitchellh.ghostty' });
    // iTerm2's shells hang under a server that outlives the app; an Electron helper is its app.
    expect(findEmulator(parsePsTable(' 700 1 /Users/u/Library/Application Support/iTerm2/iTermServer-3.7.10\n 950 700 -zsh\n'), 950)).toEqual({ pid: 700, terminal: 'iterm2' });
    expect(findEmulator(parsePsTable(' 10 1 /Applications/Cursor.app/Contents/MacOS/Cursor\n 11 10 /Applications/Cursor.app/Contents/Frameworks/Cursor Helper (Plugin).app/Contents/MacOS/Cursor Helper (Plugin)\n 12 11 -zsh\n'), 12)).toMatchObject({ pid: 10, terminal: 'cursor' });
    expect(findEmulator(parsePsTable(' 10 1 /Applications/Notes.app/Contents/MacOS/Notes\n 12 10 -zsh\n'), 12)).toBeUndefined();
    const loop = parsePsTable('5 6 a\n6 5 b\n');
    expect(findEmulator(loop, 5)).toBeUndefined();
    const { ctx } = fakeContext([{ match: ['ps', '-A', '-o', 'pid=,ppid=,comm='], result: { stdout: PS_LINUX } }], { platform: 'linux' });
    expect(await emulatorOf(ctx, 4321)).toEqual({ pid: 4242, terminal: 'ghostty' });
  });
});

describe('applescript', () => {
  it('classifies osascript outcomes from recorded errors', () => {
    expect(classifyOsascript(result({ code: 0, stdout: 'ok\n' }))).toEqual({ kind: 'ok', out: 'ok' });
    expect(classifyOsascript(result({ stderr: OSASCRIPT.denied }))).toMatchObject({ kind: 'denied', code: -1743 });
    expect(classifyOsascript(result({ stderr: OSASCRIPT.consentNeeded }))).toMatchObject({ kind: 'denied', code: -1744 });
    expect(classifyOsascript(result({ stderr: OSASCRIPT.notRunning }))).toMatchObject({ kind: 'not-running', code: -600 });
    expect(classifyOsascript(result({ stderr: OSASCRIPT.appleEventTimeout }))).toMatchObject({ kind: 'timeout' });
    expect(classifyOsascript(result({ stderr: OSASCRIPT.noTtyProperty }))).toMatchObject({ kind: 'unsupported', code: -2741 });
    expect(classifyOsascript(result({ stderr: OSASCRIPT.unknownError }))).toMatchObject({ kind: 'failed', code: -2700 });
    expect(classifyOsascript(result({ code: null, timedOut: true }))).toMatchObject({ kind: 'timeout' });
    expect(classifyOsascript(result({ code: null, error: 'not-found' }))).toMatchObject({ kind: 'failed', detail: 'osascript: not-found' });
  });

  it('only passes values after the constant script', async () => {
    const { ctx, runner } = fakeContext([{ match: ['osascript', '…'], result: { code: 0, stdout: 'x' } }]);
    await runAppleScript(ctx, 'on run argv\nreturn item 1 of argv\nend run', ['" & (do shell script "id") & "']);
    expect(runner.calls[0]!.argv).toEqual(['osascript', '-e', 'on run argv\nreturn item 1 of argv\nend run', '" & (do shell script "id") & "']);
  });

  it('builds hints only for denial and timeout', () => {
    const ctx = { env: { TERM_PROGRAM: 'Apple_Terminal' } };
    expect(senderAppName(ctx)).toBe('Terminal');
    expect(senderAppName({ env: {} })).toBe('your terminal');
    expect(automationHint(ctx, 'Ghostty', { kind: 'denied', code: -1743, detail: '' })?.fix).toContain('Automation › Terminal and turn on Ghostty');
    expect(automationHint(ctx, 'Ghostty', { kind: 'timeout', detail: '' })?.message).toContain('may be asking');
    expect(automationHint(ctx, 'Ghostty', { kind: 'not-running', code: -600, detail: '' })).toBeUndefined();
  });

  it('compares versions and reads them from the bundle', async () => {
    expect(parseVersion('1.4.1-main+4c2b1f7')).toEqual([1, 4, 1]);
    expect(parseVersion('v0.55')).toEqual([0, 55, 0]);
    expect(versionAtLeast('1.4.0', [1, 4, 0])).toBe(true);
    expect(versionAtLeast('1.3.9', [1, 4, 0])).toBe(false);
    expect(versionAtLeast('2.0.0', [1, 4, 0])).toBe(true);
    expect(versionAtLeast('garbage', [1, 4, 0])).toBe(false);
    const { ctx } = fakeContext([pgrep('ghostty', true, 812), ...appVersion(812, 'Ghostty.app', 'ghostty', GHOSTTY_VERSIONS.tip.trim())]);
    expect(await runningAppVersion(ctx, 'ghostty')).toBe('1.4.1-main+4c2b1f7');
    const odd = fakeContext([pgrep('ghostty', true, 812), { match: ['ps', '-o', 'comm=', '-p', '812'], result: { stdout: 'ghostty\n' } }]);
    expect(await runningAppVersion(odd.ctx, 'ghostty')).toBeUndefined();
  });

  it('quotes POSIX words', () => {
    expect(posixQuote("it's")).toBe(`'it'\\''s'`);
    expect(posixCommandLine(['a b', '$(id)'])).toBe(`'a b' '$(id)'`);
  });
});

describe('launch helpers', () => {
  it('puts only argv-safe variables in argv, never secrets', () => {
    const spec = openSpec({}, { env: { PATH: '/bin', SUDOCADE_HOME: '/h', ANTHROPIC_API_KEY: 'sk', LANG: 'en_US.UTF-8', TMPDIR: 'a\nb' } });
    expect(argvEnvPairs(spec)).toEqual(['PATH=/bin', 'LANG=en_US.UTF-8', 'SUDOCADE_HOME=/h', 'SUDOCADE_HUB=1']);
    expect(envPrefixedArgv(spec).slice(0, 1)).toEqual(['/usr/bin/env']);
  });

  // SE-03 / DEC-24: a window started as our child (spawn-detached) gets the spec env scrubbed again,
  // so an agent session's variables never reach it even when a caller built the spec by hand.
  it('scrubs agent-session variables from a spawn-detached window', async () => {
    const leaked = { CLAUDE_CODE_MESSAGING_TOKEN: 'tok', CLAUDE_PLUGIN_ROOT: '/p', CLAUDE_PROJECT_DIR: '/w', SUDOCADE_CLAUDE_MOD: 'm', CODEX_THREAD_ID: 't', CODEX_HOME: '/h/.codex', CLAUDECODE: '1' };
    const spec = openSpec({}, { env: { PATH: '/bin', SUDOCADE_HOME: '/h', SUDOCADE_HUB: '1', ...leaked } });
    expect(detachedOptions(spec, 'linux')).toEqual({ cleanEnv: true, cwd: '/home/u', env: { PATH: '/bin', SUDOCADE_HOME: '/h', SUDOCADE_HUB: '1', CODEX_HOME: '/h/.codex' } });
    expect(detachedOptions(spec, 'win32', { SUDOCADE_WT_WINDOW: 'sudocade' }).env).toEqual({ PATH: '/bin', SUDOCADE_HOME: '/h', SUDOCADE_HUB: '1', CODEX_HOME: '/h/.codex', SUDOCADE_WT_WINDOW: 'sudocade' });
    const { ctx, runner } = fakeContext([{ match: ['/usr/bin/foot', '…'] }], { programs: { foot: '/usr/bin/foot' } });
    await spawnWindow(ctx, ['/usr/bin/foot', ...spec.argv], spec, 'foot');
    const env = (runner.calls.find((c) => c.kind === 'detached')!.options as { env: Record<string, string> }).env;
    for (const k of Object.keys(leaked)) if (k !== 'CODEX_HOME') expect(env, k).not.toHaveProperty(k);
  });

  it('finds the first installed program', async () => {
    const { ctx } = fakeContext([], { programs: { b: '/usr/bin/b' } });
    expect(await findProgram(ctx, ['a', 'b'])).toBe('/usr/bin/b');
    expect(await findProgram(ctx, ['a'])).toBeUndefined();
  });
});

describe('types', () => {
  it('cuts the environment to the adapter whitelist, case-insensitively on Windows', () => {
    expect(adapterEnv({ PATH: '/bin', SECRET_TOKEN: 'x', TERM_PROGRAM: 'ghostty', HYPRLAND_INSTANCE_SIGNATURE: 's', EMPTY: undefined }, 'linux')).toEqual({
      PATH: '/bin',
      TERM_PROGRAM: 'ghostty',
      HYPRLAND_INSTANCE_SIGNATURE: 's',
    });
    expect(adapterEnv({ Path: 'C:\\Windows', wt_session: 'x', GITHUB_TOKEN: 'y' }, 'win32')).toEqual({ PATH: 'C:\\Windows', WT_SESSION: 'x' });
  });

  it('turns thrown values into one line', () => {
    expect(errorText(new Error('a\n b'))).toBe('a b');
    expect(errorText('')).toBe('unknown error');
  });
});
