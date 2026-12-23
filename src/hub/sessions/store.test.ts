import { describe, expect, it } from 'vitest';
import { SESSION_TIMING, SOURCE_DEFER_MS } from '../contracts/sessions.js';
import { acceptRecord, clampRecord, createSessionStore, FUTURE_SKEW_MS } from './store.js';
import { record } from './testkit.js';

const NOW = 1_800_000_000_000;

describe('acceptRecord', () => {
  it('takes a newer report and refuses an older or equal one', () => {
    const a = record({ id: 's1', seq: NOW - 5_000, state: 'working' });
    const newer = record({ id: 's1', seq: NOW - 1_000, state: 'done' });
    expect(acceptRecord(a, newer, NOW)?.state).toBe('done');
    expect(acceptRecord(newer, a, NOW)).toBeUndefined();
    expect(acceptRecord(a, { ...a, state: 'error' }, NOW)).toBeUndefined();
  });

  it('lets the mod beat a hook, and a hook take over only after the mod went quiet', () => {
    const mod = record({ id: 's1', seq: NOW - 10_000, state: 'needs-permission', source: 'mod' });
    const hookSoon = record({ id: 's1', seq: NOW - 9_000, state: 'working', source: 'hook' });
    expect(acceptRecord(mod, hookSoon, NOW)).toBeUndefined();
    const hookLate = record({ id: 's1', seq: mod.seq + SOURCE_DEFER_MS, state: 'working', source: 'hook' });
    expect(acceptRecord(mod, hookLate, NOW + SOURCE_DEFER_MS)?.source).toBe('hook');
    const modAgain = record({ id: 's1', seq: NOW - 8_000, state: 'done', source: 'mod' });
    expect(acceptRecord(hookSoon, modAgain, NOW)?.source).toBe('mod');
  });

  it('always lets gone win when it is newer', () => {
    const mod = record({ id: 's1', seq: NOW - 10_000, state: 'working', source: 'mod' });
    expect(acceptRecord(mod, record({ id: 's1', seq: NOW, state: 'gone', source: 'reconcile' }), NOW)?.state).toBe('gone');
  });

  it('treats a record from the future as written now (clock skew)', () => {
    const future = record({ id: 's1', seq: NOW + 3_600_000, since: NOW + 3_600_000, state: 'needs-input' });
    const clamped = clampRecord(future, NOW);
    expect(clamped.seq).toBe(NOW);
    expect(clamped.since).toBe(NOW);
    // A real event a second later still wins.
    const accepted = acceptRecord(undefined, future, NOW)!;
    expect(acceptRecord(accepted, record({ id: 's1', seq: NOW + 1_000, state: 'working' }), NOW + 1_000)?.state).toBe('working');
    // A small skew is kept as is.
    expect(clampRecord(record({ id: 's1', seq: NOW + FUTURE_SKEW_MS - 1 }), NOW).seq).toBe(NOW + FUTURE_SKEW_MS - 1);
  });

  it('does not freeze a session whose stored record is in the future (the clock went back)', () => {
    const stored = record({ id: 's1', seq: NOW + 3_600_000, since: NOW + 3_600_000, state: 'working' });
    const next = acceptRecord(stored, record({ id: 's1', seq: NOW, state: 'done' }), NOW);
    expect(next?.state).toBe('done');
    expect(next!.since).toBeLessThanOrEqual(NOW);
  });

  it('forgets the old process (pid included) when a gone session comes back without naming one', () => {
    const gone = record({ id: 's1', seq: NOW - 5_000, state: 'gone', source: 'reconcile', agentPid: 100, agentStart: 'Thu Dec 17 09:12:03 2026', tty: '/dev/ttys004', hookPpid: 50, target: { kind: 'ghostty-mac', id: '/dev/ttys004', precision: 'exact' } });
    const back = acceptRecord(gone, record({ id: 's1', seq: NOW, state: 'working', source: 'hook', hookPpid: 50 }), NOW)!;
    expect(back.state).toBe('working');
    expect(back.agentPid).toBeUndefined();
    expect(back.agentStart).toBeUndefined();
    expect(back.tty).toBeUndefined();
    expect(back.target).toBeUndefined();
    expect(back.hookPpid).toBe(50);
    // A report that names its process keeps it.
    const named = acceptRecord(gone, record({ id: 's1', seq: NOW, state: 'working', source: 'mod', agentPid: 100, tty: '/dev/ttys009' }), NOW)!;
    expect(named).toMatchObject({ agentPid: 100, tty: '/dev/ttys009' });
    // A live session keeps its process facts across reports.
    const live = acceptRecord({ ...gone, state: 'working' }, record({ id: 's1', seq: NOW, state: 'done', source: 'hook' }), NOW)!;
    expect(live).toMatchObject({ agentPid: 100, agentStart: 'Thu Dec 17 09:12:03 2026' });
  });

  it('forgets the old process facts when the agent pid changes', () => {
    const old = record({ id: 's1', seq: NOW - 5_000, agentPid: 100, agentStart: 'Thu Dec 17 09:12:03 2026', tty: '/dev/ttys004', target: { kind: 'ghostty-mac', id: '/dev/ttys004', precision: 'exact' } });
    const resumed = acceptRecord(old, record({ id: 's1', seq: NOW, agentPid: 200 }), NOW)!;
    expect(resumed.agentPid).toBe(200);
    expect(resumed.agentStart).toBeUndefined();
    expect(resumed.tty).toBeUndefined();
    expect(resumed.target).toBeUndefined();
    // Same pid: everything is kept.
    const same = acceptRecord(old, record({ id: 's1', seq: NOW, agentPid: 100 }), NOW)!;
    expect(same.tty).toBe('/dev/ttys004');
    expect(same.agentStart).toBe(old.agentStart);
  });
});

