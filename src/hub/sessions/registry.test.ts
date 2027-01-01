import { existsSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRegistry } from '../../engine/util/index.js';
import type { SessionChange, SessionSource } from '../contracts/session-registry.js';
import { SESSION_TIMING, type SessionRecord } from '../contracts/sessions.js';
import { createFakeRunner } from '../contracts/testing.js';
import type { FocusTarget, JumpResult } from '../contracts/windows.js';
import { JUMP_GUARD_MS } from './jump.js';
import type { ProcInfo } from './liveness.js';
import { createSessionRegistry, RESOLVE_RETRY_MS, TOMBSTONE_MS, type SessionRegistryOptions } from './registry.js';
import { fakeProbe, manualScheduler, record, settle, tempHome, testWriter, writeEventFile, writeRecordFile, type TempHome } from './testkit.js';
import type { JumpEvent } from './types.js';

const NOW = 1_800_000_000_000;
const S = Math.floor(NOW / 1000);

const homes: TempHome[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) h.cleanup();
});

interface SetupOptions {
  readonly procs?: readonly ProcInfo[];
  readonly focus?: (target: FocusTarget, options?: { readonly fresh?: boolean }) => Promise<JumpResult>;
  readonly sources?: readonly SessionSource[];
  /** Liveness interval (default 0: every refresh checks). */
  readonly livenessMs?: number;
  /** More registry options (env, homedir, builtins). */
  readonly options?: Partial<SessionRegistryOptions>;
  /** The platform the registry believes it runs on (default: this one). */
  readonly platform?: string;
}

function setup(options: SetupOptions = {}) {
  const home = tempHome();
  homes.push(home);
  let now = NOW;
  const writer = testWriter();
  const sources = createRegistry<SessionSource>('session source', (s) => s.id);
  for (const s of options.sources ?? []) sources.register(s);
  const scheduler = manualScheduler();
  const probe = fakeProbe(options.procs ?? []);
  const focus = vi.fn(options.focus ?? (async (): Promise<JumpResult> => ({ ok: true, precision: 'exact', attempts: [{ adapter: 'fake', layer: 'terminal', ok: true, precision: 'exact', ms: 1 }] })));
  const logs: string[] = [];
  const registry = createSessionRegistry(
    { paths: home.paths, runner: createFakeRunner(), platform: options.platform ?? process.platform, writer, sources, windows: { focus }, now: () => now, log: (m) => logs.push(m) },
    { scheduler, probe, watch: false, livenessMs: options.livenessMs ?? 0, ...options.options },
  );
  const changes: SessionChange[] = [];
  registry.subscribe((c) => changes.push(c));
  return {
    home,
    paths: home.paths,
    registry,
    writer,
    scheduler,
    probe,
    focus,
    logs,
    changes,
    sources,
    advance(ms: number) {
      now += ms;
    },
    now: () => now,
    readRecord(key: string): SessionRecord {
      return JSON.parse(readFileSync(join(home.paths.sessions, `${key}.json`), 'utf8')) as SessionRecord;
    },
  };
}

