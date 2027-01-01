import { describe, expect, it } from 'vitest';
import { TEARDOWN_SEQUENCE } from '../contracts/index.js';
import { capsFromEnvironment, openTerminal, termReset, TERM_RESET_SEQUENCE } from './index.js';
import { FakeTermIO, FakeTerminal, PERSONAS } from './testkit.js';

describe('capsFromEnvironment', () => {
  const io = (env: Record<string, string>, options: { isTTY?: boolean; platform?: string; vtInput?: boolean } = {}) => ({
    env,
    isTTY: options.isTTY ?? true,
    platform: options.platform ?? 'darwin',
    vtInput: options.vtInput ?? true,
  });

  it('is Tier D without a TTY', () => {
    const caps = capsFromEnvironment(io(PERSONAS.ghostty.env, { isTTY: false }));
    expect(caps.tier).toBe('D');
    expect(caps.probe).toMatchObject({ source: 'env', answered: false });
  });

  it('estimates a recognised terminal from its profile', () => {
    const caps = capsFromEnvironment(io(PERSONAS.ghostty.env));
    expect(caps.terminal.name).toBe('ghostty');
    expect(caps.tier).toBe('A');
    expect(caps.probe.answered).toBe(false);
    expect(capsFromEnvironment(io(PERSONAS.appleTerminal.env)).tier).toBe('B');
  });

  it('cannot vouch for an unknown terminal', () => {
    expect(capsFromEnvironment(io({ TERM: 'xterm-256color' })).tier).toBe('D');
  });

  it('is Tier D in CI and for TERM=dumb', () => {
    expect(capsFromEnvironment(io({ ...PERSONAS.ghostty.env, CI: '1' })).tier).toBe('D');
    expect(capsFromEnvironment(io({ TERM: 'dumb' })).tier).toBe('D');
  });

  it('applies caller and environment overrides', () => {
    expect(capsFromEnvironment(io(PERSONAS.ghostty.env), { tier: 'C' }).tier).toBe('C');
    expect(capsFromEnvironment(io({ ...PERSONAS.ghostty.env, SUDOCADE_TIER: 'B' })).tier).toBe('B');
    expect(capsFromEnvironment(io({ ...PERSONAS.ghostty.env, NO_COLOR: '1' })).colorDepth).toBe('mono');
  });

  it('knows Windows Terminal without VT input has no mouse', () => {
    const caps = capsFromEnvironment(io(PERSONAS.windowsTerminal.env, { platform: 'win32', vtInput: false }));
    expect(caps.terminal.name).toBe('windows-terminal');
    expect(caps.mouse.sgr).toBe(false);
  });
});

describe('termReset', () => {
  it('writes the teardown through the given TermIO and toggles raw mode on Windows', () => {
    const terminal = new FakeTerminal(PERSONAS.windowsTerminal);
    const io = new FakeTermIO(terminal, { platform: 'win32' });
    expect(termReset(io)).toBe(true);
    expect(io.output).toBe(TERM_RESET_SEQUENCE);
    expect(io.rawCalls).toEqual([true, false]);
    expect(TERM_RESET_SEQUENCE).toBe(TEARDOWN_SEQUENCE);
  });
});

describe('exports', () => {
  it('exposes openTerminal', () => {
    expect(typeof openTerminal).toBe('function');
  });
});
