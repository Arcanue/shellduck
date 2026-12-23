import { describe, expect, it } from 'vitest';
import { internalAgentDirs, isInside, isInternalCwd, legacyClassicAiDir, pidExists, serializeRuns } from './fsutil.js';

// SE-12: the inbox and files sources rely on serializeRuns so their watch, timer and follow-up
// refreshes never scan in parallel (two scans would fold the same event files twice).
describe('serializeRuns', () => {
  it('never overlaps runs, and runs exactly once more for any number of calls made during one', async () => {
    let active = 0;
    let maxActive = 0;
    let runs = 0;
    const gates: Array<() => void> = [];
    const run = serializeRuns(async () => {
      runs++;
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((r) => gates.push(r));
      active--;
    });
    const first = run();
    const during = [run(), run(), run()];
    await Promise.resolve();
    expect(runs).toBe(1);
    gates.shift()!();
    await first;
    await new Promise((r) => setTimeout(r, 0));
    expect(runs).toBe(2);
    expect(maxActive).toBe(1);
    gates.shift()!();
    await Promise.all(during);
    expect(runs).toBe(2);
    expect(maxActive).toBe(1);
  });

  it('settles every caller only after a run that started after its call', async () => {
    const log: string[] = [];
    let n = 0;
    const run = serializeRuns(async () => {
      const id = ++n;
      log.push(`start ${id}`);
      await new Promise((r) => setTimeout(r, 2));
      log.push(`end ${id}`);
    });
    const a = run().then(() => log.push('a done'));
    await new Promise((r) => setTimeout(r, 1));
    const b = run().then(() => log.push('b done'));
    await Promise.all([a, b]);
    expect(log).toEqual(['start 1', 'end 1', 'a done', 'start 2', 'end 2', 'b done']);
  });

  it('keeps going after a run that failed', async () => {
    let calls = 0;
    const run = serializeRuns(async () => {
      calls++;
      if (calls === 1) throw new Error('boom');
    });
    await expect(run()).rejects.toThrow('boom');
    await run();
    expect(calls).toBe(2);
  });
});

// SE-07: the legacy classic games' AI directory.
describe('internal agent directories', () => {
  it('finds $CLAUDE_GAME_HOME/ai, else ~/.claude-game/ai', () => {
    expect(legacyClassicAiDir({ CLAUDE_GAME_HOME: '/x/cg' }, 'linux', '/home/u')).toBe('/x/cg/ai');
    expect(legacyClassicAiDir({}, 'linux', '/home/u')).toBe('/home/u/.claude-game/ai');
    expect(legacyClassicAiDir({ HOME: '/home/env' }, 'darwin')).toBe('/home/env/.claude-game/ai');
    expect(legacyClassicAiDir({ USERPROFILE: 'C:\\Users\\u' }, 'win32')).toBe('C:\\Users\\u\\.claude-game\\ai');
    expect(internalAgentDirs('/d/ai', {}, 'linux', '/home/u')).toEqual(['/d/ai', '/home/u/.claude-game/ai']);
    expect(isInternalCwd('/home/u/.claude-game/ai/chess', internalAgentDirs('/d/ai', {}, 'linux', '/home/u'), 'linux')).toBe(true);
    expect(isInternalCwd('/home/u/.claude-game/aim', internalAgentDirs('/d/ai', {}, 'linux', '/home/u'), 'linux')).toBe(false);
    expect(isInside('C:\\USERS\\U\\.claude-game\\ai\\x', 'C:\\Users\\u\\.claude-game\\ai', 'win32')).toBe(true);
  });
});

// SE-13: the one pid-alive check of the sessions code (snapshot re-exports it).
describe('pidExists', () => {
  const err = (code: string): Error => Object.assign(new Error(code), { code });
  it('tells a live pid (ours or not) from a gone one, and says when it cannot tell', () => {
    expect(pidExists(process.pid)).toBe(true);
    expect(pidExists(42, () => undefined)).toBe(true);
    expect(
      pidExists(42, () => {
        throw err('EPERM');
      }),
    ).toBe(true);
    expect(
      pidExists(42, () => {
        throw err('ESRCH');
      }),
    ).toBe(false);
    expect(
      pidExists(42, () => {
        throw err('EINVAL');
      }),
    ).toBeUndefined();
    expect(pidExists(0)).toBe(false);
    expect(pidExists(-1)).toBe(false);
  });
});