describe('session registry: sources and merging', () => {
  it('loads record files at start, in display order, in one change', async () => {
    const t = setup();
    writeRecordFile(t.paths, record({ id: 'a', seq: NOW - 3_000, state: 'working' }));
    writeRecordFile(t.paths, record({ id: 'b', seq: NOW - 2_000, state: 'needs-permission', waitingFor: 'permission to use Bash' }));
    writeRecordFile(t.paths, record({ id: 'c', seq: NOW - 1_000, state: 'done' }));
    await t.registry.ready;
    await settle();
    expect(t.registry.list().map((v) => v.key)).toEqual(['claude-b', 'claude-c', 'claude-a']);
    expect(t.registry.counts()).toMatchObject({ needsYou: 1, done: 1, working: 1, total: 3 });
    expect(t.changes.filter((c) => c.kind === 'added')).toHaveLength(1);
    expect(t.changes[0]!.alerts).toEqual(['claude-b']);
    await t.registry.stop();
  });

  it('folds hook events, persists the record, and does not echo its own write', async () => {
    const t = setup();
    await t.registry.ready;
    writeEventFile(t.paths, { event: 'start', session: 'cx', epochS: S - 2, env: { TERM_PROGRAM: 'ghostty', GHOSTTY_SURFACE_ID: '0x1' } });
    writeEventFile(t.paths, { event: 'permission', session: 'cx', epochS: S - 1, payload: { session_id: 'cx', tool_name: 'Bash', cwd: '/w/api' } });
    await t.registry.refresh();
    await settle();
    expect(t.registry.get('codex-cx')?.record).toMatchObject({ state: 'needs-permission', waitingFor: 'permission to use Bash', source: 'hook', cwd: '/w/api' });
    await t.registry.stop();
    expect(t.readRecord('codex-cx')).toMatchObject({ state: 'needs-permission', source: 'hook', env: { TERM_PROGRAM: 'ghostty' } });
    expect(readdirSync(t.paths.inbox)).toEqual([]);
    expect(t.changes.flatMap((c) => c.alerts)).toEqual(['codex-cx']);
  });

  it('re-reads the files it wrote without a new change', async () => {
    const t = setup();
    await t.registry.ready;
    writeEventFile(t.paths, { event: 'prompt', session: 'echo', epochS: S });
    await t.registry.refresh();
    await settle();
    await new Promise((r) => setTimeout(r, 20));
    const before = t.changes.length;
    await t.registry.refresh();
    await settle();
    expect(t.changes.length).toBe(before);
    await t.registry.stop();
  });

  it('raises no alert for an event replayed from long ago', async () => {
    const t = setup();
    await t.registry.ready;
    writeEventFile(t.paths, { event: 'permission', session: 'old', epochS: S - 600 });
    await t.registry.refresh();
    await settle();
    expect(t.registry.get('codex-old')?.record.state).toBe('needs-permission');
    expect(t.changes.flatMap((c) => c.alerts)).toEqual([]);
    await t.registry.stop();
  });

  it('copes with many sessions at once', async () => {
    const t = setup();
    const states = ['needs-permission', 'needs-input', 'error', 'done', 'working', 'idle'] as const;
    for (let i = 0; i < 200; i++) writeRecordFile(t.paths, record({ id: `m${i}`, seq: NOW - 10_000 + i, state: states[i % states.length]! }));
    for (let i = 0; i < 100; i++) writeEventFile(t.paths, { event: i % 2 === 0 ? 'prompt' : 'stop', session: `h${i}`, epochS: S - 5, pid: 1000 + i });
    const t0 = performance.now();
    await t.registry.ready;
    await settle();
    const list = t.registry.list();
    expect(performance.now() - t0).toBeLessThan(3_000);
    expect(list).toHaveLength(300);
    expect(t.registry.counts().total).toBe(300);
    const ranks = list.map((v) => states.indexOf(v.shown as (typeof states)[number]));
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    await t.registry.stop();
  });

  it('keeps up with rapid updates: last event wins, writes are coalesced', async () => {
    const t = setup();
    await t.registry.ready;
    const seq = ['prompt', 'permission', 'tool', 'permission', 'tool', 'stop'] as const;
    for (let i = 0; i < 60; i++) writeEventFile(t.paths, { event: seq[i % seq.length]!, session: 'fast', epochS: S, mtimeMs: S * 1000 + i, pid: 2000 + i });
    await t.registry.refresh();
    await t.registry.stop();
    expect(t.registry.get('codex-fast')?.record.state).toBe('done');
    expect(t.readRecord('codex-fast').state).toBe('done');
    expect(t.writer.writes.filter((w) => w.endsWith('codex-fast.json')).length).toBeLessThanOrEqual(3);
  });

  it('follows a record file rewritten many times', async () => {
    const t = setup();
    await t.registry.ready;
    const states = ['working', 'needs-input', 'working', 'done'] as const;
    for (let i = 0; i < 20; i++) writeRecordFile(t.paths, record({ id: 'mod', seq: NOW + i, state: states[i % states.length]! }));
    await t.registry.refresh();
    expect(t.registry.get('claude-mod')?.record).toMatchObject({ seq: NOW + 19, state: 'done' });
    await t.registry.stop();
  });

  it('ignores malformed and partial files, and keeps the last good record', async () => {
    const t = setup();
    const good = writeRecordFile(t.paths, record({ id: 'g', seq: NOW, state: 'working' }));
    writeRecordFile(t.paths, { v: 1, agent: 'claude', id: 'x' });
    await t.registry.ready;
    expect(t.registry.get('claude-g')?.record.state).toBe('working');
    // A torn rewrite of a good file (a non-atomic writer).
    const { writeFileSync } = await import('node:fs');
    writeFileSync(good, '{"v":1,"agent":"claude","id":"g","seq":');
    await t.registry.refresh();
    expect(t.registry.get('claude-g')?.record.state).toBe('working');
    expect(t.logs.some((l) => l.includes('claude-g.json'))).toBe(true);
    await t.registry.stop();
  });

  it('survives clock skew: a future record is treated as now, later reports still win', async () => {
    const t = setup();
    writeRecordFile(t.paths, record({ id: 'skew', seq: NOW + 86_400_000, since: NOW + 86_400_000, state: 'needs-input' }));
    await t.registry.ready;
    expect(t.registry.get('claude-skew')?.record.seq).toBe(NOW);
    t.advance(1_000);
    writeEventFile(t.paths, { agent: 'claude', event: 'prompt', session: 'skew', epochS: S + 1, ts: NOW + 1_000 });
    // The hook ranks below the mod: only gone or a mod report may follow quickly; a later mod write wins.
    writeRecordFile(t.paths, record({ id: 'skew', seq: NOW + 1_000, state: 'working' }));
    await t.registry.refresh();
    expect(t.registry.get('claude-skew')?.record.state).toBe('working');
    await t.registry.stop();
  });

  it("ignores sessions of Sudocade's own agents", async () => {
    const t = setup();
    writeRecordFile(t.paths, record({ id: 'opp', seq: NOW, cwd: join(t.paths.ai, 'match-1') }));
    writeEventFile(t.paths, { event: 'start', session: 'int', epochS: S }, `agent=codex\nevent=start\nSUDOCADE_INTERNAL=1\n--\n{"session_id":"int"}\n`);
    await t.registry.ready;
    expect(t.registry.list({ includeGone: true, includeHidden: true })).toEqual([]);
    await t.registry.stop();
  });

  it('forgets a session whose record file was deleted', async () => {
    const t = setup();
    const f = writeRecordFile(t.paths, record({ id: 'del', seq: NOW }));
    await t.registry.ready;
    unlinkSync(f);
    await t.registry.refresh();
    await settle();
    expect(t.registry.get('claude-del')).toBeUndefined();
    expect(t.changes.some((c) => c.kind === 'removed' && c.keys.includes('claude-del'))).toBe(true);
    await t.registry.stop();
  });
});

