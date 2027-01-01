// End to end: the engine Pond Push from source (dev-play.ts; playGame seats you and a bot) in a real
// pty. A full match against each bot level: by keys against easy (Ghostty 120×40), by mouse drags and
// the LOCK IN button against normal (Ghostty 120×40), by keys on a plain Terminal.app 80×24 against
// hard; then the next match starts and q quits with the terminal restored.
// Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';
import { pondLayout, toPixel } from './surface-layout.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-pond-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, level: string, planSeconds = 5) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'pond-push', 'dev-play.ts'), '--seed', '5', '--level', level, '--plan-seconds', String(planSeconds)], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 170_000,
  });
}

type App = Awaited<ReturnType<typeof play>>;
/** The button is there to press: the player has something to plan. */
const PLANNING = /LOCK IN/;
/** The result: who won is in pixel letters, the button says how to go on. */
const OVER = /Next match/;

/** Plays rounds with `act` until the result card shows; returns the rounds played. */
async function playMatch(app: App, act: (round: number) => Promise<void>): Promise<number> {
  for (let round = 0; round < 14; round++) {
    const s = await app.waitFor((snap) => PLANNING.test(snap.text()) || OVER.test(snap.text()), { timeoutMs: 20_000 });
    if (OVER.test(s.text())) return round;
    await act(round);
    await app.waitFor((snap) => !PLANNING.test(snap.text()), { timeoutMs: 8000 });
  }
  throw new Error('the match did not end in 14 rounds');
}

async function nextMatchAndQuit(app: App): Promise<void> {
  await app.run('wait 1200ms');
  await app.key('enter');
  await app.waitForText('LOCK IN', { timeoutMs: 5000 });
  await app.key('q');
  const exit = await app.waitForExit({ timeoutMs: 8000 });
  expect(exit.code).toBe(0);
  expectRestored(app.recording);
  expectNoViolations(app.recording);
}

describe.skipIf(!ptySupported())('engine Pond Push under the harness', () => {
  it('plays a full match by keys against the easy bot (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40, 'easy');
    try {
      const first = await app.waitForText('LOCK IN', { timeoutMs: 20_000 });
      expect(first.buffer).toBe('alternate');
      const rounds = await playMatch(app, async () => {
        // Every duck: full power, aimed a touch towards the middle, then lock in.
        for (let k = 0; k < 4; k++) {
          for (let p = 0; p < 5; p++) await app.key('up');
          await app.key('tab');
        }
        await app.key('enter');
        await app.waitFor((snap) => !snap.contains('LOCK IN'), { timeoutMs: 3000 });
      });
      expect(rounds).toBeGreaterThan(0);
      await nextMatchAndQuit(app);
    } finally {
      await app.close();
    }
  }, 180_000);

  it('plays a full match by mouse against the normal bot: drag each duck, click LOCK IN (Ghostty 120×40)', async () => {
    // Four drags one after another take a slow computer most of the usual five seconds.
    const app = await play('ghostty', 120, 40, 'normal', 20);
    try {
      await app.waitForText('LOCK IN', { timeoutMs: 20_000 });
      // The game's view is the window less the hint row and the sidebar strip: 118×39 at the origin.
      const lay = pondLayout(118, 39);
      const cell = (x: number, y: number) => {
        const p = toPixel(lay, x, y);
        return { col: Math.floor(p.px), row: Math.floor(p.py / 2) };
      };
      const rounds = await playMatch(app, async (round) => {
        if (round === 0) {
          // Seat 0 starts at x = −7.5, ducks at y = 3.9, 1.3, −1.3, −3.9: drag each 8 units east.
          for (const y of [3.9, 1.3, -1.3, -3.9]) {
            const from = cell(-7.5, y);
            const to = cell(0.5, y);
            await app.run(`drag ${from.col} ${from.row} ${to.col} ${to.row}`);
            await app.run('wait 80ms');
          }
          await app.waitForText(/push +▮▮▮▮▮/, { timeoutMs: 3000 });
          // A plain click on the first duck selects it and keeps its full push.
          const first = cell(-7.5, 3.9);
          await app.click(first.col, first.row);
          await app.run('wait 200ms');
          expect((await app.snapshot()).contains(/push +▮▮▮▮▮/)).toBe(true);
        }
        await app.click(lay.lock.x + 3, lay.lock.y + 1);
        // Locked: either still waiting for the bot, or (it had locked already) the reveal began, well
        // before the planning timer could have ended the round on its own.
        await app.waitFor((snap) => /LOCKED IN/.test(snap.text()) || !PLANNING.test(snap.text()), { timeoutMs: 1500 });
      });
      expect(rounds).toBeGreaterThan(0);
      // The result panel says how to go on (not the stale "Watch the slide").
      await app.waitForText('Next match', { timeoutMs: 5000 });
      await app.run('wait 1200ms');
      await app.click(lay.pond.x + 10, lay.pond.y + 3);
      await app.waitForText('LOCK IN', { timeoutMs: 5000 });
      await app.key('q');
      expect((await app.waitForExit({ timeoutMs: 8000 })).code).toBe(0);
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 180_000);

  it('plays a full match by keys against the hard bot on a plain 80×24 terminal (Terminal.app)', async () => {
    const app = await play('terminal-app', 80, 24, 'hard');
    try {
      await app.waitForText('LOCK IN', { timeoutMs: 20_000 });
      const rounds = await playMatch(app, async (round) => {
        if (round % 2 === 0) {
          await app.key('right');
          await app.key('up');
          await app.key('up');
        }
        await app.key('enter');
      });
      expect(rounds).toBeGreaterThan(0);
      await nextMatchAndQuit(app);
    } finally {
      await app.close();
    }
  }, 180_000);
});
