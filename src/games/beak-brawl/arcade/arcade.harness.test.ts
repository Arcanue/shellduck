// End to end: the Arcade and the how-to-play lesson from source (arcade/dev-save-play.ts) in a real pty.
// - Ghostty 120×40: start a run, play the first fight to its end, quit on the result screen (the
//   run is saved as the hub saves it), continue from the save onto the same screen, go on by keys.
// - The lesson played to its end as Ghostty (key releases: held keys) and as Terminal.app at 80×24
//   (no key releases: taps), with the game's own prompts read off the screen.
// Skipped when there is no pty (no python3).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { RIVALS } from './rivals.js';
import { expectNoViolations, expectRestored } from '../../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../../engine/testing/paths.js';
import { spawnPty, type PtyOptions, type PtySession } from '../../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../../engine/testing/screen.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-beak-arcade-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, args: readonly string[]) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'beak-brawl', 'arcade', 'dev-save-play.ts'), '--seed', '7', ...args], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 240_000,
  });
}

async function quit(app: PtySession): Promise<void> {
  await app.key('q');
  const exit = await app.waitForExit({ timeoutMs: 8000 });
  expect(exit.code).toBe(0);
  expectRestored(app.recording);
  expectNoViolations(app.recording);
}

/** A fight is on the screen: the two long health bars of a large window (its HUD has no words). */
const fighting = (s: ScreenSnapshot): boolean => ((s.lines[1] ?? '').match(/█/g) ?? []).length > 60;

const resultShown = (s: ScreenSnapshot): boolean => s.contains('Next rival') || s.contains('Try again') || s.contains('New run');

describe.skipIf(!ptySupported())('the Arcade under the harness', () => {
  it('Ghostty 120×40: a run plays its first fight to the end, is saved on quit and continues from the save', async () => {
    const save = join(home, 'arcade-save.json');
    const first = await play('ghostty', 120, 40, ['--start', 'arcade', '--save', save]);
    let shown: string[] = [];
    try {
      await first.waitForText('Four rivals, Easy to Hard.', { timeoutMs: 30_000 });
      await first.key('right');
      await first.waitForText('A muscovy who', { timeoutMs: 3000 });
      await first.key('enter');
      const ladder = await first.waitForText('New run', { timeoutMs: 5000 });
      const next = RIVALS.map((r) => r.title).find((title) => ladder.contains(title))!;
      expect(next).toBeDefined();
      await first.key('enter');
      await first.waitFor(fighting, { timeoutMs: 5000 });
      // Walk in and swing until the fight is over, won or lost.
      for (let i = 0; i < 500; i++) {
        if (resultShown(await first.snapshot())) break;
        // Look between presses: a key that lands after the result card is up (a loaded machine
        // delays the pty) would move its cursor and could give the run up before the save is taken.
        await first.hold('d', 250);
        if (resultShown(await first.snapshot())) break;
        await first.key('f');
        if (resultShown(await first.snapshot())) break;
        await first.key('g');
      }
      const result = await first.waitFor(resultShown, { timeoutMs: 120_000 });
      expect(result.contains(next.split(',')[0]!)).toBe(true);
      shown = result.lines.filter((l) => /Score|Continues|Next:/.test(l)).map((l) => l.replace(/[│▀▄█]/g, '').trim());
      expect(shown.length).toBeGreaterThan(0);
      await first.run('wait 800ms');
      await quit(first);
    } finally {
      await first.close();
    }
    expect(existsSync(save)).toBe(true);
    const data = JSON.parse(readFileSync(save, 'utf8')) as { gameId: string };
    expect(data.gameId).toBe('beak-brawl');

    const again = await play('ghostty', 120, 40, ['--continue', save, '--save', save]);
    try {
      const back = await again.waitFor(resultShown, { timeoutMs: 30_000 });
      for (const line of shown) expect(back.contains(line), line).toBe(true);
      // On from the result screen: Next rival (the ladder) or Try again (the fight).
      await again.run('wait 800ms');
      await again.key('enter');
      await again.waitFor((s) => s.contains('Beaten') || fighting(s) || s.contains('Four rivals, Easy to Hard.'), { timeoutMs: 15_000 });
      await quit(again);
    } finally {
      await again.close();
    }
  }, 300_000);
});

const STEP_GOALS = ['] Walk forward', '] Land a Light', '] Brace', '] Throw', '] Use 2'];

/** Reads the lesson step off the screen: 1..5, 6 once complete, 0 when no lesson panel is shown. */
function stepOf(s: ScreenSnapshot): number {
  // By a word of its goals: a large window has the title of the step in pixel letters.
  if (s.contains('Mode menu')) return 6;
  return STEP_GOALS.findIndex((goal) => s.contains(goal)) + 1;
}

async function playLesson(app: PtySession, taps: boolean): Promise<number[]> {
  const seen: number[] = [];
  for (let i = 0; i < 80; i++) {
    const step = stepOf(await app.snapshot());
    if (seen[seen.length - 1] !== step) seen.push(step);
    if (step === 6 || step === 0) break;
    const pace = 'wait 130ms';
    switch (step) {
      case 1:
        if (taps) await app.run(`key d; wait 700ms; key d; ${pace}; key a; wait 700ms; key a; ${pace}; key w; wait 700ms`);
        else await app.run('hold d 700ms; hold a 700ms; key w; wait 700ms');
        break;
      case 2:
        if (taps) await app.run(`key d; wait 500ms; key d; ${pace}; key f; wait 400ms; key g; wait 500ms`);
        else await app.run('hold d 450ms; key f; wait 400ms; key g; wait 500ms');
        break;
      case 3:
        // The dummy swings on a rhythm: keep Brace up (held, or tapped again and again).
        if (taps) for (let k = 0; k < 16; k++) await app.run('key t; wait 150ms');
        else await app.hold('t', 2500);
        break;
      case 4:
        if (taps) await app.run(`key d; wait 500ms; key d; ${pace}; key r; wait 600ms`);
        else await app.run('hold d 500ms; key r; wait 600ms');
        break;
      case 5:
        if (taps) await app.run(`key h; wait 900ms; key d; ${pace}; key h; wait 200ms; key d; wait 900ms`);
        else {
          await app.run('key h; wait 900ms');
          await app.press('d');
          await app.run('wait 60ms; key h; wait 100ms');
          await app.release('d');
          await app.run('wait 900ms');
        }
        break;
    }
  }
  return seen;
}

describe.skipIf(!ptySupported())('the how-to-play lesson under the harness', () => {
  it.each([
    ['ghostty', 120, 40, false],
    ['terminal-app', 80, 24, true],
  ] as const)('%s %i×%i: played from its first step to the end', async (profile, cols, rows, taps) => {
    const app = await play(profile, cols, rows, ['--start', 'lesson']);
    try {
      await app.waitForText('[ ] Walk forward', { timeoutMs: 30_000 });
      // The words of the scheme the terminal has (said once its key releases are known).
      await app.waitForText(taps ? 'sends no key releases' : 'Hold D to walk forward', { timeoutMs: 5000 });
      const seen = await playLesson(app, taps);
      expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
      const done = await app.snapshot();
      expect(done.contains('Fight')).toBe(true);
      // Both sentences of the closing card show whole, also at 80x24.
      expect(done.contains('The Arcade awaits.')).toBe(true);
      expect(done.contains('move list.')).toBe(true);
      await quit(app);
    } finally {
      await app.close();
    }
  }, 300_000);
});
