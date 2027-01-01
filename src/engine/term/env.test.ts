import { describe, expect, it } from 'vitest';
import type { CapsOverrides } from '../contracts/index.js';
import {
  ESC_TIMEOUT_LOCAL_MS,
  ESC_TIMEOUT_REMOTE_MS,
  PROBE_TIMEOUT_LOCAL_MS,
  PROBE_TIMEOUT_REMOTE_MS,
  escTimeoutMs,
  fingerprintEnvironment,
  isInteractive,
  mergeOverrides,
  overridesFromEnv,
  probeTimeoutMs,
  type Env,
} from './env.js';

function fp(env: Env, options: { isTTY?: boolean; platform?: string; vtInput?: boolean } = {}) {
  return fingerprintEnvironment({ env, isTTY: options.isTTY ?? true, platform: options.platform ?? 'linux', vtInput: options.vtInput ?? true });
}

describe('fingerprintEnvironment', () => {
  it('reads a plain local terminal', () => {
    const f = fp({ TERM: 'xterm-256color', COLORTERM: 'truecolor' });
    expect(f.caps).toMatchObject({ isTty: true, isTmux: false, isSsh: false, isCi: false, mux: [], vtInput: true, isConpty: false });
    expect(f.colorterm).toBe(true);
    expect(f.termColors).toBe('256');
    expect(f.minimalProbe).toBe(false);
    expect(isInteractive(f)).toBe(true);
  });

  it('detects SSH from any of its variables', () => {
    for (const name of ['SSH_CONNECTION', 'SSH_TTY', 'SSH_CLIENT']) {
      expect(fp({ TERM: 'xterm', [name]: 'x' }).caps.isSsh).toBe(true);
    }
  });

  it('orders multiplexers innermost first by $TERM', () => {
    const f = fp({ TERM: 'tmux-256color', TMUX: '/tmp/t,1,0', ZELLIJ: '0' });
    expect(f.caps.mux).toEqual(['tmux', 'zellij']);
    expect(f.caps.isTmux && f.caps.isZellij).toBe(true);
    const g = fp({ TERM: 'screen.xterm-256color', STY: '1.pts', TMUX: '/tmp/t,1,0' });
    expect(g.caps.mux[0]).toBe('screen');
  });

  it('does not take TERM=screen inside tmux for GNU screen', () => {
    expect(fp({ TERM: 'screen-256color', TMUX: '/tmp/t,1,0' }).caps.isScreen).toBe(false);
    expect(fp({ TERM: 'screen-256color' }).caps.isScreen).toBe(true);
  });

  it('treats only an explicit TERM=dumb as dumb', () => {
    expect(fp({ TERM: 'dumb' }).dumb).toBe(true);
    expect(isInteractive(fp({ TERM: 'dumb' }))).toBe(false);
    expect(fp({}).dumb).toBe(false);
  });

  it('marks the Linux console and vt100-class terminals for a DA1-only probe', () => {
    for (const term of ['linux', 'vt100', 'vt220', 'ansi', 'cons25']) expect(fp({ TERM: term }).minimalProbe).toBe(true);
    expect(fp({ TERM: 'xterm-256color' }).minimalProbe).toBe(false);
    // Older JetBrains terminals print part of every DECRQM query.
    expect(fp({ TERM: 'xterm-256color', TERMINAL_EMULATOR: 'JetBrains-JediTerm' }).minimalProbe).toBe(true);
    expect(fp({ TERM: 'xterm-kitty', TERMINAL_EMULATOR: 'JetBrains-JediTerm' }).minimalProbe).toBe(false);
  });

  it('is not interactive in CI or without a TTY', () => {
    expect(isInteractive(fp({ TERM: 'xterm', CI: 'true' }))).toBe(false);
    expect(isInteractive(fp({ TERM: 'xterm', GITHUB_ACTIONS: 'true' }))).toBe(false);
    expect(isInteractive(fp({ TERM: 'xterm', CI: '0' }))).toBe(true);
    expect(isInteractive(fp({ TERM: 'xterm' }, { isTTY: false }))).toBe(false);
  });

  it('marks native Windows and WSL in Windows Terminal as ConPTY', () => {
    expect(fp({}, { platform: 'win32', vtInput: false }).caps).toMatchObject({ isConpty: true, vtInput: false });
    expect(fp({ WSL_DISTRO_NAME: 'Ubuntu', WT_SESSION: 'x' }).caps.isConpty).toBe(true);
    expect(fp({ WSL_DISTRO_NAME: 'Ubuntu' }).caps.isConpty).toBe(false);
  });

  it('only trusts io.vtInput on Windows', () => {
    expect(fp({}, { platform: 'linux', vtInput: false }).caps.vtInput).toBe(true);
    expect(fp({}, { platform: 'win32', vtInput: true }).caps.vtInput).toBe(true);
  });

  it('reads COLORFGBG as a dark hint', () => {
    expect(fp({ COLORFGBG: '15;0' }).darkHint).toBe(true);
    expect(fp({ COLORFGBG: '0;default;15' }).darkHint).toBe(false);
    expect(fp({ COLORFGBG: 'nonsense' }).darkHint).toBeUndefined();
  });

  it('takes mosh only from SUDOCADE_MOSH', () => {
    expect(fp({ SUDOCADE_MOSH: '1' }).caps.isMosh).toBe(true);
    expect(fp({}).caps.isMosh).toBe(false);
  });

  it('derives colour depth from TERM', () => {
    expect(fp({ TERM: 'xterm-direct' }).termColors).toBe('truecolor');
    expect(fp({ TERM: 'xterm' }).termColors).toBe('16');
    expect(fp({ TERM: 'something-odd' }).termColors).toBeUndefined();
  });
});

