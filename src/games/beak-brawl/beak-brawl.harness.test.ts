// End to end: Beak Brawl from source (dev-play.ts) in a real pty.
// - As Ghostty at 120×40 (key releases, mouse): the mode menu, select by keys, a fight with held
//   keys that lands hits, pause, the controls card, quit with the terminal restored; then the same
//   screens by mouse alone.
// - As Terminal.app at 80×24 (no key releases): no couch mode on the menu (DECISIONS O5), the taps
//   scheme in help, and a whole best-of-three match against the Hard computer to the result screen.
// - With NO_COLOR: a fight with no colour on the wire.
// Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions, type PtySession } from '../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../engine/testing/screen.js';
import { menuLayout, selectLayout } from './layout.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-beak-brawl-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, args: readonly string[] = [], env: Readonly<Record<string, string>> = {}) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'beak-brawl', 'dev-play.ts'), '--seed', '7', ...args], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home, ...env },
    timeoutMs: 90_000,
  });
}

/** Lit cells of the two health bars (HUD row 1), left and right of the clock. */
function health(screen: ScreenSnapshot, cols: number): [number, number] {
  const line = screen.lines[1] ?? '';
  // The game's view is the window less the host's strip of three columns.
  const mid = (cols - 3) >> 1;
  const lit = (text: string): number => (text.match(/█/g) ?? []).length;
  return [lit(line.slice(0, mid)), lit(line.slice(mid))];
}

/** A fight is on a 120 × 40 screen: its two long health bars (that HUD has no words). */
const fighting = (s: ScreenSnapshot): boolean => health(s, 120)[0] > 30 && health(s, 120)[1] > 30;

async function quit(app: PtySession): Promise<void> {
  await app.key('q');
  const exit = await app.waitForExit({ timeoutMs: 8000 });
  expect(exit.code).toBe(0);
  expectRestored(app.recording);
  expectNoViolations(app.recording);
}

