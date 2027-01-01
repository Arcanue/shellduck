import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeContext, openSpec, selfTarget, target } from '../testing/harness.js';
import { cmdArgProblems } from '../../contracts/index.js';
import { rememberScreen, WIN_RAISE_SCRIPT } from '../win-window.js';
import { APP_ACTIVATE_SCRIPT, conhostArgv, createAppActivateAdapter, createConhostAdapter, createWindowsTerminalAdapter, createWinWindowAdapter, WT_WINDOW_ENV, wtOpenArgs, wtTabArgs } from './windows.js';

const WT = 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe';
const CMD = 'C:\\Windows\\System32\\cmd.exe';
const winSpec = (more = {}) =>
  openSpec(
    { WT_SESSION: '0b7c6b2e-1111-2222-3333-444455556666' },
    { argv: ['C:\\Program Files\\nodejs\\node.exe', 'C:\\sudocade\\dist\\main.js', 'hub'], cwd: 'C:\\Users\\u', env: { PATH: 'C:\\Windows', SUDOCADE_HUB: '1' }, ...more },
  );

describe('windows terminal adapter', () => {
  it('opens the hub tab in the named window with every ; escaped', async () => {
    const { ctx, runner } = fakeContext([{ match: [WT, '…'] }], { platform: 'win32', programs: { wt: WT } });
    expect((await createWindowsTerminalAdapter().openWindow!(winSpec({ title: 'Sudo; cade' }), ctx)).ok).toBe(true);
    const call = runner.calls.find((c) => c.kind === 'detached')!;
    // No cmd.exe found: the tab runs the launcher directly.
    expect(call.argv).toEqual([WT, '-w', 'sudocade', '--size', '160,48', 'new-tab', '--title', 'Sudo\\; cade', '--suppressApplicationTitle', '-d', 'C:\\Users\\u', 'C:\\Program Files\\nodejs\\node.exe', 'C:\\sudocade\\dist\\main.js', 'hub']);
    // The hub learns it lives in the named window through its environment.
    expect(call.options).toMatchObject({ cleanEnv: true, env: { [WT_WINDOW_ENV]: 'sudocade', SUDOCADE_HUB: '1' } });
    expect(wtOpenArgs(winSpec({ argv: ['a;b'] })).at(-1)).toBe('a\\;b');
  });

  // SE-11: wt may start the tab in a window that is already running, with that window's environment;
  // the tab's own command line sets what self-registration reads.
  it('sets SUDOCADE_HUB and SUDOCADE_WT_WINDOW inside the tab command line', async () => {
    const { ctx, runner } = fakeContext([{ match: [WT, '…'] }], { platform: 'win32', programs: { wt: WT, cmd: CMD } });
    expect((await createWindowsTerminalAdapter().openWindow!(winSpec({ title: 'Sudo; cade' }), ctx)).ok).toBe(true);
    const call = runner.calls.find((c) => c.kind === 'detached')!;
    expect(call.argv).toEqual([
      WT,
      '-w',
      'sudocade',
      '--size',
      '160,48',
      'new-tab',
      '--title',
      'Sudo\\; cade',
      '--suppressApplicationTitle',
      '-d',
      'C:\\Users\\u',
      CMD,
      '/d',
      '/c',
      'set',
      '"SUDOCADE_HUB=1"',
      '&&',
      'set',
      '"SUDOCADE_WT_WINDOW=sudocade"',
      '&&',
      'C:\\Program Files\\nodejs\\node.exe',
      'C:\\sudocade\\dist\\main.js',
      'hub',
    ]);
    // Every launcher argument is one cmd.exe leaves alone; every ; is escaped for wt.
    for (const a of winSpec().argv) expect(cmdArgProblems(a)).toBeUndefined();
    expect(call.options).toMatchObject({ env: { [WT_WINDOW_ENV]: 'sudocade', SUDOCADE_HUB: '1' } });
    expect((wtTabArgs(winSpec({ argv: ['C:\\a;b\\node.exe', 'hub'] }), CMD) as string[]).slice(-2)).toEqual(['C:\\a\\;b\\node.exe', 'hub']);
  });

  it('runs the launcher directly when cmd.exe would mangle an argument', async () => {
    expect(wtTabArgs(winSpec({ argv: ['C:\\100%\\node.exe', 'hub'] }), CMD)).toContain('% or !');
    expect(wtTabArgs(winSpec({ argv: ['C:\\A&B\\node.exe', 'hub'] }), CMD)).toContain('operator');
    const { ctx, runner } = fakeContext([{ match: [WT, '…'] }], { platform: 'win32', programs: { wt: WT, cmd: CMD } });
    const r = await createWindowsTerminalAdapter().openWindow!(winSpec({ argv: ['C:\\A&B\\node.exe', 'hub'] }), ctx);
    expect(r).toMatchObject({ ok: true, detail: expect.stringContaining('could not set its variables') });
    expect(runner.calls.find((c) => c.kind === 'detached')!.argv.slice(-2)).toEqual(['C:\\A&B\\node.exe', 'hub']);
  });

  // SE-02: with wt.exe found (the app execution alias), opening goes through `wt -w sudocade`.
  it('opens through wt when which finds it', async () => {
    const { ctx, runner } = fakeContext([{ match: [WT, '…'] }], { platform: 'win32', programs: { wt: WT, cmd: CMD } });
    const adapter = createWindowsTerminalAdapter();
    expect(await adapter.detect(ctx)).toEqual({ available: true });
    expect(await adapter.defaultOpen!.usable(ctx)).toBe(true);
    await adapter.openWindow!(winSpec(), ctx);
    expect(runner.calls.find((c) => c.kind === 'detached')!.argv.slice(0, 6)).toEqual([WT, '-w', 'sudocade', '--size', '160,48', 'new-tab']);
  });

  it('asks for a size that fits the screen in use, as the macOS adapters do', async () => {
    const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const { ctx, runner } = fakeContext([{ match: [WT, '…'] }, { match: [PS, '…'], result: { stdout: '0 0 1280 680\r\n' } }], { platform: 'win32', programs: { wt: WT, cmd: CMD, powershell: PS } });
    await createWindowsTerminalAdapter().openWindow!(winSpec(), ctx);
    expect(runner.calls.find((c) => c.kind === 'detached')!.argv.slice(3, 5)).toEqual(['--size', '150,35']);
  });

  it('uses the screen the last hub wrote down without asking again', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sudocade-screen-'));
    try {
      const PS = 'C:\\ps\\powershell.exe';
      const { ctx, runner } = fakeContext([{ match: [WT, '…'] }, { match: [PS, '…'], result: { stdout: '0 0 1280 680\r\n' } }], { platform: 'win32', programs: { wt: WT, cmd: CMD, powershell: PS } });
      const file = join(dir, 'screen');
      await rememberScreen(ctx, file, { writeFile: async (f, text) => void (await writeFile(f, text)) });
      expect(await readFile(file, 'utf8')).toBe('0 0 1280 680');
      await createWindowsTerminalAdapter(file).openWindow!(winSpec(), ctx);
      expect(runner.calls.find((c) => c.kind === 'detached')!.argv.slice(3, 5)).toEqual(['--size', '150,35']);
      expect(runner.calls.filter((c) => c.argv[0] === PS)).toHaveLength(1);
      // Nonsense in the file: ask.
      await writeFile(file, 'big');
      await createWindowsTerminalAdapter(file).openWindow!(winSpec(), ctx);
      expect(runner.calls.filter((c) => c.argv[0] === PS)).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('summons the named window to raise the hub, only when the hub lives there', async () => {
    const { ctx, runner } = fakeContext([{ match: [WT, '-w', 'sudocade', 'focus-tab', '-t', '0'] }], { platform: 'win32', programs: { wt: WT } });
    const self = selfTarget({ WT_SESSION: 'x' }, { target: { kind: 'wt', id: 'sudocade', precision: 'window' } });
    expect(await createWindowsTerminalAdapter().focusSelf!(self, ctx)).toMatchObject({ ok: true, precision: 'window' });
    expect((await createWindowsTerminalAdapter().focusSelf!(selfTarget({ WT_SESSION: 'x' }), ctx)).ok).toBe(false);
    expect(runner.commands()).toHaveLength(1);
  });

  it('is unavailable without wt.exe', async () => {
    const { ctx } = fakeContext([], { platform: 'win32' });
    expect((await createWindowsTerminalAdapter().detect(ctx)).available).toBe(false);
    expect((await createWindowsTerminalAdapter().openWindow!(winSpec(), ctx)).ok).toBe(false);
  });
});

describe('conhost adapter', () => {
  it('starts a console window through cmd start; the hub names it (a one-word title would be read as the program)', async () => {
    const { ctx, runner } = fakeContext([{ match: ['C:\\Windows\\System32\\cmd.exe', '…'] }], { platform: 'win32', programs: { cmd: 'C:\\Windows\\System32\\cmd.exe' } });
    expect((await createConhostAdapter().openWindow!(winSpec(), ctx)).ok).toBe(true);
    expect(runner.calls.find((c) => c.kind === 'detached')!.argv).toEqual([
      'C:\\Windows\\System32\\cmd.exe',
      '/d',
      '/s',
      '/c',
      'start',
      '',
      'C:\\Program Files\\nodejs\\node.exe',
      'C:\\sudocade\\dist\\main.js',
      'hub',
    ]);
  });

  it('refuses arguments cmd.exe would expand', () => {
    expect(conhostArgv('cmd.exe', winSpec({ argv: ['C:\\100%\\node.exe'] }))).toContain('% or !');
    expect(conhostArgv('cmd.exe', winSpec({ argv: ['a&b'] }))).toContain('operator');
    // A title without spaces would be read as the program: it is left empty instead.
    expect((conhostArgv('cmd.exe', winSpec({ title: 'Sudocade' })) as string[])[5]).toBe('');
    expect((conhostArgv('cmd.exe', winSpec({ title: 'Two words' })) as string[])[5]).toBe('Two words');
  });
});

describe('win-window adapter', () => {
  const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const rig = (stdout: string, more = {}) => fakeContext([{ match: [PS, '…'], result: { stdout, ...more } }], { platform: 'win32', programs: { powershell: PS } });
  const session = target({ WT_SESSION: 'x' }, { agentPid: 664, title: "x'; Remove-Item C:\\" });

  it.each([
    ['ok tab', 'tab', true],
    ['ok window', 'window', true],
    ['ok app', 'app', false],
  ] as const)('%s: %s precision, stops %s', async (said, precision, stop) => {
    const { ctx, runner } = rig(`${said}\r\n`);
    expect(await createWinWindowAdapter().focusTarget!(session, ctx)).toMatchObject({ ok: true, precision, stop, resolved: { kind: 'win-window', id: '664', precision } });
    const call = runner.calls.find((c) => c.argv[0] === PS)!;
    // The script is a constant; the pid is its only input.
    expect(Buffer.from(call.argv.at(-1)!, 'base64').toString('utf16le')).toBe(WIN_RAISE_SCRIPT);
    expect(call.options).toMatchObject({ cleanEnv: true, env: { SUDOCADE_ARG_PID: '664' } });
  });

  it('fails without a process, without a window, and on an error', async () => {
    const adapter = createWinWindowAdapter();
    const none = rig('ok tab');
    expect((await adapter.focusTarget!(target({ WT_SESSION: 'x' }), none.ctx)).ok).toBe(false);
    expect(none.runner.calls.filter((c) => c.argv[0] === PS)).toEqual([]);
    expect((await adapter.focusTarget!(session, rig('missing').ctx)).ok).toBe(false);
    expect((await adapter.focusTarget!(session, rig('ok tab', { code: 1 }).ctx)).ok).toBe(false);
  });

  it('raises the hub by its own pid', async () => {
    const { ctx, runner } = rig('ok window');
    expect(await createWinWindowAdapter().focusSelf!(selfTarget({ WT_SESSION: 'x' }), ctx)).toMatchObject({ ok: true, stop: true });
    expect(runner.calls.at(-1)!.options).toMatchObject({ env: { SUDOCADE_ARG_PID: '4100' } });
  });
});

describe('win-activate adapter', () => {
  const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

  it('activates by title with a constant script and the title in the environment', async () => {
    const { ctx, runner } = fakeContext([{ match: [PS, '…'], result: { stdout: 'ok\r\n' } }], { platform: 'win32', programs: { powershell: PS } });
    const r = await createAppActivateAdapter().focusTarget!(target({ WT_SESSION: 'x' }, { title: "api'; Remove-Item -Recurse C:\\" }), ctx);
    expect(r).toMatchObject({ ok: true, precision: 'window' });
    const call = runner.calls.find((c) => c.argv[0] === PS)!;
    expect(call.argv.at(-1)).toBe(APP_ACTIVATE_SCRIPT);
    expect(call.argv.join(' ')).not.toContain('Remove-Item');
    expect(call.options).toMatchObject({ cleanEnv: true, env: { SUDOCADE_ARG_TITLE: "api'; Remove-Item -Recurse C:\\" } });
  });

  it('skips short titles and reports a missing window', async () => {
    const { ctx } = fakeContext([{ match: [PS, '…'], result: { stdout: 'missing\r\n' } }], { platform: 'win32', programs: { powershell: PS } });
    expect((await createAppActivateAdapter().focusTarget!(target({}, { title: 'ab' }), ctx)).detail).toBe('the session has no usable title');
    expect((await createAppActivateAdapter().focusSelf!(selfTarget({}), ctx)).detail).toBe('no window with that title');
  });
});
