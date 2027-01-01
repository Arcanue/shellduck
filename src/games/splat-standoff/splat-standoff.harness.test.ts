// End to end: Splat Standoff from source (dev-play.ts; playGame seats a bot across the pond) in a
// real pty. Whole matches, best of three, are played to the final card by keys and by mouse, reading
// only what the screen shows; the first-launch drill is walked through; the planning timer is shown
// to stand still under the host's pause menu; q quits with the terminal restored.
//
// By default one match is played by keys (hard, Terminal.app 80×24) and one by mouse (easy, Ghostty
// 120×40). SPLAT_FULL=1 plays seven: every bot level by keys and by mouse, and one without colour
// (about three minutes). SPLAT_RECORD=<dir> also writes each match's recording there, marked `plan`,
// `reveal`, `set-card` and `match-card` (scripts/harness/screen.mjs <file> --at mark:<label> --png).
// Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions, type PtySession } from '../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../engine/testing/screen.js';
import { splatLayout } from './surface-layout.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-splat-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

type Level = 'easy' | 'normal' | 'hard';
type Profile = NonNullable<PtyOptions['profile']>;

const RECORD = process.env['SPLAT_RECORD'] ?? '';

function start(profile: Profile, cols: number, rows: number, level: Level, seed: number, extra: Readonly<Record<string, string>> = {}, name = ''): Promise<PtySession> {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'splat-standoff', 'dev-play.ts'), '--seed', String(seed), '--level', level], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home, ...extra },
    timeoutMs: 240_000,
    ...(RECORD !== '' && name !== '' ? { record: join(RECORD, `${name}.ndjson`) } : {}),
  });
}

/** The play view `sudocade play` gives the game: the window less the hint bar and the sidebar strip. */
const viewOf = (app: PtySession) => splatLayout(app.cols - 3, app.rows - 1);

interface Played {
  readonly rounds: number;
  readonly sets: readonly [number, number];
  readonly card: string;
}

/**
 * Plays from the first card to the match card, deciding from the screen alone: a start spot, then
 * every round Shoot at a spot the rival may be on (Reload when empty, Lob when charged, a step now
 * and then), locked in; reveals are skipped and set cards moved on. `how` picks keys or clicks.
 */
