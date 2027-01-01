import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEMP_FILE_PATTERN } from '../../src/hub/contracts/home.js';
import { validateSessionRecord, type SessionRecord } from '../../src/hub/contracts/sessions.js';
import { modHomeFor, type ModHome } from '../../plugin/src/home.js';
import { HOME_RECHECK_MS, HOME_WATCH_FOR_MS, HOME_WATCH_MS, IDLE_SETTLE_MS, stateForEvent, stateForTurn, StatusReporter } from '../../plugin/src/status.js';
import { createFakeIo, makeHomeDirs, type FakeIo } from './fake-io.js';

let dir: string;
let home: ModHome;
let io: FakeIo;
let n = 0;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sudocade-mod-status-'));
  home = modHomeFor(process.platform, { SUDOCADE_HOME: join(dir, 'home') })!;
  io = createFakeIo();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function reporter(env = { TERM_PROGRAM: 'ghostty' }, agentPid: number | undefined = 4242): StatusReporter {
  return new StatusReporter(io, { home, env, nonce: () => `n${++n}`, ...(agentPid !== undefined ? { agentPid } : {}) });
}

async function record(id = 'sess-1'): Promise<SessionRecord> {
  const text = await readFile(join(home.sessions, `claude-${id}.json`), 'utf8');
  const check = validateSessionRecord(JSON.parse(text));
  if (!check.ok) throw new Error(check.problems.join('; '));
  return check.record;
}

async function files(): Promise<string[]> {
  return (await readdir(home.sessions)).sort();
}

describe('state mapping', () => {
  it('maps session.state to record states', () => {
    expect(stateForEvent({ status: 'busy' }, undefined)).toEqual({ state: 'working' });
    expect(stateForEvent({ status: 'idle' }, undefined)).toEqual({ state: 'idle' });
    expect(stateForEvent({ status: 'waiting', waitingFor: 'permission prompt' }, 'Bash')).toEqual({ state: 'needs-permission', waitingFor: 'permission to use Bash' });
    expect(stateForEvent({ status: 'waiting', waitingFor: 'permission prompt' }, undefined)).toEqual({ state: 'needs-permission', waitingFor: 'permission' });
    expect(stateForEvent({ status: 'waiting', waitingFor: 'sandbox request' }, 'Bash').state).toBe('needs-permission');
    expect(stateForEvent({ status: 'waiting', waitingFor: 'worker request' }, undefined).state).toBe('needs-permission');
    expect(stateForEvent({ status: 'waiting', waitingFor: 'input needed' }, 'Bash')).toEqual({ state: 'needs-input', waitingFor: 'your input' });
    expect(stateForEvent({ status: 'waiting', waitingFor: 'dialog open' }, undefined).state).toBe('needs-input');
    expect(stateForEvent({ status: 'waiting', waitingFor: 'goal proposal' }, undefined).state).toBe('needs-input');
    expect(stateForEvent({ status: 'waiting' }, undefined).state).toBe('needs-input');
  });

  it('maps turn.complete reasons', () => {
    expect(stateForTurn('answer')).toBe('done');
    expect(stateForTurn('aborted')).toBe('idle');
    expect(stateForTurn('refusal')).toBe('error');
    expect(stateForTurn('error')).toBe('error');
  });
});