describe('session registry: liveness and timing', () => {
  it('marks a session gone when its agent exited', async () => {
    const t = setup();
    writeRecordFile(t.paths, record({ id: 'dead', seq: NOW, state: 'working', agentPid: 4100 }));
    await t.registry.ready;
    expect(t.registry.get('claude-dead')?.record).toMatchObject({ state: 'gone', source: 'reconcile' });
    expect(t.registry.list()).toEqual([]);
    await t.registry.stop();
    expect(t.readRecord('claude-dead').state).toBe('gone');
  });

  it('marks a session gone when its pid now belongs to another process', async () => {
    const t = setup({ procs: [{ pid: 4100, start: 'Sat Dec 19 06:00:00 2026', comm: 'claude' }] });
    writeRecordFile(t.paths, record({ id: 'reused', seq: NOW, state: 'working', agentPid: 4100, agentStart: 'Thu Dec 17 09:12:03 2026' }));
    await t.registry.ready;
    expect(t.registry.get('claude-reused')?.record.state).toBe('gone');
    await t.registry.stop();
  });

  it('catches pid reuse after the hub learned the start time itself', async () => {
    const t = setup({ procs: [{ pid: 4100, start: 'Thu Dec 17 09:12:03 2026', tty: '/dev/ttys004', comm: 'claude' }] });
    writeRecordFile(t.paths, record({ id: 'r2', seq: NOW, state: 'working', agentPid: 4100 }));
    await t.registry.ready;
    // Alive: start and tty backfilled in memory, the mod's own file left alone.
    expect(t.registry.get('claude-r2')?.record).toMatchObject({ state: 'working', agentStart: 'Thu Dec 17 09:12:03 2026', tty: '/dev/ttys004', source: 'mod' });
    expect(t.writer.writes).toEqual([]);
    t.probe.table.set(4100, { pid: 4100, start: 'Sat Dec 19 07:00:00 2026', comm: 'bash' });
    await t.registry.refresh();
    expect(t.registry.get('claude-r2')?.record.state).toBe('gone');
    await t.registry.stop();
  });

  // Regression: lstart text in local time flipped every session to gone after a time-zone change,
  // and every later report brought it back only to lose it again.
  it('keeps a session alive when its stored start is the same instant in another time zone, and heals the record', async () => {
    const t = setup({ procs: [{ pid: 4100, start: 'Sat Dec 19 17:43:56 2026', tty: '/dev/ttys004', comm: 'claude' }] });
    // Written by an older probe that printed lstart in Asia/Kolkata time.
    writeRecordFile(t.paths, record({ id: 'tz', seq: NOW, state: 'working', agentPid: 4100, agentStart: 'Sat Dec 19 23:13:56 2026', source: 'hook' }));
    await t.registry.ready;
    expect(t.registry.get('claude-tz')?.record).toMatchObject({ state: 'working', agentStart: 'Sat Dec 19 17:43:56 2026' });
    await t.registry.refresh();
    expect(t.registry.get('claude-tz')?.record.state).toBe('working');
    // A real reuse is still caught.
    t.probe.table.set(4100, { pid: 4100, start: 'Sat Dec 19 18:02:11 2026', comm: 'bash' });
    await t.registry.refresh();
    expect(t.registry.get('claude-tz')?.record.state).toBe('gone');
    await t.registry.stop();
  });

  it('a gone session that reports again finds its process afresh instead of flapping back to gone', async () => {
    const t = setup({
      procs: [
        { pid: 500, ppid: 400, comm: 'sh' },
        { pid: 400, ppid: 300, comm: 'codex', start: 'Sat Dec 19 06:07:49 2026', tty: '/dev/ttys012' },
      ],
    });
    writeEventFile(t.paths, { event: 'start', session: 'flap', epochS: S, ppid: 500 });
    await t.registry.ready;
    expect(t.registry.get('codex-flap')?.record.agentPid).toBe(400);
    // Its codex exits; the thread is resumed in a new codex under a hook parent with the same pid.
    t.probe.table.delete(400);
    await t.registry.refresh();
    expect(t.registry.get('codex-flap')?.record.state).toBe('gone');
    t.probe.table.set(500, { pid: 500, ppid: 401, comm: 'sh' });
    t.probe.table.set(401, { pid: 401, ppid: 300, comm: 'codex', start: 'Sat Dec 19 08:00:00 2026', tty: '/dev/ttys013' });
    t.advance(5_000);
    writeEventFile(t.paths, { event: 'prompt', session: 'flap', epochS: S + 5, ppid: 500 });
    await t.registry.refresh();
    await t.registry.refresh();
    expect(t.registry.get('codex-flap')?.record).toMatchObject({ state: 'working', agentPid: 401, agentStart: 'Sat Dec 19 08:00:00 2026', tty: '/dev/ttys013' });
    // And it stays alive on the next checks.
    await t.registry.refresh();
    expect(t.registry.get('codex-flap')?.record.state).toBe('working');
    await t.registry.stop();
  });

  it('changes nothing while the probe cannot tell', async () => {
    const t = setup();
    t.probe.broken = true;
    writeRecordFile(t.paths, record({ id: 'unk', seq: NOW, state: 'working', agentPid: 4100 }));
    await t.registry.ready;
    expect(t.registry.get('claude-unk')?.record.state).toBe('working');
    await t.registry.stop();
  });

  it("finds a Codex session's process from the hook's parent and persists it", async () => {
    const t = setup({
      procs: [
        { pid: 500, ppid: 400, comm: 'sh' },
        { pid: 400, ppid: 300, comm: 'codex', start: 'Sat Dec 19 06:07:49 2026', tty: '/dev/ttys012' },
      ],
    });
    writeEventFile(t.paths, { event: 'start', session: 'cdx', epochS: S, ppid: 500 });
    await t.registry.ready;
    expect(t.registry.get('codex-cdx')?.record).toMatchObject({ agentPid: 400, agentStart: 'Sat Dec 19 06:07:49 2026', tty: '/dev/ttys012', hookPpid: 500 });
    await t.registry.stop();
    expect(t.readRecord('codex-cdx')).toMatchObject({ agentPid: 400, tty: '/dev/ttys012' });
  });

  it('finds the process again for a session that was forgotten and comes back with the same hook parent', async () => {
    const t = setup({
      procs: [
        { pid: 500, ppid: 400, comm: 'sh' },
        { pid: 400, ppid: 300, comm: 'codex', start: 'Sat Dec 19 06:07:49 2026', tty: '/dev/ttys012' },
      ],
    });
    writeEventFile(t.paths, { event: 'start', session: 'cdx', epochS: S, ppid: 500 });
    await t.registry.ready;
    expect(t.registry.get('codex-cdx')?.record.agentPid).toBe(400);
    // Its codex exits (gone), and 10 minutes later the hub forgets it.
    t.probe.table.delete(400);
    await t.registry.refresh();
    expect(t.registry.get('codex-cdx')?.record.state).toBe('gone');
    t.advance(SESSION_TIMING.goneHideMs);
    await t.registry.refresh();
    expect(t.registry.get('codex-cdx')).toBeUndefined();
    // Its file is deleted in the background; wait for that, so a rescan cannot bring the gone record back.
    const file = join(t.paths.sessions, 'codex-cdx.json');
    for (let i = 0; i < 200 && existsSync(file); i++) await new Promise((r) => setTimeout(r, 5));
    expect(existsSync(file)).toBe(false);
    await t.registry.refresh();
    expect(t.registry.get('codex-cdx')).toBeUndefined();
    // The thread is resumed: a new codex process under a hook parent with the same pid.
    t.probe.table.set(500, { pid: 500, ppid: 401, comm: 'sh' });
    t.probe.table.set(401, { pid: 401, ppid: 300, comm: 'codex', start: 'Sat Dec 19 08:00:00 2026', tty: '/dev/ttys013' });
    writeEventFile(t.paths, { event: 'start', session: 'cdx', epochS: Math.floor(t.now() / 1000), ppid: 500 });
    await t.registry.refresh();
    await t.registry.refresh();
    expect(t.registry.get('codex-cdx')?.record).toMatchObject({ agentPid: 401, tty: '/dev/ttys013' });
    expect(t.registry.get('codex-cdx')?.record.state).not.toBe('gone');
    await t.registry.stop();
  });

  it('hides gone sessions after 10 minutes and deletes their files', async () => {
    const t = setup();
    writeRecordFile(t.paths, record({ id: 'g', seq: NOW, state: 'gone' }));
    await t.registry.ready;
    expect(t.registry.list({ includeGone: true })).toHaveLength(1);
    t.advance(SESSION_TIMING.goneHideMs);
    await t.registry.refresh();
    await t.registry.stop();
    expect(t.registry.get('claude-g')).toBeUndefined();
    expect(existsSync(join(t.paths.sessions, 'claude-g.json'))).toBe(false);
  });

  it('drops records silent for 12 hours unless their agent is alive', async () => {
    const t = setup({ procs: [{ pid: 4200, start: 'x', comm: 'claude' }] });
    writeRecordFile(t.paths, record({ id: 'stale', seq: NOW - SESSION_TIMING.staleMs, state: 'idle' }));
    writeRecordFile(t.paths, record({ id: 'alive', seq: NOW - SESSION_TIMING.staleMs, state: 'idle', agentPid: 4200 }));
    await t.registry.ready;
    await t.registry.stop();
    expect(t.registry.get('claude-stale')).toBeUndefined();
    expect(t.registry.get('claude-alive')?.record.state).toBe('idle');
  });

  it('turns done into idle after 15 minutes with a view change', async () => {
    const t = setup();
    writeRecordFile(t.paths, record({ id: 'd', seq: NOW, state: 'done' }));
    await t.registry.ready;
    t.advance(SESSION_TIMING.doneToIdleMs);
    t.scheduler.advance(SESSION_TIMING.rescanMs);
    await settle();
    await new Promise((r) => setTimeout(r, 10));
    expect(t.registry.get('claude-d')?.shown).toBe('idle');
    expect(t.changes.some((c) => c.kind === 'view' && c.keys.includes('claude-d'))).toBe(true);
    await t.registry.stop();
  });
});

