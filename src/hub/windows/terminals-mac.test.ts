/**
 * Every terminal people use on macOS, one row each, through the whole window service on a simulated
 * Mac: name it (from the session's variables and from the process tree), open the hub from it, focus
 * the hub again, jump to a session in it; then the same with its own way of switching refused. A new
 * terminal is a new row. Nothing here starts a process.
 */

import { describe, expect, it } from 'vitest';
import type { Precision, TerminalEnv } from '../contracts/index.js';
import { expectedPrecision } from '../sessions/precision.js';
import { GHOSTTY_FOCUS_SCRIPT, GHOSTTY_OPEN_SCRIPT } from './adapters/ghostty-mac.js';
import { ITERM_FOCUS_SCRIPT, ITERM_OPEN_SCRIPT } from './adapters/iterm2.js';
import { TERMINAL_FOCUS_SCRIPT, TERMINAL_OPEN_SCRIPT } from './adapters/terminal-app.js';
import { createWindowChain } from './chain.js';
import { OSASCRIPT } from './fixtures/recorded.js';
import { bundleIdFor, identifyTerminal, terminalDisplayName, type TerminalId } from './identify.js';
import { SCREEN_SCRIPT } from './mac-open.js';
import { findEmulator, parsePsTable } from './procinfo.js';
import { ANY_REST, createFakeRunner, isScript, NOW, openSpec, pgrep, selfTarget, target, type FakeRunner, type RunnerFixture } from './testing/harness.js';

const URL_ID = '0123456789abcdef0123456789abcdef';
const TTY = '/dev/ttys007';
const app = (name: string): string => `/Applications/${name}.app/Contents`;

interface Row {
  readonly terminal: TerminalId;
  /** What the written directions call it. */
  readonly name: string;
  readonly bundle: string;
  /** What a session's record keeps of its variables. */
  readonly env: TerminalEnv;
  /** The executable above the session's shell, as `ps -o comm=` prints it on macOS. */
  readonly process: string;
  /** pgrep's name, for a terminal that can be a default. */
  readonly pgrep?: string;
  /** Where the hub opens when /play runs in it, with nothing else running, and the start of that command. */
  readonly opens: { readonly adapter: string; readonly command: string };
  /** What the adapter's own tools answer. */
  readonly tools?: readonly RunnerFixture[];
  readonly programs?: Readonly<Record<string, string>>;
  /** Precision of a jump to a session, and of focusing the hub. */
  readonly jump: Precision;
}

/** Terminals that cannot run a command in a window of their own: the hub opens in Terminal.app. */
const ELSEWHERE = { adapter: 'terminal-app', command: 'osascript -e' } as const;

const EDITORS: readonly Row[] = [
  { terminal: 'vscode', name: 'VS Code', bundle: 'com.microsoft.VSCode', env: { TERM_PROGRAM: 'vscode' }, process: `${app('Visual Studio Code')}/Frameworks/Code Helper.app/Contents/MacOS/Code Helper`, opens: ELSEWHERE, jump: 'app' },
  { terminal: 'vscode', name: 'Antigravity IDE', bundle: 'com.google.antigravity-ide', env: { TERM_PROGRAM: 'vscode' }, process: `${app('Antigravity IDE')}/MacOS/Electron`, opens: ELSEWHERE, jump: 'app' },
  { terminal: 'cursor', name: 'Cursor', bundle: 'com.todesktop.230313mzl4w4u92', env: { TERM_PROGRAM: 'vscode' }, process: `${app('Cursor')}/Frameworks/Cursor Helper (Plugin).app/Contents/MacOS/Cursor Helper (Plugin)`, opens: ELSEWHERE, jump: 'app' },
  { terminal: 'windsurf', name: 'Windsurf', bundle: 'com.exafunction.windsurf', env: { TERM_PROGRAM: 'vscode' }, process: `${app('Windsurf')}/MacOS/Electron`, opens: ELSEWHERE, jump: 'app' },
  { terminal: 'zed', name: 'Zed', bundle: 'dev.zed.Zed', env: { TERM_PROGRAM: 'zed' }, process: `${app('Zed')}/MacOS/zed`, opens: ELSEWHERE, jump: 'app' },
  { terminal: 'jetbrains', name: 'IntelliJ IDEA', bundle: 'com.jetbrains.intellij', env: { TERMINAL_EMULATOR: 'JetBrains-JediTerm' }, process: `${app('IntelliJ IDEA')}/MacOS/idea`, opens: ELSEWHERE, jump: 'app' },
  { terminal: 'jetbrains', name: 'Android Studio', bundle: 'com.google.android.studio', env: { TERMINAL_EMULATOR: 'JetBrains-JediTerm' }, process: `${app('Android Studio')}/MacOS/studio`, opens: ELSEWHERE, jump: 'app' },
];