describe('StatusReporter', () => {
  it('writes nothing while <home>/sessions does not exist, and starts once it does', async () => {
    const r = reporter();
    await r.start('sess-1');
    await expect(io.exists(home.home)).resolves.toBe(false);
    await makeHomeDirs(home.home);
    r.onState({ status: 'busy' });
    await r.settled();
    // The folder is looked for again only after HOME_RECHECK_MS.
    expect(await files()).toEqual([]);
    await io.advance(HOME_RECHECK_MS);
    r.onState({ status: 'waiting', waitingFor: 'input needed' });
    await r.settled();
    expect((await record()).state).toBe('needs-input');
  });

  it('after /play looks for the home at once, then every second for 30 s, and writes the current state when it appears', async () => {
    const r = reporter();
    await r.start('sess-1');
    r.onState({ status: 'busy' });
    await r.settled();
    // Already there at the first look: written at once, no timer left.
    await makeHomeDirs(home.home);
    r.watchHome();
    await io.flush();
    expect((await record()).state).toBe('working');
    expect(r.isWatchingHome()).toBe(false);
    expect(io.timerCount()).toBe(0);
    // Known to exist: nothing more to look for.
    r.watchHome();
    expect(r.isWatchingHome()).toBe(false);
  });

  it('gives the home watch up after HOME_WATCH_FOR_MS, and on the end of the session', async () => {
    const r = reporter();
    await r.start('sess-1');
    r.watchHome();
    await io.flush();
    expect(r.isWatchingHome()).toBe(true);
    await io.advance(HOME_WATCH_FOR_MS - HOME_WATCH_MS);
    expect(r.isWatchingHome()).toBe(true);
    await io.advance(2 * HOME_WATCH_MS);
    expect(r.isWatchingHome()).toBe(false);
    expect(io.timerCount()).toBe(0);
    r.watchHome();
    await io.flush();
    expect(r.isWatchingHome()).toBe(true);
    await r.end('prompt_input_exit', 'sess-1');
    expect(r.isWatchingHome()).toBe(false);
    expect(io.timerCount()).toBe(0);
    // A home made later gets no record for an ended session.
    await makeHomeDirs(home.home);
    await io.advance(5 * HOME_WATCH_MS);
    expect(await files()).toEqual([]);
  });

  it('writes a valid, private record with only whitelisted terminal variables', async () => {
    await makeHomeDirs(home.home);
    const r = reporter({ TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '0x1f' } as never);
    await r.start('sess-1');
    const rec = await record();
    expect(rec).toMatchObject({ v: 1, agent: 'claude', id: 'sess-1', state: 'idle', source: 'mod', agentPid: 4242, cwd: '/work/project' });
    expect(rec.env).toEqual({ TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '0x1f' });
    // Atomic: no temp file is left behind.
    expect((await files()).filter((f) => TEMP_FILE_PATTERN.test(f))).toEqual([]);
  });

  it('follows a turn: working, needs-permission for the tool asking, working, done', async () => {
    await makeHomeDirs(home.home);
    const r = reporter();
    await r.start('sess-1');
    r.onState({ status: 'busy' });
    await r.settled();
    expect((await record()).state).toBe('working');
    r.onTool('Bash');
    r.onState({ status: 'waiting', waitingFor: 'permission prompt' });
    await r.settled();
    expect(await record()).toMatchObject({ state: 'needs-permission', waitingFor: 'permission to use Bash' });
    r.onState({ status: 'busy' });
    await r.settled();
    expect((await record()).waitingFor).toBeUndefined();
    r.onTurnComplete({ reason: 'answer' });
    r.onState({ status: 'idle' });
    await io.advance(IDLE_SETTLE_MS * 2);
    await r.settled();
    expect((await record()).state).toBe('done');
  });

  it('a turn that a background agent starts is work, though the session never stopped being busy', async () => {
    await makeHomeDirs(home.home);
    const r = reporter();
    await r.start('sess-1');
    r.onState({ status: 'busy' });
    r.onTurnStart({});
    r.onTurnComplete({ reason: 'answer' });
    await r.settled();
    expect((await record()).state).toBe('done');
    // The agents still run, so no session.state comes; a subagent's own turn says nothing about the session.
    r.onTurnStart({ agentId: 'agent-1' });
    await r.settled();
    expect((await record()).state).toBe('done');
    r.onTurnStart({});
    await r.settled();
    expect((await record()).state).toBe('working');
    r.onTurnComplete({ reason: 'answer' });
    r.onState({ status: 'idle' });
    await io.advance(IDLE_SETTLE_MS * 2);
    await r.settled();
    expect((await record()).state).toBe('done');
  });

  it('settles an idle with no turn.complete as done, and an interrupted turn as idle', async () => {
    await makeHomeDirs(home.home);
    const r = reporter();
    await r.start('sess-1');
    r.onState({ status: 'busy' });
    r.onState({ status: 'idle' });
    await r.settled();
    expect((await record()).state).toBe('working');
    await io.advance(IDLE_SETTLE_MS);
    await r.settled();
    expect((await record()).state).toBe('done');

    r.onState({ status: 'busy' });
    r.onState({ status: 'idle' });
    r.onTurnComplete({ reason: 'aborted' });
    await io.advance(IDLE_SETTLE_MS * 2);
    await r.settled();
    expect((await record()).state).toBe('idle');
  });

  it('ignores subagent turns and reports refusals and API errors as error', async () => {
    await makeHomeDirs(home.home);
    const r = reporter();
    await r.start('sess-1');
    r.onState({ status: 'busy' });
    r.onTurnComplete({ reason: 'answer', agentId: 'sub-1' });
    await r.settled();
    expect((await record()).state).toBe('working');
    r.onTurnComplete({ reason: 'error' });
    await r.settled();
    expect((await record()).state).toBe('error');
  });

  it('keeps `since` while the state repeats and makes `seq` strictly increasing', async () => {
    await makeHomeDirs(home.home);
    const r = reporter();
    await r.start('sess-1');
    r.onState({ status: 'busy' });
    await r.settled();
    const first = await record();
    r.onTool('Read');
    r.onState({ status: 'waiting', waitingFor: 'permission prompt' });
    r.onState({ status: 'busy' });
    await r.settled();
    const second = await record();
    expect(second.state).toBe('working');
    expect(second.seq).toBeGreaterThan(first.seq);
    await io.advance(5_000);
    r.onState({ status: 'busy' });
    await r.settled();
    expect((await record()).seq).toBe(second.seq);
  });

  it('marks the session gone at its end and then stops', async () => {
    await makeHomeDirs(home.home);
    const r = reporter();
    await r.start('sess-1');
    await r.end('prompt_input_exit', 'sess-1');
    expect((await record()).state).toBe('gone');
    r.onState({ status: 'busy' });
    await r.settled();
    expect((await record()).state).toBe('gone');
  });

  it('writes nothing when the plugin is unloaded: the session goes on', async () => {
    await makeHomeDirs(home.home);
    const r = reporter();
    await r.start('sess-1');
    r.onState({ status: 'busy' });
    await r.end('unload', 'sess-1');
    expect((await record()).state).toBe('working');
  });

  it('moves to the new id after a /clear', async () => {
    await makeHomeDirs(home.home);
    const r = reporter();
    await r.start('sess-1');
    await r.end('clear', 'sess-1');
    expect((await record('sess-1')).state).toBe('gone');
    expect(r.sessionId()).toBeUndefined();
    await r.rebind('sess-2');
    expect((await record('sess-2')).state).toBe('idle');
    // Work started before the new id was known is written for the new id.
    await r.end('clear', 'sess-2');
    r.onState({ status: 'busy' });
    await r.rebind('sess-3');
    expect((await record('sess-3')).state).toBe('working');
    expect((await record('sess-1')).state).toBe('gone');
  });

  it('never writes for an unsafe session id', async () => {
    await makeHomeDirs(home.home);
    for (const bad of ['../evil', '.hidden', 'a/b', 'x'.repeat(200)]) {
      const r = reporter();
      await r.start(bad);
      r.onState({ status: 'busy' });
      await r.settled();
    }
    const r = reporter();
    await r.start(undefined);
    r.onState({ status: 'busy' });
    await r.settled();
    expect(await files()).toEqual([]);
  });

  it('cleans control characters out of the cwd and the tool name', async () => {
    await makeHomeDirs(home.home);
    io.sessionCwd = '/work/\u001b]0;pwned\u0007proj';
    const r = reporter();
    await r.start('sess-1');
    r.onTool('Bash\u001b[2J\nrm');
    r.onState({ status: 'waiting', waitingFor: 'permission prompt' });
    await r.settled();
    const rec = await record();
    expect(rec.cwd).not.toMatch(/[\u0000-\u001f]/);
    expect(rec.waitingFor).not.toMatch(/[\u0000-\u001f]/);
    expect(rec.waitingFor).toContain('Bash');
  });

  it('swallows write failures', async () => {
    await makeHomeDirs(home.home);
    const failing = createFakeIo();
    failing.rename = async () => {
      throw new Error('EBUSY');
    };
    const r = new StatusReporter(failing, { home, env: {}, nonce: () => 'x' });
    await expect(r.start('sess-1')).resolves.toBeUndefined();
    expect(await files()).toEqual([]);
  });
});