describe('session registry: plug-in sources and visibility', () => {
  function countingSource(id: string, onlyWhenVisible: boolean) {
    const reasons: string[] = [];
    let stopped = false;
    const source: SessionSource = {
      id,
      label: id,
      agents: ['acme'],
      intervalMs: 1_000,
      onlyWhenVisible,
      async start(ctx) {
        return {
          async refresh(reason) {
            reasons.push(reason);
            ctx.emit(record({ id: `${id}-1`, agent: 'acme.bot', seq: ctx.now(), state: 'working', source: 'hook' }));
          },
          stop() {
            stopped = true;
          },
        };
      },
    };
    return { source, reasons, stopped: () => stopped };
  }

  it('polls an only-when-visible source only while sessions are on screen', async () => {
    const vis = countingSource('acme.vis', true);
    const t = setup({ sources: [vis.source] });
    await t.registry.ready;
    t.scheduler.advance(3_000);
    expect(vis.reasons).toEqual([]);
    t.registry.setVisible(true);
    await settle();
    await new Promise((r) => setTimeout(r, 10));
    expect(vis.reasons).toEqual(['visible']);
    t.scheduler.advance(1_000);
    await settle();
    expect(vis.reasons).toEqual(['visible', 'timer']);
    t.registry.setVisible(false);
    t.scheduler.advance(5_000);
    expect(vis.reasons).toHaveLength(2);
    await t.registry.stop();
  });

  it('starts a source registered later and stops one unregistered', async () => {
    const t = setup();
    await t.registry.ready;
    const late = countingSource('acme.late', false);
    const off = t.sources.register(late.source);
    await new Promise((r) => setTimeout(r, 20));
    expect(late.reasons).toEqual(['start']);
    expect(t.registry.get('acme.bot-acme.late-1')?.record.state).toBe('working');
    off();
    await new Promise((r) => setTimeout(r, 20));
    expect(late.stopped()).toBe(true);
    await t.registry.stop();
  });
});

