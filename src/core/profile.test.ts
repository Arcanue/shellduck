import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { applyGame, levelFor, liveStreak, xpForLevel } from './profile.js';

describe('levelFor', () => {
  it('starts at level 1', () => {
    expect(levelFor(0)).toMatchObject({ level: 1, into: 0, need: xpForLevel(1) });
  });
  it('carries leftover XP into the next level', () => {
    expect(levelFor(xpForLevel(1) + 5)).toMatchObject({ level: 2, into: 5 });
  });
});

describe('applyGame', () => {
  const base = { xp: 0, streak: 0, bestStreak: 0 };
  it('starts a streak on the first game', () => {
    expect(applyGame(base, 10, '2026-01-01')).toEqual({ xp: 10, lastDay: '2026-01-01', streak: 1, bestStreak: 1 });
  });
  it('extends the streak on the next day, keeps it the same day, resets after a gap', () => {
    const d1 = applyGame(base, 10, '2026-01-31');
    const d2 = applyGame(d1, 10, '2026-02-01');
    expect(d2.streak).toBe(2);
    expect(applyGame(d2, 10, '2026-02-01').streak).toBe(2);
    const gap = applyGame(d2, 10, '2026-02-05');
    expect(gap.streak).toBe(1);
    expect(gap.bestStreak).toBe(2);
  });
});

describe('liveStreak', () => {
  it('is alive yesterday, dead after a gap', () => {
    const p = { xp: 0, streak: 3, bestStreak: 3, lastDay: '2026-03-01' };
    expect(liveStreak(p, '2026-03-02')).toEqual({ streak: 3, playedToday: false });
    expect(liveStreak(p, '2026-03-04').streak).toBe(0);
  });
});

describe('recentAward in a classic game the hub runs (CL-01)', () => {
  it('records the XP but never shows it: the hub has its own progression', async () => {
    const home = mkdtempSync(join(tmpdir(), 'sudocade-profile-'));
    vi.stubEnv('CLAUDE_GAME_HOME', home);
    vi.resetModules();
    try {
      const profile = await import('./profile.js');
      const award = profile.awardXp('win');
      expect(award.gained).toBeGreaterThan(0);
      // Run straight from the legacy CLI: the result screen shows it.
      expect(profile.recentAward(8000, {})).toEqual(award);
      // Run by the hub (SUDOCADE_CLASSIC=1): nothing to show, but the XP is kept for the Phase 2 import.
      expect(profile.recentAward(8000, { SUDOCADE_CLASSIC: '1' })).toBeUndefined();
      expect(profile.loadProfile().xp).toBe(award.gained);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
