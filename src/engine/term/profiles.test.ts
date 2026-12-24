import { describe, expect, it } from 'vitest';
import type { TerminalProfile } from '../contracts/index.js';
import { createRegistry } from '../util/index.js';
import { BUILTIN_TERMINAL_PROFILES, extendedQuirks, parseXtversion, registerBuiltinTerminalProfiles, resolveIdentity, type RawIdentity } from './profiles.js';
import { PERSONAS, type TerminalPersona } from './testkit.js';

function nameOf(raw: RawIdentity, env: Readonly<Record<string, string | undefined>>): string {
  return resolveIdentity(raw, env).identity.name;
}

function fromPersona(p: TerminalPersona): RawIdentity {
  const da = (s: string | undefined) => (s === undefined ? undefined : s.slice(1).split(';').map(Number));
  return { xtversion: p.xtversion, da1: da(p.da1), da2: da(p.da2), term: p.env['TERM'] };
}

describe('parseXtversion', () => {
  it.each([
    ['kitty(0.51.1)', 'kitty', '0.51.1'],
    ['ghostty 1.4.0', 'ghostty', '1.4.0'],
    ['tmux 3.8a', 'tmux', '3.8a'],
    ['foot(1.28.0)', 'foot', '1.28.0'],
    ['VTE(8400)', 'VTE', '8400'],
    ['WezTerm 20240203-110809-5046fc22', 'WezTerm', '20240203-110809-5046fc22'],
    ['xterm.js(6.0.0)', 'xterm.js', '6.0.0'],
  ])('%s', (text, name, version) => {
    expect(parseXtversion(text)).toEqual({ name, version });
  });

  it('handles a bare name', () => {
    expect(parseXtversion('mystery')).toEqual({ name: 'mystery' });
  });
});

describe('resolveIdentity with the recorded personas', () => {
  const expected: Record<keyof typeof PERSONAS, string> = {
    ghostty: 'ghostty',
    kitty: 'kitty',
    iterm2: 'iterm2',
    appleTerminal: 'apple-terminal',
    alacritty: 'alacritty',
    cosmicTerm: 'cosmic-term',
    contour: 'contour',
    terminology: 'terminology',
    urxvt: 'urxvt',
    st: 'st',
    xterm: 'xterm',
    qterminal: 'unknown',
    wezterm: 'wezterm',
    weztermKitty: 'wezterm',
    foot: 'foot',
    konsole: 'konsole',
    vte: 'vte',
    windowsTerminal: 'windows-terminal',
    windowsTerminalLegacyKeys: 'windows-terminal',
    vscode: 'vscode',
    vscodeOld: 'vscode',
    warp: 'warp',
    rio: 'rio',
    tabby: 'tabby',
    hyper: 'hyper',
    zed: 'zed',
    jetbrains: 'jetbrains',
    tmux: 'tmux',
    zellij: 'zellij',
    linuxConsole: 'linux-console',
    silent: 'unknown',
  };
  for (const [id, persona] of Object.entries(PERSONAS)) {
    it(`${persona.name} → ${expected[id as keyof typeof PERSONAS]}`, () => {
      expect(nameOf(fromPersona(persona), persona.env)).toBe(expected[id as keyof typeof PERSONAS]);
    });
  }
});

