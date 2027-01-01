// The classic games as the hub runs them (`sudocade classic <id>` with SUDOCADE_CLASSIC=1, the hub's
// hand-over, src/hub/classic/runner.ts), from source under the pty harness, next to the same games
// run straight from the legacy CLI.
//
// In the hub (CL-01, CL-02 / DEC-5) a classic game runs alone: no legacy header (logo, LV, XP), no
// "Claude is done" alerts, no instance registration, no XP strip, and no real-model opponent. The
// local engine is called "Bot" everywhere. Run straight from the legacy CLI, the real-model card
// stays (labelled REAL CLAUDE, opt-in) when a `claude` command is on PATH.
//
// A stand-in `claude` is put first on PATH (so the real-model card would show if hub mode did not
// hide it); it only records that it ran, and the tests check that it never did. No tokens are spent.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectRestored } from '../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../engine/testing/paths.js';
import { spawnPty, type PtySession } from '../engine/testing/pty.js';
import type { ScreenSnapshot } from '../engine/testing/screen.js';

const MAIN = join(REPO_ROOT, 'src', 'main.ts');
const CLI = join(REPO_ROOT, 'src', 'cli.tsx');
const root = mkdtempSync(join(tmpdir(), 'sudocade-classic-hubmode-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// A `claude` that only leaves a mark: it must never run.
const bin = join(root, 'bin');
const ranMarker = join(root, 'claude-ran');
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho ran >> '${ranMarker}'\nexit 1\n`);
chmodSync(join(bin, 'claude'), 0o755);

let homes = 0;
/** A fresh HOME / CLAUDE_GAME_HOME / SUDOCADE_HOME (bell and desktop notifications off). */
function freshHome(): { env: Record<string, string>; gameHome: string; raiseAlert: () => void } {
  const home = join(root, `home-${homes++}`);
  const gameHome = join(home, '.claude-game');
  mkdirSync(join(gameHome, 'sessions'), { recursive: true });
  // No real notification may pop up while the tests run.
  writeFileSync(join(gameHome, 'config.json'), JSON.stringify({ bell: false, desktopNotify: false }));
  return {
    gameHome,
    // An old-hooks session that starts waiting on you: the legacy CLI's poll raises its alert.
    raiseAlert: () => {
      const now = Date.now();
      writeFileSync(
        join(gameHome, 'sessions', 'waiting.json'),
        JSON.stringify({ sessionId: 'waiting', state: 'attention', project: 'demo', cwd: home, startedAt: now, updatedAt: now, message: 'Claude needs your permission' }),
      );
    },
    env: {
      HOME: home,
      CLAUDE_GAME_HOME: gameHome,
      SUDOCADE_HOME: join(home, '.sudocade'),
      SUDOCADE_NO_WINDOWS: '1',
      PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Text that must never be on screen in a hub-run classic game. */
function expectHubClean(s: ScreenSnapshot, where: string): void {
  const text = s.lines.join('\n');
  expect(text, `${where}: names Claude\n${text}`).not.toMatch(/claude/i);
  expect(text, `${where}: legacy product name`).not.toMatch(/claude-game|claude game/i);
  expect(text, `${where}: legacy level badge`).not.toContain('LV ');
  expect(text, `${where}: XP`).not.toMatch(/\bXP\b/);
  expect(text, `${where}: session alert`).not.toContain('needs your input');
}

async function hubGame(id: string, home: Record<string, string>): Promise<PtySession> {
  return spawnPty([process.execPath, '--import', 'tsx', MAIN, 'classic', id], {
    cols: 100,
    rows: 34,
    profile: 'ghostty',
    cwd: REPO_ROOT,
    env: { ...home, SUDOCADE_CLASSIC: '1' },
    timeoutMs: 40_000,
  });
}

/** Each versus game: what to press after the opponent screen, and what shows when play starts. */
interface VersusGame {
  readonly id: string;
  readonly select: string;
  readonly steps: ReadonlyArray<{ keys: string[]; ready: string }>;
  /**
   * A first move that hands the turn to the opponent, and what its "thinking" banner must read.
   * The banner is on screen for under a second and only on the opponent's turn, so a check of the
   * idle board never sees it: the classic Tic-Tac-Toe said 'CLAUDE IS THINKING' there for the
   * built-in bot long after every other screen said "Bot" (CL-02).
   */
  readonly think?: { readonly keys: string[]; readonly banner: RegExp };
}

/** Any "thinking" banner, whoever it names: what the check waits for before it reads the name. */
const THINKING = /IS THINKING|THINKS/;

const VERSUS: ReadonlyArray<VersusGame> = [
  { id: 'chess', select: 'to face Bot', steps: [{ keys: ['enter'], ready: 'White' }, { keys: ['enter'], ready: 'YOUR MOVE' }] },
  {
    id: 'four-in-a-row',
    select: 'to face Bot',
    steps: [{ keys: ['enter'], ready: 'YOUR TURN' }],
    think: { keys: ['enter'], banner: /BOT (IS THINKING|THINKS)/ },
  },
  // The hub runs the engine Tic-Tac-Toe; the classic one is still reachable (`sudocade classic
  // tic-tac-toe`, an old hook) and its scoreboard said '◯ CLAUDE' for the built-in bot (CL-02).
  {
    id: 'tic-tac-toe',
    select: 'to face Bot',
    steps: [{ keys: ['enter'], ready: 'YOUR TURN' }],
    think: { keys: ['enter'], banner: /BOT IS THINKING/ },
  },
  { id: 'rps', select: 'CHOOSE YOUR OPPONENT', steps: [{ keys: ['enter'], ready: 'BOT' }] },
  {
    id: 'hangman',
    select: 'CHOOSE YOUR OPPONENT',
    steps: [
      { keys: ['enter'], ready: 'BOT GUESSES' },
      { keys: ['down', 'enter'], ready: 'pick your word' },
    ],
  },
];

describe.skipIf(!ptySupported())('classic games run by the hub (SUDOCADE_CLASSIC=1)', () => {
  for (const game of VERSUS) {
    it(`${game.id}: no legacy header, alerts or XP, no real-model card, and the opponent is "Bot"`, async () => {
      const { env, gameHome, raiseAlert } = freshHome();
      const app = await hubGame(game.id, env);
      try {
        const select = await app.waitForText(game.select, { timeoutMs: 25_000 });
        expectHubClean(select, `${game.id} opponent screen`);
        // A session that needs you: the legacy poll would show it within 500 ms. Not in the hub.
        raiseAlert();
        // Ink attaches its key listener after the first frame: let it settle before typing.
        await sleep(600);
        expect(select.contains('REAL CLAUDE')).toBe(false);
        expect(select.contains('LOCAL ENGINE')).toBe(true);
        // The legacy header's logo is not drawn above the game.
        expect(select.lines[0]).not.toContain('sudocade');
        for (const step of game.steps) {
          for (const k of step.keys) await app.key(k);
          const s = await app.waitForText(step.ready, { timeoutMs: 10_000 });
          expectHubClean(s, `${game.id} after ${step.keys.join('+')}`);
          // The next screen's key listener attaches after its first frame too: a key sent the
          // moment its text shows was lost once in four full-suite runs (chess, the colour screen).
          await sleep(400);
        }
        // Well past two of the legacy CLI's 500 ms polls since the session started waiting.
        await sleep(1500);
        const playing = await app.snapshot();
        expectHubClean(playing, `${game.id} playing`);
        expect(playing.contains('Bot') || playing.contains('BOT')).toBe(true);
        if (game.think) {
          // The opponent's turn: its banner names the bot, and nothing on that screen says Claude.
          for (const k of game.think.keys) await app.key(k);
          const thinking = await app.waitForText(THINKING, { timeoutMs: 10_000 });
          const text = thinking.lines.join('\n');
          expect(text, `${game.id}: the thinking banner\n${text}`).toMatch(game.think.banner);
          expectHubClean(thinking, `${game.id} while the bot thinks`);
        }
        // No instance registration (the hub owns the window) and no session polling.
        expect(existsSync(join(gameHome, 'instances')) ? readdirSync(join(gameHome, 'instances')) : []).toEqual([]);
        await app.signal('TERM');
        await app.waitForExit({ timeoutMs: 5000 });
        expectRestored(app.recording);
      } finally {
        await app.close();
      }
      expect(existsSync(ranMarker)).toBe(false);
    }, 60_000);
  }
});

describe.skipIf(!ptySupported())('the same games straight from the legacy CLI', () => {
  it('keeps the labelled real-model opt-in, the header and the alerts', async () => {
    const { env, gameHome, raiseAlert } = freshHome();
    const app = await spawnPty([process.execPath, '--import', 'tsx', CLI, 'chess'], {
      cols: 110,
      rows: 36,
      profile: 'ghostty',
      cwd: REPO_ROOT,
      env,
      timeoutMs: 40_000,
    });
    try {
      const select = await app.waitForText('REAL CLAUDE', { timeoutMs: 25_000 });
      expect(select.contains('LOCAL ENGINE')).toBe(true);
      expect(select.contains('sudocade')).toBe(true);
      // The local engine is still called Bot here; only the real model is Claude.
      expect(select.contains('to face Bot (normal)')).toBe(true);
      expect(select.lines.join('\n')).not.toMatch(/claude-game/i);
      expect(readdirSync(join(gameHome, 'instances')).length).toBe(1);
      // The old hooks' alerts still work here.
      raiseAlert();
      const alert = await app.waitForText('needs your input', { timeoutMs: 10_000 });
      expect(alert.contains('demo')).toBe(true);
      await sleep(300);
      await app.key('c');
      await app.waitForText('REAL CLAUDE', { timeoutMs: 10_000 });
      await app.signal('TERM');
      await app.waitForExit({ timeoutMs: 5000 });
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
    expect(existsSync(ranMarker)).toBe(false);
  }, 60_000);
});
