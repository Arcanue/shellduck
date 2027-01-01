import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateSessionRecord } from '../../src/hub/contracts/sessions.js';
import { CLEAR_REFRESH_MS, currentSessionId, register } from '../../plugin/src/register.js';
import { PLAY_TEXT } from '../../plugin/src/play.js';
import { HOME_WATCH_FOR_MS, HOME_WATCH_MS } from '../../plugin/src/status.js';
import { createFakeApi, type FakeApiOptions } from './fake-api.js';
import { createFakeIo, makeHomeDirs } from './fake-io.js';

let dir: string;
let sudocadeHome: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sudocade-mod-register-'));
  sudocadeHome = join(dir, 'sudocade');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function start(options: FakeApiOptions = {}) {
  const api = createFakeApi({
    pluginRoot: '/p',
    hookEnv: { CLAUDE_CODE_SESSION_ID: 'sess-1', CLAUDE_PID: '4242', CLAUDE_PLUGIN_DATA: join(dir, 'data') },
    info: { platform: process.platform === 'win32' ? 'windows' : 'macos', isHosted: false },
    ...options,
    env: { SUDOCADE_HOME: sudocadeHome, HOME: dir, TERM_PROGRAM: 'ghostty', ...options.env },
  });
  register(api.on, {});
  return api;
}

const START = { cwd: '/work', surface: 'terminal', isInteractive: true };
const RUN = (command: string, args = '') => ({ command, args });

async function records(): Promise<Record<string, { state: string }>> {
  const out: Record<string, { state: string }> = {};
  for (const name of await readdir(join(sudocadeHome, 'sessions'))) {
    const check = validateSessionRecord(JSON.parse(await readFile(join(sudocadeHome, 'sessions', name), 'utf8')));
    if (!check.ok) throw new Error(check.problems.join('; '));
    out[name] = check.record;
  }
  return out;
}

