// End to end: the engine Sudoku from source (dev-play.ts) in a real pty. Ghostty 120×40 with the
// mouse: the difficulty menu, a click to start, the in-game pause and a click to resume, then the
// puzzle solved by clicking cells and pad digits to its SOLVED end. Terminal.app 80×24 with keys only:
// arrows and digits, a pause and a resume, the solve, the next puzzle on Enter. Each quits on q with
// the terminal restored. Skipped without a pty.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';
import { puzzleFor } from './generator.js';
import { cellRect, menuLayout, sudokuLayout } from './surface-layout.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-sudoku-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const SEED = 11;
/** dev-play's collapsed sessions strip takes three columns; the hint bar takes the last row. */
const viewOf = (cols: number, rows: number) => ({ width: cols - 3, height: rows - 1 });

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, extra: readonly string[] = []) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'sudoku', 'dev-play.ts'), '--seed', String(SEED), ...extra], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 60_000,
  });
}

/** The first open cell from the centre on (where a fresh puzzle puts the cursor). */
function startCell(puzzle: readonly number[]): number {
  for (let k = 0; k < 81; k++) if (puzzle[(40 + k) % 81] === 0) return (40 + k) % 81;
  return 40;
}

describe.skipIf(!ptySupported())('engine Sudoku under the harness', () => {
  it('starts from the menu with a click, pauses, resumes and solves by mouse (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40);
    try {
      const menu = await app.waitForText('Expert', { timeoutMs: 20_000 });
      expect(menu.buffer).toBe('alternate');
      const view = viewOf(120, 40);
      const entry = menuLayout(view.width, view.height).entries[0]!;
      await app.click(entry.x + 6, entry.y);
      await app.waitForText(/Easy\s+0:0/, { timeoutMs: 3000 });
      await app.key('p');
      await app.waitForText('PAUSED', { timeoutMs: 3000 });
      const lay = sudokuLayout(view.width, view.height);
      await app.click(lay.frame.x + 5, lay.frame.y + 5);
      await app.waitFor((s) => !s.contains('PAUSED'), { timeoutMs: 3000 });
      const p = puzzleFor(SEED, 0, 'easy');
      for (let i = 0; i < 81; i++) {
        if (p.puzzle[i] !== 0) continue;
        const r = cellRect(lay, i);
        await app.click(r.x + Math.floor(r.width / 2), r.y);
        const k = lay.pad.find((x) => x.digit === p.solution[i])!;
        await app.click(k.rect.x + 2, k.rect.y);
      }
      const end = await app.waitForText('SOLVED', { timeoutMs: 8000 });
      expect(end.contains('Score')).toBe(true);
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 120_000);

  it('plays by keys only: pause, resume, solve and the next puzzle (Terminal.app 80×24)', async () => {
    const app = await play('terminal-app', 80, 24, ['--level', 'easy']);
    try {
      await app.waitForText('Mistakes', { timeoutMs: 20_000 });
      await app.key('p');
      await app.waitForText('PAUSED', { timeoutMs: 3000 });
      // A second P this soon after the first would read as the key's auto-repeat (Tier B), as for a person.
      await new Promise((r) => setTimeout(r, 400));
      await app.key('p');
      await app.waitFor((s) => !s.contains('PAUSED'), { timeoutMs: 3000 });
      const p = puzzleFor(SEED, 0, 'easy');
      let cur = startCell(p.puzzle);
      for (let i = 0; i < 81; i++) {
        if (p.puzzle[i] !== 0) continue;
        while (Math.floor(cur / 9) !== Math.floor(i / 9)) {
          const down = Math.floor(cur / 9) < Math.floor(i / 9);
          await app.key(down ? 'down' : 'up');
          cur += down ? 9 : -9;
        }
        while (cur % 9 !== i % 9) {
          const right = cur % 9 < i % 9;
          await app.key(right ? 'right' : 'left');
          cur += right ? 1 : -1;
        }
        await app.key(String(p.solution[i]) as never);
      }
      await app.waitForText('SOLVED', { timeoutMs: 8000 });
      await app.waitForText(/Enter or click: next puzzle/, { timeoutMs: 3000 });
      await app.key('enter');
      await app.waitFor((s) => !s.contains('SOLVED'), { timeoutMs: 3000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 120_000);
});
