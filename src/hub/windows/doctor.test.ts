import { describe, expect, it } from 'vitest';
import type { TerminalCaps } from '../../engine/contracts/index.js';
import { headlessBenchCaps } from '../../engine/index.js';
import { formatTerminalSummary, terminalSummary } from './doctor.js';

const base = headlessBenchCaps('darwin');
const caps = (over: { releases?: boolean; color?: TerminalCaps['colorDepth']; version?: string; env?: Partial<TerminalCaps['env']> } = {}): TerminalCaps => ({
  ...base,
  terminal: { name: 'x', via: 'env', ...(over.version !== undefined ? { version: over.version } : {}) },
  colorDepth: over.color ?? 'truecolor',
  keyboard: { ...base.keyboard, releaseEvents: over.releases ?? false },
  mouse: { sgr: true, motion: true, pixels: false },
  env: { ...base.env, isTty: true, isSsh: false, mux: [], ...over.env },
});
const APP = '__CFBundleIdentifier';

describe('the summary of this terminal', () => {
  it.each([
    ['Ghostty', { TERM_PROGRAM: 'ghostty' }, true, 'here', 'exact', undefined],
    ['Ghostty', { TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.3.1' }, true, 'here', 'app', /Ghostty 1\.4/],
    ['iTerm2', { TERM_PROGRAM: 'iTerm.app' }, false, 'here', 'exact', /Apps can change how keys are reported/],
    ['Terminal', { TERM_PROGRAM: 'Apple_Terminal' }, false, 'here', 'tab', /Settings > Window/],
    ['kitty', { TERM: 'xterm-kitty', KITTY_WINDOW_ID: '1' }, true, 'here', 'app', /listen_on/],
    ['kitty', { TERM: 'xterm-kitty', KITTY_WINDOW_ID: '1', KITTY_LISTEN_ON: 'unix:/tmp/k' }, true, 'here', 'exact', undefined],
    ['WezTerm', { TERM_PROGRAM: 'WezTerm', WEZTERM_PANE: '0' }, false, 'here', 'app', /enable_kitty_keyboard/],
    ['Alacritty', { TERM: 'alacritty' }, true, 'here', 'app', undefined],
    ['Warp', { TERM_PROGRAM: 'WarpTerminal', WARP_FOCUS_URL: `warp://session/${'a'.repeat(32)}` }, true, 'here', 'exact', /Mouse Reporting/],
    ['Rio', { TERM_PROGRAM: 'rio' }, true, 'here', 'app', undefined],
    ['Cursor', { TERM_PROGRAM: 'vscode', [APP]: 'com.todesktop.230313mzl4w4u92' }, false, 'elsewhere', 'app', /enableKittyKeyboardProtocol/],
    ['VS Code', { TERM_PROGRAM: 'vscode', [APP]: 'com.microsoft.VSCode' }, true, 'elsewhere', 'app', /minimumContrastRatio/],
    ['Zed', { TERM_PROGRAM: 'zed' }, false, 'elsewhere', 'app', /Settings > Window/],
    ['PyCharm', { TERMINAL_EMULATOR: 'JetBrains-JediTerm', [APP]: 'com.jetbrains.pycharm' }, false, 'elsewhere', 'app', /Settings > Window/],
    ['Tabby', { TERM_PROGRAM: 'Tabby' }, false, 'elsewhere', 'app', /Settings > Window/],
    ['Hyper', { TERM_PROGRAM: 'Hyper' }, false, 'elsewhere', 'app', /Settings > Window/],
  ] as const)('%s %j', (name, env, releases, hubWindow, jump, setting) => {
    const s = terminalSummary(caps({ releases }), env);
    expect(s).toMatchObject({ name, hubWindow, jump, keyReleases: releases, mouse: true });
    if (setting === undefined) expect(s.setting).toBeUndefined();
    else expect(s.setting).toMatch(setting);
  });

  it('says 256 colours and macOS 26 on an older Terminal.app', () => {
    const s = terminalSummary(caps({ color: '256' }), { TERM_PROGRAM: 'Apple_Terminal' });
    expect(formatTerminalSummary(s).join('\n')).toMatch(/Colour\s+256 colours[\s\S]*macOS 26/);
  });

  it('describes Windows Terminal and the other consoles of Windows', () => {
    const c = caps({ releases: true });
    const wt = terminalSummary({ ...c, keyboard: { ...c.keyboard, kitty: true } }, { WT_SESSION: 'x' }, 'win32');
    expect(wt).toMatchObject({ name: 'Windows Terminal', hubWindow: 'here', jump: 'tab', keyReleases: true });
    expect(wt).not.toHaveProperty('setting');
    expect(terminalSummary({ ...c, keyboard: { ...c.keyboard, kitty: false } }, { WT_SESSION: 'x' }, 'win32').setting).toMatch(/1\.25/);
    const code = terminalSummary(c, { TERM_PROGRAM: 'vscode' }, 'win32');
    expect(code).toMatchObject({ name: 'VS Code', hubWindow: 'elsewhere', jump: 'app' });
    expect(formatTerminalSummary(code, 'win32').join('\n')).toContain('opens in Windows Terminal');
    expect(terminalSummary({ ...c, terminal: { name: 'conhost', via: 'env' } }, {}, 'win32').name).toBe('Windows console');
  });

  it('gives an editor its own version, not the one of xterm.js', () => {
    const c = caps({ version: '6.1.0-beta.140' });
    const s = terminalSummary({ ...c, terminal: { ...c.terminal, xtversion: 'xterm.js(6.1.0-beta.140)' } }, { TERM_PROGRAM: 'vscode', TERM_PROGRAM_VERSION: '1.152.0' });
    expect(s).toMatchObject({ name: 'VS Code', version: '1.152.0' });
  });

  it('names tmux, and says nothing about windows over SSH', () => {
    expect(terminalSummary(caps({ env: { mux: ['tmux'], isTmux: true } }), { TERM_PROGRAM: 'tmux', TMUX: '/tmp/t,1,0', TMUX_PANE: '%1' })).toMatchObject({ name: 'tmux', jump: 'exact' });
    const ssh = terminalSummary(caps({ env: { isSsh: true } }), { TERM: 'xterm-ghostty', SSH_CONNECTION: 'a' });
    expect(ssh).not.toHaveProperty('hubWindow');
    expect(ssh).not.toHaveProperty('jump');
    expect(ssh).not.toHaveProperty('setting');
  });

  it('is a heading and at most six plain lines', () => {
    const lines = formatTerminalSummary(terminalSummary(caps({ version: '1.4.0', releases: true }), { TERM_PROGRAM: 'ghostty' }));
    expect(lines).toEqual([
      'This terminal: Ghostty 1.4.0',
      '  Hub window        opens here, in a window of its own',
      '  Session jumps     reach the exact window and tab',
      '  Key releases      yes',
      '  Colour            24-bit',
      '  Mouse             yes',
    ]);
  });
});