describe('matching precedence', () => {
  it('lets a recognised XTVERSION beat leaked environment variables', () => {
    // Ghostty started from a kitty shell: KITTY_WINDOW_ID leaks, XTVERSION tells the truth.
    const env = { TERM: 'xterm-kitty', KITTY_WINDOW_ID: '3' };
    const m = resolveIdentity({ xtversion: 'ghostty 1.4.0' }, env);
    expect(m.identity).toMatchObject({ name: 'ghostty', via: 'xtversion', version: '1.4.0' });
  });

  it('lets a specific TERM beat a leaked TERM_PROGRAM', () => {
    // kitty launched from iTerm2: TERM_PROGRAM=iTerm.app leaks, TERM=xterm-kitty does not.
    expect(nameOf({}, { TERM: 'xterm-kitty', TERM_PROGRAM: 'iTerm.app' })).toBe('kitty');
  });

  it('tells COSMIC Terminal from Alacritty, whose variable it sets', () => {
    const cosmic = { TERM: 'xterm-256color', ALACRITTY_WINDOW_ID: '0' };
    expect(nameOf({ da1: [6], da2: [0, 2600, 1] }, cosmic)).toBe('cosmic-term');
    // Alacritty with TERM changed in its config (Omarchy's), and one started from COSMIC Terminal.
    expect(nameOf({ da1: [6], da2: [0, 2600, 1] }, { ...cosmic, ALACRITTY_WINDOW_ID: '94', ALACRITTY_SOCKET: '/run/a.sock' })).toBe('alacritty');
    expect(nameOf({}, { ...cosmic, TERM: 'xterm-kitty' })).toBe('kitty');
  });

  it('lets TERM_PROGRAM beat weaker markers', () => {
    expect(nameOf({}, { TERM: 'xterm-256color', TERM_PROGRAM: 'WezTerm', GHOSTTY_RESOURCES_DIR: '/x' })).toBe('wezterm');
  });

  it('names the multiplexer inside tmux, whatever the outer terminal leaks', () => {
    expect(nameOf({}, { TERM: 'tmux-256color', TMUX: 'x', TERM_PROGRAM: 'ghostty' })).toBe('tmux');
    expect(nameOf({}, { TERM: 'xterm-256color', ZELLIJ: '0', TERM_PROGRAM: 'ghostty' })).toBe('zellij');
  });

  it('recognises iTerm2 over SSH through LC_TERMINAL and takes its version', () => {
    const m = resolveIdentity({}, { TERM: 'xterm-256color', LC_TERMINAL: 'iTerm2', LC_TERMINAL_VERSION: '3.7.10', SSH_TTY: '/dev/pts/0' });
    expect(m.identity).toMatchObject({ name: 'iterm2', via: 'env', version: '3.7.10' });
  });

  it('recognises Alacritty over SSH from DA1 + DA2 alone', () => {
    const m = resolveIdentity({ da1: [6], da2: [0, 1700, 1] }, { TERM: 'xterm-256color', SSH_TTY: '/dev/pts/0' });
    expect(m.identity).toMatchObject({ name: 'alacritty', via: 'da' });
    expect(nameOf({ da1: [6], da2: [1, 1700, 0] }, { TERM: 'xterm-256color' })).toBe('unknown');
  });

  // Tabby, Hyper, VS Code and its forks all answer XTVERSION with "xterm.js(…)", or with nothing.
  it('tells the xterm.js terminals apart by TERM_PROGRAM', () => {
    const xtversion = 'xterm.js(6.1.0-beta.9)';
    expect(nameOf({ xtversion }, { TERM_PROGRAM: 'Tabby' })).toBe('tabby');
    expect(nameOf({ xtversion }, { TERM_PROGRAM: 'Hyper' })).toBe('hyper');
    expect(nameOf({ xtversion }, { TERM_PROGRAM: 'vscode' })).toBe('vscode');
    // A web terminal, or a leaked TERM_PROGRAM.
    expect(nameOf({ xtversion }, {})).toBe('vscode');
    expect(nameOf({ xtversion }, { TERM_PROGRAM: 'ghostty' })).toBe('vscode');
    expect(nameOf({ xtversion: 'ghostty 1.4.0' }, { TERM_PROGRAM: 'Tabby' })).toBe('ghostty');
  });

  it('recognises a JetBrains IDE, and not a terminal started from one', () => {
    const jedi = { TERM: 'xterm-256color', TERMINAL_EMULATOR: 'JetBrains-JediTerm' };
    expect(nameOf({}, jedi)).toBe('jetbrains');
    // The IDE was started from a Ghostty shell, and the other way round.
    expect(nameOf({}, { ...jedi, TERM_PROGRAM: 'ghostty', GHOSTTY_RESOURCES_DIR: '/x', __CFBundleIdentifier: 'com.jetbrains.WebStorm' })).toBe('jetbrains');
    expect(nameOf({}, { ...jedi, TERM: 'xterm-ghostty', TERM_PROGRAM: 'ghostty', __CFBundleIdentifier: 'com.mitchellh.ghostty' })).toBe('ghostty');
    expect(nameOf({}, { ...jedi, TERM: 'alacritty' })).toBe('alacritty');
    expect(nameOf({}, { ...jedi, TERM: 'tmux-256color', TMUX: 'x' })).toBe('tmux');
  });

  it('recognises the classic Windows console only without other markers', () => {
    expect(nameOf({}, { OS: 'Windows_NT' })).toBe('conhost');
    expect(nameOf({}, { OS: 'Windows_NT', WT_SESSION: 'x' })).toBe('windows-terminal');
    expect(nameOf({}, { OS: 'Windows_NT', TERM: 'xterm-256color' })).toBe('unknown');
  });

  it('takes the version from TERM_PROGRAM_VERSION only for the program it names', () => {
    const m = resolveIdentity({}, { TERM: 'xterm-256color', TERM_PROGRAM: 'WezTerm', TERM_PROGRAM_VERSION: '20240203' });
    expect(m.identity.version).toBe('20240203');
    // A leaked TERM_PROGRAM loses to kitty's own TERM, and its version is not kitty's.
    const k = resolveIdentity({}, { TERM: 'xterm-kitty', TERM_PROGRAM: 'WezTerm', TERM_PROGRAM_VERSION: '20240203' });
    expect(k.identity.name).toBe('kitty');
    expect(k.identity.version).toBeUndefined();
  });

  it('returns unknown with via none when nothing matches', () => {
    expect(resolveIdentity({ da1: [62] }, { TERM: 'xterm-256color' }).identity).toMatchObject({ name: 'unknown', via: 'none', da1: [62] });
  });
});

