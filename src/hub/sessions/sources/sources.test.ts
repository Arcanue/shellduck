import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionSourceContext, SessionSourceHandle } from '../../contracts/session-registry.js';
import { sessionKey, type SessionRecord } from '../../contracts/sessions.js';
import { createFakeRunner } from '../../contracts/testing.js';
import { manualScheduler, record, tempHome, writeEventFile, writeRecordFile, type TempHome } from '../testkit.js';
import type { BackfillFields, BuiltinSourceContext, EmitOptions } from '../types.js';
import { createClaudeAgentsSource, parseClaudeAgents } from './claude-agents.js';
import { createFilesSource, RECORD_FILE_MAX_BYTES } from './files.js';
import { createInboxSource } from './inbox.js';

const NOW = 1_800_000_000_000;

interface Ctx extends BuiltinSourceContext {
  readonly emitted: Array<{ record: SessionRecord; options?: EmitOptions }>;
  readonly forgotten: string[];
  readonly backfills: Array<{ key: string; fields: BackfillFields }>;
  readonly logs: string[];
  readonly table: Map<string, SessionRecord>;
  now(): number;
  setNow(n: number): void;
}

function context(home: TempHome, runner = createFakeRunner(), platform = process.platform): Ctx {
  let now = NOW;
  const table = new Map<string, SessionRecord>();
  const ctx: Ctx = {
    paths: home.paths,
    runner,
    platform,
    emitted: [],
    forgotten: [],
    backfills: [],
    logs: [],
    table,
    now: () => now,
    setNow: (n) => {
      now = n;
    },
    emit(rec, options) {
      ctx.emitted.push(options !== undefined ? { record: rec, options } : { record: rec });
      table.set(sessionKey(rec.agent, rec.id), rec);
    },
    forget(agent, id) {
      ctx.forgotten.push(sessionKey(agent, id));
      table.delete(sessionKey(agent, id));
    },
    current: () => [...table.values()],
    log: (m) => ctx.logs.push(m),
    backfill: (agent, id, fields) => ctx.backfills.push({ key: sessionKey(agent, id), fields }),
  };
  return ctx;
}

let home: TempHome;
beforeEach(() => {
  home = tempHome();
});
afterEach(() => home.cleanup());

