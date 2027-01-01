import { describe, expect, it } from 'vitest';
import { formatInboxEvent, INBOX_LIMITS, inboxFileName, type InboxEvent } from '../contracts/inbox.js';
import { foldAll, foldInboxEvent, isInternalEventText, judgeInboxFile, sortInboxFiles, type DecodedEvent } from './fold.js';

const NOW = 1_800_000_000_000;
const S = Math.floor(NOW / 1000);

function decoded(event: InboxEvent['event'], payload: Record<string, unknown>, opts: { epochS?: number; mtimeMs?: number; ts?: number; ppid?: number } = {}): DecodedEvent {
  const epochS = opts.epochS ?? S;
  const name = inboxFileName(epochS, 1, 'codex', event);
  const text = formatInboxEvent({ agent: 'codex', event, env: { TERM_PROGRAM: 'ghostty' }, payload, ...(opts.ts !== undefined ? { ts: opts.ts } : {}), ...(opts.ppid !== undefined ? { ppid: opts.ppid } : {}) });
  const v = judgeInboxFile({ name, mtimeMs: opts.mtimeMs ?? epochS * 1000 }, text, NOW);
  if (v.kind !== 'fold') throw new Error(`not foldable: ${JSON.stringify(v)}`);
  return v.decoded;
}

describe('judgeInboxFile', () => {
  const name = inboxFileName(S, 1, 'codex', 'stop');
  const good = formatInboxEvent({ agent: 'codex', event: 'stop', env: {}, payload: { session_id: 'abc', cwd: '/p' } });

  it('folds a good event', () => {
    expect(judgeInboxFile({ name, mtimeMs: NOW }, good, NOW).kind).toBe('fold');
  });

  it('waits out the grace period for junk, then drops it', () => {
    expect(judgeInboxFile({ name: 'notes.txt', mtimeMs: NOW }, 'x', NOW).kind).toBe('wait');
    expect(judgeInboxFile({ name: 'notes.txt', mtimeMs: NOW - INBOX_LIMITS.junkGraceMs - 1 }, 'x', NOW).kind).toBe('drop');
    expect(judgeInboxFile({ name, mtimeMs: NOW }, 'half a head', NOW).kind).toBe('wait');
    expect(judgeInboxFile({ name: `${name.slice(0, -4)}.tmp`, mtimeMs: NOW - INBOX_LIMITS.junkGraceMs - 1 }, undefined, NOW).kind).toBe('drop');
  });

  it('drops events older than a day, unread', () => {
    expect(judgeInboxFile({ name, mtimeMs: NOW - INBOX_LIMITS.maxAgeMs - 1 }, good, NOW)).toMatchObject({ kind: 'drop' });
  });

  it("drops events of Sudocade's own agents, mismatched headers and events without a session", () => {
    const internal = good.replace('event=stop\n', 'event=stop\nSUDOCADE_INTERNAL=1\n');
    expect(isInternalEventText(internal)).toBe(true);
    expect(isInternalEventText(good.replace('event=stop\n', 'event=stop\nSUDOCADE_INTERNAL=0\n'))).toBe(false);
    expect(judgeInboxFile({ name, mtimeMs: NOW }, internal, NOW)).toMatchObject({ kind: 'drop', why: 'internal agent' });
    expect(judgeInboxFile({ name: inboxFileName(S, 1, 'codex', 'start'), mtimeMs: NOW }, good, NOW)).toMatchObject({ kind: 'drop' });
    const noSession = formatInboxEvent({ agent: 'codex', event: 'stop', env: {}, payload: { cwd: '/p' } });
    expect(judgeInboxFile({ name, mtimeMs: NOW }, noSession, NOW)).toMatchObject({ kind: 'drop', why: 'no session id' });
  });

  it('recovers the session of a body cut at the payload limit', () => {
    const cut = `${formatInboxEvent({ agent: 'codex', event: 'stop', env: {} }).trimEnd()}\n{"session_id":"cut-1","cwd":"/p/q","transcript_path":"/very/long`;
    const v = judgeInboxFile({ name, mtimeMs: NOW }, cut, NOW);
    expect(v.kind === 'fold' && v.decoded.event.session).toBe('cut-1');
  });

  it('sorts oldest first, the name as the tie-break', () => {
    const files = [
      { name: 'b', mtimeMs: 2 },
      { name: 'c', mtimeMs: 1 },
      { name: 'a', mtimeMs: 2 },
    ];
    expect(sortInboxFiles(files).map((f) => f.name)).toEqual(['c', 'a', 'b']);
  });
});

