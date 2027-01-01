import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_TIMING } from '../contracts/sessions.js';
import { backgroundDirections, endedDirections, focusTargetFor, isBackgroundSession, JUMP_GUARD_MS } from './jump.js';
import { expectedPrecision } from './precision.js';
import { pidExists, readSessionSnapshot } from './snapshot.js';
import { record, tempHome, writeEventFile, writeRecordFile, type TempHome } from './testkit.js';

const NOW = 1_800_000_000_000;
const S = Math.floor(NOW / 1000);

let home: TempHome;
beforeEach(() => {
  home = tempHome();
});
afterEach(() => home.cleanup());

describe('readSessionSnapshot', () => {
  const live = { platform: 'linux', isAlive: (pid: number) => pid === 100 };
  /** Sessions with a cwd of this machine: its own path rules decide what is inside what. */
  const here = { ...live, platform: process.platform };

  it('reads, filters and sorts without changing anything on disk', async () => {
    const live = here;
    writeRecordFile(home.paths, record({ id: 'work', seq: NOW - 1_000, state: 'working' }));
    writeRecordFile(home.paths, record({ id: 'ask', seq: NOW - 2_000, state: 'needs-input', agentPid: 100 }));
    writeRecordFile(home.paths, record({ id: 'dead', seq: NOW - 1_000, state: 'working', agentPid: 200 }));
    writeRecordFile(home.paths, record({ id: 'old-gone', seq: NOW - SESSION_TIMING.goneHideMs, state: 'gone' }));
    writeRecordFile(home.paths, record({ id: 'stale', seq: NOW - SESSION_TIMING.staleMs, state: 'idle' }));
    writeRecordFile(home.paths, record({ id: 'opp', seq: NOW, cwd: join(home.paths.ai, 'm1') }));
    writeRecordFile(home.paths, { v: 1, agent: 'claude', id: 'broken' });
    writeEventFile(home.paths, { event: 'stop', session: 'hooked', epochS: S - 1 });
    const before = [readdirSync(home.paths.sessions).sort(), readdirSync(home.paths.inbox).sort()];

    // Gone sessions younger than goneHideMs are listed last by default (DEC-1), as the hub lists them.
    const views = await readSessionSnapshot(home.paths, NOW, {}, live);
    expect(views.map((v) => [v.record.id, v.shown])).toEqual([
      ['ask', 'needs-input'],
      ['work', 'working'],
      ['dead', 'gone'],
    ]);
    const noGone = await readSessionSnapshot(home.paths, NOW, { includeGone: false }, live);
    expect(noGone.map((v) => [v.record.id, v.shown])).toEqual([
      ['ask', 'needs-input'],
      ['work', 'working'],
    ]);
    const withGone = await readSessionSnapshot(home.paths, NOW, { includeGone: true, foldInbox: true }, live);
    expect(withGone.map((v) => [v.record.id, v.shown])).toEqual([
      ['ask', 'needs-input'],
      ['hooked', 'done'],
      ['work', 'working'],
      ['dead', 'gone'],
    ]);
    expect([readdirSync(home.paths.sessions).sort(), readdirSync(home.paths.inbox).sort()]).toEqual(before);
  });

  // DEC-1: `sudocade status` lists a session that ended less than goneHideMs ago, last, as gone, and
  // promises no jump precision for it (there is no window left to go to).
  it('lists a gone session last with state gone and no jump precision', async () => {
    const env = { TMUX_PANE: '%3' };
    writeRecordFile(home.paths, record({ id: 'live', seq: NOW - 1_000, state: 'working', env }));
    writeRecordFile(home.paths, record({ id: 'ended', seq: NOW - 60_000, state: 'gone', env }));
    writeRecordFile(home.paths, record({ id: 'died', seq: NOW - 2_000, state: 'idle', agentPid: 200, env }));
    const views = await readSessionSnapshot(home.paths, NOW, { foldInbox: true }, live);
    expect(views.map((v) => [v.record.id, v.shown, v.record.state, v.precision])).toEqual([
      ['live', 'working', 'working', 'exact'],
      ['died', 'gone', 'gone', undefined],
      ['ended', 'gone', 'gone', undefined],
    ]);
  });

  // SE-07: the legacy classic games run `claude -p` in $CLAUDE_GAME_HOME/ai (default ~/.claude-game/ai).
  it("drops sessions of the legacy classic games' own opponents", async () => {
    const live = here;
    const legacyHome = join(home.paths.home, 'cg');
    writeRecordFile(home.paths, record({ id: 'legacy-opp', seq: NOW, cwd: join(legacyHome, 'ai', 'x') }));
    writeRecordFile(home.paths, record({ id: 'default-opp', seq: NOW, cwd: join(home.paths.home, 'u', '.claude-game', 'ai') }));
    writeRecordFile(home.paths, record({ id: 'real', seq: NOW, cwd: join(legacyHome, 'aiproject') }));
    const viaEnv = await readSessionSnapshot(home.paths, NOW, {}, { ...live, env: { CLAUDE_GAME_HOME: legacyHome }, homedir: join(home.paths.home, 'u') });
    expect(viaEnv.map((v) => v.record.id).sort()).toEqual(['default-opp', 'real']);
    const viaHome = await readSessionSnapshot(home.paths, NOW, {}, { ...live, env: {}, homedir: join(home.paths.home, 'u') });
    expect(viaHome.map((v) => v.record.id).sort()).toEqual(['legacy-opp', 'real']);
  });

  // SE-01 (DEC-6): a session with no agent pid and no event for pidlessStaleMs is gone, as the hub marks it.
  it('shows a session without an agent pid as gone after pidlessStaleMs of silence, then hides it', async () => {
    writeRecordFile(home.paths, record({ id: 'quiet', agent: 'codex', source: 'hook', seq: NOW - SESSION_TIMING.pidlessStaleMs, state: 'working', hookPpid: 4321 }));
    writeRecordFile(home.paths, record({ id: 'fresh', agent: 'codex', source: 'hook', seq: NOW - SESSION_TIMING.pidlessStaleMs + 60_000, state: 'working' }));
    writeRecordFile(home.paths, record({ id: 'long-gone', agent: 'codex', source: 'hook', seq: NOW - SESSION_TIMING.pidlessStaleMs - SESSION_TIMING.goneHideMs, state: 'idle' }));
    const views = await readSessionSnapshot(home.paths, NOW, {}, live);
    expect(views.map((v) => [v.record.id, v.shown])).toEqual([
      ['fresh', 'working'],
      ['quiet', 'gone'],
    ]);
  });

  it('copes with a missing home', async () => {
    const paths = { ...home.paths, sessions: join(home.paths.home, 'nope'), inbox: join(home.paths.home, 'nope2') };
    expect(await readSessionSnapshot(paths, NOW, { foldInbox: true })).toEqual([]);
  });

  it('checks pid existence without signalling', () => {
    expect(pidExists(process.pid)).toBe(true);
    expect(pidExists(2 ** 30)).toBe(false);
  });
});

