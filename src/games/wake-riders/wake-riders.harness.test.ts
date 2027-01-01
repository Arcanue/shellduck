// End to end: Wake Riders from source (dev-play.ts) in a real pty.
//   - A whole match by key taps alone as Terminal.app at 80×24 (no key-release events, 256 colours):
//     setup card, countdown, race, pause, the host's menu with the active control scheme, a lost
//     round, the next round, the match-end card, a rematch, quit, and the terminal restored.
//   - Steering seen on the screen, without colour (riders are arrows and numbers there): Latch turns
//     on a tap, C switches to Cruise.
//   - The mouse on the cards, and a match won (the dev entry's autopilot rides for the player): the
//     same seed gives the same match, click timing or not.
// Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';
import { endCard, setupCard, type Hit } from './menu.js';
import { SETUP_POND, SETUP_RIVALS, SETUP_SKILL, SETUP_TARGET } from './module-input.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-wake-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, args: readonly string[] = [], env: Readonly<Record<string, string>> = {}) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'wake-riders', 'dev-play.ts'), ...args], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home, ...env },
    timeoutMs: 110_000,
  });
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The middle of a card control, in screen cells (the play view starts at the screen's corner). */
const middle = (hit: Hit): readonly [number, number] => [hit.x + (hit.width >> 1), hit.y];

describe.skipIf(!ptySupported())('Wake Riders under the harness', () => {
  it('plays a whole match by key taps alone on a terminal without key releases (Terminal.app 80×24)', async () => {
    const app = await play('terminal-app', 80, 24, ['--seed', '7']);
    try {
      const setup = await app.waitForText('First to', { timeoutMs: 25_000 });
      expect(setup.buffer).toBe('alternate');
      for (const word of ['Rivals', 'Skill', 'Pond', 'Start']) expect(setup.contains(word), word).toBe(true);
      // Up to the first row, one rival; down to the last, first to two; Enter starts.
      await app.key('up', 'up', 'up', 'up', 'left', 'down', 'down', 'down', 'left', 'enter');
      const count = await app.waitForText('Round 1:', { timeoutMs: 5000 });
      expect(count.contains(' YOU ')).toBe(true);
      expect(count.contains('Bot 1')).toBe(true);
      expect(count.contains('Bot 2')).toBe(false);
      expect(count.contains('to 2')).toBe(true);
      expect(count.contains(/steer +Space +boost/)).toBe(true);
      // Paused in the countdown, so that the match is the same on every computer: a rival that is just
      // choosing its way when the race is paused chooses again after it, and may choose differently.
      await app.key('p');
      const paused = await app.waitForText('Go on', { timeoutMs: 3000 });
      expect(paused.contains('steer')).toBe(true);
      // A person takes a moment before resuming. (Without key releases, the same key again within
      // a fraction of a second is how a held key looks, and the engine reads it as one.)
      await pause(800);
      await app.key('p');
      await app.waitFor((s) => !s.contains('Go on'), { timeoutMs: 3000, what: 'the game to resume' });
      // The race is on once the countdown card is gone.
      await app.waitFor((s) => !s.contains('Round 1:'), { timeoutMs: 6000, what: 'the countdown to end' });

      // The host's menu says how the player rides, in one line.
      await app.key('esc');
      const menu = await app.waitForText('to turn that way. Space boosts. C changes the controls.', { timeoutMs: 3000 });
      expect(menu.contains('Resume')).toBe(true);
      await app.key('esc');
      await app.waitFor((s) => !s.contains('Resume'), { timeoutMs: 3000, what: 'the menu to close' });

      // Nobody steers: the player rides on until something stops them, and the rival takes the round.
      const lost = await app.waitForText('Bot 1 takes round 1', { timeoutMs: 20_000 });
      expect(lost.contains(/You (hit|ran into|and Bot 1 collided)/)).toBe(true);
      await app.waitForText('Next round', { timeoutMs: 3000 });
      await app.key('space');
      await app.waitForText('Round 2:', { timeoutMs: 3000 });
      const over = await app.waitForText('Play again', { timeoutMs: 25_000 });
      expect(over.contains('Change setup')).toBe(true);
      // Two rounds to one: the pips of the rival are full, the player's empty.
      expect(over.contains(/Bot 1 +● ●/)).toBe(true);
      // Enter on "Play again": a new match with the same setup.
      await pause(900);
      await app.key('enter');
      const again = await app.waitForText('Round 1:', { timeoutMs: 5000 });
      expect(again.contains('Play again')).toBe(false);
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 120_000);

  it('steers by taps where riders are arrows and numbers, and C switches to Cruise (no colour, no key releases, 120×40)', async () => {
    const app = await play('terminal-app', 120, 40, ['--seed', '7'], { NO_COLOR: '1' });
    try {
      await app.waitForText('W A K E   R I D E R S', { timeoutMs: 25_000 });
      await app.key('enter');
      await app.waitForText('Round 1:', { timeoutMs: 5000 });
      // Open Water: the player starts on the left, heading right.
      const go = await app.waitFor((s) => !s.contains('Round 1:') && s.contains(/[▶>]1/), { timeoutMs: 6000, what: 'rider 1 heading right' });
      expect(go.contains('1 You 0')).toBe(true);
      await app.key('up');
      await app.waitFor((s) => s.contains(/[▲^]1/), { timeoutMs: 1200, what: 'rider 1 heading up after a tap' });
      await app.key('right');
      await app.waitFor((s) => s.contains(/[▶>]1/), { timeoutMs: 1200, what: 'rider 1 heading right again' });
      // P stops the race and lets it go on.
      await app.key('p');
      await app.waitForText('Go on', { timeoutMs: 3000 });
      await pause(800);
      await app.key('p');
      await app.waitFor((s) => !s.contains('Go on'), { timeoutMs: 3000, what: 'the race to go on' });
      // C cycles the scheme; the menu's help follows.
      await app.key('c');
      await app.key('esc');
      const menu = await app.waitForText('turn the rider left and right', { timeoutMs: 3000 });
      expect(menu.contains('to turn that way')).toBe(false);
      // The menu lists C: it works there too (back to Latch), and the help follows.
      await app.key('c');
      const back = await app.waitForText('to turn that way', { timeoutMs: 3000 });
      expect(back.contains('Resume')).toBe(true);
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('takes its setup from the mouse and plays a won match through to the end card (Ghostty 120×40)', async () => {
    // Seed 34: the hard autopilot takes both rounds from an easy rival on the Puddle in about 20 s.
    const app = await play('ghostty', 120, 40, ['--seed', '34', '--autopilot', 'hard']);
    try {
      await app.waitForText('First to', { timeoutMs: 25_000 });
      const card = setupCard(117, 39);
      const chip = (command: number): readonly [number, number] => middle(card.rows.flatMap((r) => r.chips).find((c) => c.command === command)!);
      await app.click(...chip(SETUP_RIVALS));
      await app.click(...chip(SETUP_SKILL));
      await app.click(...chip(SETUP_POND + 4));
      await app.click(...chip(SETUP_TARGET));
      await app.click(...middle(card.start));
      const count = await app.waitForText('Round 1: Puddle', { timeoutMs: 5000 });
      expect(count.contains('Bot 2')).toBe(false);
      await app.waitForText('You take round 1!', { timeoutMs: 40_000 });
      await app.waitForText('Round 2: Puddle', { timeoutMs: 8000 });
      const won = await app.waitForText('Play again', { timeoutMs: 40_000 });
      expect(won.contains(/You +● ●/)).toBe(true);
      // "Change setup" by mouse: back on the setup card, the choices kept.
      const end = endCard(117, 39);
      await pause(900);
      await app.click(...middle(end.setup));
      await app.waitForText('First to', { timeoutMs: 5000 });
      // The choices are kept: starting again is the Puddle again.
      await app.key('enter');
      await app.waitForText('Round 1: Puddle', { timeoutMs: 5000 });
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
