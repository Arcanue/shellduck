/**
 * Every terminal people use on Linux, one row each, through the whole window service on a simulated
 * Hyprland desktop: name it (from the process tree, and from the variables where it sets any), open the
 * hub from it, focus the hub again, jump to a session in it. The variables, the process names, the app ids
 * and the titles are what each program gave when it was asked (docs/architecture/hub.md §13). A new terminal
 * is a new row. Nothing here starts a process.
 */

import { describe, expect, it } from 'vitest';
import { headlessBenchCaps } from '../../engine/index.js';
import { pickTerminalEnv, type TerminalEnv } from '../contracts/index.js';
import { createWindowChain } from './chain.js';
import { linuxSummary } from './doctor.js';
import { HYPR_VERSION_055 } from './fixtures/recorded.js';
import { envOnTerminal, identifyTerminal, terminalDisplayName, type TerminalId } from './identify.js';
import { createLinuxNotifier, NOTIFY_SEND_TIMEOUT_MS } from './linux-notify.js';
import { oneCommand } from './linux-open.js';
import { ancestorsOf, findEmulator, parsePsTable } from './procinfo.js';
import { resolveSelfTarget } from './self.js';
import { ANY_REST, createFakeRunner, fakeContext, NOW, openSpec, target, type FakeRunner, type RunnerFixture } from './testing/harness.js';

interface Row {
  readonly terminal: TerminalId;
  /** What the written directions call it. */
  readonly name: string;
  /** What it sets for its shell. */
  readonly env: Readonly<Record<string, string>>;
  /** False: nothing the hub keeps of `env` names it (only the process tree can). */
  readonly named: boolean;
  /** `ps -o comm=` of the process above the shell (15 characters at most). */
  readonly process: string;
  /** Its window's app id, and the title of a hub window it opened. */
  readonly appId: string;
  readonly title: string;
  /** The program that opens a window, and how that command begins (it ends in the hub's own). */
  readonly program: string;
  readonly opens: string;
  /** The running copy starts the command with its own variables, so the hub's are in the command (GNOME Terminal's client passes ours on by itself). */
  readonly carriesEnv?: true;
}

const VTE = { TERM: 'xterm-256color', COLORTERM: 'truecolor', VTE_VERSION: '8403' };
const PLAIN = { TERM: 'xterm-256color', COLORTERM: 'truecolor' };

