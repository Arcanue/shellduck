import { describe, expect, it } from 'vitest';
import { SUDOCADE_INTERNAL_ENV, isInternalAgentEnv, isSafeTtyPath, terminalEnvArg } from './sessions.js';
import {
  compareSessions,
  countSessions,
  isSafeSessionId,
  mergeRecord,
  pickTerminalEnv,
  projectName,
  SESSION_STATES,
  SESSION_TIMING,
  sessionFileName,
  shouldReplace,
  shownState,
  SOURCE_DEFER_MS,
  validateSessionRecord,
  type SessionRecord,
  type SessionState,
} from './sessions.js';

const rec = (over: Partial<SessionRecord> = {}): SessionRecord => ({
  v: 1,
  agent: 'claude',
  id: 'abc-123',
  seq: 1_000,
  state: 'working',
  since: 1_000,
  cwd: '/Users/duck/web-app',
  env: { TERM_PROGRAM: 'ghostty' },
  source: 'hook',
  ...over,
});

describe('ids and env', () => {
  it('accepts agent ids and rejects path tricks', () => {
    expect(isSafeSessionId('5f0c2b9e-1d2a-4c6b-9b1e-0a1b2c3d4e5f')).toBe(true);
    expect(isSafeSessionId('../etc')).toBe(false);
    expect(isSafeSessionId('a/b')).toBe(false);
    expect(isSafeSessionId('')).toBe(false);
    expect(isSafeSessionId('.hidden')).toBe(false);
    expect(sessionFileName('codex', 'th_1')).toBe('codex-th_1.json');
    expect(sessionFileName('Codex', 'x')).toBeUndefined();
    expect(sessionFileName('codex', 'a..b')).toBeUndefined();
  });

  it('keeps only whitelisted terminal variables', () => {
    const env = pickTerminalEnv({ TERM_PROGRAM: 'ghostty', OPENAI_API_KEY: 'sk-x', ANTHROPIC_API_KEY: 'y', TMUX_PANE: '%3', PATH: '/bin', KITTY_WINDOW_ID: '' });
    expect(env).toEqual({ TERM_PROGRAM: 'ghostty', TMUX_PANE: '%3' });
  });

  it('names projects by their last path segment', () => {
    expect(projectName('/Users/duck/web-app/')).toBe('web-app');
    expect(projectName('C:\\work\\api')).toBe('api');
    expect(projectName('/')).toBe('/');
  });
});

describe('merging reports', () => {
  it('lets newer seq win and never older', () => {
    expect(shouldReplace(undefined, rec())).toBe(true);
    expect(shouldReplace(rec({ seq: 2_000 }), rec({ seq: 1_000 }))).toBe(false);
    expect(shouldReplace(rec({ seq: 2_000 }), rec({ seq: 2_000 }))).toBe(false);
    expect(shouldReplace(rec({ seq: 1_000 }), rec({ seq: 2_000 }))).toBe(true);
  });

  it('keeps a mod record against hooks until it goes quiet', () => {
    const mod = rec({ source: 'mod', seq: 10_000 });
    expect(shouldReplace(mod, rec({ source: 'hook', seq: 11_000, state: 'done' }))).toBe(false);
    expect(shouldReplace(mod, rec({ source: 'hook', seq: 10_000 + SOURCE_DEFER_MS, state: 'done' }))).toBe(true);
    expect(shouldReplace(mod, rec({ source: 'reconcile', seq: 11_000, state: 'gone' }))).toBe(true);
  });

  it('keeps since while the state repeats and fills fields the report lacks', () => {
    const old = rec({ state: 'working', since: 500, title: 'Fix login', tty: '/dev/ttys004', agentPid: 77, target: { kind: 'tmux-pane', id: '%3', precision: 'exact' } });
    const merged = mergeRecord(old, rec({ seq: 2_000, since: 2_000, state: 'working', env: {} }));
    expect(merged.since).toBe(500);
    expect(merged.title).toBe('Fix login');
    expect(merged.tty).toBe('/dev/ttys004');
    expect(merged.agentPid).toBe(77);
    expect(merged.env).toEqual({ TERM_PROGRAM: 'ghostty' });
    const next = mergeRecord(merged, rec({ seq: 3_000, since: 3_000, state: 'needs-permission', waitingFor: 'Bash: npm test' }));
    expect(next.since).toBe(3_000);
    expect(next.waitingFor).toBe('Bash: npm test');
    expect(mergeRecord(next, rec({ seq: 4_000, since: 4_000, state: 'working' })).waitingFor).toBeUndefined();
  });
});

