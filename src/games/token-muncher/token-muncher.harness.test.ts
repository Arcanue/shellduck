// End to end: the engine Token Muncher from source (dev-play.ts) in a real pty, as Ghostty at
// 120×40 and as Terminal.app at 100×34 (no key-release events). The title screen, a run, the score
// panel, pause and resume (by key, and by click), game over, play again, quit, and the terminal
// restored. Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-token-muncher-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'token-muncher', 'dev-play.ts'), '--seed', '7'], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 150_000,
  });
}

describe.skipIf(!ptySupported())('engine Token Muncher under the harness', () => {
  it('starts, plays, pauses, resumes, plays to game over, plays again and quits restored (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40);
    try {
      const title = await app.waitForText('to start', { timeoutMs: 20_000 });
      expect(title.buffer).toBe('alternate');
      expect(title.contains('munch every token')).toBe(true);
      expect(title.contains('Segfault')).toBe(true);
      await app.key('left');
      const ready = await app.waitForText('READY!', { timeoutMs: 3000 });
      expect(ready.contains('Segfault')).toBe(true);
      expect(ready.contains('Context Window')).toBe(true);
      await app.key('p');
      await app.waitForText('the bugs will wait', { timeoutMs: 3000 });
      await app.key('p');
      await app.waitFor((s) => !s.contains('the bugs will wait'), { timeoutMs: 3000 });
      // Steering nowhere: the bugs come for every life in turn (about 54 s).
      const over = await app.waitForText('Reached level', { timeoutMs: 100_000 });
      expect(over.contains('SCORE')).toBe(true);
      await app.waitForText('play again', { timeoutMs: 5000 });
      await app.key('enter');
      await app.waitForText('READY!', { timeoutMs: 5000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 150_000);

  it('the mouse starts it, and a click resumes it (Terminal.app 100×34)', async () => {
    const app = await play('terminal-app', 100, 34);
    try {
      await app.waitForText('to start', { timeoutMs: 20_000 });
      await app.click(50, 16);
      await app.waitForText('READY!', { timeoutMs: 3000 });
      await app.key('p');
      await app.waitForText('the bugs will wait', { timeoutMs: 3000 });
      await app.click(30, 12);
      await app.waitFor((s) => !s.contains('the bugs will wait'), { timeoutMs: 3000 });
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
