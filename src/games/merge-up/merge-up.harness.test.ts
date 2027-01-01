// End to end: the engine Merge Up from source (dev-play.ts) in a real pty, as Ghostty at 120×40 and as
// Terminal.app at 80×24: start, slide with keys and clicks, pause and resume, run out of moves, a new
// game, quit, and the terminal restored. Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-merge-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, extra: readonly string[] = []) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'merge-up', 'dev-play.ts'), '--seed', '7', ...extra], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 40_000,
  });
}

/** The game's part of the screen, without the host's key row: it changes with every move that counts. */
const boardOf = (lines: readonly string[]): string => lines.slice(0, -1).join('\n');

describe.skipIf(!ptySupported())('engine Merge Up under the harness', () => {
  it('starts, slides with keys and clicks, pauses, resumes and quits restored (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40);
    try {
      const first = await app.waitForText('Arrows slide', { timeoutMs: 20_000 });
      expect(first.buffer).toBe('alternate');
      expect(first.contains('Score')).toBe(true);
      expect(boardOf(first.lines)).not.toContain('Undo');
      for (const k of ['left', 'down', 'right', 'down']) await app.key(k);
      // The first move ends the hint and brings the verbs.
      const keyed = await app.waitFor((s) => /U {2}Undo[^]*R {2}New game/.test(boardOf(s.lines)) && !s.contains('Arrows slide'), { timeoutMs: 3000 });
      const afterKeys = boardOf(keyed.lines);
      // A click near the board's left and bottom edges slides that way.
      for (let i = 0; i < 3; i++) {
        await app.click(8, 20);
        await app.click(40, 36);
      }
      await app.waitFor((s) => boardOf(s.lines) !== afterKeys, { timeoutMs: 3000 });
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

  it('runs out of moves, shows the end card, deals a new game and quits (Terminal.app 80×24)', async () => {
    const app = await play('terminal-app', 80, 24, ['--board', '2,4,8,16,32,64,128,256,512,1024,2,4,8,16,32,0']);
    try {
      await app.waitForText('Arrows slide', { timeoutMs: 20_000 });
      await app.key('right');
      const over = await app.waitForText('NO MOVES LEFT', { timeoutMs: 5000 });
      expect(over.contains('Top 1024')).toBe(true);
      expect(over.contains('New game')).toBe(true);
      await app.key('enter');
      await app.waitFor((s) => !s.contains('NO MOVES LEFT') && s.contains('Arrows slide'), { timeoutMs: 3000 });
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
