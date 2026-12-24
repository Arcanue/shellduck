import { describe, expect, it } from 'vitest';
import { NIRI_WINDOWS, SWAY_TREE, WINDOW_CALLS_LIST } from '../fixtures/recorded.js';
import { fakeContext, selfTarget, target } from '../testing/harness.js';
import { createGnomeShellAdapter, createKdeAdapter, createX11Adapter, gvariantString, isKwinId, parseWindowCalls } from './desktops.js';
import { createNiriAdapter, createSwayAdapter, parseNiriWindows, parseSwayTree } from './sway-niri.js';

describe('sway adapter', () => {
  const tree = { match: ['swaymsg', '-t', 'get_tree', '-r'], result: { stdout: SWAY_TREE } };

  it('parses leaf windows with app ids and X11 classes', () => {
    const w = parseSwayTree(SWAY_TREE);
    expect(w.map((x) => [x.id, x.pid, x.appIds[0], x.urgent])).toEqual([
      ['10', 3100, 'foot', false],
      ['11', 3200, 'dev.ducky.hub', false],
      ['12', 3300, 'XTerm', true],
    ]);
  });

  it('focuses the con of the terminal process', async () => {
    const { ctx, runner } = fakeContext([tree, { match: ['swaymsg', '[con_id=10] focus'] }], { platform: 'linux', env: { SWAYSOCK: '/run/user/1000/sway.sock' } });
    expect(await createSwayAdapter().focusTarget!(target({ TERM: 'foot' }, { emulatorPid: 3100 }), ctx)).toMatchObject({ ok: true, resolved: { kind: 'sway', id: '10' } });
    expect(runner.commands()).toContain('swaymsg [con_id=10] focus');
  });

  it('focuses the one urgent window when the terminal is unknown but just presented a surface', async () => {
    const { ctx, runner } = fakeContext([tree, { match: ['swaymsg', '[con_id=12] focus'] }], { platform: 'linux' });
    expect(await createSwayAdapter().focusTarget!(target({}, { urgent: true }), ctx)).toMatchObject({ ok: true, detail: 'focused the sway window (the urgent window)' });
    expect(runner.commands()).toContain('swaymsg [con_id=12] focus');
  });

  it('asks sway for the latest urgent window when several terminal windows match nothing', async () => {
    const twoFoot = JSON.stringify({
      id: 1,
      type: 'root',
      nodes: [
        { id: 30, type: 'con', name: 'a', app_id: 'foot', pid: 3100, nodes: [] },
        { id: 31, type: 'con', name: 'b', app_id: 'foot', pid: 3100, nodes: [] },
      ],
    });
    const { ctx, runner } = fakeContext([{ match: ['swaymsg', '-t', 'get_tree', '-r'], result: { stdout: twoFoot } }, { match: ['swaymsg', '[urgent=latest] focus'] }], { platform: 'linux' });
    expect((await createSwayAdapter().focusTarget!(target({}, { emulatorPid: 3100, title: 'zzzz', urgent: true }), ctx)).ok).toBe(true);
    expect(runner.commands()).toContain('swaymsg [urgent=latest] focus');
  });

  it('raises the hub by app id and needs SWAYSOCK to be available', async () => {
    const { ctx } = fakeContext([tree, { match: ['swaymsg', '[con_id=11] focus'] }], { platform: 'linux' });
    expect((await createSwayAdapter().focusSelf!(selfTarget({}), ctx)).ok).toBe(true);
    expect((await createSwayAdapter().detect(ctx)).available).toBe(false);
  });
});

describe('niri adapter', () => {
  it('parses windows and focuses by id', async () => {
    expect(parseNiriWindows(NIRI_WINDOWS).map((w) => w.id)).toEqual(['21', '22']);
    const { ctx, runner } = fakeContext([{ match: ['niri', 'msg', '--json', 'windows'], result: { stdout: NIRI_WINDOWS } }, { match: ['niri', 'msg', 'action', 'focus-window', '--id', '21'] }], {
      platform: 'linux',
    });
    expect((await createNiriAdapter().focusTarget!(target({}, { emulatorPid: 4242 }), ctx)).resolved?.id).toBe('21');
    expect((await createNiriAdapter().focusSelf!(selfTarget({}), ctx)).ok).toBe(false);
    expect(runner.commands()).toContain('niri msg action focus-window --id 22');
  });
});

