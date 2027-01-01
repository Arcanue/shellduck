// End to end: Splash Arena from source (dev-play.ts) in a real pty. Four whole best-of-three
// matches, at the shortest round the game offers (20 seconds, then the tide):
//
//   Ghostty 120×40       one Easy bot      key releases: the hold scheme, pause, play again
//   Terminal.app 80×24   one Normal bot    no key releases: the latched scheme, Stop, the swap
//   Ghostty 200×60       three Hard bots   the setup card by keys, Classic
//   Terminal.app 80×24   three Normal bots the setup card and how-to by mouse, Party
//
// The player's duck swims a lane (so the control scheme is seen working), then gives each round
// away by dropping a seed where it stands: what is under test is the whole path through a match
// (cards, rounds, the tide, the match card, the terminal handed back), not the player's skill. The
// sessions run side by side: a match against three bots is two to five rounds of up to a minute.
//
// SPLASH_HARNESS_SHOTS=<folder> keeps every session's recording there, with marks (setup, play,
// paused, soaked, tide, round, match), for `node scripts/harness/shot.mjs <file> --at mark:<label>`.
// Skipped when there is no pty (no python3).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { playLayout } from '../../engine/app/layout.js';
import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions, type PtySession } from '../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../engine/testing/screen.js';
import { SPLASH_META } from './meta.js';
import { splashLayout } from './surface-layout.js';

type Profile = NonNullable<PtyOptions['profile']>;

const DEV_PLAY = join(REPO_ROOT, 'src', 'games', 'splash-arena', 'dev-play.ts');
const SHOTS = process.env['SPLASH_HARNESS_SHOTS'];
const homes: string[] = [];
afterAll(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

function play(name: string, profile: Profile, cols: number, rows: number, args: readonly string[], timeoutMs: number): Promise<PtySession> {
  const home = mkdtempSync(join(tmpdir(), 'sudocade-splash-home-'));
  homes.push(home);
  if (SHOTS !== undefined) mkdirSync(SHOTS, { recursive: true });
  return spawnPty([process.execPath, '--import', 'tsx', DEV_PLAY, ...args], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs,
    ...(SHOTS !== undefined ? { record: join(SHOTS, `${name}.ndjson`) } : {}),
  });
}

/** The panel's words for the time that runs: they come with the first tick of play, after the countdown. */
const RUNNING = /Tide in|Time left|Swim inwards!/;
const over = (s: ScreenSnapshot): boolean => s.contains('AGAIN');
const live = (s: ScreenSnapshot): boolean => RUNNING.test(s.text());
/** Whether the row of the card with `word` is the one in focus. */
const inFocus = (s: ScreenSnapshot, word: string): boolean => {
  const at = s.find(word);
  return at !== undefined && s.cells[at.y]?.[at.x]?.bold === true;
};

/**
 * Plays the match out from wherever it is. In each round the player's duck drops one seed where it
 * stands and stays on it; `inRound` runs first (the control checks of round 1). Returns the number
 * of rounds played, in how many of them the tide came in, and the match card.
 */
async function playOut(app: PtySession, inRound?: (round: number) => Promise<void>): Promise<{ rounds: number; tides: number; card: ScreenSnapshot }> {
  let tides = 0;
  for (let round = 1; round <= 12; round++) {
    const s = await app.waitFor((snap) => over(snap) || live(snap), { timeoutMs: 30_000, what: `round ${round} starts` });
    if (over(s)) return { rounds: round - 1, tides, card: s };
    if (round === 1) await app.mark('play');
    if (inRound !== undefined) await inRound(round);
    await app.key('space');
    if (round === 1) {
      await app.run('wait 1200ms');
      await app.mark('seed');
    }
    // 20 seconds of round, the tide over the whole pond in 36 more, the last second of grace.
    const tide = await app.waitFor((snap) => over(snap) || !live(snap) || snap.contains('Swim inwards!'), { timeoutMs: 100_000, what: `round ${round} ends or the tide comes` });
    if (!over(tide) && live(tide)) {
      tides++;
      if (tides === 1) {
        await app.run('wait 4s');
        await app.mark('tide');
      }
    }
    const end = await app.waitFor((snap) => over(snap) || !live(snap), { timeoutMs: 100_000, what: `round ${round} ends` });
    if (!over(end) && round === 1) await app.mark('round');
  }
  throw new Error('the match did not end in 12 rounds');
}