describe.skipIf(!ptySupported())('Beak Brawl under the harness', () => {
  it('Ghostty 120×40: menu, select by keys, a fight with held keys, pause, controls, quit with the terminal restored', async () => {
    const app = await play('ghostty', 120, 40);
    try {
      const menu = await app.waitForText('Versus CPU', { timeoutMs: 30_000 });
      expect(menu.buffer).toBe('alternate');
      // No couch mode (DECISIONS O5): one human per computer.
      expect(menu.contains('two players')).toBe(false);
      expect(menu.contains('Tactics')).toBe(true);
      await app.key('enter');
      const select = await app.waitForText('>Next', { timeoutMs: 5000 });
      for (const name of ['Quill', 'Bruna', 'Zip', 'Mandy']) expect(select.contains(name), name).toBe(true);
      // One choice at a time: Bruna, against Zip, on the roof, Easy.
      await app.key('right');
      await app.waitForText('A muscovy who', { timeoutMs: 3000 });
      await app.key('enter');
      await app.waitForText('Random', { timeoutMs: 3000 });
      await app.key('right', 'right', 'right');
      await app.key('enter');
      await app.waitForText('Mill Roof', { timeoutMs: 3000 });
      await app.key('right');
      await app.key('enter');
      await app.waitForText('>FIGHT!', { timeoutMs: 3000 });
      await app.key('left');
      await app.key('enter');
      const fight = await app.waitFor(fighting, { timeoutMs: 5000 });
      const [mine, theirs] = health(fight, 120);
      expect(mine).toBeGreaterThan(30);
      expect(theirs).toBe(mine);
      // Hold a direction to walk in, then press: the Easy computer's bar goes down.
      await app.run('wait 1800ms');
      let hurt = false;
      for (let i = 0; i < 40 && !hurt; i++) {
        await app.hold('d', 350);
        await app.key('f');
        await app.key('g');
        await app.key('f');
        hurt = health(await app.snapshot(), 120)[1] < theirs;
      }
      expect(hurt).toBe(true);
      await app.key('p');
      const paused = await app.waitForText('PAUSED', { timeoutMs: 3000 });
      expect(paused.contains('Leave the match')).toBe(true);
      // The clock (a picture in the first rows) stands still.
      const clock = (s: ScreenSnapshot): string => s.lines.slice(0, 6).join('\n');
      const before = clock(paused);
      await app.run('wait 1200ms');
      expect(clock(await app.snapshot())).toBe(before);
      await app.key('p');
      await app.waitFor((s) => !s.contains('PAUSED'), { timeoutMs: 3000 });
      await app.key('?');
      const help = await app.waitForText('CONTROLS: HOLD', { timeoutMs: 3000 });
      expect(help.contains('Hold a direction to walk')).toBe(true);
      expect(help.contains('Either side of the keyboard works.')).toBe(true);
      await app.run('wait 250ms');
      await app.key('?');
      await app.waitFor((s) => !s.contains('CONTROLS: HOLD'), { timeoutMs: 3000 });
      await quit(app);
    } finally {
      await app.close();
    }
  }, 120_000);

  it('Ghostty 120×40: everything by mouse, from the menu into a fight and out through the pause card', async () => {
    const app = await play('ghostty', 120, 40);
    try {
      await app.waitForText('Versus CPU', { timeoutMs: 30_000 });
      const menu = menuLayout(117, 39);
      await app.click(menu.items[0]!.x + 4, menu.items[0]!.y);
      await app.waitForText('>Next', { timeoutMs: 5000 });
      const middle = (spot: { x: number; y: number; w: number; h: number }): [number, number] => [spot.x + (spot.w >> 1), spot.y + (spot.h >> 1)];
      // A click chooses a tile, a click on the chosen tile goes on; the button at the right does too.
      await app.click(...middle(selectLayout(117, 39, 0).tiles[2]!));
      await app.waitForText('A teal that', { timeoutMs: 3000 });
      await app.click(...middle(selectLayout(117, 39, 0).tiles[2]!));
      await app.waitForText('Random', { timeoutMs: 3000 });
      await app.click(...middle(selectLayout(117, 39, 1).tiles[4]!));
      await app.click(...middle(selectLayout(117, 39, 1).start));
      await app.waitForText('Mill Roof', { timeoutMs: 3000 });
      await app.click(...middle(selectLayout(117, 39, 2).start));
      await app.waitForText('>FIGHT!', { timeoutMs: 3000 });
      await app.click(...middle(selectLayout(117, 39, 3).tiles[2]!));
      await app.click(...middle(selectLayout(117, 39, 3).start));
      await app.waitFor(fighting, { timeoutMs: 5000 });
      // The controls card opens from the pause card and closes on a click; Leave goes back to the menu.
      await app.key('p');
      await app.waitForText('PAUSED', { timeoutMs: 3000 });
      const paused = await app.snapshot();
      const row = (text: string): [number, number] => {
        const y = paused.lines.findIndex((line) => line.includes(text));
        return [paused.lines[y]!.indexOf(text) + 2, y];
      };
      await app.click(...row('Controls'));
      const help = await app.waitForText('[ Close ]', { timeoutMs: 3000 });
      const closeY = help.lines.findIndex((line) => line.includes('[ Close ]'));
      await app.click(help.lines[closeY]!.indexOf('[ Close ]') + 3, closeY);
      await app.waitFor((s) => !s.contains('[ Close ]') && s.contains('PAUSED'), { timeoutMs: 3000 });
      await app.click(...row('Leave the match'));
      await app.waitForText('Versus CPU', { timeoutMs: 3000 });
      await quit(app);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('Terminal.app 80×24: no couch mode, taps in help, and a whole match against Hard to the result', async () => {
    const app = await play('terminal-app', 80, 24);
    try {
      const menu = await app.waitForText('Versus CPU', { timeoutMs: 30_000 });
      expect(menu.contains('two players')).toBe(false);
      await app.key('?');
      const help = await app.waitForText('CONTROLS: TAPS', { timeoutMs: 3000 });
      expect(help.contains('every key is a tap')).toBe(true);
      expect(help.contains('tap Left or Right; the same key or Down stops')).toBe(true);
      // Without key releases two presses of one key closer than a human can tap count as one held key.
      await app.run('wait 250ms');
      await app.key('?');
      await app.waitFor((s) => !s.contains('CONTROLS: TAPS'), { timeoutMs: 3000 });
      await app.key('enter');
      await app.waitForText('>Next', { timeoutMs: 5000 });
      await app.run('wait 250ms');
      // One key at a time, at a human pace: this terminal cannot tell a second press from a held key.
      const tap = async (key: string): Promise<void> => {
        await app.key(key);
        await app.run('wait 160ms');
      };
      // From Easy, where a new player starts, to Hard.
      for (const key of ['enter', 'enter', 'enter', 'right', 'right']) await tap(key);
      const level = await app.waitForText('[Hard]', { timeoutMs: 3000 });
      expect(level.contains('>FIGHT!')).toBe(true);
      await tap('enter');
      const fight = await app.waitForText('YOU QUILL', { timeoutMs: 5000 });
      expect(fight.lines[0]).toMatch(/BREAD 0/);
      // Taps: one tap starts the walk, the next stops it; a tap of Brace now and then. The Hard
      // computer wins both rounds against this, and the match ends on the result screen.
      let rounds = 0;
      for (let i = 0; i < 400; i++) {
        const screen = await app.snapshot();
        if (screen.contains('Rematch')) break;
        const won = ((screen.lines[0] ?? '').slice(40).match(/●/g) ?? []).length;
        rounds = Math.max(rounds, won);
        await app.key(i % 5 === 0 ? 'a' : 't');
        await app.run('wait 150ms');
      }
      const result = await app.waitForText('Rematch', { timeoutMs: 20_000 });
      expect(rounds).toBe(2);
      for (const text of ['Change fighters', 'Mode menu', 'Rounds', 'Best combo', 'You', 'CPU']) expect(result.contains(text), text).toBe(true);
      expect(result.lines.some((line) => /\b0\s+Rounds\s+2\b/.test(line))).toBe(true);
      await quit(app);
    } finally {
      await app.close();
    }
  }, 150_000);

  it('NO_COLOR at 80×24: the fight is drawn, and nothing on the wire sets a colour', async () => {
    const app = await play('ghostty', 80, 24, ['--start', 'fight', '--fighter', 'mandy', '--foe', 'bruna'], { NO_COLOR: '1' });
    try {
      const fight = await app.waitForText('YOU MANDY', { timeoutMs: 30_000 });
      expect(fight.contains('CPU BRUNA')).toBe(true);
      await app.run('wait 2500ms');
      const screen = await app.snapshot();
      const picture = screen.lines.slice(2, 22).join('');
      expect((picture.match(/[▀▄█]/g) ?? []).length).toBeGreaterThan(80);
      const text = new TextDecoder().decode(app.output());
      expect(text).not.toMatch(/\x1b\[[0-9;:]*[34]8[;:][25][;:]/);
      expect(text).not.toMatch(/\x1b\[(?:[0-9;]*;)?(?:3[0-7]|4[0-7]|9[0-7]|10[0-7])m/);
      await quit(app);
    } finally {
      await app.close();
    }
  }, 90_000);
});
