// End to end: the engine Rock Paper Scissors from source (dev-play.ts; playGame seats the bot on the
// right) in a real pty. Ghostty 120×40 with the mouse: a click on a throw button locks it, Esc
// pauses (nothing moves), Esc resumes, then clicks on the buttons play the match to its end.
// Terminal.app 80×24 with keys only: R/P/S throws, Enter goes on, a whole match to its end. Each
// quits on q with the terminal restored. Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions, type PtySession } from '../../engine/testing/pty.js';
import { rpsLayout } from './surface-layout.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-rps-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** dev-play's collapsed sessions strip takes three columns; the hint bar takes the last row. */
const viewOf = (cols: number, rows: number) => ({ width: cols - 3, height: rows - 1 });
const MATCH_END = /Enter: next match/;
/** A round's verdict, as the line between the two hands says it. */
const VERDICT = /(blunts|covers|cut|meets) (rock|paper|scissors)/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'rps', 'dev-play.ts'), '--seed', '5', '--level', 'hard'], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 90_000,
  });
}

/** Throws (with `act`) round after round until the match is over; returns the final screen. */
async function playToEnd(app: PtySession, act: (round: number) => Promise<void>) {
  for (let round = 0; round < 60; round++) {
    const snap = await app.waitFor((s) => s.contains('your throw?') || VERDICT.test(s.text()) || MATCH_END.test(s.text()), { timeoutMs: 8000 });
    if (MATCH_END.test(snap.text())) return snap;
    // A throw during a reveal starts the next round; give the reveal its short minimum first. The last
    // round of a match says so a moment after its verdict.
    if (VERDICT.test(snap.text())) {
      await sleep(900);
      const later = await app.snapshot();
      if (MATCH_END.test(later.text())) return later;
    }
    await act(round);
    // The throw was taken: our side is locked in (or the count runs, or the match just ended).
    await app.waitFor((s) => !s.contains('your throw?') && !VERDICT.test(s.text()), { timeoutMs: 4000 });
  }
  throw new Error('the match did not end within 60 rounds');
}

describe.skipIf(!ptySupported())('engine Rock Paper Scissors under the harness', () => {
  it('throws with clicks, pauses, resumes and plays the match to its end (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40);
    try {
      const first = await app.waitForText('your throw?', { timeoutMs: 20_000 });
      expect(first.buffer).toBe('alternate');
      expect(first.contains('BOT')).toBe(true);
      const view = viewOf(120, 40);
      const buttons = rpsLayout(view.width, view.height).buttons;
      expect(buttons.length).toBe(3);
      const centre = (i: number) => ({ x: buttons[i]!.x + Math.floor(buttons[i]!.width / 2), y: buttons[i]!.y + Math.floor(buttons[i]!.height / 2) });
      // A click on Paper locks it in (the bot's throw stays hidden until the reveal).
      await app.click(centre(1).x, centre(1).y);
      await app.waitForText(/PAPER/, { timeoutMs: 3000 });
      await app.key('escape');
      const paused = await app.waitForText('Paused', { timeoutMs: 3000 });
      await sleep(600);
      const still = await app.snapshot();
      expect(still.text()).toBe(paused.text());
      await app.key('escape');
      await app.waitFor((s) => !s.contains('Paused'), { timeoutMs: 3000 });
      await app.waitForText(VERDICT, { timeoutMs: 8000 });
      const end = await playToEnd(app, async (round) => {
        const c = centre(round % 3);
        await app.click(c.x, c.y);
      });
      expect(end.text()).toMatch(MATCH_END);
      // A click anywhere off the buttons goes on to the next match.
      await sleep(900);
      await app.click(2, 2);
      await app.waitForText('your throw?', { timeoutMs: 4000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 120_000);

  it('plays a whole match by keys only and starts the next on Enter (Terminal.app 80×24)', async () => {
    const app = await play('terminal-app', 80, 24);
    try {
      await app.waitForText('your throw?', { timeoutMs: 20_000 });
      const end = await playToEnd(app, (round) => app.key(['r', 'p', 's'][round % 3]!));
      expect(end.text()).toMatch(MATCH_END);
      await sleep(900);
      await app.key('enter');
      await app.waitForText('your throw?', { timeoutMs: 4000 });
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
