import { describe, expect, it } from 'vitest';
import type { ChainTarget } from '../types.js';
import { KITTEN_NO_MATCH, KITTEN_RC_OFF, WEZTERM_LIST } from '../fixtures/recorded.js';
import { fakeContext, openSpec, target } from '../testing/harness.js';
import { createGhosttyGtkAdapter, surfaceIdDecimal } from './ghostty-gtk.js';
import { createKittyAdapter, KITTY_REMOTE_HINT, kittySocket } from './kitty.js';
import {
  createAlacrittyAdapter,
  createEnvTerminalAdapter,
  createFootAdapter,
  createGnomeTerminalAdapter,
  createKonsoleAdapter,
  createXdgTerminalExecAdapter,
  createXtermAdapter,
  terminalVarArgv,
} from './openers.js';
import { createWeztermAdapter, parseWeztermList } from './wezterm.js';
import { oneCommand } from '../linux-open.js';

const KITTY = { TERM: 'xterm-kitty', KITTY_WINDOW_ID: '3', KITTY_LISTEN_ON: 'unix:/tmp/kitty-4000', KITTY_PID: '4000' };

describe('kitty adapter', () => {
  it('focuses the window over the explicit socket only', async () => {
    const { ctx, runner } = fakeContext([{ match: ['/usr/bin/kitten', '@', '--to', 'unix:/tmp/kitty-4000', 'focus-window', '--match', 'id:3'] }], {
      platform: 'linux',
      programs: { kitten: '/usr/bin/kitten' },
      env: { DISPLAY: ':0' },
    });
    const r = await createKittyAdapter().focusTarget!(target(KITTY), ctx);
    expect(r).toMatchObject({ ok: true, precision: 'exact', stop: true, resolved: { kind: 'kitty', id: '3' } });
    expect(runner.commands()[0]).toContain('--to unix:/tmp/kitty-4000');
  });

  it('on Wayland hands over to the compositor with the urgent hint and kitty pid', async () => {
    const { ctx } = fakeContext([{ match: ['/usr/bin/kitten', '…'] }], { platform: 'linux', programs: { kitten: '/usr/bin/kitten' }, env: { WAYLAND_DISPLAY: 'wayland-1' } });
    const r = await createKittyAdapter().focusTarget!(target(KITTY), ctx);
    expect(r.stop).toBe(false);
    expect(r.next as ChainTarget).toMatchObject({ urgent: true, emulatorPid: 4000 });
  });

  it('never talks to kitty without remote control, and explains how to enable it', async () => {
    const { ctx, runner } = fakeContext([], { platform: 'linux', programs: { kitten: '/usr/bin/kitten' } });
    const r = await createKittyAdapter().focusTarget!(target({ TERM: 'xterm-kitty', KITTY_WINDOW_ID: '3' }), ctx);
    expect(r).toMatchObject({ ok: false, permission: KITTY_REMOTE_HINT });
    expect(runner.commands()).toEqual([]);
  });

  it('maps kitty refusals and closed windows', async () => {
    const off = fakeContext([{ match: ['/usr/bin/kitten', '…'], result: { code: 1, stderr: KITTEN_RC_OFF } }], { platform: 'linux', programs: { kitten: '/usr/bin/kitten' } });
    expect((await createKittyAdapter().focusTarget!(target(KITTY), off.ctx)).permission).toBe(KITTY_REMOTE_HINT);
    const gone = fakeContext([{ match: ['/usr/bin/kitten', '…'], result: { code: 1, stderr: KITTEN_NO_MATCH } }], { platform: 'linux', programs: { kitten: '/usr/bin/kitten' } });
    expect((await createKittyAdapter().focusTarget!(target(KITTY), gone.ctx)).detail).toBe('kitty window 3 is gone');
    expect(kittySocket({ KITTY_LISTEN_ON: '--evil' })).toBeUndefined();
    expect(kittySocket({ KITTY_LISTEN_ON: 'fd:3' })).toBeUndefined();
  });

  it('opens an OS window over remote control, else starts kitty', async () => {
    const rc = fakeContext([{ match: ['/usr/bin/kitten', '…'] }], { platform: 'linux', programs: { kitten: '/usr/bin/kitten' } });
    expect((await createKittyAdapter().openWindow!(openSpec(KITTY), rc.ctx)).detail).toContain('remote control');
    const argv = rc.runner.calls[1]!.argv;
    expect(argv).toEqual(expect.arrayContaining(['launch', '--type=os-window', '--os-window-class', 'dev.ducky.hub', '--env', 'DUCKY_HUB=1']));
    expect(argv.join(' ')).not.toContain('sk-secret');

    const plain = fakeContext([{ match: ['/usr/bin/kitty', '…'] }], { platform: 'linux', programs: { kitty: '/usr/bin/kitty' } });
    expect((await createKittyAdapter().openWindow!(openSpec(), plain.ctx)).ok).toBe(true);
    const spawned = plain.runner.calls.find((c) => c.kind === 'detached')!;
    expect(spawned.argv.slice(0, 7)).toEqual(['/usr/bin/kitty', '--title', 'Shellduck', '--class', 'dev.ducky.hub', '--directory', '/home/u']);
    expect(spawned.options).toMatchObject({ cleanEnv: true });
  });
});