const ROWS: readonly Row[] = [
  { terminal: 'foot', name: 'foot', env: { TERM: 'foot', COLORTERM: 'truecolor' }, named: true, process: 'foot', appId: 'dev.ducky.hub', title: 'Shellduck', program: 'foot', opens: '--title Shellduck --app-id dev.ducky.hub --working-directory /home/u --window-size-chars 120x36' },
  { terminal: 'alacritty', name: 'Alacritty', env: { TERM: 'alacritty', COLORTERM: 'truecolor', ALACRITTY_WINDOW_ID: '4194308' }, named: true, process: 'alacritty', appId: 'dev.ducky.hub', title: 'Shellduck', program: 'alacritty', opens: 'msg create-window --title Shellduck --class dev.ducky.hub --working-directory /home/u -o window.dimensions.columns=120 -o window.dimensions.lines=36 -e /usr/bin/env', carriesEnv: true },
  { terminal: 'konsole', name: 'Konsole', env: { ...PLAIN, KONSOLE_VERSION: '261200', KONSOLE_DBUS_SESSION: '/Sessions/1' }, named: true, process: 'konsole', appId: 'org.kde.konsole', title: 'Shellduck — Konsole', program: 'konsole', opens: '--workdir /home/u -p tabtitle=Shellduck -p TerminalColumns=120 -p TerminalRows=36 -e /usr/local/bin/node' },
  { terminal: 'gnome-terminal', name: 'GNOME Terminal', env: { ...VTE, GNOME_TERMINAL_SCREEN: '/org/gnome/Terminal/screen/a_b' }, named: true, process: 'gnome-terminal-', appId: 'org.gnome.Terminal', title: 'Shellduck', program: 'gnome-terminal', opens: '--window --working-directory=/home/u --geometry=120x36 -- /usr/local/bin/node' },
  { terminal: 'gnome-console', name: 'GNOME Console', env: { ...VTE, TERM_PROGRAM: 'kgx', TERM_PROGRAM_VERSION: '51.0' }, named: true, process: 'kgx', appId: 'org.gnome.Console', title: 'Shellduck', program: 'kgx', opens: '--working-directory=/home/u -- /usr/bin/env', carriesEnv: true },
  { terminal: 'xfce4-terminal', name: 'Xfce Terminal', env: VTE, named: false, process: 'xfce4-terminal', appId: 'xfce4-terminal', title: 'Shellduck', program: 'xfce4-terminal', opens: '--title=Shellduck --working-directory=/home/u --geometry=120x36 -x /usr/bin/env', carriesEnv: true },
  { terminal: 'mate-terminal', name: 'MATE Terminal', env: VTE, named: false, process: 'mate-terminal', appId: 'mate-terminal', title: 'Shellduck', program: 'mate-terminal', opens: '--window --title=Shellduck --working-directory=/home/u --geometry=120x36 -x /usr/bin/env', carriesEnv: true },
  { terminal: 'tilix', name: 'Tilix', env: VTE, named: false, process: 'tilix', appId: 'tilix', title: 'Tilix: Shellduck', program: 'tilix', opens: '--action=app-new-window --working-directory=/home/u --geometry=120x36 -e /usr/bin/env', carriesEnv: true },
  { terminal: 'terminator', name: 'Terminator', env: VTE, named: false, process: 'terminator', appId: 'terminator', title: 'Shellduck', program: 'terminator', opens: '-T Shellduck --working-directory=/home/u --geometry=1080x720 -x /usr/bin/env', carriesEnv: true },
  { terminal: 'lxterminal', name: 'LXTerminal', env: VTE, named: false, process: 'lxterminal', appId: 'lxterminal', title: 'Shellduck', program: 'lxterminal', opens: '--title=Shellduck --working-directory=/home/u --geometry=120x36 -e /usr/bin/env', carriesEnv: true },
  { terminal: 'qterminal', name: 'QTerminal', env: PLAIN, named: false, process: 'qterminal', appId: 'qterminal', title: 'Shellduck', program: 'qterminal', opens: '--qwindowgeometry 1080x720 --workdir /home/u -e /usr/local/bin/node' },
  { terminal: 'deepin-terminal', name: 'Deepin Terminal', env: PLAIN, named: false, process: 'deepin-terminal', appId: 'deepin-terminal', title: 'Shellduck', program: 'deepin-terminal', opens: '-w /home/u -e /usr/bin/env', carriesEnv: true },
  { terminal: 'terminology', name: 'Terminology', env: { TERM: 'xterm-256color', TERM_PROGRAM: 'terminology', TERM_PROGRAM_VERSION: '1.14.0' }, named: true, process: 'terminology', appId: 'terminology', title: 'Shellduck', program: 'terminology', opens: `-T Shellduck -d /home/u -g 120x36 -e ${oneCommand(openSpec().argv)}` },
  { terminal: 'cosmic-term', name: 'COSMIC Terminal', env: { ...PLAIN, ALACRITTY_WINDOW_ID: '0' }, named: true, process: 'cosmic-term', appId: 'com.system76.CosmicTerm', title: 'Shellduck — COSMIC Terminal', program: 'cosmic-term', opens: '-- /usr/local/bin/node' },
  { terminal: 'contour', name: 'Contour', env: { TERM: 'contour', COLORTERM: 'truecolor', TERM_PROGRAM: 'contour' }, named: true, process: 'contour', appId: 'org.contourterminal.Contour', title: 'Shellduck - Contour', program: 'contour', opens: 'terminal working-directory /home/u -- /usr/local/bin/node' },
  { terminal: 'rio', name: 'Rio', env: { TERM: 'rio', COLORTERM: 'truecolor', TERM_PROGRAM: 'rio', TERM_PROGRAM_VERSION: '0.5.32' }, named: true, process: 'rio', appId: 'rio', title: 'Shellduck', program: 'rio', opens: '--working-dir /home/u -e /usr/local/bin/node' },
  { terminal: 'urxvt', name: 'urxvt', env: { TERM: 'rxvt-unicode-256color', COLORTERM: 'rxvt-xpm' }, named: true, process: 'urxvt', appId: 'URxvt', title: 'Shellduck', program: 'urxvt', opens: '-title Shellduck -name dev.ducky.hub -geometry 120x36 -e /usr/local/bin/node' },
  { terminal: 'st', name: 'st', env: { TERM: 'st-256color' }, named: true, process: 'st', appId: 'dev.ducky.hub', title: 'Shellduck', program: 'st', opens: '-t Shellduck -c dev.ducky.hub -g 120x36 -e /usr/local/bin/node' },
  { terminal: 'xterm', name: 'xterm', env: { TERM: 'xterm', XTERM_VERSION: 'XTerm(414)' }, named: false, process: 'xterm', appId: 'dev.ducky.hub', title: 'Shellduck', program: 'xterm', opens: '-T Shellduck -class dev.ducky.hub -geometry 120x36 -e /usr/local/bin/node' },
];