describe('session registry: jumps', () => {
  it('a jump right after a Codex session appeared finds its process first, so the chain gets the tty', async () => {
    const t = setup({
      livenessMs: 10_000,
      procs: [
        { pid: 500, ppid: 400, comm: 'sh' },
        { pid: 400, ppid: 300, comm: 'codex', start: 'Sat Dec 19 06:07:49 2026', tty: '/dev/ttys012' },
      ],
    });
    await t.registry.ready;
    writeEventFile(t.paths, { event: 'start', session: 'cdx', epochS: S, ppid: 500, env: { TERM_PROGRAM: 'ghostty' } });
    await t.registry.refresh();
    // No liveness pass has run since the event (the next is 10 s away): the pid is not known yet.
    expect(t.registry.get('codex-cdx')?.record.agentPid).toBeUndefined();
    await t.registry.jump('codex-cdx');
    expect(t.focus).toHaveBeenCalledTimes(1);
    expect(t.focus.mock.calls[0]![0]).toMatchObject({ agentPid: 400, tty: '/dev/ttys012' });
    await t.registry.stop();
  });

  it('announces the jump before the chain runs, then reports precision and caches the target', async () => {
    const order: string[] = [];
    const t = setup({
      procs: [{ pid: 4300, start: 'Thu Dec 17 09:12:03 2026', tty: '/dev/ttys009', comm: 'codex' }],
      focus: async (target) => {
        order.push(`focus ${target.tty ?? '-'}`);
        return { ok: true, precision: 'tab', attempts: [], resolved: { kind: 'ghostty-mac', id: '/dev/ttys009', precision: 'tab' } };
      },
    });
    writeEventFile(t.paths, { event: 'stop', session: 'j', epochS: S, env: { TERM_PROGRAM: 'ghostty' } });
    await t.registry.ready;
    // A later event carries the hook's parent (the codex process): liveness resolves the pid.
    writeEventFile(t.paths, { event: 'permission', session: 'j', epochS: S, mtimeMs: S * 1000 + 10, ppid: 4300 });
    await t.registry.refresh();
    t.registry.onJump((e: JumpEvent) => order.push(e.type));
    const result = await t.registry.jump('codex-j');
    expect(order).toEqual(['started', 'focus /dev/ttys009', 'finished']);
    expect(result).toMatchObject({ ok: true, precision: 'tab' });
    const view = t.registry.get('codex-j')!;
    expect(view.precision).toBe('tab');
    expect(view.seen).toBe(true);
    expect(view.record.target).toMatchObject({ kind: 'ghostty-mac', id: '/dev/ttys009', resolvedAt: NOW });
    await t.registry.stop();
    expect(t.readRecord('codex-j').target?.kind).toBe('ghostty-mac');
    const target = t.focus.mock.calls[0]![0];
    expect(target).toMatchObject({ agent: 'codex', id: 'j', tty: '/dev/ttys009', agentPid: 4300, env: { TERM_PROGRAM: 'ghostty' } });
  });

  it('does not run the chain for a session that has ended', async () => {
    const t = setup({ procs: [{ pid: 4400, start: 'Thu Dec 17 09:12:03 2026', comm: 'claude' }] });
    writeRecordFile(t.paths, record({ id: 'end', seq: NOW, state: 'needs-input', agentPid: 4400 }));
    await t.registry.ready;
    t.probe.table.delete(4400);
    const result = await t.registry.jump('claude-end');
    expect(result).toMatchObject({ ok: false, precision: 'none' });
    expect(result.directions).toMatch(/has ended/);
    expect(t.focus).not.toHaveBeenCalled();
    expect(t.registry.get('claude-end')?.record.state).toBe('gone');
    await t.registry.stop();
  });

  it('gives directions for a background session and for an unknown key', async () => {
    const t = setup();
    writeRecordFile(t.paths, record({ id: 'bg', seq: NOW, state: 'needs-input', source: 'reconcile', target: { kind: 'claude-background', id: 'bg1a2b3c', precision: 'none' } }));
    await t.registry.ready;
    expect((await t.registry.jump('claude-bg')).directions).toMatch(/claude agents/);
    expect((await t.registry.jump('claude-nope')).directions).toMatch(/no longer listed/);
    expect(t.focus).not.toHaveBeenCalled();
    await t.registry.stop();
  });

  it('gives up on a chain that never answers, and survives one that throws', async () => {
    let calls = 0;
    const t = setup({
      focus: () => {
        calls++;
        return calls === 1 ? new Promise<JumpResult>(() => undefined) : Promise.reject(new Error('boom'));
      },
    });
    writeRecordFile(t.paths, record({ id: 'h', seq: NOW, state: 'needs-input' }));
    await t.registry.ready;
    const pending = t.registry.jump('claude-h');
    await settle();
    await new Promise((r) => setTimeout(r, 5));
    t.scheduler.advance(JUMP_GUARD_MS);
    expect((await pending).directions).toMatch(/too long/);
    expect((await t.registry.jump('claude-h')).directions).toMatch(/failed/);
    await t.registry.stop();
  });

  it('shares an in-flight jump to the same session and serialises different ones', async () => {
    const seen: string[] = [];
    const t = setup({
      focus: async (target) => {
        seen.push(`start ${target.id}`);
        await new Promise((r) => setTimeout(r, 5));
        seen.push(`end ${target.id}`);
        return { ok: true, precision: 'window', attempts: [] };
      },
    });
    writeRecordFile(t.paths, record({ id: 'a', seq: NOW, state: 'needs-input' }));
    writeRecordFile(t.paths, record({ id: 'b', seq: NOW, state: 'needs-input' }));
    await t.registry.ready;
    const p1 = t.registry.jump('claude-a');
    const p2 = t.registry.jump('claude-a');
    const p3 = t.registry.jump('claude-b');
    expect(p1).toBe(p2);
    await Promise.all([p1, p3]);
    expect(seen).toEqual(['start a', 'end a', 'start b', 'end b']);
    await t.registry.stop();
  });
});

