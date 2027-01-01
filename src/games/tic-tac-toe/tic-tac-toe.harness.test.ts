// End to end: the engine Tic-Tac-Toe from source (dev-play.ts; playGame seats the bot as O) in a
// real pty: digits and arrows place, the bot answers, q quits with the terminal restored.
// Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-ttt-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'tic-tac-toe', 'dev-play.ts'), '--seed', '3', '--level', 'hard'], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 40_000,
  });
}

describe.skipIf(!ptySupported())('engine Tic-Tac-Toe under the harness', () => {
  it('places with a digit, the bot answers, and q quits restored (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40);
    try {
      const first = await app.waitForText('Your move', { timeoutMs: 20_000 });
      expect(first.buffer).toBe('alternate');
      expect(first.contains('X  You  0')).toBe(true);
      await app.key('5');
      await app.waitForText('thinking', { timeoutMs: 3000 });
      // Hard bot: it answers within its think time and hands the turn back.
      await app.waitForText('Your move', { timeoutMs: 5000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);

  it('plays on a plain 80×24 terminal with arrows and Enter (Terminal.app)', async () => {
    const app = await play('terminal-app', 80, 24);
    try {
      await app.waitForText('Your move', { timeoutMs: 20_000 });
      await app.key('up');
      await app.key('left');
      await app.key('enter');
      await app.waitForText('thinking', { timeoutMs: 3000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);
});
