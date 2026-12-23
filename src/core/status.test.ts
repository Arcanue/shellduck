import { describe, expect, it } from 'vitest';
import { claudeActivity, DONE_FRESH_MS, type SessionStatus } from './status.js';

const now = 1_000_000_000;
const s = (id: string, state: SessionStatus['state'], extra: Partial<SessionStatus> = {}): SessionStatus => ({
  sessionId: id,
  state,
  project: id,
  cwd: `/p/${id}`,
  startedAt: now - 60_000,
  updatedAt: now - 1000,
  ...extra,
});

describe('claudeActivity', () => {
  it('is idle with no sessions (free play)', () => {
    expect(claudeActivity([], now)).toEqual({ mode: 'idle' });
  });

  it('puts "needs you" above working above done', () => {
    const all = [s('a', 'done', { finishedAt: now }), s('b', 'working'), s('c', 'attention')];
    expect(claudeActivity(all, now).mode).toBe('attention');
    expect(claudeActivity(all.slice(0, 2), now).mode).toBe('working');
    expect(claudeActivity(all.slice(0, 1), now).mode).toBe('done');
  });

  it('counts working sessions', () => {
    const a = claudeActivity([s('a', 'working'), s('b', 'working')], now);
    expect(a.mode === 'working' && a.count).toBe(2);
  });

  it('treats a session that finished long ago as idle', () => {
    const old = s('a', 'done', { finishedAt: now - DONE_FRESH_MS - 1 });
    expect(claudeActivity([old], now)).toEqual({ mode: 'idle' });
    const fresh = s('a', 'done', { finishedAt: now - DONE_FRESH_MS + 1000 });
    expect(claudeActivity([fresh], now).mode).toBe('done');
  });
});

describe('isGone', () => {
  it('drops sessions whose Claude process has exited (terminal closed, no SessionEnd)', async () => {
    const { isGone } = await import('./status.js');
    const live = () => true;
    const dead = () => false;
    expect(isGone(s('a', 'working', { claudePid: 123 }), now, dead)).toBe(true);
    expect(isGone(s('a', 'working', { claudePid: 123 }), now, live)).toBe(false);
    expect(isGone(s('a', 'working'), now, dead)).toBe(false); // pid unknown: keep
    expect(isGone(s('a', 'working', { updatedAt: now - 13 * 3600_000 }), now, live)).toBe(true);
  });
});