const ROWS: readonly Row[] = [
  {
    terminal: 'ghostty', name: 'Ghostty', bundle: 'com.mitchellh.ghostty', pgrep: 'ghostty', process: `${app('Ghostty')}/MacOS/ghostty`,
    env: { TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0', GHOSTTY_SURFACE_ID: '0x1' },
    opens: { adapter: 'ghostty-mac', command: 'osascript -e' }, jump: 'exact',
    tools: [{ match: isScript(GHOSTTY_OPEN_SCRIPT), result: { stdout: 'ok 11111111-2222 /dev/ttys020\n' } }, { match: isScript(GHOSTTY_FOCUS_SCRIPT), result: { stdout: 'ok 11111111-2222\n' } }],
  },
  {
    terminal: 'iterm2', name: 'iTerm2', bundle: 'com.googlecode.iterm2', pgrep: 'iTerm2', process: `${app('iTerm')}/MacOS/iTerm2`,
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'iTerm.app', ITERM_SESSION_ID: 'w0t0p0:4F2B9C1D-0A3E-4B5C-8D7E-112233445566' },
    opens: { adapter: 'iterm2', command: 'osascript -e' }, jump: 'exact',
    tools: [{ match: isScript(ITERM_OPEN_SCRIPT), result: { stdout: 'ok\n' } }, { match: isScript(ITERM_FOCUS_SCRIPT), result: { stdout: 'ok\n' } }],
  },
  {
    terminal: 'terminal-app', name: 'Terminal', bundle: 'com.apple.Terminal', pgrep: 'Terminal', process: '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'Apple_Terminal', TERM_SESSION_ID: 'A-B' },
    opens: { adapter: 'terminal-app', command: 'osascript -e' }, jump: 'tab',
    tools: [{ match: isScript(TERMINAL_FOCUS_SCRIPT), result: { stdout: 'ok\n' } }],
  },
  {
    terminal: 'kitty', name: 'kitty', bundle: 'net.kovidgoyal.kitty', pgrep: 'kitty', process: `${app('kitty')}/MacOS/kitty`,
    env: { TERM: 'xterm-kitty', KITTY_WINDOW_ID: '3', KITTY_LISTEN_ON: 'unix:/tmp/kitty-4000', KITTY_PID: '4000' },
    opens: { adapter: 'kitty', command: '/opt/bin/kitten @ --to unix:/tmp/kitty-4000 launch --type=os-window' }, jump: 'exact',
    programs: { kitten: '/opt/bin/kitten', kitty: '/opt/bin/kitty' },
    tools: [{ match: (a) => a[0] === '/opt/bin/kitten' && a.includes('launch'), result: { stdout: '9\n' } }, { match: ['/opt/bin/kitten', ANY_REST] }],
  },
  {
    terminal: 'kitty', name: 'kitty', bundle: 'net.kovidgoyal.kitty', pgrep: 'kitty', process: `${app('kitty')}/MacOS/kitty`,
    // Remote control is off by default: the hub gets its own copy and a jump raises the app.
    env: { TERM: 'xterm-kitty', KITTY_WINDOW_ID: '3' },
    opens: { adapter: 'kitty', command: 'open -n -b net.kovidgoyal.kitty --args --title Ducky Games' }, jump: 'app',
    programs: { kitten: '/opt/bin/kitten', kitty: '/opt/bin/kitty' },
  },
  {
    terminal: 'wezterm', name: 'WezTerm', bundle: 'com.github.wez.wezterm', pgrep: 'wezterm-gui', process: `${app('WezTerm')}/MacOS/wezterm-gui`,
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'WezTerm', WEZTERM_PANE: '7' },
    // Two windows are open, and WezTerm's CLI cannot raise one of them.
    opens: { adapter: 'wezterm', command: '/opt/bin/wezterm --config initial_cols=160 --config initial_rows=48 cli --no-auto-start spawn --new-window' }, jump: 'app',
    programs: { wezterm: '/opt/bin/wezterm' },
    tools: [
      { match: ['/opt/bin/wezterm', 'cli', '--no-auto-start', 'list', '--format', 'json'], result: { stdout: JSON.stringify([{ window_id: 0, tab_id: 0, pane_id: 0, tty_name: '/dev/ttys001' }, { window_id: 1, tab_id: 3, pane_id: 7, tty_name: TTY }]) } },
      { match: ['/opt/bin/wezterm', ANY_REST] },
    ],
  },
  {
    terminal: 'alacritty', name: 'Alacritty', bundle: 'org.alacritty', pgrep: 'alacritty', process: `${app('Alacritty')}/MacOS/alacritty`,
    env: { TERM: 'alacritty', ALACRITTY_WINDOW_ID: '140', ALACRITTY_SOCKET: '/tmp/Alacritty-1.sock' },
    opens: { adapter: 'alacritty', command: '/opt/bin/alacritty msg --socket /tmp/Alacritty-1.sock create-window' }, jump: 'app',
    programs: { alacritty: '/opt/bin/alacritty' },
    tools: [{ match: ['/opt/bin/alacritty', 'msg', ANY_REST] }],
  },
  {
    terminal: 'warp', name: 'Warp', bundle: 'dev.warp.Warp-Stable', process: `${app('Warp')}/MacOS/stable`,
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'WarpTerminal', WARP_FOCUS_URL: `warp://session/${URL_ID}` },
    opens: { adapter: 'warp', command: 'open -b dev.warp.Warp-Stable warp://tab_config/ducky-games?new_window=true' }, jump: 'exact',
    tools: [{ match: ['/bin/sh', '-c', ANY_REST] }, { match: ['open', '-b', 'dev.warp.Warp-Stable', `warp://session/${URL_ID}`] }, { match: ['open', '-b', 'dev.warp.Warp-Stable', 'warp://tab_config/ducky-games?new_window=true'] }],
  },
  {
    // A session recorded before the hub kept the link.
    terminal: 'warp', name: 'Warp Preview', bundle: 'dev.warp.Warp-Preview', process: `${app('WarpPreview')}/MacOS/preview`,
    env: { TERM: 'xterm-256color', TERM_PROGRAM: 'WarpTerminal' },
    opens: { adapter: 'warp', command: 'open -b dev.warp.Warp-Preview warppreview://tab_config/ducky-games?new_window=true' }, jump: 'app',
    tools: [{ match: ['/bin/sh', '-c', ANY_REST] }, { match: ['open', '-b', 'dev.warp.Warp-Preview', 'warppreview://tab_config/ducky-games?new_window=true'] }],
  },
  {
    terminal: 'rio', name: 'Rio', bundle: 'com.raphaelamorim.rio', pgrep: 'rio', process: `${app('rio')}/MacOS/rio`,
    env: { TERM: 'xterm-rio', TERM_PROGRAM: 'rio', TERM_PROGRAM_VERSION: '0.5.32' },
    opens: { adapter: 'rio', command: 'open -n -b com.raphaelamorim.rio --args --working-dir /home/u -e /usr/bin/env' }, jump: 'app',
    programs: { rio: '/opt/bin/rio' },
  },
  { terminal: 'tabby', name: 'Tabby', bundle: 'org.tabby', env: { TERM: 'xterm-256color', TERM_PROGRAM: 'Tabby' }, process: `${app('Tabby')}/MacOS/Tabby`, opens: ELSEWHERE, jump: 'app' },
  { terminal: 'hyper', name: 'Hyper', bundle: 'co.zeit.hyper', env: { TERM: 'xterm-256color', TERM_PROGRAM: 'Hyper' }, process: `${app('Hyper')}/MacOS/Hyper`, opens: ELSEWHERE, jump: 'app' },
  { terminal: 'cmux', name: 'cmux', bundle: 'com.cmuxterm.app', env: { TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty' }, process: `${app('cmux')}/MacOS/cmux`, opens: ELSEWHERE, jump: 'app' },
  ...EDITORS,
];

const GHOSTTY = ROWS[0]!;
const label = (r: Row): string => `${r.name}${r.terminal === 'kitty' ? (r.env.KITTY_LISTEN_ON !== undefined ? ' with remote control' : ' as installed') : ''}`;
const cases = ROWS.map((row) => [label(row), row] as const);

/** What the session's process says: the row's variables plus the bundle id LaunchServices gave the app. */
const envOf = (row: Row): TerminalEnv => ({ ...row.env, __CFBundleIdentifier: row.bundle });

/** A Mac with these terminals running; `refused`: every way of switching to an exact window fails. */
function mac(running: readonly Row[], options: { readonly refused?: boolean; readonly screen?: string } = {}): { chain: ReturnType<typeof createWindowChain>; runner: FakeRunner } {
  const fixtures: RunnerFixture[] = [
    { match: ['osascript', '-l', 'JavaScript', '-e', SCREEN_SCRIPT], result: { stdout: `${options.screen ?? '0 25 1920 1080'}\n` } },
    ...running.filter((r) => r.pgrep !== undefined).map((r) => pgrep(r.pgrep!, true)),
    { match: ['pgrep', ANY_REST], result: { code: 1 } },
    ...running.map((r): RunnerFixture => ({ match: ['lsappinfo', 'find', `bundleid=${r.bundle}`], result: { stdout: `ASN:0x0-0x2c02c-"${r.name}":\n` } })),
    { match: ['lsappinfo', ANY_REST] },
    ...(options.refused === true
      ? [
          { match: (a: readonly string[]) => a[0] === 'osascript' && a[2] !== TERMINAL_OPEN_SCRIPT, result: { code: 1, stderr: OSASCRIPT.denied } },
          { match: (a: readonly string[]) => a[0]!.startsWith('/opt/bin/'), result: { code: 1 } },
          { match: (a: readonly string[]) => a[0] === 'open' && /:\/\//.test(a[a.length - 1]!), result: { code: 1 } },
        ]
      : running.flatMap((r) => r.tools ?? [])),
    { match: isScript(TERMINAL_OPEN_SCRIPT), result: { stdout: 'ok\n' } },
    { match: ['open', '-b', ANY_REST] },
    { match: ['open', '-n', '-b', ANY_REST] },
  ];
  const programs = { osascript: '/usr/bin/osascript', open: '/usr/bin/open', ...Object.assign({}, ...running.map((r) => r.programs ?? {})) };
  const runner = createFakeRunner(fixtures, { platform: 'darwin', programs });
  return { runner, chain: createWindowChain({ platform: 'darwin', env: { HOME: '/home/u' }, runner, now: () => NOW }) };
}

/** Commands that act on a window (no queries). */
const acts = (runner: FakeRunner): string[] => runner.commands().filter((c) => !/^(pgrep|lsappinfo|ps|plutil|osascript -l)/.test(c));

describe.each(cases)('macOS terminals: %s', (_label, row) => {
  it('is named by a session’s variables', () => {
    expect(identifyTerminal(envOf(row))).toBe(row.terminal);
    expect(bundleIdFor(envOf(row))).toBe(row.bundle);
    expect(terminalDisplayName(envOf(row))).toBe(row.name);
  });

  it('is named by the process tree', () => {
    const table = parsePsTable(['    1     0 /sbin/launchd', `  812     1 ${row.process}`, '  900   812 /usr/bin/login', '  901   900 -zsh', '  950   901 claude'].join('\n'));
    expect(findEmulator(table, 950)).toEqual({ pid: 812, terminal: row.terminal, bundleId: row.bundle });
  });

  it('opens the hub window', async () => {
    const { chain, runner } = mac([row]);
    const r = await chain.openWindow(openSpec(envOf(row)), { kind: 'auto' });
    expect(r, r.detail).toMatchObject({ ok: true, adapter: row.opens.adapter });
    const did = acts(runner).filter((c) => !c.startsWith('/bin/sh'));
    expect(did[0]!.startsWith(row.opens.command), did[0]).toBe(true);
    // No agent secret in any argument, and no size below what the hub's best layout needs.
    expect(runner.calls.some((c) => c.argv.some((a) => a.includes('sk-secret')))).toBe(false);
  });

  it('opens the hub in the terminal the settings name', async () => {
    const { chain } = mac([row, GHOSTTY]);
    expect(await chain.openWindow(openSpec(envOf(row)), { kind: 'adapter', id: 'ghostty-mac' })).toMatchObject({ ok: true, adapter: 'ghostty-mac' });
  });

  it('focuses the hub and jumps to a session, claiming what it reached', async () => {
    const { chain } = mac([row]);
    const self = await chain.focusSelf(selfTarget(envOf(row), { tty: TTY }));
    expect(self, JSON.stringify(self.attempts)).toMatchObject({ ok: true, precision: row.jump });
    const jump = await chain.focus(target(envOf(row), { tty: TTY }));
    expect(jump, JSON.stringify(jump.attempts)).toMatchObject({ ok: true, precision: row.jump });
    // What the Sessions screen promises before the first jump is what the jump then reached.
    expect(expectedPrecision({ v: 1, agent: 'claude', id: 'a', seq: 1, state: 'idle', since: 1, cwd: '/w', env: envOf(row), tty: TTY, source: 'hook' }, 'darwin')).toBe(row.jump);
  });

  it('falls back to raising the app, with directions, and says no more than that', async () => {
    const { chain, runner } = mac([row], { refused: true });
    const r = await chain.focus(target(envOf(row), { tty: TTY }));
    expect(r).toMatchObject({ ok: true, precision: 'app' });
    expect(r.directions).toContain(`is in ${row.name}, tty s007. Switch with ⌘Tab`);
    // The app raised is the one the session is in, never a relative of it.
    expect(acts(runner).filter((c) => c.startsWith('open'))).toContain(`open -b ${row.bundle}`);
  });

  it('gives directions alone when the app is gone', async () => {
    const { chain, runner } = mac([]);
    const r = await chain.focus(target(envOf(row), { tty: TTY }));
    expect(r.ok).toBe(false);
    expect(r.precision).toBe('none');
    expect(r.directions).toContain(row.name);
    expect(acts(runner)).toEqual([]);
  });
});

describe('where the hub opens for a terminal that cannot hold it', () => {
  const vscode = EDITORS[0]!;
  const byName = (name: string): Row => ROWS.find((r) => r.name === name)!;

  it('prefers a running terminal, then an installed one, then Terminal.app', async () => {
    const open = async (running: readonly Row[], installed: Record<string, string> = {}) => {
      const { chain, runner } = mac(running);
      const which = runner.which.bind(runner);
      runner.which = async (p) => installed[p] ?? which(p);
      return (await chain.openWindow(openSpec(envOf(vscode)), { kind: 'auto' })).adapter;
    };
    const GHOSTTY_APP = { '/Applications/Ghostty.app/Contents/MacOS/ghostty': 'yes' };
    expect(await open([vscode])).toBe('terminal-app');
    expect(await open([vscode, byName('Terminal')])).toBe('terminal-app');
    expect(await open([vscode, byName('Terminal')], GHOSTTY_APP)).toBe('ghostty-mac');
    expect(await open([vscode, byName('Rio')], GHOSTTY_APP)).toBe('rio');
    expect(await open([vscode, byName('Alacritty'), byName('WezTerm')])).toBe('alacritty');
    expect(await open([vscode, byName('iTerm2'), GHOSTTY])).toBe('ghostty-mac');
  });

  it('finds which editor it is in the process tree when the variables do not say', async () => {
    const cursor = EDITORS[2]!;
    const { chain, runner } = mac([cursor, GHOSTTY]);
    runner.add({ match: ['ps', '-A', ANY_REST], result: { stdout: `  812     1 ${app('Cursor')}/MacOS/Cursor\n  820   812 ${cursor.process}\n  901   820 -zsh\n  950   901 claude\n` } });
    // Started from Ghostty by its binary: the bundle id was inherited.
    const r = await chain.focus(target({ TERM_PROGRAM: 'vscode', __CFBundleIdentifier: 'com.mitchellh.ghostty' }, { tty: TTY, agentPid: 950 }));
    expect(r).toMatchObject({ ok: true, precision: 'app' });
    expect(acts(runner)).toEqual(['open -b com.todesktop.230313mzl4w4u92']);
  });
});

describe('the size a new hub window asks for', () => {
  const sizes = async (row: Row, screen: string): Promise<string> => {
    const { chain, runner } = mac([row], { screen });
    await chain.openWindow(openSpec(envOf(row)), { kind: 'auto' });
    return acts(runner).join('\n');
  };
  const named = (l: string): Row => ROWS.find((r) => label(r) === l)!;

  it('is 160x48 in each terminal’s own words', async () => {
    const big = '0 25 1920 1080';
    expect(await sizes(named('Alacritty'), big)).toContain('-o window.dimensions.columns=160 -o window.dimensions.lines=48 -e ');
    expect(await sizes(named('WezTerm'), big)).toContain('--config initial_cols=160 --config initial_rows=48');
    expect(await sizes(named('kitty with remote control'), big)).toContain('resize-os-window --match id:9 --unit cells --width 160 --height 48');
    expect(await sizes(named('kitty as installed'), big)).toContain('-o macos_quit_when_last_window_closed=yes -o remember_window_size=no -o initial_window_width=160c -o initial_window_height=48c');
    expect(await sizes(named('iTerm2'), big)).toMatch(/Ducky Games 160 48 0 25 1920 1080$/);
    expect(await sizes(named('Terminal'), big)).toMatch(/Ducky Games 160 48 0 25 1920 1080$/);
  });

  it('is smaller on a small screen, and the default when the screen is unknown', async () => {
    expect(await sizes(named('Alacritty'), '0 25 1280 775')).toContain('columns=150 -o window.dimensions.lines=39');
    expect(await sizes(named('Terminal'), 'garbage')).toMatch(/Ducky Games 160 48$/);
  });
});
