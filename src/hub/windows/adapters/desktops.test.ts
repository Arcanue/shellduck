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
    expect(runner.commands()).toContain('kdotool search --name ^Ducky Games$');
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
      ['2718281828', 7100, 'Ducky Games'],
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

  it('falls back to wmctrl with a hex id', async () => {
    const { ctx, runner } = fakeContext([{ match: ['wmctrl', '-i', '-a', '0x3c0000b'] }], { platform: 'linux', programs: { wmctrl: '/usr/bin/wmctrl' } });
    expect((await createX11Adapter().focusTarget!(target({ WINDOWID: '62914571' }), ctx)).ok).toBe(true);
    expect(runner.commands()).toEqual(['wmctrl -i -a 0x3c0000b']);
  });

  it('needs a display and a tool', async () => {
    expect((await createX11Adapter().detect(fakeContext([], { platform: 'linux' }).ctx)).available).toBe(false);
    expect((await createX11Adapter().detect(fakeContext([], { platform: 'linux', env: { DISPLAY: ':0' } }).ctx)).reason).toContain('xdotool');
    const { ctx } = fakeContext([{ match: ['wmctrl', '-F', '-a', 'Ducky Games'] }], { platform: 'linux', programs: { wmctrl: '/usr/bin/wmctrl' } });
    expect((await createX11Adapter().focusSelf!(selfTarget({}), ctx)).ok).toBe(true);
  });
});