const DESKTOP = { HOME: '/home/u', PATH: '/usr/bin', HYPRLAND_INSTANCE_SIGNATURE: 'abc_123_456', WAYLAND_DISPLAY: 'wayland-1' };
const HERE: TerminalEnv = { HYPRLAND_INSTANCE_SIGNATURE: DESKTOP.HYPRLAND_INSTANCE_SIGNATURE, WAYLAND_DISPLAY: DESKTOP.WAYLAND_DISPLAY };
/** The terminal's process, the session in it, and the hub in a second window. */
const TERMINAL = 812;
const SESSION = 950;
const HUB = 4100;
const tree = (row: Row): string =>
  ['    1     0 systemd', '  700     1 Hyprland', `  812   700 ${row.process}`, '  901   812 zsh', '  950   901 claude', ' 4000   812 node', ' 4100  4000 node'].join('\n');
const client = (address: string, row: Row, title: string, pid = TERMINAL) => ({ address, pid, class: row.appId, initialClass: row.appId, title, initialTitle: title, focusHistoryID: 3, mapped: true });
const HUB_WINDOW = '0xb0b';
const SESSION_WINDOW = '0xa0a';

/** A desktop with `row` as the terminal; `hub`: the hub's window is open too. */
function desktop(row: Row, options: { readonly hub?: boolean; readonly programs?: Readonly<Record<string, string>>; readonly invokingPids?: readonly number[] } = {}): { chain: ReturnType<typeof createWindowChain>; runner: FakeRunner } {
  // A terminal's own app id for the session's window; the hub's may be ours.
  const own = { ...row, appId: row.appId === 'dev.ducky.hub' ? row.program : row.appId };
  const windows = [client(SESSION_WINDOW, own, '✳ api-server'), ...(options.hub === true ? [client(HUB_WINDOW, row, row.title)] : []), client('0xc0c', { ...row, appId: 'firefox' }, 'Docs', 9900)];
  const fixtures: RunnerFixture[] = [
    { match: ['ps', '-A', ANY_REST], result: { stdout: tree(row) } },
    { match: ['ps', ANY_REST], result: { stdout: 'pts/3\n' } },
    { match: ['hyprctl', '-j', 'version'], result: { stdout: HYPR_VERSION_055 } },
    { match: ['hyprctl', '-j', 'clients'], result: { stdout: JSON.stringify(windows) } },
    { match: ['hyprctl', 'dispatch', ANY_REST], result: { stdout: 'ok\n' } },
    // Every installed terminal starts.
    { match: (a) => a[0]!.startsWith('/usr/bin/') && a[0] !== '/usr/bin/hyprctl' },
  ];
  const runner = createFakeRunner(fixtures, { platform: 'linux', programs: { hyprctl: '/usr/bin/hyprctl', [row.program]: `/usr/bin/${row.program}`, ...options.programs } });
  return { runner, chain: createWindowChain({ platform: 'linux', env: DESKTOP, runner, now: () => NOW, ...(options.invokingPids !== undefined ? { invokingPids: options.invokingPids } : {}) }) };
}