async function playMatch(app: PtySession, how: 'keys' | 'mouse'): Promise<Played> {
  const lay = viewOf(app);
  const centre = (i: number): number => lay.spotX[i]! + Math.floor(lay.spotW / 2);
  const button = (i: number): [number, number] => [lay.buttons[i]!.x + 1, lay.buttons[i]!.y];
  const farRow = lay.farBank.y + lay.farBank.height - 1;
  const nearRow = lay.nearBank.y;
  const pond: [number, number] = [2, lay.pond.y];
  const line = (s: ScreenSnapshot, row: number): string => s.lines[row] ?? '';
  const goOn = (): Promise<void> => (how === 'keys' ? app.key('enter') : app.click(...pond));
  const marked = new Set<string>();
  const markOnce = async (label: string): Promise<void> => {
    if (marked.has(label)) return;
    marked.add(label);
    await app.mark(label);
  };
  // The third round's plan, as drawn before it is locked (for the screenshots).
  const planShown = async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, 250));
    await markOnce('plan');
  };
  let rounds = 0;
  let turn = 0;
  let shots = 0;
  const deadline = Date.now() + 200_000;
  for (;;) {
    if (Date.now() > deadline) throw new Error(`the match did not finish:\n${(await app.snapshot()).text()}`);
    const s = await app.snapshot();
    if (/PLAY AGAIN|^.*\bPLAY\b/m.test(s.text())) {
      await markOnce('match-card');
      const sets = /Sets: You (\d), \S+ (\d)/.exec(s.text());
      return { rounds, sets: [Number(sets?.[1] ?? -1), Number(sets?.[2] ?? -1)], card: s.text() };
    }
    if (s.contains('Skip it')) {
      // The first-launch card: skip the drill.
      await app.key('x');
      await app.waitFor((n) => !n.contains('Skip it'), { timeoutMs: 10_000 });
      continue;
    }
    if (/NEXT SET/.test(s.text())) {
      await markOnce('set-card');
      // The card takes Enter or a click once it has been up for two thirds of a second: try until it goes.
      await goOn();
      await new Promise((r) => setTimeout(r, 150));
      continue;
    }
    const spots = s.contains('Last Feather') ? [1, 2, 3] : [0, 1, 2, 3, 4];
    if (s.contains('ick a start spot')) {
      const spot = spots[turn++ % spots.length]!;
      if (how === 'keys') await app.key(String(spot + 1), 'enter');
      else {
        await app.click(centre(spot), nearRow);
        await app.click(...button(4));
      }
      await app.waitFor((n) => !n.contains('ick a start spot'), { timeoutMs: 10_000 });
      continue;
    }
    const bank = (rect: { y: number; height: number }): string => s.lines.slice(rect.y, rect.y + rect.height).join('\n');
    if (s.contains('LOCK IN')) {
      // What a player sees: a `?` over each cover the rival may be behind (none once it is known), and the
      // pellets and the Charge left. The large panel shows those as icons, so there every shot is tried.
      const hud = line(s, lay.nearHud);
      const pellets = lay.big ? 3 - (shots % 4) : (hud.match(/●/g) ?? []).length;
      const charged = lay.big ? true : hud.includes('▲');
      const marks = lay.spotX.flatMap((x, i) => (s.lines.slice(lay.farBank.y, lay.farBank.y + lay.farBank.height).some((l) => l.slice(x, x + lay.spotW).includes('?')) ? [i] : []));
      const targets = marks.length > 0 ? marks.filter((i) => spots.includes(i)) : spots;
      const target = targets[(turn * 7 + rounds) % targets.length]!;
      turn++;
      // Every third round, step towards the middle first (a click on a neighbouring cover, or ↓ then an arrow).
      const at = Number(/◄ (\d) ►|< (\d) >/.exec(bank(lay.nearBank))?.[1] ?? 3) - 1;
      const step = turn % 3 === 0 ? (at < 2 ? 1 : at > 2 ? -1 : 0) : 0;
      const lob = charged && turn % 2 === 0;
      if (how === 'keys') {
        if (step !== 0) await app.key('down', step > 0 ? 'right' : 'left');
        if (pellets === 0) await app.key('r');
        else if (lob) await app.key('l', String(target + 1));
        else await app.key('f', String(target + 1));
        if (rounds === 2) await planShown();
        await app.key('enter');
      } else {
        if (step !== 0) await app.click(centre(at + step), nearRow);
        if (pellets === 0) await app.click(...button(2));
        else {
          if (lob) await app.click(...button(3));
          await app.click(centre(target), farRow);
        }
        if (rounds === 2) await planShown();
        await app.click(...button(4));
      }
      shots = pellets === 0 ? 0 : lob ? shots : shots + 1;
      // The plan is locked (or the round is already on show).
      await app.waitFor((n) => !n.contains('LOCK IN'), { timeoutMs: 10_000 });
      rounds++;
      continue;
    }
    if (/NEXT/.test(s.text()) && rounds >= 2) await markOnce('reveal');
    if (/NEXT|SKIP/.test(s.text())) {
      await goOn();
      await new Promise((r) => setTimeout(r, 40));
      continue;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
}

/** Presses Enter until `text` shows: the first Enter in a reveal skips its animation, the next moves on. */
async function enterUntil(app: PtySession, text: string | RegExp): Promise<ScreenSnapshot> {
  for (let i = 0; i < 12; i++) {
    await app.key('enter');
    try {
      return await app.waitForText(text, { timeoutMs: 700 });
    } catch {
      // Not there yet: press again.
    }
  }
  return app.waitForText(text, { timeoutMs: 2000 });
}

async function quit(app: PtySession): Promise<void> {
  await app.key('q');
  const exit = await app.waitForExit({ timeoutMs: 10_000 });
  expect(exit.code).toBe(0);
  expectRestored(app.recording);
}

const FULL = process.env['SPLAT_FULL'] !== undefined && process.env['SPLAT_FULL'] !== '';
// SPLAT_FULL=matrix (scripts/gate/new-games-splat.mts): every level by keys and by mouse at 80×24, 120×40 and 200×60.
const MATRIX = process.env['SPLAT_FULL'] === 'matrix';

describe.skipIf(!ptySupported())('Splat Standoff under the harness', () => {
  const matrixMatches: [Level, 'keys' | 'mouse', Profile, number, number, boolean?][] = (['easy', 'normal', 'hard'] as const).flatMap((level) =>
    (['keys', 'mouse'] as const).flatMap((how) =>
      ([[80, 24], [120, 40], [200, 60]] as const).map(([c, r]): [Level, 'keys' | 'mouse', Profile, number, number] => [level, how, c === 80 ? 'terminal-app' : 'ghostty', c, r]),
    ),
  );
  const matches: [Level, 'keys' | 'mouse', Profile, number, number, boolean?][] = MATRIX
    ? matrixMatches
    : FULL
    ? [
        ['easy', 'keys', 'ghostty', 80, 24],
        ['easy', 'mouse', 'ghostty', 120, 40],
        ['normal', 'keys', 'terminal-app', 80, 24],
        ['normal', 'mouse', 'ghostty', 200, 60],
        ['hard', 'keys', 'terminal-app', 80, 24],
        ['hard', 'mouse', 'ghostty', 120, 40],
        ['normal', 'keys', 'xterm-256', 80, 24, true],
      ]
    : [
        ['hard', 'keys', 'terminal-app', 80, 24],
        ['easy', 'mouse', 'ghostty', 120, 40],
      ];
  for (const [level, how, profile, cols, rows, mono] of matches) {
    const colour = mono === true ? ', no colour' : '';
    it(`plays a whole match (best of three) against ${level} by ${how} (${profile} ${cols}×${rows}${colour})`, async () => {
      const app = await start(profile, cols, rows, level, 11, mono === true ? { NO_COLOR: '1' } : {}, `${level}-${how}-${cols}x${rows}${mono === true ? '-mono' : ''}`);
      try {
        const first = await app.waitForText('Skip it', { timeoutMs: 30_000 });
        expect(first.buffer).toBe('alternate');
        // The buttons are where the layout says: clicks will land on them.
        const lay = viewOf(app);
        // Skip the first-launch drill: X by keys, a right-click by mouse (the card takes it after a third of a second).
        let planning: ScreenSnapshot | undefined;
        for (let i = 0; i < 20 && planning === undefined; i++) {
          if (how === 'keys') await app.key('x');
          else await app.click(Math.floor(cols / 2), Math.floor(rows / 2), { button: 'right' });
          planning = await app.waitForText('Pick a start spot', { timeoutMs: 500 }).catch(() => undefined);
        }
        if (planning === undefined) planning = await app.waitForText('Pick a start spot', { timeoutMs: 5_000 });
        const lock = lay.buttons[4]!;
        expect(planning.lines[lock.y + lock.height - 2]!.slice(lock.x, lock.x + lock.width)).toContain('LOCK IN');
        // The clock: a bar, then the seconds. (The bar's full blocks reach Terminal.app as blanks on a coloured ground.)
        expect(planning.lines[lay.header + (lay.headerRows >> 1)]).toMatch(profile === 'terminal-app' ? / {3}░* ?\d+s/ : /█ ?░* \d+s/);
        const played = await playMatch(app, how);
        // Best of three: somebody has two sets, the other at most one; it took real rounds.
        expect(Math.max(...played.sets), played.card).toBe(2);
        expect(Math.min(...played.sets), played.card).toBeLessThanOrEqual(1);
        expect(played.rounds).toBeGreaterThanOrEqual(6);
        await quit(app);
        expectNoViolations(app.recording);
      } finally {
        await app.close();
      }
    }, 260_000);
  }

  it('walks the first-launch drill with the real controls, then starts the match', async () => {
    const app = await start('ghostty', 100, 30, 'normal', 3);
    try {
      await app.waitForText('Plan in secret. Both act at once.', { timeoutMs: 30_000 });
      // The card takes Enter once it has been up for a third of a second (no skipping it by accident).
      await new Promise((r) => setTimeout(r, 700));
      await app.key('enter');
      await app.waitForText('Pick a spot to hide', { timeoutMs: 10_000 });
      await app.key('2', 'enter');
      await app.waitForText('Shoot: take aim', { timeoutMs: 10_000 });
      // The lesson wants a Shoot: locking the default Brace in is refused, and what it wants stays on screen.
      await app.key('enter');
      await app.waitForText('Not yet. Shoot: take aim', { timeoutMs: 5000 });
      await app.key('f', '4', 'enter');
      await app.waitForText('A Brace blocked it', { timeoutMs: 10_000 });
      await enterUntil(app, 'It is about to shoot');
      await app.key('b', 'enter');
      await app.waitForText(/Your Brace blocked the shot/, { timeoutMs: 10_000 });
      await enterUntil(app, 'You have a Charge');
      await app.key('l', '3', 'enter');
      await app.waitForText(/A Lob flies over cover/, { timeoutMs: 10_000 });
      await enterUntil(app, 'Start the match');
      await new Promise((r) => setTimeout(r, 700));
      await app.key('space');
      const match = await app.waitForText('Pick a start spot', { timeoutMs: 10_000 });
      expect(match.contains('Set 1')).toBe(true);
      // H opens the rules; Enter closes them.
      await app.key('h');
      await app.waitForText('HOW IT WORKS', { timeoutMs: 5000 });
      await app.key('enter');
      await app.waitFor((s) => !s.contains('HOW IT WORKS'), { timeoutMs: 5000 });
      await quit(app);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 120_000);

  it('the planning timer runs on the engine clock: it stands still under the pause menu', async () => {
    const app = await start('ghostty', 80, 24, 'normal', 5);
    try {
      await app.waitForText('Skip it', { timeoutMs: 30_000 });
      await app.key('x');
      const before = await app.waitForText(/\b1[45]s/, { timeoutMs: 10_000 });
      const left = Number(/(\d+)s\b/.exec(before.text())![1]);
      await app.key('esc');
      await app.waitForText('Paused', { timeoutMs: 5000 });
      await new Promise((r) => setTimeout(r, 3000));
      await app.key('esc');
      const after = await app.waitFor((s) => !s.contains('Paused') && /\d+s\b/.test(s.lines[0] ?? ''), { timeoutMs: 5000 });
      // Three seconds of pause cost no planning time (a second at most went by around it).
      expect(Number(/(\d+)s\b/.exec(after.lines[0] ?? '')![1])).toBeGreaterThanOrEqual(left - 1);
      // Unpaused, it runs out by itself: the duck is put on the middle spot and the round starts.
      await app.waitForText('round 1 of 8', { timeoutMs: 25_000 });
      await quit(app);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('plays without colour on a plain terminal: ASCII covers and ducks, the same words', async () => {
    const app = await spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'splat-standoff', 'dev-play.ts'), '--seed', '9'], {
      cols: 80,
      rows: 24,
      profile: 'terminal-app',
      cwd: REPO_ROOT,
      env: { SUDOCADE_HOME: home, HOME: home, NO_COLOR: '1' },
      timeoutMs: 60_000,
    });
    try {
      await app.waitForText('Skip it', { timeoutMs: 30_000 });
      await app.key('x');
      const place = await app.waitForText('Pick a start spot', { timeoutMs: 10_000 });
      expect(place.contains('[##]')).toBe(true);
      await app.key('3', 'enter');
      await app.waitForText('Your plan: stay on 3 and Brace', { timeoutMs: 10_000 });
      await app.key('f', '2');
      const aimed = await app.waitForText('Your plan: stay on 3 and Shoot at 2', { timeoutMs: 5000 });
      expect(aimed.contains('>[##]<')).toBe(true);
      expect(aimed.contains('(o)')).toBe(true);
      await app.key('enter');
      await app.waitForText(/You shot at 2/, { timeoutMs: 10_000 });
      await quit(app);
    } finally {
      await app.close();
    }
  }, 90_000);
});