describe('kde adapter', () => {
  const W1 = '{11111111-2222-3333-4444-555555555555}';
  const W2 = '{66666666-7777-8888-9999-000000000000}';

  it('finds the Konsole window of the session through kdotool', async () => {
    const { ctx, runner } = fakeContext(
      [
        { match: ['kdotool', 'search', '--class', 'org.kde.konsole'], result: { stdout: `${W1}\n${W2}\n` } },
        { match: ['kdotool', 'getwindowpid', W1], result: { stdout: '2100\n' } },
        { match: ['kdotool', 'getwindowname', W1], result: { stdout: 'api-server : claude — Konsole\n' } },
        { match: ['kdotool', 'getwindowpid', W2], result: { stdout: '2200\n' } },
        { match: ['kdotool', 'getwindowname', W2], result: { stdout: 'other — Konsole\n' } },
        { match: ['kdotool', 'windowactivate', W1] },
      ],
      { platform: 'linux', env: { XDG_CURRENT_DESKTOP: 'KDE' } },
    );
    const r = await createKdeAdapter().focusTarget!(target({ KONSOLE_DBUS_SESSION: '/Sessions/1' }, { emulatorPid: 2100 }), ctx);
    expect(r).toMatchObject({ ok: true, resolved: { kind: 'kde', id: W1 } });
    expect(runner.commands()).toContain(`kdotool windowactivate ${W1}`);
  });

  it('is only available on Plasma with kdotool installed', async () => {
    expect((await createKdeAdapter().detect(fakeContext([], { platform: 'linux', env: { XDG_CURRENT_DESKTOP: 'GNOME' } }).ctx)).available).toBe(false);
    const noTool = await createKdeAdapter().detect(fakeContext([], { platform: 'linux', env: { XDG_CURRENT_DESKTOP: 'KDE' } }).ctx);
    expect(noTool.reason).toContain('install kdotool');
    expect(isKwinId('{11111111-2222-3333-4444-555555555555}')).toBe(true);
    expect(isKwinId('$(id)')).toBe(false);
  });

  it('raises the hub by its class with an escaped title pattern', async () => {
    const { ctx, runner } = fakeContext([{ match: ['kdotool', 'search', '--class', 'dev.ducky.hub'], result: { stdout: `${W2}\n` } }, { match: ['kdotool', 'windowactivate', W2] }], {
      platform: 'linux',
    });
    expect((await createKdeAdapter().focusSelf!(selfTarget({}), ctx)).ok).toBe(true);
    expect(runner.commands()).toContain('kdotool search --name ^Shellduck$');
  });

  it('finds the hub in a Konsole window, whose title ends in the terminal’s name', async () => {
    const { ctx, runner } = fakeContext(
      [
        // Konsole's two windows (one process): a shell about Shellduck, then the hub's.
        { match: ['kdotool', 'search', '--all', '--pid', '2100'], result: { stdout: `${W1}\n${W2}\n` } },
        { match: ['kdotool', 'getwindowpid', W1], result: { stdout: '2100\n' } },
        { match: ['kdotool', 'getwindowname', W1], result: { stdout: '~/shellduck : bash — Konsole\n' } },
        { match: ['kdotool', 'getwindowpid', W2], result: { stdout: '2100\n' } },
        { match: ['kdotool', 'getwindowname', W2], result: { stdout: 'Shellduck — Konsole\n' } },
        { match: ['kdotool', 'windowactivate', W2] },
      ],
      { platform: 'linux' },
    );
    expect(await createKdeAdapter().focusSelf!(selfTarget({}, { emulatorPid: 2100 }), ctx)).toMatchObject({ ok: true, resolved: { id: W2 } });
    expect(runner.commands()).toContain(`kdotool windowactivate ${W2}`);
  });
});