function expectMatchCard(card: ScreenSnapshot): void {
  expect(card.contains('AGAIN')).toBe(true);
  expect(card.contains('Setup')).toBe(true);
  // First to two: the winner's two marks are on the card (as a picture where it stands beside the pond).
  if (card.cols < 150) expect(card.contains('●●')).toBe(true);
}

async function quit(app: PtySession): Promise<void> {
  await app.key('q');
  const exit = await app.waitForExit({ timeoutMs: 8000 });
  expect(exit.code).toBe(0);
  expectRestored(app.recording);
  expectNoViolations(app.recording);
}

/** The screen rows where the lane down the pond's left side (its first column of cells) differs between two screens. */
function laneRows(a: ScreenSnapshot, b: ScreenSnapshot, cols: number, rows: number): number[] {
  const view = playLayout({ width: cols, height: rows }, 'collapsed', { width: SPLASH_META.minCols, height: SPLASH_META.minRows }).viewport;
  // Half-block pixels where the frame at the pond's corner is not drawn as a box.
  const glyphs = splashLayout(view.width, view.height, false);
  const boxed = a.cells[glyphs.pond.y]?.[glyphs.pond.x]?.chars === '╭';
  const lay = boxed ? glyphs : splashLayout(view.width, view.height, true);
  const x0 = lay.pond.x;
  const x1 = lay.pond.x + (lay.pixels ? lay.bank + lay.s : lay.frame + lay.cw);
  const out: number[] = [];
  for (let y = lay.pond.y; y < lay.pond.y + lay.pond.height; y++) {
    for (let x = x0; x < x1; x++) {
      const p = a.cells[y]?.[x];
      const q = b.cells[y]?.[x];
      if (p === undefined || q === undefined) continue;
      if (p.chars !== q.chars || p.inverse !== q.inverse || JSON.stringify(p.fg) !== JSON.stringify(q.fg) || JSON.stringify(p.bg) !== JSON.stringify(q.bg)) {
        out.push(y);
        break;
      }
    }
  }
  return out;
}

const lowest = (rows: readonly number[]): number => (rows.length === 0 ? -1 : Math.max(...rows));

async function after(app: PtySession, ms: number): Promise<ScreenSnapshot> {
  await app.run(`wait ${ms}ms`);
  return app.snapshot();
}

// Seed 12 with the setup card skipped: the lane down the left side of the first pond is open from
// the player's corner to the far bank (ten cells), so a duck can swim it for seconds.
const LANE = ['--seed', '12', '--quick', '--round-seconds', '20', '--rivals', '1'];

