// End to end: the engine Byte Runner from source (dev-play.ts) in a real pty. As Ghostty at 120×40
// (key releases): the ready card, the level card, a run, pause and resume, then a held run key and a
// hop every half second until the robot has fallen into the first pit three times and the game-over
// card shows; quit, terminal restored. As Terminal.app at 80×24 (no releases, mouse): start and skip
// the card with clicks, run on auto-repeat, pause with P, resume with a click, quit.
// Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-byte-runner-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'byte-runner', 'dev-play.ts'), '--seed', '7'], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 90_000,
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!ptySupported())('engine Byte Runner under the harness', () => {
  it('boots, runs, pauses, resumes and plays to the game-over card (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40);
    try {
      const ready = await app.waitForText('Enter to start', { timeoutMs: 20_000 });
      expect(ready.buffer).toBe('alternate');
      expect(ready.contains('Space jump')).toBe(true);
      expect(ready.contains('BOOT SECTOR')).toBe(true);
      await app.key('enter');
      await app.waitForText('Hop the gaps', { timeoutMs: 3000 });
      await sleep(700);
      await app.key('enter');
      await app.waitFor((s) => !s.contains('Hop the gaps'), { timeoutMs: 3000 });
      await app.hold('right', 600);
      await app.key('p');
      const paused = await app.waitForText('PAUSED', { timeoutMs: 3000 });
      expect(paused.contains('resume')).toBe(true);
      await app.key('p');
      await app.waitFor((s) => !s.contains('PAUSED'), { timeoutMs: 3000 });
      // Hold right and hop every half second: the hops clear the first block but not the pit.
      await app.press('right');
      let over = false;
      for (let i = 0; i < 80 && !over; i++) {
        await app.key('up');
        await sleep(500);
        over = (await app.snapshot()).contains('play again');
      }
      await app.release('right');
      const card = await app.waitForText('play again', { timeoutMs: 5000 });
      expect(card.contains('Level 1 · BOOT SECTOR')).toBe(true);
      expect(card.contains('NEW BEST')).toBe(true);
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('plays with clicks and auto-repeat, resumes from a pause with a click (Terminal.app 80×24)', async () => {
    const app = await play('terminal-app', 80, 24);
    try {
      await app.waitForText('Enter to start', { timeoutMs: 20_000 });
      await app.click(40, 12);
      await app.waitForText('Hop the gaps', { timeoutMs: 3000 });
      await sleep(700);
      await app.click(40, 12);
      await app.waitFor((s) => !s.contains('Hop the gaps') && s.contains('SCORE'), { timeoutMs: 3000 });
      await app.hold('right', 1200);
      await app.key('p');
      await app.waitForText('PAUSED', { timeoutMs: 3000 });
      await app.click(40, 12);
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
});