describe('kde adapter: a session’s window', () => {
  const W3 = '{39ea51b6-6bf1-40a9-9b71-8ca5cf28a804}';
  const window = (id: string, pid: number, name: string) => [
    { match: ['kdotool', 'getwindowpid', id], result: { stdout: `${pid}\n` } },
    { match: ['kdotool', 'getwindowname', id], result: { stdout: `${name}\n` } },
    { match: ['kdotool', 'windowactivate', id] },
  ];

  it('goes by the process, so a terminal without a known window class works too', async () => {
    // cool-retro-term: not in any list here; its shell's parent (4396) owns the window.
    const { ctx, runner } = fakeContext([{ match: ['kdotool', 'search', '--all', '--pid', '4396'], result: { stdout: `${W3}\n` } }, ...window(W3, 4396, 'cool-retro-term')], { platform: 'linux' });
    expect(await createKdeAdapter().focusTarget!(target({ TERM: 'xterm-256color' }, { ancestorPids: [4396, 3] }), ctx)).toMatchObject({ ok: true, resolved: { id: W3 } });
    // Without --all, kdotool lists every window there is.
    expect(runner.commands().filter((c) => c.includes('--pid')).every((c) => c.includes('--all'))).toBe(true);
  });

  it('says so when nothing the session runs in owns a window', async () => {
    const { ctx } = fakeContext([{ match: ['kdotool', 'search', '--all', '--pid', '…'], result: { code: 0, stdout: '' } }], { platform: 'linux' });
    expect(await createKdeAdapter().focusTarget!(target({ TERM: 'xterm-256color' }, { ancestorPids: [4396] }), ctx)).toMatchObject({ ok: false, detail: 'no window belongs to the terminal process' });
  });
});