describe('session registry: view state', () => {
  it('hides, unhides and marks seen, with view changes; mostUrgent skips hidden ones', async () => {
    const t = setup();
    writeRecordFile(t.paths, record({ id: 'p', seq: NOW - 1_000, state: 'needs-permission' }));
    writeRecordFile(t.paths, record({ id: 'd', seq: NOW, state: 'done' }));
    await t.registry.ready;
    expect(t.registry.mostUrgent()?.key).toBe('claude-p');
    t.registry.hide('claude-p');
    expect(t.registry.mostUrgent()?.key).toBe('claude-d');
    t.registry.markSeen('claude-d');
    expect(t.registry.get('claude-d')?.shown).toBe('idle');
    expect(t.registry.mostUrgent()).toBeUndefined();
    t.registry.unhide('claude-p');
    await settle();
    const viewKeys = t.changes.filter((c) => c.kind === 'view').flatMap((c) => c.keys);
    expect(viewKeys).toEqual(expect.arrayContaining(['claude-p', 'claude-d']));
    await t.registry.stop();
  });

  it('keeps notifying other listeners when one throws', async () => {
    const t = setup();
    t.registry.subscribe(() => {
      throw new Error('bad listener');
    });
    writeRecordFile(t.paths, record({ id: 'x', seq: NOW }));
    await t.registry.ready;
    await settle();
    expect(t.changes.length).toBeGreaterThan(0);
    expect(t.logs.some((l) => l.includes('bad listener'))).toBe(true);
    await t.registry.stop();
  });

  it('stops cleanly: no timers left, no more changes', async () => {
    const t = setup();
    await t.registry.ready;
    await t.registry.stop();
    expect(t.scheduler.pending()).toBe(0);
    writeRecordFile(t.paths, record({ id: 'late', seq: NOW }));
    await t.registry.refresh();
    expect(t.registry.get('claude-late')).toBeUndefined();
  });
});

// ─── Phase 1 audit fixes (pkg-sessions) ───────────────────────────────────────────────────────────

describe('session registry: Windows-style agent pids (SE-01, DEC-6)', () => {
  // Codex on Windows: codex.exe → cmd.exe /c hook → node sudocade-report. The hook's parent is cmd.exe.
  const procs: ProcInfo[] = [
    { pid: 6000, ppid: 5000, comm: 'codex.exe', start: '2026-12-19T05:30:00.0000000Z' },
    { pid: 5000, ppid: 4, comm: 'node.exe', start: '2026-12-19T05:29:59.0000000Z' },
  ];

  it('adopts the agentpid the writer named, and the cmd.exe that has exited costs nothing more', async () => {
    const t = setup({ procs });
    writeEventFile(t.paths, { event: 'start', session: 'w1', epochS: S, ts: NOW, ppid: 7000, agentPid: 6000 });
    await t.registry.ready;
    expect(t.registry.get('codex-w1')?.record).toMatchObject({ agentPid: 6000, hookAgentPid: 6000, agentStart: '2026-12-19T05:30:00.0000000Z' });
    await t.registry.stop();
    expect(t.readRecord('codex-w1')).toMatchObject({ agentPid: 6000 });
  });

  it('never adopts the cmd.exe parent, nor a writer-named pid that is a shell or was reused', async () => {
    const t = setup({
      procs: [
        ...procs,
        { pid: 7000, ppid: 9, comm: 'cmd.exe', start: '2026-12-19T05:00:00.0000000Z' },
        { pid: 8100, ppid: 9, comm: 'powershell.exe', start: '2026-12-19T05:00:00.0000000Z' },
        // Started long after the event (S is in 2027): a reused pid.
        { pid: 8000, ppid: 4, comm: 'codex.exe', start: '2027-06-01T00:00:00.0000000Z' },
      ],
    });
    writeEventFile(t.paths, { event: 'start', session: 'shell', epochS: S, ts: NOW, ppid: 31000, agentPid: 8100 });
    writeEventFile(t.paths, { event: 'start', session: 'reused', epochS: S, ts: NOW, agentPid: 8000, pid: 4243 });
    writeEventFile(t.paths, { event: 'start', session: 'parent', epochS: S, ts: NOW, ppid: 7000, pid: 4244 });
    await t.registry.ready;
    await t.registry.refresh();
    for (const key of ['codex-shell', 'codex-reused', 'codex-parent']) expect(t.registry.get(key)?.record.agentPid, key).toBeUndefined();
    // cmd.exe 7000 ran under pid 9, which is not codex: walked, not adopted, and never asked again.
    const asked = t.probe.calls.length;
    await t.registry.refresh();
    await t.registry.refresh();
    expect(t.probe.calls.length).toBe(asked);
    await t.registry.stop();
  });

  // The hook's parent on Windows is a cmd.exe that exits at once; when its pid number is later a
  // Node program's (any of them: an editor's language server, a dev server), that is not the agent.
  // On POSIX the hook's parent is the agent itself, and Claude Code is a `node` process.
  it('takes a JS runtime at the hook parent pid for the agent on POSIX only', async () => {
    // A hook-reported session as the inbox source folds it (a plug-in source here: the built-in one
    // reads real files, and this machine's paths are not Windows paths).
    const hookSession = (id: string): SessionSource => ({
      id: `acme.${id}`,
      label: id,
      agents: ['codex'],
      async start(ctx) {
        return {
          async refresh() {
            if (ctx.current().length === 0) ctx.emit(record({ id, agent: 'codex', seq: NOW, state: 'working', source: 'hook', hookPpid: 7100 }));
          },
          stop() {},
        };
      },
    });
    const win = setup({ procs: [{ pid: 7100, ppid: 4, comm: 'node.exe', start: '2026-12-19T05:00:00.0000000Z' }], platform: 'win32', sources: [hookSession('w2')], options: { builtins: [] } });
    await win.registry.ready;
    await win.registry.refresh();
    expect(win.registry.get('codex-w2')?.record.hookPpid).toBe(7100);
    expect(win.registry.get('codex-w2')?.record.agentPid).toBeUndefined();
    expect(win.logs.join('\n')).toContain('codex-w2: no agent process from p:7100');
    await win.registry.stop();

    const posix = setup({ procs: [{ pid: 7100, ppid: 4, comm: 'node', start: 'Sat Dec 19 05:00:00 2026' }], platform: 'darwin', sources: [hookSession('p2')], options: { builtins: [] } });
    await posix.registry.ready;
    await posix.registry.refresh();
    expect(posix.registry.get('codex-p2')?.record.agentPid).toBe(7100);
    await posix.registry.stop();
  });

  it('marks a session with no resolvable agent pid gone after pidlessStaleMs without events, and hides it 10 minutes later', async () => {
    const t = setup();
    writeEventFile(t.paths, { event: 'prompt', session: 'lost', epochS: S, ts: NOW, ppid: 7000 });
    await t.registry.ready;
    expect(t.registry.get('codex-lost')?.record.state).toBe('working');
    t.advance(SESSION_TIMING.pidlessStaleMs - 1_000);
    await t.registry.refresh();
    expect(t.registry.get('codex-lost')?.record.state).toBe('working');
    t.advance(1_000);
    await t.registry.refresh();
    await settle();
    expect(t.registry.get('codex-lost')?.record).toMatchObject({ state: 'gone', since: NOW + SESSION_TIMING.pidlessStaleMs });
    expect(t.registry.list({ includeGone: true }).map((v) => v.key)).toEqual(['codex-lost']);
    t.advance(SESSION_TIMING.goneHideMs);
    await t.registry.refresh();
    expect(t.registry.get('codex-lost')).toBeUndefined();
    await t.registry.stop();
  });

  it('leaves sessions with a live agent pid, and background sessions, to their own checks', async () => {
    const t = setup({ procs: [{ pid: 4200, comm: 'claude', start: 'Sat Dec 19 06:07:49 2026' }] });
    writeRecordFile(t.paths, record({ id: 'alive', seq: NOW, state: 'idle', agentPid: 4200 }));
    writeRecordFile(t.paths, record({ id: 'bg', seq: NOW, state: 'working', source: 'reconcile', target: { kind: 'claude-background', id: 'job1', precision: 'none' } }));
    await t.registry.ready;
    t.advance(SESSION_TIMING.pidlessStaleMs + 1_000);
    await t.registry.refresh();
    expect(t.registry.get('claude-alive')?.record.state).toBe('idle');
    expect(t.registry.get('claude-bg')?.record.state).toBe('working');
    await t.registry.stop();
  });
});

