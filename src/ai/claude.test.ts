import { afterEach, describe, expect, it, vi } from 'vitest';
import { isInternalAgentEnv } from '../hub/contracts/sessions.js';
import {
  askClaude,
  claudeChooseMove,
  claudeSay,
  internalAgentEnv,
  isAgentSessionVar,
  isClaudeCliAvailable,
  opponentGlyph,
  opponentLabel,
  opponentName,
  realOpponentOffered,
} from './claude.js';

// Nothing here runs `claude`: the hub-mode checks reject before any process starts, and the
// environment checks are pure.

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the AI opponent’s environment', () => {
  it('is marked internal for the legacy hooks and for Sudocade’s status writers and mod', () => {
    const env = internalAgentEnv({ PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', HOME: '/h' });
    expect(env).toMatchObject({ PATH: '/bin', HOME: '/h', CLAUDE_GAME_INTERNAL: '1', SUDOCADE_INTERNAL: '1' });
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(isInternalAgentEnv(env)).toBe(true);
  });

  it('the legacy marker alone already counts as internal (an older install)', () => {
    expect(isInternalAgentEnv({ CLAUDE_GAME_INTERNAL: '1' })).toBe(true);
    expect(isInternalAgentEnv({ CLAUDE_GAME_INTERNAL: '0', SUDOCADE_INTERNAL: '' })).toBe(false);
  });

  it('drops every agent-session variable a classic game inherits from Claude Code or Codex (DEC-24, CL-07)', () => {
    // What a classic game run from a Claude Code `!` command or a Codex shell sees.
    const inherited = {
      PATH: '/usr/bin',
      HOME: '/home/u',
      LANG: 'en_US.UTF-8',
      TERM: 'xterm-ghostty',
      CODEX_HOME: '/home/u/.codex',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_SSE_PORT: '5555',
      CLAUDE_PID: '4242',
      CLAUDE_PLUGIN_ROOT: '/plugins/sudocade',
      CLAUDE_PLUGIN_DATA: '/plugins/data',
      CLAUDE_PROJECT_DIR: '/work/app',
      SUDOCADE_CLAUDE_MOD: '1',
      CODEX_SESSION_ID: 'codex-1',
      CODEX_THREAD_ID: 't-1',
      CODEX_SANDBOX: 'seatbelt',
      CODEX_MANAGED_BY_NPM: '1',
    };
    const env = internalAgentEnv(inherited);
    for (const gone of [
      'CLAUDECODE',
      'CLAUDE_CODE_ENTRYPOINT',
      'CLAUDE_CODE_SSE_PORT',
      'CLAUDE_PID',
      'CLAUDE_PLUGIN_ROOT',
      'CLAUDE_PLUGIN_DATA',
      'CLAUDE_PROJECT_DIR',
      'SUDOCADE_CLAUDE_MOD',
      'CODEX_SESSION_ID',
      'CODEX_THREAD_ID',
      'CODEX_SANDBOX',
      'CODEX_MANAGED_BY_NPM',
    ]) {
      expect(env[gone], gone).toBeUndefined();
    }
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/u',
      LANG: 'en_US.UTF-8',
      TERM: 'xterm-ghostty',
      CODEX_HOME: '/home/u/.codex',
      CLAUDE_GAME_INTERNAL: '1',
      SUDOCADE_INTERNAL: '1',
    });
    // The caller's environment is left alone.
    expect(inherited.CLAUDECODE).toBe('1');
  });

  it('matches names the way Windows does (case-insensitive) and keeps look-alikes', () => {
    for (const name of ['claudecode', 'Claude_Code_Entrypoint', 'codex_session_id', 'Claude_Plugin_Root']) expect(isAgentSessionVar(name), name).toBe(true);
    for (const name of ['CODEX_HOME', 'codex_home', 'PATH', 'HOME', 'CLAUDE_GAME_HOME', 'CLAUDE_GAME_INTERNAL', 'SUDOCADE_HOME', 'MY_CLAUDECODE', 'CODEX']) {
      expect(isAgentSessionVar(name), name).toBe(false);
    }
  });

  it('marks the child internal even when the parent says otherwise', () => {
    const env = internalAgentEnv({ CLAUDE_GAME_INTERNAL: '0', SUDOCADE_INTERNAL: '0' });
    expect(env.CLAUDE_GAME_INTERNAL).toBe('1');
    expect(env.SUDOCADE_INTERNAL).toBe('1');
  });
});

describe('the opponent’s name (DEC-5, CL-02)', () => {
  it('calls the local engine Bot at every level, and only a real Claude model Claude', () => {
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const o = { kind: 'local', level } as const;
      expect(opponentName(o)).toBe('Bot');
      expect(opponentLabel(o)).toBe(`Bot (${level})`);
      expect(opponentGlyph(o)).toBe('◆');
      expect(opponentLabel(o)).not.toMatch(/claude/i);
    }
    expect(opponentName({ kind: 'real', model: 'sonnet' })).toBe('Claude');
    expect(opponentLabel({ kind: 'real', model: 'sonnet' })).toBe('Real Claude · Sonnet');
    expect(opponentGlyph({ kind: 'real', model: 'haiku' })).toBe('✻');
  });

  it('offers the real-model opponent only outside the hub', () => {
    expect(realOpponentOffered({})).toBe(true);
    expect(realOpponentOffered({ SUDOCADE_CLASSIC: '0' })).toBe(true);
    expect(realOpponentOffered({ SUDOCADE_CLASSIC: '1' })).toBe(false);
  });

  it('never starts a model in a classic game the hub runs, even when asked', async () => {
    vi.stubEnv('SUDOCADE_CLASSIC', '1');
    expect(isClaudeCliAvailable()).toBe(false);
    await expect(askClaude('hi', { model: 'haiku' })).rejects.toThrow(/off in the hub/);
    expect(await claudeChooseMove({ game: 'Chess', state: '', legalMoves: ['e4'], model: 'haiku' })).toBeNull();
    expect(await claudeSay('gg', 'haiku')).toBeNull();
  });
});
