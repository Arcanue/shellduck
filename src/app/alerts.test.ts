import { describe, expect, it } from 'vitest';
import type { SessionStatus } from '../core/status.js';
import { newAlerts, pruneAlerts } from './alerts.js';

const s = (id: string, state: SessionStatus['state'], updatedAt = 1): SessionStatus => ({
  sessionId: id,
  state,
  project: id,
  cwd: `/p/${id}`,
  startedAt: 0,
  updatedAt,
});

describe('newAlerts', () => {
  it('alerts once per transition, for every session', () => {
    const before = new Map([
      ['a', 'working' as const],
      ['b', 'working' as const],
    ]);
    const got = newAlerts(before, [s('a', 'done'), s('b', 'attention')]);
    expect(got.map((x) => `${x.session.sessionId}:${x.kind}`)).toEqual(['a:done', 'b:attention']);
    expect(newAlerts(new Map([['a', 'done' as const]]), [s('a', 'done')])).toEqual([]);
  });
  it('does not shout about a session that was already done when the game opened', () => {
    expect(newAlerts(new Map(), [s('a', 'done')])).toEqual([]);
    expect(newAlerts(new Map(), [s('a', 'attention')])).toHaveLength(1);
  });
});

describe('pruneAlerts', () => {
  it('drops alerts you already answered in Claude (new prompt) or whose session ended', () => {
    const alerts = [
      { kind: 'done' as const, session: s('a', 'done') },
      { kind: 'attention' as const, session: s('b', 'attention') },
      { kind: 'done' as const, session: s('c', 'done') },
    ];
    const kept = pruneAlerts(alerts, [s('a', 'working'), s('b', 'attention')]);
    expect(kept.map((a) => a.session.sessionId)).toEqual(['b']);
  });
});