describe('session registry: agent lookups after a probe hiccup (SE-12)', () => {
  it('retries a lookup the probe could not answer after a short backoff, not forever', async () => {
    const t = setup({
      procs: [
        { pid: 500, ppid: 400, comm: 'sh' },
        { pid: 400, ppid: 300, comm: 'codex', start: 'Sat Dec 19 06:07:49 2026', tty: '/dev/ttys012' },
      ],
    });
    t.probe.broken = true;
    writeEventFile(t.paths, { event: 'start', session: 'hic', epochS: S, ppid: 500 });
    await t.registry.ready;
    expect(t.registry.get('codex-hic')?.record.agentPid).toBeUndefined();
    t.probe.broken = false;
    // Not before the backoff...
    t.advance(RESOLVE_RETRY_MS - 1);
    await t.registry.refresh();
    expect(t.registry.get('codex-hic')?.record.agentPid).toBeUndefined();
    // ...and then it is found.
    t.advance(1);
    await t.registry.refresh();
    expect(t.registry.get('codex-hic')?.record).toMatchObject({ agentPid: 400, tty: '/dev/ttys012' });
    await t.registry.stop();
  });

  it('marks gone a pid reused exactly a quarter hour later by a process that is not the agent', async () => {
    const t = setup({ procs: [{ pid: 4100, comm: 'zsh', start: 'Sat Dec 19 06:22:49 2026' }] });
    writeRecordFile(t.paths, record({ id: 'q', seq: NOW, state: 'working', agentPid: 4100, agentStart: 'Sat Dec 19 06:07:49 2026' }));
    await t.registry.ready;
    expect(t.registry.get('claude-q')?.record.state).toBe('gone');
    await t.registry.stop();
  });
});