const focused = (runner: FakeRunner): string[] => runner.commands().flatMap((c) => /address:(0x[0-9a-f]+)/.exec(c)?.[1] ?? []);

describe.each(ROWS.map((r) => [r.name, r] as const))('Linux terminals: %s', (_name, row) => {
  const env = pickTerminalEnv({ ...row.env, ...HERE });

  it('is named by the process tree, and by its variables where they say it', () => {
    expect(findEmulator(parsePsTable(tree(row)), SESSION, 'linux')).toEqual({ pid: TERMINAL, terminal: row.terminal });
    expect(identifyTerminal(envOnTerminal(env, row.terminal))).toBe(row.terminal);
    expect(terminalDisplayName(envOnTerminal(env, row.terminal))).toBe(row.name);
    if (row.named) expect(identifyTerminal(env)).toBe(row.terminal);
    else expect(identifyTerminal(env)).not.toBe(row.terminal);
  });

  it('opens the hub in a window of its own, also when only the process tree names it', async () => {
    // foot is installed too, and would be the default: the hub still opens where /play was typed.
    const { chain, runner } = desktop(row, { invokingPids: [SESSION], programs: { foot: '/usr/bin/foot' } });
    const r = await chain.openWindow(openSpec(env), { kind: 'auto' });
    expect(r, r.detail).toMatchObject({ ok: true, adapter: row.terminal });
    const call = runner.calls.find((c) => c.argv[0] === `/usr/bin/${row.program}`)!;
    const line = call.argv.slice(1).join(' ');
    expect(line.startsWith(row.opens), line).toBe(true);
    // The last words are the hub's command, whole, whatever the terminal's own quoting rules are.
    expect(line.endsWith(row.terminal === 'terminology' ? oneCommand(openSpec().argv) : openSpec().argv.join(' ')), line).toBe(true);
    // A copy that already runs starts the hub with its own variables: ours go along, no secret among them.
    expect(line.includes('DUCKY_HOME=/home/u/.ducky')).toBe(row.carriesEnv === true);
    expect(runner.calls.some((c) => c.argv.some((a) => a.includes('sk-secret')))).toBe(false);
  });

  it('opens the hub in the terminal the settings name', async () => {
    const { chain } = desktop(row, { invokingPids: [SESSION], programs: { foot: '/usr/bin/foot' } });
    expect(await chain.openWindow(openSpec(env), { kind: 'adapter', id: 'foot' })).toMatchObject({ ok: true, adapter: 'foot' });
  });

  it('finds the hub’s window again, and the session’s next to it', async () => {
    const { chain, runner } = desktop(row, { hub: true });
    const self = await resolveSelfTarget({ pid: HUB, env, ctx: chain.context });
    expect(self).toMatchObject({ emulatorPid: TERMINAL });
    expect(identifyTerminal(self.env)).toBe(row.terminal);
    expect(await chain.focusSelf(self)).toMatchObject({ ok: true, precision: 'window' });
    expect(focused(runner)).toEqual([HUB_WINDOW]);
    // The terminal owns both windows. The hub's is never taken for the session's, whatever is known of it.
    const jump = await chain.focus(target(env, { agentPid: SESSION, title: 'something else' }));
    expect(jump, JSON.stringify(jump.attempts)).toMatchObject({ ok: true, precision: 'window' });
    expect(focused(runner)).toEqual([HUB_WINDOW, SESSION_WINDOW]);
  });
});