describe('gnome-shell adapter (Window Calls)', () => {
  const list = { match: ['gdbus', 'call', '--session', '--dest', 'org.gnome.Shell', '--object-path', '/org/gnome/Shell/Extensions/Windows', '--method', 'org.gnome.Shell.Extensions.Windows.List'], result: { stdout: WINDOW_CALLS_LIST } };
  const activate = (id: string) => ({ match: ['gdbus', 'call', '--session', '--dest', 'org.gnome.Shell', '--object-path', '/org/gnome/Shell/Extensions/Windows', '--method', 'org.gnome.Shell.Extensions.Windows.Activate', id] });

  it('unwraps the GVariant string and parses the window list', () => {
    expect(gvariantString("('[1, \\'a\\']',)")).toBe("[1, 'a']");
    const w = parseWindowCalls(WINDOW_CALLS_LIST);
    expect(w.map((x) => [x.id, x.pid, x.titles[0]])).toEqual([
      ['3141592653', 7000, 'api-server — claude'],
      ['2718281828', 7100, 'Shellduck'],
    ]);
  });

  it('activates the window of the terminal server and the hub', async () => {
    const { ctx } = fakeContext([list, activate('3141592653'), activate('2718281828')], { platform: 'linux', env: { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' } });
    expect((await createGnomeShellAdapter().focusTarget!(target({ GNOME_TERMINAL_SCREEN: '/org/gnome/Terminal/screen/1' }, { emulatorPid: 7000 }), ctx)).ok).toBe(true);
    expect((await createGnomeShellAdapter().focusSelf!(selfTarget({}), ctx)).resolved?.id).toBe('2718281828');
  });

  it('says to install the extension when it does not answer', async () => {
    const { ctx } = fakeContext([], { platform: 'linux', env: { XDG_CURRENT_DESKTOP: 'GNOME' }, programs: { gdbus: '/usr/bin/gdbus' } });
    expect((await createGnomeShellAdapter().detect(ctx)).reason).toContain('Window Calls');
  });
});

describe('x11 adapter', () => {
  it('activates WINDOWID after checking it belongs to the emulator', async () => {
    const { ctx, runner } = fakeContext([{ match: ['xdotool', 'getwindowpid', '62914571'], result: { stdout: '5000\n' } }, { match: ['xdotool', 'windowactivate', '62914571'] }], {
      platform: 'linux',
      programs: { xdotool: '/usr/bin/xdotool' },
    });
    expect((await createX11Adapter().focusTarget!(target({ WINDOWID: '62914571' }, { emulatorPid: 5000 }), ctx)).resolved?.id).toBe('62914571');
    expect(runner.commands()).toContain('xdotool windowactivate 62914571');
  });

  it('ignores an inherited WINDOWID and searches the emulator windows instead', async () => {
    const { ctx, runner } = fakeContext(
      [
        { match: ['xdotool', 'getwindowpid', '1234'], result: { stdout: '999\n' } },
        { match: ['xdotool', 'search', '--pid', '5000'], result: { stdout: '41943042\n' } },
        { match: ['xdotool', 'getwindowname', '41943042'], result: { stdout: 'api\n' } },
        { match: ['xdotool', 'windowactivate', '41943042'] },
      ],
      { platform: 'linux', programs: { xdotool: '/usr/bin/xdotool' } },
    );
    expect((await createX11Adapter().focusTarget!(target({ WINDOWID: '1234' }, { emulatorPid: 5000 }), ctx)).ok).toBe(true);
    expect(runner.commands()).not.toContain('xdotool windowactivate 1234');
  });

  const size = (id: string, width: number, height: number) => ({ match: ['xdotool', 'getwindowgeometry', '--shell', id], result: { stdout: `WINDOW=${id}\nX=0\nY=0\nWIDTH=${width}\nHEIGHT=${height}\nSCREEN=0\n` } });
  const name = (id: string, title: string) => ({ match: ['xdotool', 'getwindowname', id], result: { stdout: `${title}\n` } });
  const X11 = { platform: 'linux', programs: { xdotool: '/usr/bin/xdotool' } };

  it('does not take the hidden 10x10 window of a GTK terminal for a second one', async () => {
    const { ctx } = fakeContext(
      [{ match: ['xdotool', 'search', '--pid', '185'], result: { stdout: '6291457\n6291462\n' } }, size('6291457', 10, 10), size('6291462', 720, 440), name('6291462', 'Terminal'), { match: ['xdotool', 'windowactivate', '6291462'] }],
      X11,
    );
    expect(await createX11Adapter().focusTarget!(target({}, { emulatorPid: 185 }), ctx)).toMatchObject({ ok: true, resolved: { id: '6291462' } });
  });

  const desk = (id: string, code: number, out: string) => ({ match: ['xdotool', 'get_desktop_for_window', id], result: { code, stdout: `${out}\n` } });
  const active = (id: string) => ({ match: ['xdotool', 'getactivewindow'], result: { stdout: `${id}\n` } });

  it('does not take the hidden 200x200 window of an Electron app for a second one (VSCodium, Cursor, Hyper)', async () => {
    const { ctx } = fakeContext(
      [
        { match: ['xdotool', 'search', '--pid', '24'], result: { stdout: '8388609\n8388610\n6291459\n' } },
        size('8388609', 10, 10),
        size('8388610', 200, 200),
        size('6291459', 1280, 900),
        desk('8388610', 1, '0'),
        desk('6291459', 0, '0'),
        name('6291459', 'work - VSCodium'),
        { match: ['xdotool', 'windowactivate', '6291459'] },
        active('6291459'),
      ],
      X11,
    );
    expect(await createX11Adapter().focusTarget!(target({}, { emulatorPid: 24 }), ctx)).toMatchObject({ ok: true, resolved: { id: '6291459' } });
  });

  it('keeps a window that is on every desktop: two windows stay two', async () => {
    const { ctx, runner } = fakeContext(
      [{ match: ['xdotool', 'search', '--pid', '14'], result: { stdout: '4194327\n4194308\n' } }, size('4194327', 1202, 859), size('4194308', 1280, 1024), desk('4194327', 0, '0'), desk('4194308', 1, '-1'), name('4194327', 'one'), name('4194308', 'two')],
      X11,
    );
    expect(await createX11Adapter().focusTarget!(target({}, { emulatorPid: 14 }), ctx)).toMatchObject({ ok: false, detail: 'the terminal has 2 windows' });
    expect(runner.commands().some((c) => c.includes('windowactivate'))).toBe(false);
  });

  it('finds the window of a terminal nobody here knows through the processes above the session', async () => {
    const { ctx } = fakeContext(
      [{ match: ['xdotool', 'search', '--pid', '700'], result: { code: 1 } }, { match: ['xdotool', 'search', '--pid', '690'], result: { stdout: '555\n' } }, name('555', 'termit'), { match: ['xdotool', 'windowactivate', '555'] }, active('555')],
      X11,
    );
    expect(await createX11Adapter().focusTarget!(target({}, { ancestorPids: [700, 690, 3] }), ctx)).toMatchObject({ ok: true, resolved: { id: '555' } });
  });

  it('does not say it worked when the window stayed where it was (a hidden Guake, the inner window of pterm)', async () => {
    const { ctx } = fakeContext(
      [{ match: ['xdotool', 'search', '--pid', '2179'], result: { stdout: '777\n' } }, name('777', 'Guake!'), { match: ['xdotool', 'windowactivate', '777'] }, active('17')],
      X11,
    );
    expect(await createX11Adapter().focusTarget!(target({}, { emulatorPid: 2179 }), ctx)).toMatchObject({ ok: false, precision: 'none', detail: 'the X11 window did not come to the front' });
    const pterm = fakeContext([{ match: ['xdotool', 'getwindowpid', '888'], result: { code: 1 } }, { match: ['xdotool', 'search', '--pid', '1598'], result: { stdout: '880\n' } }, name('880', 'pterm'), { match: ['xdotool', 'windowactivate', '888'] }, { match: ['xdotool', 'windowactivate', '880'] }, active('880')], X11);
    expect(await createX11Adapter().focusTarget!(target({ WINDOWID: '888' }, { ancestorPids: [1598] }), pterm.ctx)).toMatchObject({ ok: true, resolved: { id: '880' } });
  });

  it('finds the hub’s window by its terminal when the title has the terminal’s name in it', async () => {
    const { ctx } = fakeContext(
      [
        { match: ['xdotool', 'search', '--class', 'dev.ducky.hub'], result: { code: 1 } },
        { match: ['xdotool', 'search', '--name', '^Shellduck$'], result: { code: 1 } },
        { match: ['xdotool', 'search', '--pid', '1098'], result: { stdout: '4194307\n4194320\n' } },
        size('4194307', 944, 700),
        size('4194320', 944, 700),
        name('4194307', 'zsh — COSMIC Terminal'),
        name('4194320', 'Shellduck — COSMIC Terminal'),
        { match: ['xdotool', 'windowactivate', '4194320'] },
      ],
      X11,
    );
    expect(await createX11Adapter().focusSelf!(selfTarget({}, { emulatorPid: 1098 }), ctx)).toMatchObject({ ok: true, resolved: { id: '4194320' } });
  });

  it('falls back to wmctrl with a hex id', async () => {
    const { ctx, runner } = fakeContext([{ match: ['wmctrl', '-i', '-a', '0x3c0000b'] }], { platform: 'linux', programs: { wmctrl: '/usr/bin/wmctrl' } });
    expect((await createX11Adapter().focusTarget!(target({ WINDOWID: '62914571' }), ctx)).ok).toBe(true);
    expect(runner.commands()).toEqual(['wmctrl -i -a 0x3c0000b']);
  });

  it('needs a display and a tool', async () => {
    expect((await createX11Adapter().detect(fakeContext([], { platform: 'linux' }).ctx)).available).toBe(false);
    expect((await createX11Adapter().detect(fakeContext([], { platform: 'linux', env: { DISPLAY: ':0' } }).ctx)).reason).toContain('xdotool');
    const { ctx } = fakeContext([{ match: ['wmctrl', '-F', '-a', 'Shellduck'] }], { platform: 'linux', programs: { wmctrl: '/usr/bin/wmctrl' } });
    expect((await createX11Adapter().focusSelf!(selfTarget({}), ctx)).ok).toBe(true);
  });
});