describe('createSessionStore', () => {
  it('reports added, state changes and alerts for fresh needs-* and error', () => {
    const s = createSessionStore('darwin');
    const a = s.accept(record({ id: 's1', seq: NOW - 1_000, state: 'working' }), NOW);
    expect(a).toMatchObject({ accepted: true, added: true, alert: false });
    const b = s.accept(record({ id: 's1', seq: NOW, state: 'needs-permission', waitingFor: 'permission to use Bash' }), NOW);
    expect(b).toMatchObject({ accepted: true, added: false, stateChanged: true, alert: true });
    // The same state again is not a new alert.
    expect(s.accept(record({ id: 's1', seq: NOW + 1, state: 'needs-permission' }), NOW + 1).alert).toBe(false);
    expect(s.accept(record({ id: 's1', seq: NOW + 2, state: 'error' }), NOW + 2).alert).toBe(true);
  });

  it('raises no alert for a replayed old event or a quiet emit', () => {
    const s = createSessionStore('linux');
    expect(s.accept(record({ id: 'old', seq: NOW - 10 * 60_000, state: 'needs-input' }), NOW).alert).toBe(false);
    expect(s.accept(record({ id: 'q', seq: NOW, state: 'needs-input' }), NOW, { quiet: true }).alert).toBe(false);
  });

  it('resets seen and hidden when the state changes', () => {
    const s = createSessionStore('linux');
    s.accept(record({ id: 's1', seq: NOW - 2_000, state: 'done' }), NOW);
    const e = s.get('claude-s1')!;
    e.seen = true;
    e.hidden = true;
    s.accept(record({ id: 's1', seq: NOW - 1_000, state: 'done' }), NOW);
    expect(e.seen && e.hidden).toBe(true);
    s.accept(record({ id: 's1', seq: NOW, state: 'needs-input' }), NOW);
    expect(e.seen || e.hidden).toBe(false);
  });

  it('lists in priority order, hides hidden and gone ones, filters by agent', () => {
    const s = createSessionStore('linux');
    const states = ['idle', 'working', 'done', 'error', 'needs-input', 'needs-permission', 'gone'] as const;
    states.forEach((state, i) => s.accept(record({ id: `s${i}`, seq: NOW - 1_000 + i, state, agent: i % 2 === 0 ? 'claude' : 'codex' }), NOW));
    expect(s.list(NOW).map((v) => v.shown)).toEqual(['needs-permission', 'needs-input', 'error', 'done', 'working', 'idle']);
    expect(s.list(NOW, { includeGone: true }).map((v) => v.shown).at(-1)).toBe('gone');
    s.get('codex-s5')!.hidden = true; // needs-permission (index 5, an odd index: codex)
    expect(s.list(NOW).map((v) => v.shown)).not.toContain('needs-permission');
    expect(s.list(NOW, { includeHidden: true }).map((v) => v.shown)).toContain('needs-permission');
    expect(s.list(NOW, { agent: 'codex' }).every((v) => v.record.agent === 'codex')).toBe(true);
  });

  // DEC-1: a gone session is listed (when asked for) but is no jump target, so its view promises no
  // precision, whatever its terminal or an earlier jump said.
  it('gives a gone session no jump precision', () => {
    const s = createSessionStore('linux');
    const env = { TMUX_PANE: '%3' };
    s.accept(record({ id: 'live', seq: NOW, state: 'working', env }), NOW);
    s.accept(record({ id: 'ended', seq: NOW, state: 'working', env }), NOW);
    s.get('claude-ended')!.precision = 'exact';
    expect(s.list(NOW).map((v) => [v.record.id, v.precision])).toEqual([
      ['ended', 'exact'],
      ['live', 'exact'],
    ]);
    s.accept(record({ id: 'ended', seq: NOW + 1, state: 'gone', source: 'reconcile' }), NOW + 1);
    const views = s.list(NOW + 1, { includeGone: true });
    expect(views.map((v) => [v.record.id, v.shown, v.precision])).toEqual([
      ['live', 'working', 'exact'],
      ['ended', 'gone', undefined],
    ]);
    expect('precision' in views[1]!).toBe(false);
  });

  it('sorts waiting sessions oldest first and active ones newest first', () => {
    const s = createSessionStore('linux');
    s.accept(record({ id: 'w-new', seq: NOW - 1_000, state: 'needs-input' }), NOW);
    s.accept(record({ id: 'w-old', seq: NOW - 9_000, state: 'needs-input' }), NOW);
    s.accept(record({ id: 'a-old', seq: NOW - 9_000, state: 'working' }), NOW);
    s.accept(record({ id: 'a-new', seq: NOW - 1_000, state: 'working' }), NOW);
    expect(s.list(NOW).map((v) => v.record.id)).toEqual(['w-old', 'w-new', 'a-new', 'a-old']);
  });

  it('picks the most urgent: needs-* or error first, else the oldest unseen done', () => {
    const s = createSessionStore('linux');
    s.accept(record({ id: 'd-new', seq: NOW - 1_000, state: 'done' }), NOW);
    s.accept(record({ id: 'd-old', seq: NOW - 5_000, state: 'done' }), NOW);
    expect(s.mostUrgent(NOW)?.record.id).toBe('d-old');
    s.get('claude-d-old')!.seen = true;
    expect(s.mostUrgent(NOW)?.record.id).toBe('d-new');
    s.accept(record({ id: 'err', seq: NOW, state: 'error' }), NOW);
    expect(s.mostUrgent(NOW)?.record.id).toBe('err');
  });

  it('turns done into idle after 15 minutes and reports it once', () => {
    const s = createSessionStore('linux');
    s.accept(record({ id: 's1', seq: NOW, state: 'done' }), NOW);
    expect(s.shownChanges(NOW + 60_000)).toEqual([]);
    expect(s.shownChanges(NOW + SESSION_TIMING.doneToIdleMs)).toEqual(['claude-s1']);
    expect(s.shownChanges(NOW + SESSION_TIMING.doneToIdleMs + 1)).toEqual([]);
    expect(s.view('claude-s1', NOW + SESSION_TIMING.doneToIdleMs)?.shown).toBe('idle');
  });

  it('counts every shown state, total without gone', () => {
    const s = createSessionStore('linux');
    s.accept(record({ id: 'a', seq: NOW, state: 'needs-permission' }), NOW);
    s.accept(record({ id: 'b', seq: NOW, state: 'needs-input' }), NOW);
    s.accept(record({ id: 'c', seq: NOW, state: 'gone' }), NOW);
    expect(s.counts(NOW)).toMatchObject({ needsYou: 2, total: 2, gone: 1 });
  });

  it('backfills fields without touching seq, state or source', () => {
    const s = createSessionStore('darwin');
    s.accept(record({ id: 's1', seq: NOW, state: 'working', source: 'mod' }), NOW);
    expect(s.backfill('claude-s1', { agentPid: 77, tty: '/dev/ttys001' })).toMatchObject({ seq: NOW, state: 'working', source: 'mod', agentPid: 77, tty: '/dev/ttys001' });
    expect(s.backfill('claude-s1', { agentPid: 77 })).toBeUndefined();
    expect(s.backfill('claude-nope', { agentPid: 1 })).toBeUndefined();
  });

  it('shows the precision a terminal promises before any jump', () => {
    const s = createSessionStore('darwin');
    s.accept(record({ id: 'tmux', seq: NOW, env: { TMUX: '/tmp/tmux-1/default,1,0', TMUX_PANE: '%3' } }), NOW);
    s.accept(record({ id: 'term', seq: NOW, env: { TERM_PROGRAM: 'Apple_Terminal' }, tty: '/dev/ttys002' }), NOW);
    s.accept(record({ id: 'ssh', seq: NOW, env: { SSH_CONNECTION: '10.0.0.1 1 10.0.0.2 22' } }), NOW);
    expect(s.view('claude-tmux', NOW)?.precision).toBe('exact');
    expect(s.view('claude-term', NOW)?.precision).toBe('tab');
    expect(s.view('claude-ssh', NOW)?.precision).toBe('none');
  });
});
