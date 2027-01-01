// End to end: the engine Bug Sweeper from source (dev-play.ts) in a real pty. Ghostty 120×40 with
// the mouse: the size menu, a click to start, the in-game pause and a click to resume, then a board
// cleared by clicks to its ALL CLEAR end. Terminal.app 80×24 with keys only: arrows and Space, a bug
// hit, the next board on Enter. Terminal.app 80×24: Boards clicked while paused opens the menu.
// Each quits on q with the terminal restored. Skipped without a pty.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';
import { bugLayout } from './module-state.js';
import { clampCamera, sweepLayout, tileRect } from './surface-layout.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-sweep-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const SEED = 11;
/** dev-play's collapsed sessions strip takes three columns; the hint bar takes the last row. */
const viewOf = (cols: number, rows: number) => ({ width: cols - 3, height: rows - 1 });

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, extra: readonly string[] = []) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'bug-sweeper', 'dev-play.ts'), '--seed', String(SEED), ...extra], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 60_000,
  });
}

describe.skipIf(!ptySupported())('engine Bug Sweeper under the harness', () => {
  it('starts from the menu with a click, pauses, resumes and clears a board by mouse (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40);
    try {
      const menu = await app.waitForText('Monorepo', { timeoutMs: 20_000 });
      expect(menu.buffer).toBe('alternate');
      await app.key('1');
      await app.waitForText('first tile is', { timeoutMs: 3000 });
      const view = viewOf(120, 40);
      const lay = sweepLayout(view.width, view.height, 9, 9);
      const cam = clampCamera(lay, 9, 9, 0, 0);
      const at = (cell: number) => tileRect(lay, cam, cell % 9, Math.floor(cell / 9))!;
      const first = at(40);
      await app.click(first.x + 1, first.y);
      await app.waitForText('bugs left', { timeoutMs: 3000 });
      await app.waitFor((s) => !s.contains('first tile is'), { timeoutMs: 3000 });
      await app.key('p');
      await app.waitForText('PAUSED', { timeoutMs: 3000 });
      await app.click(first.x + 1, first.y);
      await app.waitFor((s) => !s.contains('PAUSED'), { timeoutMs: 3000 });
      // Clicks on every safe tile: opened ones and numbers without their flags do nothing.
      const bugs = new Set(bugLayout(SEED, 0, 0, 40));
      for (let cell = 0; cell < 81; cell++) {
        if (bugs.has(cell)) continue;
        const r = at(cell);
        await app.click(r.x + 1, r.y);
      }
      const end = await app.waitForText('ALL CLEAR', { timeoutMs: 8000 });
      expect(end.contains('points')).toBe(true);
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('plays by keys only, hits a bug and starts the next board (Terminal.app 80×24)', async () => {
    const app = await play('terminal-app', 80, 24, ['--board', 'beginner']);
    try {
      await app.waitForText('first tile is', { timeoutMs: 20_000 });
      await app.key('space');
      await app.waitForText('bugs left', { timeoutMs: 3000 });
      // Walk to the first bug from the start tile (4, 4) and step on it.
      const bug = bugLayout(SEED, 0, 0, 40)[0]!;
      let x = 4;
      let y = 4;
      while (x !== bug % 9) {
        await app.key(x < bug % 9 ? 'right' : 'left');
        x += x < bug % 9 ? 1 : -1;
      }
      while (y !== Math.floor(bug / 9)) {
        await app.key(y < Math.floor(bug / 9) ? 'down' : 'up');
        y += y < Math.floor(bug / 9) ? 1 : -1;
      }
      await app.key('space');
      await app.waitForText('BUG HIT', { timeoutMs: 3000 });
      await app.waitForText(/Enter( or click)?: (new board|again)/, { timeoutMs: 3000 });
      await app.key('enter');
      await app.waitForText('first tile is', { timeoutMs: 3000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('clicks Boards while paused and lands on the menu (Terminal.app 80×24)', async () => {
    const app = await play('terminal-app', 80, 24, ['--board', 'beginner']);
    try {
      await app.waitForText('first tile is', { timeoutMs: 20_000 });
      await app.key('space');
      await app.waitForText('bugs left', { timeoutMs: 3000 });
      await app.key('p');
      await app.waitForText('PAUSED', { timeoutMs: 3000 });
      const view = viewOf(80, 24);
      const menuBtn = sweepLayout(view.width, view.height, 9, 9).buttons.find((b) => b.id === 'menu')!;
      await app.click(menuBtn.rect.x + 1, menuBtn.rect.y);
      const menu = await app.waitForText('Monorepo', { timeoutMs: 3000 });
      expect(menu.contains('PAUSED')).toBe(false);
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 90_000);
});