describe('plugin profiles', () => {
  const custom: TerminalProfile = {
    id: 'rio',
    matches: (identity, env) => identity.xtversion?.startsWith('rio') === true || env['TERM_PROGRAM'] === 'rio',
    quirks: { gpuTerminal: true, truecolor: true },
  };

  it('is consulted in order and gets an approximate `via`', () => {
    const profiles = [custom, ...BUILTIN_TERMINAL_PROFILES];
    expect(resolveIdentity({ xtversion: 'rio 0.3' }, {}, profiles).identity).toMatchObject({ name: 'rio', via: 'xtversion' });
    expect(resolveIdentity({}, { TERM_PROGRAM: 'rio' }, profiles).identity).toMatchObject({ name: 'rio', via: 'env' });
  });

  it('registers the built-ins in match order and removes them again', () => {
    const registry = createRegistry<TerminalProfile>('terminal profile', (p) => p.id);
    const remove = registerBuiltinTerminalProfiles(registry);
    expect(registry.list().map((p) => p.id)).toEqual(BUILTIN_TERMINAL_PROFILES.map((p) => p.id));
    remove();
    expect(registry.list()).toEqual([]);
  });
});

describe('quirks', () => {
  it('never marks Terminal.app, tmux or screen as DCS/APC-safe', () => {
    for (const id of ['apple-terminal', 'tmux', 'screen', 'zellij']) {
      const q = extendedQuirks(BUILTIN_TERMINAL_PROFILES.find((p) => p.id === id));
      expect(q.dcsSafe).toBe(false);
      expect(q.apcSafe).toBe(false);
    }
  });

  it('gives every profile a unique id', () => {
    const ids = BUILTIN_TERMINAL_PROFILES.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('returns empty quirks without a profile', () => {
    expect(extendedQuirks(undefined)).toEqual({});
  });
});