describe.skipIf(!ptySupported()).concurrent('Splash Arena under the harness: whole matches', () => {
  it('one Easy bot, with key releases (Ghostty 120×40): a held key swims, letting go stops; pause; the match; play again', async () => {
    const app = await play('ghostty-1-easy', 'ghostty', 120, 40, [...LANE, '--level', 'easy'], 150_000);
    try {
      const first = await app.waitForText('Round 1', { timeoutMs: 25_000 });
      expect(first.buffer).toBe('alternate');
      for (const word of ['You', 'Bot', 'Space', 'swim', 'drop a seed']) expect(first.contains(word), word).toBe(true);
      const { rounds, card } = await playOut(app, async (round) => {
        if (round !== 1) return;
        const a = await app.snapshot();
        await app.hold('down', 1000);
        const b = await after(app, 500);
        const c = await after(app, 600);
        // A second of holding is four cells at three ticks a cell; at 120×40 a cell is 3.5 rows.
        const swum = laneRows(a, b, 120, 40);
        expect(lowest(swum) - Math.min(...swum)).toBeGreaterThanOrEqual(7);
        // The key is up: the duck stays where it stopped.
        expect(laneRows(b, c, 120, 40)).toEqual([]);
        await app.key('p');
        const paused = await app.waitForText('Go on', { timeoutMs: 3000 });
        await app.mark('paused');
        expect(paused.contains('Hold to swim')).toBe(true);
        await app.key('p');
        await app.waitFor((s) => !s.contains('Go on') && live(s), { timeoutMs: 3000 });
      });
      await app.mark('match');
      expect(rounds).toBeGreaterThanOrEqual(2);
      expectMatchCard(card);
      // Play again, with the mouse: a new match starts at round 1. (The card takes no pick in its
      // first second, so that a press meant for the round does not start the next match.)
      const again = card.find('AGAIN');
      expect(again).toBeDefined();
      await app.run('wait 1300ms');
      await app.click(again!.x + 2, again!.y);
      await app.waitFor((s) => !over(s) && s.contains('Round 1'), { timeoutMs: 8000 });
      await quit(app);
    } finally {
      await app.close();
    }
  }, 180_000);

  it('one Normal bot, without key releases (Terminal.app 80×24): a tap keeps the duck swimming, X stops it; the swap; the match', async () => {
    const app = await play('terminal-app-1-normal', 'terminal-app', 80, 24, [...LANE, '--level', 'normal'], 150_000);
    try {
      await app.waitForText('Round 1', { timeoutMs: 25_000 });
      const { rounds, card } = await playOut(app, async (round) => {
        if (round !== 1) return;
        const a = await app.snapshot();
        await app.key('down');
        const b = await after(app, 400);
        const c = await after(app, 700);
        // One tap, no key held: it is still going seven tenths of a second later, further down.
        expect(laneRows(a, b, 80, 24).length).toBeGreaterThan(0);
        expect(lowest(laneRows(b, c, 80, 24))).toBeGreaterThan(lowest(laneRows(a, b, 80, 24)));
        await app.key('x');
        const d = await after(app, 500);
        const e = await after(app, 500);
        expect(laneRows(d, e, 80, 24)).toEqual([]);
        // The pause card names the scheme, and its third row swaps it (and back).
        await app.key('p');
        await app.waitForText('Tap to swim, X stops', { timeoutMs: 3000 });
        await app.mark('paused');
        // One row at a time: without key releases two presses inside one tick are one press.
        await app.key('down');
        await app.waitFor((s) => inFocus(s, 'Items'), { timeoutMs: 3000 });
        await app.key('down');
        await app.waitFor((s) => inFocus(s, 'Tap to swim'), { timeoutMs: 3000 });
        await app.key('space');
        await app.waitForText('Hold to swim', { timeoutMs: 3000 });
        await app.run('wait 250ms');
        await app.key('space');
        await app.waitForText('Tap to swim', { timeoutMs: 3000 });
        await app.key('p');
        await app.waitFor((s) => !s.contains('Go on') && live(s), { timeoutMs: 3000 });
      });
      await app.mark('match');
      expect(rounds).toBeGreaterThanOrEqual(2);
      expectMatchCard(card);
      // Play again, by key.
      await app.run('wait 1300ms');
      await app.key('enter');
      await app.waitFor((s) => !over(s) && s.contains('Round 1'), { timeoutMs: 8000 });
      await quit(app);
    } finally {
      await app.close();
    }
  }, 180_000);

  it('three Hard bots, Classic (Ghostty 200×60): the setup card by keys, the tide, the match card', async () => {
    const app = await play('ghostty-3-hard', 'ghostty', 200, 60, ['--seed', '7', '--level', 'hard', '--rivals', '3', '--round-seconds', '20'], 420_000);
    try {
      const setup = await app.waitForText('START', { timeoutMs: 25_000 });
      await app.mark('setup');
      expect(setup.buffer).toBe('alternate');
      expect(setup.text()).toMatch(/Rivals +‹ +3 +›/);
      expect(setup.text()).toMatch(/Bots +‹ +Hard +›/);
      expect(setup.text()).toMatch(/Mode +‹ +Classic +›/);
      expect(setup.text()).toMatch(/Rounds +‹ +Best of 3 +›/);
      // Up twice from Start is the Rounds row, Down the Pond row (the same key twice: a card that
      // sleeps between presses takes each). Right picks the next pond, Left the one before.
      await app.key('up');
      await app.waitForText(/Pond +← /, { timeoutMs: 3000 });
      await app.key('up');
      await app.waitForText(/Rounds +← /, { timeoutMs: 3000 });
      await app.key('down');
      await app.waitForText(/Pond +← /, { timeoutMs: 3000 });
      await app.key('right');
      const other = await app.waitFor((s) => /Pond +← +(?!Random)\S/.test(s.text()), { timeoutMs: 3000 });
      await app.key('right');
      await app.waitFor((s) => /Pond +← +(?!Random)\S/.test(s.text()) && /Pond +← [^→]+→/.exec(s.text())![0] !== /Pond +← [^→]+→/.exec(other.text())![0], { timeoutMs: 3000 });
      await app.key('left');
      await app.key('left');
      await app.waitForText(/Pond +← +Random +→/, { timeoutMs: 3000 });
      await app.key('down', 'enter');
      const first = await app.waitForText('Round 1', { timeoutMs: 5000 });
      for (const who of ['You', 'Bot 2', 'Bot 3', 'Bot 4']) expect(first.contains(who), who).toBe(true);
      // With the player out and bots left, the tide does not wait for the clock.
      const { rounds, tides, card } = await playOut(app);
      await app.mark('match');
      expect(tides).toBeGreaterThanOrEqual(1);
      expect(rounds).toBeGreaterThanOrEqual(2);
      expectMatchCard(card);
      await quit(app);
    } finally {
      await app.close();
    }
  }, 450_000);

  it('three Normal bots, Party (Terminal.app 80×24): the setup card and how to play by mouse, the duck comes back, the match card', async () => {
    const app = await play('terminal-app-3-normal-party', 'terminal-app', 80, 24, ['--seed', '9', '--level', 'normal', '--rivals', '3', '--mode', 'party', '--round-seconds', '20'], 420_000);
    try {
      const setup = await app.waitForText('START', { timeoutMs: 25_000 });
      await app.mark('setup');
      expect(setup.text()).toMatch(/Mode +‹ +Party +›/);
      // A click right of the middle of a value is the next choice, left of it the one before.
      const rounds3 = setup.find('Best of 3');
      const label = setup.find('Rounds');
      expect(rounds3).toBeDefined();
      expect(label).toBeDefined();
      await app.click(rounds3!.x + 8, rounds3!.y);
      await app.waitForText('Best of 5', { timeoutMs: 3000 });
      await app.click(label!.x + 1, label!.y);
      await app.waitForText('Best of 3', { timeoutMs: 3000 });
      const howTo = setup.find('Items');
      await app.click(howTo!.x + 2, howTo!.y);
      const help = await app.waitForText('BACK', { timeoutMs: 3000 });
      await app.mark('items');
      expect(help.contains('longer splash')).toBe(true);
      await app.click(howTo!.x + 2, howTo!.y);
      const back = await app.waitFor((s) => !s.contains('BACK') && s.contains('START'), { timeoutMs: 3000 });
      const start = back.find('START');
      await app.click(start!.x + 2, start!.y);
      await app.waitForText('Round 1', { timeoutMs: 5000 });
      let cameBack = false;
      const { rounds, card } = await playOut(app, async (round) => {
        if (round !== 1) return;
        // The seed it stands on soaks it: out for three seconds, then back in.
        await app.key('space');
        await app.waitForText(/back in \d/, { timeoutMs: 6000 });
        await app.mark('soaked');
        await app.waitFor((s) => over(s) || !live(s) || !/back in \d/.test(s.text()), { timeoutMs: 8000 });
        cameBack = true;
      });
      await app.mark('match');
      expect(cameBack).toBe(true);
      expect(rounds).toBeGreaterThanOrEqual(2);
      expectMatchCard(card);
      await quit(app);
    } finally {
      await app.close();
    }
  }, 450_000);
});