describe('Linux: which terminal it is', () => {
  const find = (lines: readonly string[], pid: number) => findEmulator(parsePsTable(lines.join('\n')), pid, 'linux');

  it('reads through what a terminal started from another one inherits', () => {
    // Xfce Terminal started from kitty: kitty's socket and window id must not steer a jump.
    const inherited: TerminalEnv = { ...pickTerminalEnv(VTE), KITTY_WINDOW_ID: '3', KITTY_LISTEN_ON: 'unix:/tmp/kitty', TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '0x1', WAYLAND_DISPLAY: 'wayland-1', TMUX_PANE: '%1' };
    const env = envOnTerminal(inherited, 'xfce4-terminal');
    expect(identifyTerminal(env)).toBe('xfce4-terminal');
    for (const key of ['KITTY_WINDOW_ID', 'KITTY_LISTEN_ON', 'GHOSTTY_SURFACE_ID'] as const) expect(env).not.toHaveProperty(key);
    expect(env).toMatchObject({ WAYLAND_DISPLAY: 'wayland-1', TMUX_PANE: '%1' });
  });

  it('keeps a terminal’s own variables when its TERM was changed in the settings', () => {
    // Omarchy's foot and Alacritty say TERM=xterm-256color.
    const alacritty: TerminalEnv = { TERM: 'xterm-256color', ALACRITTY_WINDOW_ID: '94', ALACRITTY_SOCKET: '/run/user/1000/Alacritty-1.sock' };
    expect(envOnTerminal(alacritty, 'alacritty')).toMatchObject(alacritty);
    expect(identifyTerminal(envOnTerminal(pickTerminalEnv(PLAIN), 'foot'))).toBe('foot');
  });

  it('changes nothing when the variables already say it', () => {
    const env: TerminalEnv = { TERM: 'xterm-kitty', KITTY_WINDOW_ID: '3', KITTY_LISTEN_ON: 'unix:/tmp/kitty' };
    expect(envOnTerminal(env, 'kitty')).toBe(env);
  });

  it('finds the window owner above helpers, and Ptyxis through its agent', () => {
    expect(find(['100 1 code', '110 100 code', '120 110 code', '130 120 bash', '140 130 claude'], 140)).toEqual({ pid: 100, terminal: 'vscode' });
    expect(find(['100 1 codium', '130 100 bash'], 130)).toEqual({ pid: 100, terminal: 'vscode', bundleId: 'com.vscodium' });
    expect(find(['100 1 ptyxis', '110 100 ptyxis-agent', '130 110 bash'], 130)).toEqual({ pid: 100, terminal: 'ptyxis' });
    expect(find(['110 1 ptyxis-agent', '130 110 bash'], 130)).toEqual({ pid: 110, terminal: 'ptyxis' });
    expect(find(['100 1 stterm', '130 100 bash'], 130)).toEqual({ pid: 100, terminal: 'st' });
  });

  it('stops at a tmux server and at names it does not know', () => {
    expect(find(['100 1 foot', '110 100 tmux: server', '130 110 bash'], 130)).toBeUndefined();
    expect(find(['100 1 toString', '130 100 bash'], 130)).toBeUndefined();
    // macOS app names mean nothing here.
    expect(find(['100 1 terminal', '130 100 bash'], 130)).toBeUndefined();
  });

  it('knows the editors by the names their packages have', () => {
    // Read from the real programs: Arch runs Code - OSS as `electron` under `code-oss`; Devin is Windsurf's new name.
    expect(find(['90 1 code-oss', '100 90 electron', '130 100 bash'], 130)).toEqual({ pid: 90, terminal: 'vscode' });
    expect(find(['90 1 devin-desktop', '100 90 devin-desktop', '130 100 bash'], 130)).toEqual({ pid: 90, terminal: 'windsurf' });
  });

  it('lists what is above a session in a terminal nobody here knows, and nothing across a tmux server', () => {
    const above = (lines: readonly string[], pid: number) => ancestorsOf(parsePsTable(lines.join('\n')), pid);
    expect(above(['90 1 gnome-session', '100 90 cool-retro-term', '130 100 bash', '140 130 claude'], 140)).toEqual([130, 100, 90]);
    expect(above(['80 1 systemd', '100 80 pterm', '130 100 bash'], 130)).toEqual([100]);
    expect(above(['100 1 pterm', '110 100 tmux: server', '130 110 bash'], 130)).toEqual([]);
    expect(above(['130 130 loop'], 130)).toEqual([130]);
  });

  it('jumps to a window of a terminal nobody here knows', async () => {
    const unknown: Row = { ...ROWS[0]!, process: 'cool-retro-term', appId: 'cool-retro-term', title: 'cool-retro-term' };
    const { chain } = desktop(unknown);
    const result = await chain.focus(target({ TERM: 'xterm-256color', ...HERE }, { agentPid: SESSION }));
    expect(result).toMatchObject({ precision: 'window' });
  });
});

