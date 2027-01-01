// End to end: the engine Block Drop from source (dev-play.ts) in a real pty, as Ghostty at 120×40
// and as Terminal.app at 80×24. Ready card, a run, the panel, pause and resume, a mouse drop, the
// pond filling and its card, quit, and the terminal restored. Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-block-drop-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'block-drop', 'dev-play.ts'), '--seed', '7'], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 40_000,
  });
}

describe.skipIf(!ptySupported())('engine Block Drop under the harness', () => {
  it('starts on the ready card, plays, pauses, resumes and quits on q with the terminal restored (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40);
    try {
      const ready = await app.waitForText('READY?', { timeoutMs: 20_000 });
      expect(ready.buffer).toBe('alternate');
      expect(ready.contains('BLOCK DROP')).toBe(true);
      expect(ready.contains('Next')).toBe(true);
      // On the card the key bar has what starts it; the keys of play come with the play.
      expect(ready.contains('Start')).toBe(true);
      expect(ready.contains('Steer')).toBe(false);
      await app.key('enter');
      await app.waitFor((s) => !s.contains('READY?') && s.contains('Steer'), { timeoutMs: 3000 });
      await app.key('left', 'up', 'space');
      await app.waitFor((s) => /Score\s+[1-9]/.test(s.text()), { timeoutMs: 3000 });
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

  it('a click starts, drops fill the pond and the card comes up (Terminal.app 80×24)', async () => {
    const app = await play('terminal-app', 80, 24);
    try {
      await app.waitForText('READY?', { timeoutMs: 20_000 });
      await app.click(40, 3);
      await app.waitFor((s) => !s.contains('READY?'), { timeoutMs: 3000 });
      // Terminal.app reports no key releases: quick repeats of one key read as auto-repeat, and a
      // drop does not repeat, so the drops are taps a moment apart, as a player's would be.
      for (let i = 0; i < 30; i++) {
        await app.run('key space; wait 250ms');
        const s = await app.snapshot();
        if (s.contains('POND FULL')) break;
      }
      const over = await app.waitForText('POND FULL', { timeoutMs: 8000 });
      expect(over.contains('Score')).toBe(true);
      await app.waitForText('again', { timeoutMs: 4000 });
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
