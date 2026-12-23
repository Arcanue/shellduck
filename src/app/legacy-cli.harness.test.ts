// The legacy Ink CLI after the tmux split, auto-open and snooze were removed, run from source under
// the pty harness: old flags that existing hooks and tmux bindings still pass are accepted and
// ignored, and the settings screen no longer offers the removed options.
//
// Node loads the sources itself (`node --import tsx`), like the hub's classic tests: the
// node_modules/.bin/tsx wrapper starts a second Node process and an IPC server, which under a loaded
// machine sometimes missed the 20 s start-up window (CL-10).
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../engine/testing/paths.js';
import { spawnPty } from '../engine/testing/pty.js';

const CLI = join(REPO_ROOT, 'src', 'cli.tsx');
/** The legacy CLI from source, in one Node process. */
const legacy = (...args: string[]): string[] => [process.execPath, '--import', 'tsx', CLI, ...args];
const home = mkdtempSync(join(tmpdir(), 'ducky-legacy-cli-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const env = { CLAUDE_GAME_HOME: home, HOME: home, TMUX: '/tmp/tmux-1/default,1,0', TMUX_PANE: '%3' };

describe.skipIf(!ptySupported())('legacy CLI without tmux split, auto-open and snooze', () => {
  it('opens a game with the old hook flags and never splits tmux or snoozes', async () => {
    const app = await spawnPty(legacy('--from-hook', '--claude-pane', '%3', '--launch-scope', 'tmux@1', '--session', 's1', 'snake'), {
      cols: 100,
      rows: 34,
      profile: 'ghostty',
      cwd: REPO_ROOT,
      env,
      timeoutMs: 40_000,
    });
    try {
      const screen = await app.waitForText('STATS', { timeoutMs: 20_000 });
      expect(screen.buffer).toBe('alternate');
      await app.signal('TERM');
      const exit = await app.waitForExit({ timeoutMs: 5000 });
      // Stopped by a signal: 128 + SIGTERM, once the terminal has taken the restore (run.tsx).
      expect(exit.code).toBe(143);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
    expect(existsSync(join(home, 'snooze.json'))).toBe(false);
    expect(existsSync(join(home, 'locks'))).toBe(false);
  }, 45_000);

  // CR-01: every classic game is ported, so the legacy menu lists nothing. A line that used to end on
  // it crashed (Menu.tsx: games[selected] undefined): it now says where the games went and exits 0.
  it('exits cleanly when it would show the empty classic menu', async () => {
    const app = await spawnPty(legacy('--embedded'), { cols: 100, rows: 34, profile: 'ghostty', cwd: REPO_ROOT, env, timeoutMs: 40_000 });
    try {
      const exit = await app.waitForExit({ timeoutMs: 20_000 });
      expect(exit.code).toBe(0);
      const out = new TextDecoder().decode(app.output());
      expect(out).toContain('Every game now runs in the Ducky Games hub');
      expect(out).not.toContain('Cannot read properties');
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 45_000);

  it('ends after leaving a game it was started with instead of opening the empty menu', async () => {
    const app = await spawnPty(legacy('sudoku'), { cols: 100, rows: 34, profile: 'ghostty', cwd: REPO_ROOT, env, timeoutMs: 40_000 });
    try {
      await app.waitForText('Every puzzle has exactly one solution', { timeoutMs: 20_000 });
      await app.type('q');
      const exit = await app.waitForExit({ timeoutMs: 10_000 });
      expect(exit.code).toBe(0);
      expect(new TextDecoder().decode(app.output())).not.toContain('Cannot read properties');
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 45_000);

  it('shows settings without the removed options', async () => {
    const app = await spawnPty(legacy('settings'), { cols: 100, rows: 34, profile: 'ghostty', cwd: REPO_ROOT, env, timeoutMs: 40_000 });
    try {
      const screen = await app.waitForText('Font size of opened windows', { timeoutMs: 20_000 });
      expect(screen.contains('Terminal for new windows')).toBe(true);
      for (const gone of ['tmux', 'Open the games on each prompt', 'After you close it']) expect(screen.contains(gone)).toBe(false);
      await app.signal('TERM');
      await app.waitForExit({ timeoutMs: 5000 });
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 45_000);
});