describe('Linux: where the hub opens', () => {
  const xfce = ROWS.find((r) => r.terminal === 'xfce4-terminal')!;

  it('asks the next process when the first has no terminal above it (/play detaches ducky open)', async () => {
    const { chain } = desktop(xfce, { invokingPids: [1, SESSION], programs: { foot: '/usr/bin/foot' } });
    expect(await chain.openWindow(openSpec({ ...pickTerminalEnv(VTE), ...HERE }), { kind: 'auto' })).toMatchObject({ ok: true, adapter: 'xfce4-terminal' });
  });

  it('goes by the variables inside tmux and over SSH, where the tree leads elsewhere', async () => {
    for (const more of [{ TMUX: '/tmp/t,1,0' }, { SSH_CONNECTION: '10.0.0.1 1 10.0.0.2 22' }] as TerminalEnv[]) {
      const { chain, runner } = desktop(xfce, { invokingPids: [SESSION], programs: { foot: '/usr/bin/foot' } });
      await chain.openWindow(openSpec({ TERM: 'foot', ...HERE, ...more }), { kind: 'auto' });
      expect(runner.calls.some((c) => c.argv[0] === 'ps')).toBe(false);
    }
  });

  it('falls back to a terminal that is installed when this one cannot open a window', async () => {
    const vscode: Row = { ...xfce, terminal: 'vscode', name: 'VS Code', process: 'code', program: 'code' };
    const { chain } = desktop(vscode, { invokingPids: [SESSION], programs: { terminator: '/usr/bin/terminator' } });
    expect(await chain.openWindow(openSpec({ TERM: 'xterm-256color', TERM_PROGRAM: 'vscode', ...HERE }), { kind: 'auto' })).toMatchObject({ ok: true, adapter: 'terminator' });
  });
});

describe('Linux: desktop notifications through notify-send', () => {
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
  const notify = async (fixtures: readonly RunnerFixture[], programs: Record<string, string> = { 'notify-send': '/usr/bin/notify-send' }) => {
    const { ctx, runner, logs } = fakeContext(fixtures, { platform: 'linux', programs });
    let bells = 0;
    createLinuxNotifier(ctx, () => bells++)('-api needs you', 'Allow <Bash> & go on?');
    await settle();
    return { argv: runner.calls.find((c) => c.argv.length > 1)?.argv, bells: () => bells, logs };
  };

  it('passes the text as arguments, after the options and with markup escaped', async () => {
    const n = await notify([{ match: ['/usr/bin/notify-send', ANY_REST] }]);
    expect(n.argv).toEqual(['/usr/bin/notify-send', '-a', 'Shellduck', '--', '-api needs you', 'Allow &lt;Bash&gt; &amp; go on?']);
    expect(n.bells()).toBe(0);
  });

  it('rings the bell when there is no notify-send, or no service to show it', async () => {
    const missing = await notify([], {});
    expect(missing.bells()).toBe(1);
    expect(missing.logs).toEqual(['notify: notify-send is missing']);
    const refused = await notify([{ match: ['/usr/bin/notify-send', ANY_REST], result: { code: 1, stderr: 'GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown\n' } }]);
    expect(refused.bells()).toBe(1);
    expect(refused.logs[0]).toContain('ServiceUnknown');
    expect(NOTIFY_SEND_TIMEOUT_MS).toBeLessThan(5_000);
  });
});