describe('jump helpers', () => {
  it('builds a focus target from what is safe to use', () => {
    const t = focusTargetFor(record({ id: 'a', tty: '/dev/ttys004; rm -rf', agentPid: 5, title: 'T', env: { TERM_PROGRAM: 'ghostty' } }), 9);
    expect(t).toEqual({ agent: 'claude', id: 'a', env: { TERM_PROGRAM: 'ghostty' }, title: 'T', cwd: '/home/tester/proj', agentPid: 5, emulatorPid: 9 });
    expect(focusTargetFor(record({ id: 'b', tty: '/dev/pts/3' })).tty).toBe('/dev/pts/3');
  });

  it('never hands a background marker to the chain as a cached target', () => {
    const bg = record({ id: 'bg', target: { kind: 'claude-background', id: 'x1', precision: 'none' } });
    expect(isBackgroundSession(bg)).toBe(true);
    expect(focusTargetFor(bg).target).toBeUndefined();
    expect(backgroundDirections(bg)).toMatch(/claude agents/);
    expect(endedDirections(record({ id: 'e', cwd: '/w/api' }))).toMatch(/api/);
    expect(JUMP_GUARD_MS).toBeGreaterThan(6_000);
  });
});

describe('expectedPrecision', () => {
  it('reads what the terminal promises', () => {
    const r = (env: Record<string, string>, tty?: string) => record({ id: 'x', env, ...(tty !== undefined ? { tty } : {}) });
    expect(expectedPrecision(r({ TERM_PROGRAM: 'iTerm.app', ITERM_SESSION_ID: 'w0t0p0:1' }), 'darwin')).toBe('exact');
    expect(expectedPrecision(r({ TERM_PROGRAM: 'ghostty' }, '/dev/ttys001'), 'darwin')).toBe('exact');
    expect(expectedPrecision(r({ TERM_PROGRAM: 'ghostty' }), 'darwin')).toBe('app');
    expect(expectedPrecision(r({ TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.4.0' }, '/dev/ttys001'), 'darwin')).toBe('exact');
    expect(expectedPrecision(r({ TERM_PROGRAM: 'ghostty', TERM_PROGRAM_VERSION: '1.3.1' }, '/dev/ttys001'), 'darwin')).toBe('app');
    expect(expectedPrecision(r({ TERM_PROGRAM: 'vscode' }), 'darwin')).toBe('app');
    expect(expectedPrecision(r({ WT_SESSION: 'abc' }), 'win32')).toBe('window');
    expect(expectedPrecision(r({}), 'win32')).toBeUndefined();
    expect(expectedPrecision(r({ GHOSTTY_SURFACE_ID: '0x5' }), 'linux')).toBe('exact');
    expect(expectedPrecision(r({ KONSOLE_DBUS_SESSION: '/Sessions/2' }), 'linux')).toBe('tab');
    expect(expectedPrecision(r({ WAYLAND_DISPLAY: 'wayland-1' }), 'linux')).toBe('window');
    expect(expectedPrecision(r({ KITTY_WINDOW_ID: '3', KITTY_LISTEN_ON: 'unix:/tmp/k' }), 'linux')).toBe('exact');
    expect(expectedPrecision(r({ TMUX_PANE: '%1', SSH_CONNECTION: '1 2 3 4' }), 'linux')).toBe('none');
    expect(expectedPrecision(record({ id: 'y', target: { kind: 'x', id: '1', precision: 'tab' } }), 'linux')).toBe('tab');
  });
});