describe('session registry: claude agents polling is gated by focus and visibility (SE-04, DEC-11, IF-1)', () => {
  function pollCounter() {
    let polls = 0;
    const source: SessionSource = {
      id: 'acme.agents',
      label: 'agents',
      agents: ['acme'],
      intervalMs: 3_000,
      onlyWhenVisible: true,
      async start() {
        return {
          async refresh() {
            polls++;
          },
          stop: () => undefined,
        };
      },
    };
    return { source, polls: () => polls };
  }
  // Advances in 1 s steps, letting each refresh finish (one synchronous advance would coalesce them).
  const tick = async (t: ReturnType<typeof setup>, ms: number): Promise<void> => {
    for (let left = ms; ; left -= 1_000) {
      t.scheduler.advance(Math.min(1_000, Math.max(0, left)));
      await settle();
      await new Promise((r) => setTimeout(r, 2));
      if (left <= 1_000) break;
    }
  };

  it('polls only while held visible and focused; one immediate run when the focus returns', async () => {
    const c = pollCounter();
    const t = setup({ sources: [c.source] });
    await t.registry.ready;
    await tick(t, 9_000);
    expect(c.polls()).toBe(0);
    // The Sessions screen holds visibility: one run at once, then every 3 s.
    const release = t.registry.holdVisible();
    await tick(t, 0);
    expect(c.polls()).toBe(1);
    await tick(t, 9_000);
    expect(c.polls()).toBe(4);
    // The window loses the focus: no more polls.
    t.registry.setFocused(false);
    await tick(t, 9_000);
    expect(c.polls()).toBe(4);
    // It comes back: one run at once, then the timer again.
    t.registry.setFocused(true);
    await tick(t, 0);
    expect(c.polls()).toBe(5);
    await tick(t, 3_000);
    expect(c.polls()).toBe(6);
    release();
    release();
    await tick(t, 9_000);
    expect(c.polls()).toBe(6);
    expect(t.registry.isVisible()).toBe(false);
    await t.registry.stop();
  });

  it('counts holds: the sidebar and the Sessions screen do not undo each other', async () => {
    const c = pollCounter();
    const t = setup({ sources: [c.source] });
    await t.registry.ready;
    const screen = t.registry.holdVisible();
    const sidebar = t.registry.holdVisible();
    await tick(t, 0);
    screen();
    expect(t.registry.isVisible()).toBe(true);
    await tick(t, 6_000);
    expect(c.polls()).toBe(3);
    sidebar();
    expect(t.registry.isVisible()).toBe(false);
    await tick(t, 6_000);
    expect(c.polls()).toBe(3);
    await t.registry.stop();
  });

  it('does not poll when sessions come on screen while the window is unfocused', async () => {
    const c = pollCounter();
    const t = setup({ sources: [c.source] });
    await t.registry.ready;
    t.registry.setFocused(false);
    const release = t.registry.holdVisible();
    await t.registry.refresh('visible');
    await tick(t, 9_000);
    expect(c.polls()).toBe(0);
    release();
    await t.registry.stop();
  });
});

describe('session registry: gone sessions (SE-05, DEC-1)', () => {
  it('lists a gone session last for 10 minutes, outside the counts and never the J target', async () => {
    const t = setup();
    writeRecordFile(t.paths, record({ id: 'g', seq: NOW, state: 'gone' }));
    writeRecordFile(t.paths, record({ id: 'w', seq: NOW - 5_000, state: 'working' }));
    await t.registry.ready;
    expect(t.registry.list().map((v) => v.key)).toEqual(['claude-w']);
    expect(t.registry.list({ includeGone: true }).map((v) => [v.key, v.shown])).toEqual([
      ['claude-w', 'working'],
      ['claude-g', 'gone'],
    ]);
    expect(t.registry.counts()).toMatchObject({ total: 1, working: 1, needsYou: 0, gone: 1 });
    expect(t.registry.mostUrgent()).toBeUndefined();
    await t.registry.stop();
  });

  it('does not bring back a dropped gone session when a rescan reads its file before the delete', async () => {
    const t = setup();
    const gone = record({ id: 'late', seq: NOW, state: 'gone' });
    writeRecordFile(t.paths, gone);
    await t.registry.ready;
    t.advance(SESSION_TIMING.goneHideMs);
    await t.registry.refresh();
    expect(t.registry.get('claude-late')).toBeUndefined();
    // The background delete raced with a writer: the same gone record is on disk again (new inode).
    const file = join(t.paths.sessions, 'claude-late.json');
    for (let i = 0; i < 200 && existsSync(file); i++) await new Promise((r) => setTimeout(r, 5));
    writeRecordFile(t.paths, gone);
    await settle();
    const before = t.changes.length;
    await t.registry.refresh();
    await settle();
    expect(t.registry.get('claude-late')).toBeUndefined();
    expect(t.changes.slice(before).filter((c) => c.kind === 'added')).toEqual([]);
    // A newer report (the session resumed) is let in at once.
    writeRecordFile(t.paths, record({ id: 'late', seq: t.now(), state: 'working' }));
    await t.registry.refresh();
    expect(t.registry.get('claude-late')?.record.state).toBe('working');
    // The tombstone itself expires.
    expect(TOMBSTONE_MS).toBeGreaterThanOrEqual(2 * SESSION_TIMING.rescanMs);
    await t.registry.stop();
  });
});

describe("session registry: the legacy classic games' opponents (SE-07)", () => {
  it('drops sessions whose cwd is inside $CLAUDE_GAME_HOME/ai or ~/.claude-game/ai', async () => {
    const t = setup({ options: { env: { CLAUDE_GAME_HOME: '/legacy/cg' }, homedir: '/home/tester' } });
    writeRecordFile(t.paths, record({ id: 'opp', seq: NOW, cwd: '/legacy/cg/ai/chess-1' }));
    writeRecordFile(t.paths, record({ id: 'opp2', seq: NOW, cwd: '/legacy/cg/ai' }));
    writeRecordFile(t.paths, record({ id: 'real', seq: NOW, cwd: '/legacy/cg/aim' }));
    await t.registry.ready;
    expect(t.registry.list().map((v) => v.key)).toEqual(['claude-real']);
    await t.registry.stop();
    const u = setup({ options: { env: {}, homedir: '/home/tester' } });
    writeRecordFile(u.paths, record({ id: 'opp', seq: NOW, cwd: '/home/tester/.claude-game/ai/x' }));
    await u.registry.ready;
    expect(u.registry.list()).toEqual([]);
    await u.registry.stop();
  });
});