describe('foldInboxEvent', () => {
  it('maps hook events to states with what the session waits for', () => {
    const p = foldInboxEvent(undefined, decoded('permission', { session_id: 's1', cwd: '/w', tool_name: 'Bash' }, { ppid: 777 }))!;
    expect(p).toMatchObject({ agent: 'codex', id: 's1', state: 'needs-permission', waitingFor: 'permission to use Bash', cwd: '/w', source: 'hook', hookPpid: 777 });
    expect(p.env).toEqual({ TERM_PROGRAM: 'ghostty' });
    expect(foldInboxEvent(undefined, decoded('stop', { session_id: 's1' }))?.state).toBe('done');
    expect(foldInboxEvent(undefined, decoded('end', { session_id: 's1' }))?.state).toBe('gone');
    expect(foldInboxEvent(undefined, decoded('notify', { session_id: 's1' }))).toBeUndefined();
  });

  it('uses the writer ts when it gave one', () => {
    expect(foldInboxEvent(undefined, decoded('prompt', { session_id: 's1' }, { ts: NOW + 123 }))?.seq).toBe(NOW + 123);
  });

  it('never copies prompt text into the record', () => {
    const r = foldInboxEvent(undefined, decoded('prompt', { session_id: 's1', prompt: 'my secret plan', cwd: '/w' }))!;
    expect(JSON.stringify(r)).not.toContain('secret');
  });
});

describe('foldAll', () => {
  it('keeps "permission → tool" in order inside one second', () => {
    const events = [decoded('permission', { session_id: 's1', tool_name: 'Bash' }, { mtimeMs: S * 1000 }), decoded('tool', { session_id: 's1' }, { mtimeMs: S * 1000 })];
    const { table, emitted } = foldAll(new Map(), events);
    expect(emitted.map((r) => r.state)).toEqual(['needs-permission', 'working']);
    expect(table.get('codex-s1')?.state).toBe('working');
  });

  it('folds many rapid events of one session to the last one', () => {
    const states = ['prompt', 'tool', 'permission', 'tool', 'stop', 'prompt', 'permission'] as const;
    const events = Array.from({ length: 49 }, (_, i) => decoded(states[i % states.length]!, { session_id: 'busy', tool_name: 'Edit' }, { mtimeMs: S * 1000 }));
    const { table } = foldAll(new Map(), events);
    expect(table.get('codex-busy')?.state).toBe(i49State());
    function i49State(): string {
      const last = states[48 % states.length]!;
      return { prompt: 'working', tool: 'working', permission: 'needs-permission', stop: 'done' }[last];
    }
  });

  it('lets a clearly older late event lose', () => {
    const newer = decoded('stop', { session_id: 's1' }, { ts: NOW });
    const late = decoded('prompt', { session_id: 's1' }, { ts: NOW - 5_000 });
    expect(foldAll(new Map(), [newer, late]).table.get('codex-s1')?.state).toBe('done');
  });

  // SE-06: async hooks finish out of order; with exact ts= stamps the newer state must stay, even
  // when the older event is folded within FOLD_TIE_MS after it (its file landed later).
  it('keeps the newer state when two ts= events of one second are folded out of order', () => {
    const tool = decoded('tool', { session_id: 's1' }, { ts: NOW + 400, mtimeMs: NOW + 400 });
    const permission = decoded('permission', { session_id: 's1', tool_name: 'Bash' }, { ts: NOW + 100, mtimeMs: NOW + 450 });
    const { table, emitted } = foldAll(new Map(), [tool, permission]);
    expect(emitted.map((r) => [r.state, r.seq])).toEqual([
      ['working', NOW + 400],
      ['needs-permission', NOW + 100],
    ]);
    expect(table.get('codex-s1')?.state).toBe('working');
  });

  it('still orders coarse (no ts=) events of one second by fold order', () => {
    const tool = decoded('tool', { session_id: 's1' }, { mtimeMs: S * 1000 + 400 });
    const permission = decoded('permission', { session_id: 's1', tool_name: 'Bash' }, { mtimeMs: S * 1000 + 400 });
    expect(foldAll(new Map(), [tool, permission]).table.get('codex-s1')?.state).toBe('needs-permission');
  });
});

// SE-01 / IF-3: the agent pid the win32 writer resolved is a candidate the registry verifies.
describe('agentpid', () => {
  it('becomes the record\'s hookAgentPid (never agentPid) and survives a later event without it', () => {
    const name = inboxFileName(S, 1, 'codex', 'start');
    const text = formatInboxEvent({ agent: 'codex', event: 'start', env: {}, ppid: 9000, agentPid: 4242, ts: NOW, payload: { session_id: 'w1', cwd: 'C:\\w' } });
    const v = judgeInboxFile({ name, mtimeMs: NOW }, text, NOW);
    if (v.kind !== 'fold') throw new Error('not foldable');
    const start = foldInboxEvent(undefined, v.decoded)!;
    expect(start).toMatchObject({ hookAgentPid: 4242, hookPpid: 9000 });
    expect(start.agentPid).toBeUndefined();
    const { table } = foldAll(new Map(), [v.decoded, decoded('prompt', { session_id: 'w1' }, { ts: NOW + 10, ppid: 9100 })]);
    expect(table.get('codex-w1')).toMatchObject({ state: 'working', hookAgentPid: 4242, hookPpid: 9100 });
  });
});