describe('wezterm adapter', () => {
  const list = { match: ['/usr/bin/wezterm', 'cli', '--no-auto-start', 'list', '--format', 'json'], result: { stdout: WEZTERM_LIST } };

  it('activates the tab and pane and passes the window title on (in-window step)', async () => {
    const { ctx, runner } = fakeContext([list, { match: ['/usr/bin/wezterm', 'cli', '--no-auto-start', 'activate-tab', '--tab-id', '3'] }, { match: ['/usr/bin/wezterm', 'cli', '--no-auto-start', 'activate-pane', '--pane-id', '7'] }], {
      platform: 'linux',
      programs: { wezterm: '/usr/bin/wezterm' },
    });
    const r = await createWeztermAdapter().focusTarget!(target({ TERM_PROGRAM: 'WezTerm', WEZTERM_PANE: '7', WEZTERM_UNIX_SOCKET: '/run/user/1000/wezterm/gui-sock-1' }), ctx);
    expect(r).toMatchObject({ ok: true, precision: 'exact', stop: false });
    expect(r.next as ChainTarget).toMatchObject({ windowTitle: 'claude — api', appWindows: 2 });
    expect(runner.calls[1]!.options).toMatchObject({ env: { WEZTERM_UNIX_SOCKET: '/run/user/1000/wezterm/gui-sock-1' } });
  });

  it('finds the pane by tty, and reports a closed pane', async () => {
    const { ctx } = fakeContext([list, { match: ['/usr/bin/wezterm', 'cli', '--no-auto-start', '…'] }], { platform: 'linux', programs: { wezterm: '/usr/bin/wezterm' } });
    expect((await createWeztermAdapter().focusTarget!(target({ TERM_PROGRAM: 'WezTerm' }, { tty: '/dev/pts/5' }), ctx)).resolved?.id).toBe('7');
    expect((await createWeztermAdapter().focusTarget!(target({ TERM_PROGRAM: 'WezTerm', WEZTERM_PANE: '99' }), ctx)).detail).toBe('the WezTerm pane is gone');
    expect(parseWeztermList('[{"pane_id":"x"}]')).toEqual([]);
  });

  it('spawns a window in the running GUI when invoked from WezTerm, else starts one', async () => {
    const inside = fakeContext([{ match: ['/usr/bin/wezterm', '--config', 'initial_cols=120', '--config', 'initial_rows=36', 'cli', '--no-auto-start', 'spawn', '…'] }], { platform: 'linux', programs: { wezterm: '/usr/bin/wezterm' } });
    expect((await createWeztermAdapter().openWindow!(openSpec({ TERM_PROGRAM: 'WezTerm' }), inside.ctx)).detail).toContain('wezterm cli');
    // Into the window's own GUI, and never into a server without windows (the hub ran there unseen).
    const own = fakeContext([{ match: ['/usr/bin/wezterm', '--config', 'initial_cols=120', '--config', 'initial_rows=36', 'cli', '--no-auto-start', 'spawn', '…'] }], { platform: 'linux', programs: { wezterm: '/usr/bin/wezterm' } });
    await createWeztermAdapter().openWindow!(openSpec({ TERM_PROGRAM: 'WezTerm', WEZTERM_UNIX_SOCKET: '/run/user/1/wezterm/gui-sock-7' }), own.ctx);
    expect((own.runner.calls.find((c) => c.argv.includes('spawn'))!.options as { env: Record<string, string> }).env).toEqual({ WEZTERM_UNIX_SOCKET: '/run/user/1/wezterm/gui-sock-7' });
    const outside = fakeContext([{ match: ['/usr/bin/wezterm', '--config', 'initial_cols=120', '--config', 'initial_rows=36', 'start', '…'] }], { platform: 'linux', programs: { wezterm: '/usr/bin/wezterm' } });
    expect((await createWeztermAdapter().openWindow!(openSpec(), outside.ctx)).ok).toBe(true);
    expect(outside.runner.calls.find((c) => c.kind === 'detached')!.argv).toEqual(['/usr/bin/wezterm', '--config', 'initial_cols=120', '--config', 'initial_rows=36', 'start', '--class', 'dev.ducky.hub', '--cwd', '/home/u', '--', '/usr/local/bin/node', '/opt/ducky/dist/main.js', 'hub']);
  });
});