describe('Linux: what ducky doctor says first', () => {
  const caps = { ...headlessBenchCaps('linux'), colorDepth: 'truecolor' as const };
  const withReleases = { ...caps, keyboard: { ...caps.keyboard, releaseEvents: true } };
  const without = { ...caps, keyboard: { ...caps.keyboard, releaseEvents: false } };
  const ask = async (row: Row, env: Record<string, string>, programs: Record<string, string>) => {
    const runner = createFakeRunner([{ match: ['ps', '-A', ANY_REST], result: { stdout: tree(row) } }, { match: ['hyprctl', '-j', 'version'], result: { stdout: HYPR_VERSION_055 } }], { platform: 'linux', programs });
    return linuxSummary({ env: { ...row.env, ...env } as Record<string, string>, runner, pid: SESSION });
  };
  const xfce = ROWS.find((r) => r.terminal === 'xfce4-terminal')!;

  it('names the terminal by the process tree and says what a jump reaches', async () => {
    const d = await ask(xfce, { ...DESKTOP }, { hyprctl: '/usr/bin/hyprctl' });
    const s = d.terminalSummary(without, {}, 'linux');
    expect(s).toMatchObject({ name: 'Xfce Terminal', hubWindow: 'here', jump: 'window', keyReleases: false });
    expect(s.setting).toMatch(/foot, kitty, Ghostty or Alacritty/);
    const foot = (await ask(ROWS[0]!, { ...DESKTOP, TERM: 'xterm-256color' }, { hyprctl: '/usr/bin/hyprctl' })).terminalSummary(withReleases, {}, 'linux');
    expect(foot).toMatchObject({ name: 'foot', hubWindow: 'here', jump: 'window' });
    expect(foot).not.toHaveProperty('setting');
  });

  it('says what to install where nothing can raise a window', async () => {
    const wayland = { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' };
    const on = async (env: Record<string, string>, programs: Record<string, string> = {}) => (await ask(xfce, env, programs)).terminalSummary(without, {}, 'linux');
    // xdotool sees only X11 windows, so it does not help under Wayland.
    expect(await on({ ...wayland, XDG_CURRENT_DESKTOP: 'KDE' }, { xdotool: '/usr/bin/xdotool' })).toMatchObject({ jump: 'none', setting: expect.stringContaining('kdotool') as string });
    expect(await on({ ...wayland, XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }, { gdbus: '/usr/bin/gdbus' })).toMatchObject({ jump: 'none', setting: expect.stringContaining('Window Calls') as string });
    expect(await on({ DISPLAY: ':0', XDG_CURRENT_DESKTOP: 'XFCE' })).toMatchObject({ jump: 'none', setting: expect.stringContaining('xdotool') as string });
    expect(await on({ DISPLAY: ':0', XDG_CURRENT_DESKTOP: 'XFCE' }, { xdotool: '/usr/bin/xdotool' })).toMatchObject({ jump: 'window' });
  });

  it('describes the other place the hub opens without naming a macOS app', async () => {
    const vscode: Row = { ...xfce, terminal: 'vscode', name: 'VS Code', process: 'code', env: { TERM_PROGRAM: 'vscode' } };
    const d = await ask(vscode, { ...DESKTOP }, { hyprctl: '/usr/bin/hyprctl' });
    const text = d.formatTerminalSummary(d.terminalSummary(without, {}, 'linux'), 'linux').join('\n');
    expect(text).toContain('This terminal: VS Code');
    expect(text).toContain('opens in another terminal that is installed');
  });
});
