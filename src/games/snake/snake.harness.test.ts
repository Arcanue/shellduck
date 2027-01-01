// End to end: the engine Snake from source (dev-play.ts) in a real pty, as Ghostty at 120×40 and
// as Terminal.app at 80×24. Ready card, a run, the HUD, pause, quit, and the terminal restored.
// Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-snake-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'snake', 'dev-play.ts'), '--seed', '7'], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 40_000,
  });
}

describe.skipIf(!ptySupported())('engine Snake under the harness', () => {
  it('starts on the ready card, runs, pauses and quits on q with the terminal restored (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40);
    try {
      const ready = await app.waitForText('READY?', { timeoutMs: 20_000 });
      expect(ready.buffer).toBe('alternate');
      expect(ready.contains('Enter to start')).toBe(true);
      expect(ready.contains('steer')).toBe(true);
      await app.key('down');
      await app.waitFor((s) => !s.contains('READY?'), { timeoutMs: 3000 });
      await app.key('p');
      await app.waitForText('PAUSED', { timeoutMs: 3000 });
      await app.key('p');
      await app.waitFor((s) => !s.contains('PAUSED'), { timeoutMs: 3000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);

  it('crashes into the hedge and shows the game-over card (Terminal.app 80×24)', async () => {
    const app = await play('terminal-app', 80, 24);
    try {
      await app.waitForText('READY?', { timeoutMs: 20_000 });
      await app.key('up');
      const over = await app.waitForText('GAME OVER', { timeoutMs: 8000 });
      expect(over.contains('Ran into the hedge')).toBe(true);
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);
});