describe('ghostty-gtk adapter', () => {
  const present = (id: string) => ({
    match: ['gdbus', 'call', '--session', '--dest', 'com.mitchellh.ghostty', '--object-path', '/com/mitchellh/ghostty', '--method', 'org.gtk.Actions.Activate', 'present-surface', `[<uint64 ${id}>]`, '{}'],
  });

  it('presents the surface by its id as an unsigned decimal', async () => {
    expect(surfaceIdDecimal('0x656b5f52024bf310')).toBe('7308039626169250576');
    expect(surfaceIdDecimal('0x1 ; x')).toBeUndefined();
    const { ctx } = fakeContext([present('7308039626169250576')], { platform: 'linux', env: { DISPLAY: ':0' } });
    expect(await createGhosttyGtkAdapter().focusTarget!(target({ GHOSTTY_SURFACE_ID: '0x656b5f52024bf310' }), ctx)).toMatchObject({ ok: true, precision: 'exact', stop: true });
  });

  it('on Wayland asks the compositor to finish the raise', async () => {
    const { ctx } = fakeContext([present('255')], { platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-1' } });
    const r = await createGhosttyGtkAdapter().focusTarget!(target({ GHOSTTY_SURFACE_ID: '0xff', TERM_PROGRAM: 'ghostty' }), ctx);
    expect(r).toMatchObject({ ok: true, stop: false });
    expect((r.next as ChainTarget).urgent).toBe(true);
  });

  it('fails without a surface id or when Ghostty does not answer', async () => {
    const { ctx } = fakeContext([], { platform: 'linux' });
    expect((await createGhosttyGtkAdapter().focusTarget!(target({ TERM_PROGRAM: 'ghostty' }), ctx)).detail).toContain('surface id');
    expect((await createGhosttyGtkAdapter().focusTarget!(target({ GHOSTTY_SURFACE_ID: '0xff' }), ctx)).detail).toBe('gdbus is missing');
  });

  it('opens with +new-window, else a separate process with its own class', async () => {
    const ok = fakeContext([{ match: ['/usr/bin/ghostty', '+new-window', '…'] }], { platform: 'linux', programs: { ghostty: '/usr/bin/ghostty' } });
    expect((await createGhosttyGtkAdapter().openWindow!(openSpec(), ok.ctx)).detail).toBe('new window in the running Ghostty');
    expect(ok.runner.calls[1]!.argv.slice(0, 5)).toEqual(['/usr/bin/ghostty', '+new-window', '--title=Shellduck', '--working-directory=/home/u', '-e']);
    const fallback = fakeContext([{ match: ['/usr/bin/ghostty', '+new-window', '…'], result: { code: 1 } }, { match: ['/usr/bin/ghostty', '…'] }], { platform: 'linux', programs: { ghostty: '/usr/bin/ghostty' } });
    expect((await createGhosttyGtkAdapter().openWindow!(openSpec(), fallback.ctx)).detail).toBe('new Ghostty process');
    expect(fallback.runner.calls.find((c) => c.kind === 'detached')!.argv[1]).toBe('--class=dev.ducky.hub');
  });
});

describe('konsole adapter', () => {
  it('selects the session over D-Bus as an in-window step', async () => {
    const env = { KONSOLE_DBUS_SERVICE: 'org.kde.konsole-2100', KONSOLE_DBUS_WINDOW: '/Windows/1', KONSOLE_DBUS_SESSION: '/Sessions/4' };
    const { ctx, runner } = fakeContext([{ match: ['/usr/bin/gdbus', '…'] }], { platform: 'linux', programs: { gdbus: '/usr/bin/gdbus', konsole: '/usr/bin/konsole' } });
    expect(await createKonsoleAdapter().focusTarget!(target(env), ctx)).toMatchObject({ ok: true, precision: 'tab', stop: false });
    expect(runner.commands()).toEqual(['/usr/bin/gdbus call --session --dest org.kde.konsole-2100 --object-path /Windows/1 --method org.kde.konsole.Window.setCurrentSession 4']);
    expect((await createKonsoleAdapter().focusTarget!(target({ ...env, KONSOLE_DBUS_SERVICE: 'org.evil' }), ctx)).ok).toBe(false);
  });
});

describe('openers', () => {
  const programs = { alacritty: '/usr/bin/alacritty', footclient: '/usr/bin/footclient', foot: '/usr/bin/foot', 'gnome-terminal': '/usr/bin/gnome-terminal', xterm: '/usr/bin/xterm', 'xdg-terminal-exec': '/usr/bin/xdg-terminal-exec' };

  it('xdg-terminal-exec gets the app id and title flags', async () => {
    const { ctx, runner } = fakeContext([{ match: ['/usr/bin/xdg-terminal-exec', '…'] }], { platform: 'linux', programs });
    expect((await createXdgTerminalExecAdapter().openWindow!(openSpec(), ctx)).ok).toBe(true);
    expect(runner.calls.find((c) => c.kind === 'detached')!.argv).toEqual([
      '/usr/bin/xdg-terminal-exec',
      '--app-id=dev.ducky.hub',
      '--title=Shellduck',
      '--',
      '/usr/local/bin/node',
      '/opt/ducky/dist/main.js',
      'hub',
    ]);
  });

  it('alacritty uses its IPC socket when invoked from Alacritty, else a process', async () => {
    const ipc = fakeContext([{ match: ['/usr/bin/alacritty', 'msg', '…'] }], { platform: 'linux', programs });
    await createAlacrittyAdapter().openWindow!(openSpec({ ALACRITTY_SOCKET: '/run/user/1000/Alacritty-wayland-1-5000.sock' }), ipc.ctx);
    expect(ipc.runner.commands()[0]).toContain('msg --socket /run/user/1000/Alacritty-wayland-1-5000.sock create-window --title Shellduck --class dev.ducky.hub');
    const plain = fakeContext([{ match: ['/usr/bin/alacritty', '…'] }], { platform: 'linux', programs });
    expect((await createAlacrittyAdapter().openWindow!(openSpec(), plain.ctx)).detail).toBe('new Alacritty process');
  });

  it('foot prefers footclient and passes the environment with -E', async () => {
    const { ctx, runner } = fakeContext([{ match: ['/usr/bin/footclient', '…'] }], { platform: 'linux', programs });
    expect((await createFootAdapter().openWindow!(openSpec(), ctx)).detail).toContain('footclient');
    expect(runner.calls.find((c) => c.argv[0] === '/usr/bin/footclient')!.options).toMatchObject({ cleanEnv: true, env: { DUCKY_HOME: '/home/u/.ducky' } });
  });

  it('gnome-terminal and xterm build their own argv shapes', async () => {
    const g = fakeContext([{ match: ['/usr/bin/gnome-terminal', '…'] }], { platform: 'linux', programs });
    await createGnomeTerminalAdapter().openWindow!(openSpec(), g.ctx);
    expect(g.runner.calls.find((c) => c.kind === 'detached')!.argv.slice(0, 5)).toEqual(['/usr/bin/gnome-terminal', '--window', '--working-directory=/home/u', '--geometry=120x36', '--']);
    const x = fakeContext([{ match: ['/usr/bin/xterm', '…'] }], { platform: 'linux', programs });
    await createXtermAdapter().openWindow!(openSpec(), x.ctx);
    expect(x.runner.calls.find((c) => c.kind === 'detached')!.argv.slice(0, 8)).toEqual(['/usr/bin/xterm', '-T', 'Shellduck', '-class', 'dev.ducky.hub', '-geometry', '120x36', '-e']);
  });

  it('$TERMINAL is split on whitespace and given the right exec flag', async () => {
    expect(terminalVarArgv('foot', ['a'])).toEqual(['foot', 'a']);
    expect(terminalVarArgv('/usr/bin/alacritty', ['a'])).toEqual(['/usr/bin/alacritty', '-e', 'a']);
    expect(terminalVarArgv('wezterm', ['a'])).toEqual(['wezterm', 'start', '--', 'a']);
    expect(terminalVarArgv('uxterm -e', ['a'])).toEqual(['uxterm', '-e', 'a']);
    // Omarchy's $TERMINAL is xdg-terminal-exec, which takes the command as it is.
    expect(terminalVarArgv('xdg-terminal-exec', ['a'])).toEqual(['xdg-terminal-exec', 'a']);
    expect(terminalVarArgv('/usr/bin/contour', ['a'])).toEqual(['/usr/bin/contour', 'terminal', '--', 'a']);
    expect(terminalVarArgv('terminology', ['a b', "it's"])).toEqual(['terminology', '-e', oneCommand(['a b', "it's"])]);
    expect(terminalVarArgv('  ', ['a'])).toBeUndefined();
    const { ctx, runner } = fakeContext([{ match: ['st', '…'] }], { platform: 'linux', programs: { st: '/usr/bin/st' }, env: { TERMINAL: 'st' } });
    expect((await createEnvTerminalAdapter().openWindow!(openSpec(), ctx)).ok).toBe(true);
    expect(runner.calls.find((c) => c.kind === 'detached')!.argv.slice(0, 2)).toEqual(['st', '-e']);
  });

  it('reports a missing program instead of starting anything', async () => {
    const { ctx, runner } = fakeContext([], { platform: 'linux' });
    expect(await createXtermAdapter().openWindow!(openSpec(), ctx)).toEqual({ ok: false, detail: 'xterm is not installed' });
    expect(runner.calls.filter((c) => c.kind === 'detached')).toEqual([]);
  });
});