describe('timeouts', () => {
  it('waits longer over SSH and through multiplexers', () => {
    expect(probeTimeoutMs(fp({ TERM: 'xterm' }).caps)).toBe(PROBE_TIMEOUT_LOCAL_MS);
    expect(probeTimeoutMs(fp({ TERM: 'xterm', SSH_TTY: '/dev/pts/1' }).caps)).toBe(PROBE_TIMEOUT_REMOTE_MS);
    expect(probeTimeoutMs(fp({ TERM: 'tmux-256color', TMUX: 'x' }).caps)).toBe(PROBE_TIMEOUT_REMOTE_MS);
    expect(escTimeoutMs(fp({ TERM: 'xterm' }).caps)).toBe(ESC_TIMEOUT_LOCAL_MS);
    expect(escTimeoutMs(fp({ TERM: 'xterm', SSH_TTY: '/dev/pts/1' }).caps)).toBe(ESC_TIMEOUT_REMOTE_MS);
  });
});

describe('overridesFromEnv', () => {
  it('reads SUDOCADE_TIER case-insensitively and ignores junk', () => {
    expect(overridesFromEnv({ SUDOCADE_TIER: 'b' })).toEqual({ tier: 'B' });
    expect(overridesFromEnv({ SUDOCADE_TIER: 'Z' })).toEqual({});
  });

  it('follows NO_COLOR and lets FORCE_COLOR win', () => {
    expect(overridesFromEnv({ NO_COLOR: '1' })).toEqual({ colorDepth: 'mono' });
    expect(overridesFromEnv({ NO_COLOR: '' })).toEqual({});
    expect(overridesFromEnv({ NO_COLOR: '1', FORCE_COLOR: '3' })).toEqual({ colorDepth: 'truecolor' });
    expect(overridesFromEnv({ FORCE_COLOR: '0' })).toEqual({ colorDepth: 'mono' });
    expect(overridesFromEnv({ FORCE_COLOR: '' })).toEqual({ colorDepth: '16' });
    expect(overridesFromEnv({ FORCE_COLOR: '2' })).toEqual({ colorDepth: '256' });
  });

  it('reads SUDOCADE_FULL_REPAINT', () => {
    expect(overridesFromEnv({ SUDOCADE_FULL_REPAINT: '1' })).toEqual({ repaint: 'full' });
    expect(overridesFromEnv({ SUDOCADE_FULL_REPAINT: '0' })).toEqual({ repaint: 'diff' });
    expect(overridesFromEnv({ SUDOCADE_FULL_REPAINT: '' })).toEqual({});
  });
});

describe('mergeOverrides', () => {
  it('lets later layers win field by field, never clearing with undefined', () => {
    // Overrides parsed from JSON or built by JS callers can carry explicit undefineds.
    const explicitUndefined = { colorDepth: undefined } as unknown as CapsOverrides;
    expect(mergeOverrides({ tier: 'A', colorDepth: '256' }, undefined, { tier: 'C' }, explicitUndefined)).toEqual({ tier: 'C', colorDepth: '256' });
  });
});