describe('order and display', () => {
  it('lists states in priority order', () => {
    expect(SESSION_STATES).toEqual(['needs-permission', 'needs-input', 'error', 'done', 'working', 'idle', 'gone']);
  });

  it('turns done into idle once seen or after the timeout', () => {
    const done = rec({ state: 'done', since: 0 });
    expect(shownState(done, false, 1_000)).toBe('done');
    expect(shownState(done, true, 1_000)).toBe('idle');
    expect(shownState(done, false, SESSION_TIMING.doneToIdleMs)).toBe('idle');
    expect(shownState(rec({ state: 'needs-input' }), true, 10 ** 9)).toBe('needs-input');
  });

  it('sorts waiting sessions oldest first and active ones newest first', () => {
    const v = (key: string, state: SessionState, since: number) => ({ key, shown: state, record: rec({ state, since }) });
    const list = [v('w-new', 'working', 900), v('n-new', 'needs-input', 800), v('p', 'needs-permission', 950), v('w-old', 'working', 100), v('n-old', 'needs-input', 50), v('i', 'idle', 999)];
    expect(list.sort(compareSessions).map((x) => x.key)).toEqual(['p', 'n-old', 'n-new', 'w-new', 'w-old', 'i']);
  });

  it('counts states', () => {
    const c = countSessions([{ shown: 'needs-input' }, { shown: 'needs-permission' }, { shown: 'working' }, { shown: 'gone' }]);
    expect(c.needsYou).toBe(2);
    expect(c.total).toBe(3);
    expect(c.gone).toBe(1);
  });
});

describe('validateSessionRecord', () => {
  it('accepts a good record and cleans its strings', () => {
    const r = validateSessionRecord({ ...rec(), title: 'Hi\u001b]0;evil\u0007 there', extra: 1, env: { TERM_PROGRAM: 'kitty', SECRET: 'x' }, target: { kind: 'kitty-window', id: '3', precision: 'exact' } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.record.title).toBe('Hi ]0;evil  there');
    expect(r.record.env).toEqual({ TERM_PROGRAM: 'kitty' });
    expect(r.record.target).toEqual({ kind: 'kitty-window', id: '3', precision: 'exact' });
    expect('extra' in r.record).toBe(false);
  });

  it('refuses unsafe or incomplete records', () => {
    expect(validateSessionRecord(null).ok).toBe(false);
    expect(validateSessionRecord({ ...rec(), id: '../../x' }).ok).toBe(false);
    expect(validateSessionRecord({ ...rec(), v: 2 }).ok).toBe(false);
    expect(validateSessionRecord({ ...rec(), state: 'sleeping' }).ok).toBe(false);
    expect(validateSessionRecord({ ...rec(), source: 'plugin' }).ok).toBe(false);
    const bad = validateSessionRecord({ ...rec(), seq: -1, cwd: 3 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.problems).toHaveLength(2);
  });

  it('drops bad optional fields instead of failing', () => {
    const r = validateSessionRecord({ ...rec(), agentPid: -4, tty: '', target: { kind: 'x', id: 'y', precision: 'perfect' } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.record.agentPid).toBeUndefined();
    expect(r.record.tty).toBeUndefined();
    expect(r.record.target).toBeUndefined();
  });
});

describe('values passed to other programs', () => {
  it('accepts only known formats for known handles', () => {
    expect(terminalEnvArg({ TMUX_PANE: '%12' }, 'TMUX_PANE')).toBe('%12');
    expect(terminalEnvArg({ TMUX_PANE: '-t%12' }, 'TMUX_PANE')).toBeUndefined();
    expect(terminalEnvArg({ KITTY_WINDOW_ID: '3; rm -rf' }, 'KITTY_WINDOW_ID')).toBeUndefined();
    expect(terminalEnvArg({ GHOSTTY_SURFACE_ID: '0x656b5f52024bf310' }, 'GHOSTTY_SURFACE_ID')).toBe('0x656b5f52024bf310');
    expect(terminalEnvArg({}, 'WEZTERM_PANE')).toBeUndefined();
  });

  it('falls back to the generic argument check for other keys', () => {
    expect(terminalEnvArg({ ITERM_SESSION_ID: 'w0t1p0:ABC' }, 'ITERM_SESSION_ID')).toBe('w0t1p0:ABC');
    expect(terminalEnvArg({ ITERM_SESSION_ID: '--help' }, 'ITERM_SESSION_ID')).toBeUndefined();
  });

  it('checks ttys', () => {
    for (const ok of ['/dev/ttys004', '/dev/pts/3', '/dev/tty1']) expect(isSafeTtyPath(ok), ok).toBe(true);
    for (const bad of ['/dev/../etc/passwd', 'ttys004', '/dev/ttys004"', '-/dev/tty1']) expect(isSafeTtyPath(bad), bad).toBe(false);
  });

  it('recognises Sudocade’s own agent children', () => {
    expect(isInternalAgentEnv({ [SUDOCADE_INTERNAL_ENV]: '1' })).toBe(true);
    expect(isInternalAgentEnv({ [SUDOCADE_INTERNAL_ENV]: '0' })).toBe(false);
    expect(isInternalAgentEnv({})).toBe(false);
  });

  it('cleans bidi overrides out of untrusted record text', () => {
    const r = validateSessionRecord({ v: 1, agent: 'claude', id: 'c-1', seq: 1, state: 'idle', cwd: '/w', source: 'mod', env: {}, title: 'fix \u202Egnp.exe' });
    expect(r.ok && r.record.title).toBe('fix gnp.exe');
  });
});