describe('register', () => {
  it('hooks the events it needs, with .catch on every gating hook', () => {
    const api = start();
    expect(api.hooks.map((h) => (h.matcher !== undefined ? `${h.event}{${h.matcher.command}}` : h.event))).toEqual([
      'session.start',
      'session.state',
      'turn.start',
      'turn.complete',
      'tool.call',
      'session.end',
      'command.run{play}',
      'command.run{sudocade}',
    ]);
    for (const h of api.hooks.filter((x) => x.event === 'tool.call' || x.event === 'command.run')) expect(h.catcher).toBeTypeOf('function');
  });

  it('registers /play with the /sudocade alias, sets the hooks marker, passes session.start on', async () => {
    const api = start();
    expect(await api.fire('session.start', START)).toEqual({ next: true });
    expect(api.commands.map((c) => [c.name, c.aliases, c.immediate, c.isTerminalOnly])).toEqual([['play', ['sudocade'], true, true]]);
    expect(api.env.get('SUDOCADE_CLAUDE_MOD')).toBe('4242');
  });

  it('falls back to /play alone, then /sudocade alone, when names are taken', async () => {
    const a = start({ taken: ['sudocade'] });
    await a.fire('session.start', START);
    expect(a.commands.map((c) => c.name)).toEqual(['play']);
    expect(a.commands[0]!.aliases).toBeUndefined();

    const b = start({ taken: ['play'] });
    await b.fire('session.start', START);
    expect(b.commands.map((c) => c.name)).toEqual(['sudocade']);
    // Only the name this mod registered is answered; /play belongs to someone else.
    expect(await b.fire('command.run', RUN('play'), 'play')).toEqual({ next: true });
    expect(await b.fire('command.run', RUN('sudocade'), 'sudocade')).toEqual({});
    expect(b.io.runs).toHaveLength(1);
  });

  it('does nothing at all in a Sudocade-internal session', async () => {
    const api = start({ env: { SUDOCADE_INTERNAL: '1' } });
    await makeHomeDirs(sudocadeHome);
    expect(await api.fire('session.start', START)).toEqual({ next: true });
    expect(api.commands).toEqual([]);
    expect(api.env.has('SUDOCADE_CLAUDE_MOD')).toBe(false);
    expect(await api.fire('command.run', RUN('play'), 'play')).toEqual({ next: true });
    await api.fire('session.state', { status: 'busy' });
    await api.io.flush();
    expect(await readdir(join(sudocadeHome, 'sessions'))).toEqual([]);
    expect(api.io.runs).toEqual([]);
  });

  it('reports status through the session and marks it gone at the end', async () => {
    await makeHomeDirs(sudocadeHome);
    const api = start();
    await api.fire('session.start', START);
    await api.fire('tool.call', { tool: 'Bash' });
    await api.fire('session.state', { status: 'waiting', waitingFor: 'permission prompt' });
    await api.io.flush();
    expect(await records()).toMatchObject({ 'claude-sess-1.json': { state: 'needs-permission', waitingFor: 'permission to use Bash', agentPid: 4242, env: { TERM_PROGRAM: 'ghostty' }, source: 'mod' } });
    await api.fire('session.end', { reason: 'prompt_input_exit', sessionId: 'sess-1' });
    expect((await records())['claude-sess-1.json']!.state).toBe('gone');
    expect(api.io.timerCount()).toBe(0);
  });

  it('follows /clear to the new session id', async () => {
    await makeHomeDirs(sudocadeHome);
    const hookEnv = { CLAUDE_CODE_SESSION_ID: 'sess-1', CLAUDE_PID: '4242' };
    const api = start({ hookEnv });
    await api.fire('session.start', START);
    await api.fire('session.end', { reason: 'clear', sessionId: 'sess-1' });
    hookEnv.CLAUDE_CODE_SESSION_ID = 'sess-2';
    await api.io.advance(CLEAR_REFRESH_MS);
    const all = await records();
    expect(all['claude-sess-1.json']!.state).toBe('gone');
    expect(all['claude-sess-2.json']!.state).toBe('idle');
  });

  it('writes nothing for a non-interactive or hosted session, but /play still answers', async () => {
    await makeHomeDirs(sudocadeHome);
    const a = start();
    await a.fire('session.start', { ...START, isInteractive: false });
    await a.fire('session.state', { status: 'busy' });
    const b = start({ info: { platform: 'linux', isHosted: true } });
    await b.fire('session.start', START);
    await b.io.flush();
    expect(await readdir(join(sudocadeHome, 'sessions'))).toEqual([]);
    expect(await b.fire('command.run', RUN('play'), 'play')).toEqual({});
    expect(b.io.toasts.map((t) => t.text)).toEqual([PLAY_TEXT.hosted]);
  });

  it('on unload clears the marker and writes no gone record', async () => {
    await makeHomeDirs(sudocadeHome);
    const api = start();
    await api.fire('session.start', START);
    await api.fire('session.end', { reason: 'unload', sessionId: 'sess-1' });
    expect(api.env.has('SUDOCADE_CLAUDE_MOD')).toBe(false);
    expect((await records())['claude-sess-1.json']!.state).toBe('idle');
  });

  it('/play runs SUDOCADE_COMMAND for this session and returns {}', async () => {
    await mkdir(join(dir, 'data'));
    const api = start({ env: { SUDOCADE_COMMAND: 'node /opt/sudocade.mjs' } });
    await api.fire('session.start', START);
    expect(await api.fire('command.run', RUN('play', 'snake'), 'play')).toEqual({});
    expect(api.io.runs[0]!.argv).toEqual(['node', '/p/libexec/detach.mjs', `${join(dir, 'data')}/open-` + api.io.runs[0]!.argv[2]!.split('open-')[1], 'node', '/opt/sudocade.mjs', 'open', '--from', 'claude', '--session', 'sess-1', '--game', 'snake', '--json']);
  });

  it('shows the session within a second once the /play that creates the Sudocade home has run', async () => {
    // No home yet: the first /play's `sudocade open` creates it.
    const api = start();
    await api.fire('session.start', START);
    await api.fire('session.state', { status: 'busy' });
    await api.io.flush();
    const timers = api.io.timerCount();
    expect(await api.io.exists(join(sudocadeHome, 'sessions'))).toBe(false);
    expect(await api.fire('command.run', RUN('play'), 'play')).toEqual({});
    // `sudocade open` (detached) makes the home a little later; no session event follows.
    await api.io.advance(2_500);
    await makeHomeDirs(sudocadeHome);
    await api.io.advance(1_000);
    expect(await records()).toMatchObject({ 'claude-sess-1.json': { state: 'working', source: 'mod' } });
    // The watch stops once the folder is there (and the /play result poller gives up after 15 s).
    await api.io.advance(60_000);
    expect(api.io.timerCount()).toBe(timers);
  });

  it('looks for the home for HOME_WATCH_FOR_MS after /play, and not at all after a /play that failed', async () => {
    const failed = start({ run: () => ({ exitCode: 127, stdout: '', stderr: '' }) });
    await failed.fire('session.start', START);
    const before = failed.io.timerCount();
    await failed.fire('command.run', RUN('play'), 'play');
    expect(failed.io.timerCount()).toBe(before);
    const api = start();
    await api.fire('session.start', START);
    const idle = api.io.timerCount();
    await api.fire('command.run', RUN('play'), 'play');
    expect(api.io.timerCount()).toBeGreaterThan(idle);
    await api.io.advance(HOME_WATCH_FOR_MS + 2 * HOME_WATCH_MS);
    // Given up (the result poller of /play has stopped too); the 15 s recheck on events remains.
    expect(api.io.timerCount()).toBe(idle);
  });

  it('the catch handlers pass events on, and a failed /play answers {} unless it already passed', async () => {
    const api = start();
    const tool = api.hooks.find((h) => h.event === 'tool.call')!;
    const play = api.hooks.find((h) => h.event === 'command.run')!;
    const passed = Object.assign(async () => 'beneath', { called: true });
    const notPassed = Object.assign(async () => 'beneath', { called: false });
    const call = (fn: unknown, next: unknown) => (fn as (a: unknown, b: unknown, c: unknown) => unknown)(api.$, RUN('play'), next);
    expect(await call(tool.catcher, notPassed)).toBe('beneath');
    expect(await call(play.catcher, passed)).toBe('beneath');
    expect(await call(play.catcher, notPassed)).toEqual({});
  });
});

describe('currentSessionId', () => {
  it('prefers CLAUDE_CODE_SESSION_ID, falls back to $.session.id, refuses unsafe ids', async () => {
    expect(await currentSessionId(createFakeIo({ hookEnv: { CLAUDE_CODE_SESSION_ID: 'a-1' }, sessionId: 'b' }))).toBe('a-1');
    expect(await currentSessionId(createFakeIo({ hookEnv: {}, sessionId: 'b-2.jsonl' }))).toBe('b-2');
    expect(await currentSessionId(createFakeIo({ hookEnv: { CLAUDE_CODE_SESSION_ID: '../x' } }))).toBeUndefined();
    expect(await currentSessionId(createFakeIo({}))).toBeUndefined();
  });
});