describe('claude-files source', () => {
  async function start(ctx: SessionSourceContext): Promise<SessionSourceHandle> {
    return createFilesSource({ watch: false }).start(ctx);
  }

  it('emits valid records and skips everything else', async () => {
    const ctx = context(home);
    writeRecordFile(home.paths, record({ id: 'good', seq: NOW, title: 'Fix \u001b[31mred\u001b[0m\u202e' }));
    writeRecordFile(home.paths, { v: 1, agent: 'claude', id: 'bad' }); // fields missing
    writeFileSync(join(home.paths.sessions, 'claude-partial.json'), '{"v":1,"agent":"claude","id":"partial","se'); // partial write
    writeFileSync(join(home.paths.sessions, 'binary.json'), Buffer.from([0, 159, 146, 150, 255]));
    writeRecordFile(home.paths, record({ id: 'elsewhere', seq: NOW }), 'claude-other.json'); // wrong name
    writeFileSync(join(home.paths.sessions, 'huge.json'), 'x'.repeat(RECORD_FILE_MAX_BYTES + 1));
    writeRecordFile(home.paths, { ...record({ id: 'newer', seq: NOW }), v: 2 }); // a newer schema
    writeFileSync(join(home.paths.sessions, '.claude-tmp.json.123.abc.tmp'), '{}');
    mkdirSync(join(home.paths.sessions, 'dir.json'));
    const h = await start(ctx);
    await h.refresh('start');
    expect(ctx.emitted.map((e) => e.record.id)).toEqual(['good']);
    // Text was cleaned on the way in.
    expect(ctx.emitted[0]!.record.title).toBe('Fix  [31mred [0m');
    expect(ctx.logs.length).toBeGreaterThanOrEqual(5);
    // Bad files are complained about once per version.
    const logs = ctx.logs.length;
    await h.refresh('timer');
    expect(ctx.logs.length).toBe(logs);
  });

  it('never follows a symlink', async (t) => {
    const secret = join(home.paths.home, 'secret.json');
    writeFileSync(secret, JSON.stringify(record({ id: 'stolen', seq: NOW })));
    try {
      symlinkSync(secret, join(home.paths.sessions, 'claude-stolen.json'));
    } catch (error) {
      // Windows lets only administrators (or Developer Mode) make one.
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return t.skip();
      throw error;
    }
    const ctx = context(home);
    const h = await start(ctx);
    await h.refresh('start');
    expect(ctx.emitted).toEqual([]);
  });

  it('reads a file again once a partial write is complete, and only when it changed', async () => {
    const ctx = context(home);
    const file = join(home.paths.sessions, 'claude-p.json');
    writeFileSync(file, '{"v":1,"agent":"claude"');
    const h = await start(ctx);
    await h.refresh('start');
    expect(ctx.emitted).toHaveLength(0);
    writeRecordFile(home.paths, record({ id: 'p', seq: NOW, state: 'working' }));
    utimesSync(file, NOW / 1000 + 5, NOW / 1000 + 5);
    await h.refresh('watch');
    expect(ctx.emitted.map((e) => e.record.state)).toEqual(['working']);
    await h.refresh('timer');
    expect(ctx.emitted).toHaveLength(1);
  });

  it('forgets a session whose file was deleted', async () => {
    const ctx = context(home);
    const file = writeRecordFile(home.paths, record({ id: 'bye', seq: NOW }));
    const h = await start(ctx);
    await h.refresh('start');
    unlinkSync(file);
    await h.refresh('timer');
    expect(ctx.forgotten).toEqual(['claude-bye']);
  });

  // SE-12: the host's timer, the watch debounce and a nudge all call refresh; serializeRuns keeps the
  // scans apart, so two scans never both find a file "new" and emit it twice.
  it('emits each record once when refreshes overlap (timer, watch and nudge at once)', async () => {
    const ctx = context(home);
    for (let i = 0; i < 20; i++) writeRecordFile(home.paths, record({ id: `o${i}`, seq: NOW + i }));
    const h = await start(ctx);
    await Promise.all([h.refresh('timer'), h.refresh('watch'), h.refresh('nudge'), h.refresh('watch')]);
    const ids = ctx.emitted.map((e) => e.record.id);
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
    // A deletion during overlapping scans is forgotten once.
    unlinkSync(join(home.paths.sessions, 'claude-o3.json'));
    await Promise.all([h.refresh('timer'), h.refresh('watch'), h.refresh('nudge')]);
    expect(ctx.forgotten).toEqual(['claude-o3']);
    expect(ctx.emitted).toHaveLength(20);
  });

  it('rescans when the directory watch fires (debounced)', async () => {
    const ctx = context(home);
    const scheduler = manualScheduler();
    let fire: () => void = () => undefined;
    const h = await createFilesSource({ scheduler, watch: (_dir, onChange) => ((fire = onChange), { close: () => undefined }) }).start(ctx);
    await h.refresh('start');
    writeRecordFile(home.paths, record({ id: 'w', seq: NOW }));
    fire();
    fire();
    expect(scheduler.pending()).toBe(1);
    scheduler.advance(100);
    for (let i = 0; i < 100 && ctx.emitted.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(ctx.emitted.map((e) => e.record.id)).toEqual(['w']);
    await h.stop();
  });
});

describe('hook-inbox source', () => {
  async function start(ctx: SessionSourceContext, maxFilesPerScan?: number, scheduler = manualScheduler()): Promise<SessionSourceHandle> {
    return createInboxSource({ watch: false, scheduler, ...(maxFilesPerScan !== undefined ? { maxFilesPerScan } : {}) }).start(ctx);
  }
  const S = Math.floor(NOW / 1000);

  it('folds events in order, then deletes them', async () => {
    const ctx = context(home);
    writeEventFile(home.paths, { event: 'start', session: 'cx1', epochS: S - 3 });
    writeEventFile(home.paths, { event: 'prompt', session: 'cx1', epochS: S - 2 });
    writeEventFile(home.paths, { event: 'permission', session: 'cx1', epochS: S - 1, payload: { session_id: 'cx1', tool_name: 'Bash', cwd: '/w' } });
    const h = await start(ctx);
    await h.refresh('start');
    expect(ctx.emitted.map((e) => e.record.state)).toEqual(['idle', 'working', 'needs-permission']);
    expect(readdirSync(home.paths.inbox)).toEqual([]);
  });

  it('leaves fresh junk for a minute, then deletes it; never folds internal events', async () => {
    const ctx = context(home);
    const tmp = join(home.paths.inbox, `${S}-1-codex-stop.evt.tmp`);
    writeFileSync(tmp, 'agent=codex\n');
    utimesSync(tmp, S, S);
    const half = writeEventFile(home.paths, { event: 'stop', session: 'x', epochS: S }, 'agent=codex\nev');
    writeEventFile(home.paths, { event: 'stop', session: 'int', epochS: S, pid: 9, env: {} }, `agent=codex\nevent=stop\nSUDOCADE_INTERNAL=1\n--\n{"session_id":"int"}\n`);
    const h = await start(ctx);
    await h.refresh('start');
    expect(ctx.emitted).toEqual([]);
    expect(readdirSync(home.paths.inbox).sort()).toHaveLength(2);
    ctx.setNow(NOW + 61_000);
    await h.refresh('timer');
    expect(readdirSync(home.paths.inbox)).toEqual([]);
    expect(existsSync(half)).toBe(false);
  });

  // SE-12: the source's own watch, timer and follow-up all call refresh directly; serializeRuns keeps
  // their scans apart, so no event file is read by two scans and folded twice.
  it('folds each event once when refreshes overlap (watch, timer and nudge at once)', async () => {
    const ctx = context(home);
    for (let i = 0; i < 20; i++) writeEventFile(home.paths, { event: 'prompt', session: `o${i}`, epochS: S - 30 + i, pid: 300 + i });
    const h = await start(ctx);
    await Promise.all([h.refresh('timer'), h.refresh('watch'), h.refresh('nudge'), h.refresh('watch')]);
    const ids = ctx.emitted.map((e) => e.record.id);
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
    expect(readdirSync(home.paths.inbox)).toEqual([]);
  });

  it('drains a backlog over several scans, oldest first', async () => {
    const ctx = context(home);
    for (let i = 0; i < 7; i++) writeEventFile(home.paths, { event: i % 2 === 0 ? 'prompt' : 'stop', session: `b${i}`, epochS: S - 10 + i, pid: 100 + i });
    const scheduler = manualScheduler();
    const h = await start(ctx, 3, scheduler);
    await h.refresh('start');
    expect(ctx.emitted.map((e) => e.record.id)).toEqual(['b0', 'b1', 'b2']);
    expect(scheduler.pending()).toBe(1); // a follow-up scan
    await h.refresh('timer');
    await h.refresh('timer');
    expect(ctx.emitted.map((e) => e.record.id)).toEqual(['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6']);
  });

  it('bumps a same-second event past the hook record it follows (foldSeq against what the registry holds)', async () => {
    const ctx = context(home);
    ctx.table.set('codex-s', record({ id: 's', agent: 'codex', source: 'hook', seq: S * 1000 + 500, state: 'needs-permission' }));
    writeEventFile(home.paths, { event: 'tool', session: 's', epochS: S, mtimeMs: S * 1000 + 200 });
    const h = await start(ctx);
    await h.refresh('start');
    expect(ctx.emitted[0]!.record).toMatchObject({ state: 'working', seq: S * 1000 + 501 });
  });

  it('removes permission markers nobody cleared for a day', async () => {
    const ctx = context(home);
    const old = join(home.paths.pending, 'codex-old');
    const fresh = join(home.paths.pending, 'codex-fresh');
    writeFileSync(old, '');
    writeFileSync(fresh, '');
    utimesSync(old, (NOW - 2 * 86_400_000) / 1000, (NOW - 2 * 86_400_000) / 1000);
    utimesSync(fresh, NOW / 1000, NOW / 1000);
    const h = await start(ctx);
    await h.refresh('start');
    expect(readdirSync(home.paths.pending)).toEqual(['codex-fresh']);
  });
});

describe('claude-agents source', () => {
  const FIXTURE = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'claude-agents.json'), 'utf8');

  it('parses the recorded shape defensively', () => {
    const p = parseClaudeAgents(FIXTURE);
    expect(p.ok && p.rows).toHaveLength(7);
    expect(parseClaudeAgents('nope')).toEqual({ ok: false, problem: 'not JSON' });
    expect(parseClaudeAgents('{"x":1}').ok).toBe(false);
    const wrapped = parseClaudeAgents(JSON.stringify({ sessions: [{ kind: 'interactive', sessionId: '../../etc', pid: -4, cwd: 7, name: 'a\u0007b' }, 'junk', null] }));
    expect(wrapped.ok && wrapped.rows).toEqual([{ kind: 'interactive', cwd: '', name: 'a b' }]);
  });

  function runnerWith(stdout: string, code = 0) {
    return createFakeRunner([{ match: ['/usr/local/bin/claude', 'agents', '--json'], result: { stdout, code } }], { programs: { claude: '/usr/local/bin/claude' } });
  }

  it('adds missed sessions with mapped states, quietly at the first poll', async () => {
    const runner = runnerWith(FIXTURE);
    const ctx = context(home, runner);
    const h = await createClaudeAgentsSource({ env: { CLAUDE_CONFIG_DIR: '/home/tester/.claude-work', ANTHROPIC_API_KEY: 'sk-secret' } }).start(ctx);
    await h.refresh('visible');
    const byId = new Map(ctx.emitted.map((e) => [e.record.id, e]));
    expect(byId.get('3ebf9d85-4f60-4182-bdce-3f4a5b6c7d8e')!.record).toMatchObject({ state: 'working', agentPid: 41001, title: 'Session sidebar', source: 'reconcile' });
    expect(byId.get('50d1bfa7-6182-43a4-9fe0-5b6c7d8e9fa0')!.record).toMatchObject({ state: 'needs-permission', waitingFor: 'permission prompt' });
    expect(byId.get('61e2c0b8-7293-44b5-a0f1-6c7d8e9fa0b1')!.record.state).toBe('needs-input');
    expect(byId.get('0b8f6a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b')!.record).toMatchObject({ state: 'needs-input', target: { kind: 'claude-background', id: 'bg1a2b3c', precision: 'none' } });
    expect(byId.get('2dae8c74-3e5f-4071-acbd-2e3f4a5b6c7d')!.record.state).toBe('done');
    expect(ctx.emitted.every((e) => e.options?.quiet === true)).toBe(true);
    // Read-only, clean environment, no secrets passed on; SUDOCADE_INTERNAL set for the child.
    const call = runner.calls.find((c) => c.kind === 'run')!;
    expect(call.options).toMatchObject({ cleanEnv: true, env: { SUDOCADE_INTERNAL: '1', CLAUDE_CONFIG_DIR: '/home/tester/.claude-work' }, timeoutMs: 2_000 });
    expect(JSON.stringify(call.options)).not.toContain('sk-secret');
  });

  it('corrects a changed state later (not quiet), but never turns done into idle', async () => {
    const ctx = context(home, runnerWith(FIXTURE));
    ctx.table.set('claude-4fc0ae96-5071-4293-8edf-4a5b6c7d8e9f', record({ id: '4fc0ae96-5071-4293-8edf-4a5b6c7d8e9f', seq: NOW - 1_000, state: 'done', agentPid: 41002 }));
    ctx.table.set('claude-3ebf9d85-4f60-4182-bdce-3f4a5b6c7d8e', record({ id: '3ebf9d85-4f60-4182-bdce-3f4a5b6c7d8e', seq: NOW - 1_000, state: 'idle' }));
    const h = await createClaudeAgentsSource().start(ctx);
    await h.refresh('visible');
    ctx.emitted.length = 0;
    ctx.table.set('claude-3ebf9d85-4f60-4182-bdce-3f4a5b6c7d8e', record({ id: '3ebf9d85-4f60-4182-bdce-3f4a5b6c7d8e', seq: NOW, state: 'idle' }));
    await h.refresh('timer');
    const ids = ctx.emitted.map((e) => e.record.id);
    expect(ids).toContain('3ebf9d85-4f60-4182-bdce-3f4a5b6c7d8e');
    expect(ids).not.toContain('4fc0ae96-5071-4293-8edf-4a5b6c7d8e9f');
    const working = ctx.emitted.find((e) => e.record.id === '3ebf9d85-4f60-4182-bdce-3f4a5b6c7d8e')!;
    expect(working.options?.quiet).toBe(false);
    expect(working.record.seq).toBeGreaterThan(NOW);
  });

  it('backfills pid and title of known sessions', async () => {
    const ctx = context(home, runnerWith(FIXTURE));
    ctx.table.set('claude-3ebf9d85-4f60-4182-bdce-3f4a5b6c7d8e', record({ id: '3ebf9d85-4f60-4182-bdce-3f4a5b6c7d8e', seq: NOW, state: 'working' }));
    await (await createClaudeAgentsSource().start(ctx)).refresh('visible');
    expect(ctx.backfills).toContainEqual({ key: 'claude-3ebf9d85-4f60-4182-bdce-3f4a5b6c7d8e', fields: { agentPid: 41001, title: 'Session sidebar' } });
  });

  it('marks a pid-less session gone after two polls without it', async () => {
    const ctx = context(home, runnerWith('[]'));
    ctx.table.set('claude-lost', record({ id: 'lost', seq: NOW - 120_000, state: 'working' }));
    ctx.table.set('claude-withpid', record({ id: 'withpid', seq: NOW - 120_000, state: 'working', agentPid: 5 }));
    ctx.table.set('claude-recent', record({ id: 'recent', seq: NOW - 1_000, state: 'working' }));
    ctx.table.set('codex-other', record({ id: 'other', agent: 'codex', seq: NOW - 120_000, state: 'working' }));
    const h = await createClaudeAgentsSource().start(ctx);
    await h.refresh('visible');
    expect(ctx.emitted).toEqual([]);
    await h.refresh('timer');
    expect(ctx.emitted.map((e) => [e.record.id, e.record.state, e.record.source])).toEqual([['lost', 'gone', 'reconcile']]);
  });

  it("ignores Sudocade's own opponents (cwd inside <home>/ai)", async () => {
    const rows = [{ kind: 'interactive', pid: 9, status: 'busy', cwd: home.paths.ai, sessionId: 'opponent-1' }];
    const ctx = context(home, runnerWith(JSON.stringify(rows)));
    await (await createClaudeAgentsSource().start(ctx)).refresh('visible');
    expect(ctx.emitted).toEqual([]);
  });

  // SE-07: the legacy classic games run `claude -p` in $CLAUDE_GAME_HOME/ai (default ~/.claude-game/ai).
  it("ignores the legacy classic games' opponents too", async () => {
    const rows = [
      { kind: 'interactive', pid: 9, status: 'busy', cwd: '/legacy/cg/ai/m1', sessionId: 'legacy-1' },
      { kind: 'interactive', pid: 10, status: 'busy', cwd: '/home/tester/.claude-game/ai', sessionId: 'legacy-2' },
      { kind: 'interactive', pid: 11, status: 'busy', cwd: '/home/tester/work', sessionId: 'real-1' },
    ];
    const viaEnv = context(home, runnerWith(JSON.stringify(rows)));
    await (await createClaudeAgentsSource({ env: { CLAUDE_GAME_HOME: '/legacy/cg' }, homedir: '/home/tester' }).start(viaEnv)).refresh('visible');
    expect(viaEnv.emitted.map((e) => e.record.id)).toEqual(['legacy-2', 'real-1']);
    const viaHome = context(home, runnerWith(JSON.stringify(rows)));
    await (await createClaudeAgentsSource({ env: {}, homedir: '/home/tester' }).start(viaHome)).refresh('visible');
    expect(viaHome.emitted.map((e) => e.record.id)).toEqual(['legacy-1', 'real-1']);
  });

  it('does nothing without claude on PATH, and logs a failure once', async () => {
    const missing = context(home, createFakeRunner());
    await (await createClaudeAgentsSource().start(missing)).refresh('visible');
    expect(missing.emitted).toEqual([]);
    const failing = context(home, runnerWith('', 3));
    const h = await createClaudeAgentsSource().start(failing);
    await h.refresh('visible');
    await h.refresh('timer');
    expect(failing.logs).toEqual(['claude agents --json failed (exit 3)']);
  });

  it('refuses a batch-file claude on Windows', async () => {
    const runner = createFakeRunner([], { programs: { claude: 'C:\\npm\\claude.cmd' }, platform: 'win32' });
    const ctx = context(home, runner, 'win32');
    await (await createClaudeAgentsSource().start(ctx)).refresh('visible');
    expect(runner.calls.filter((c) => c.kind === 'run')).toEqual([]);
    expect(ctx.logs[0]).toMatch(/batch-file/);
  });
});
