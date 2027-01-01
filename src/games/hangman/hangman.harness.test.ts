// End to end: the engine Hangman from source (dev-play.ts; playGame seats you guessing and a bot
// setting the word) in a real pty. Ghostty 120×40: Esc pauses and resumes, letters are clicked on the
// on-screen keyboard and typed, the round is played to its end, Enter starts round 2, and Esc then
// q quit with the terminal restored. Terminal.app 80×24: Tab swaps the roles before the first guess,
// a digit picks a word and the bot guesses it. Skipped when there is no pty (no python3).
//
// The bot is deterministic in the match seed (no clocks: it draws nothing while it thinks), so the
// test plans its letters ahead of time on a headless match with the same seed and seats.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { createMatch } from '../../engine/game/match.js';
import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';
import { hangman } from './engine.js';
import { hmLayout } from './surface-layout.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-hm-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const SEED = 7;
/** dev-play's collapsed sessions strip takes three columns; the hint bar takes the last row. */
const viewOf = (cols: number, rows: number) => ({ width: cols - 3, height: rows - 1 });

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'hangman', 'dev-play.ts'), '--seed', String(SEED), '--level', 'normal'], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 60_000,
  });
}

/** The letters the local guesser plays (the likeliest each turn) in the match dev-play will run. */
function plan(): { letters: string[]; outcome: RegExp } {
  const match = createMatch({
    game: hangman,
    seed: SEED,
    opts: {
      mode: 'vs-ai',
      seats: [
        { kind: 'local', name: 'You' },
        { kind: 'bot', name: 'Bot', level: 'normal' },
      ],
      viewport: { width: 117, height: 39 },
      options: {},
      perks: [],
    },
  });
  const letters: string[] = [];
  for (let i = 0; i < 30 * 120 && match.state.phase !== 'over'; i++) {
    if (match.state.phase === 'guess' && match.state.guesser === 0) {
      const best = hangman.candidates!(match.state, 0)[0]!;
      if (best.input.kind === 'guess') letters.push(best.input.letter);
      match.queue(0, best.input);
    }
    match.step();
  }
  return { letters, outcome: match.state.winner === 0 ? /Solved! \+\d+/ : /Splash! \+\d+ for Bot/ };
}

describe.skipIf(!ptySupported())('engine Hangman under the harness', () => {
  it('pauses and resumes, guesses by clicks and keys, plays the round out, starts round 2 and quits restored (Ghostty 120×40)', async () => {
    const { letters, outcome } = plan();
    expect(letters.length).toBeGreaterThan(3);
    const app = await play('ghostty', 120, 40);
    try {
      const first = await app.waitForText('Type a letter', { timeoutMs: 20_000 });
      expect(first.buffer).toBe('alternate');
      expect(first.contains('You  0')).toBe(true);
      // Pause and resume before the first guess.
      await app.key('esc');
      await app.waitForText('Paused', { timeoutMs: 3000 });
      await app.key('esc');
      await app.waitFor((s) => !s.contains('Paused'), { timeoutMs: 3000 });
      const view = viewOf(120, 40);
      const lay = hmLayout(view.width, view.height);
      for (const [k, letter] of letters.entries()) {
        // Every other letter is a click on its key of the on-screen keyboard.
        if (k % 2 === 0) {
          const r = lay.keys[letter.charCodeAt(0) - 97]!;
          await app.click(r.x + Math.floor(r.width / 2), r.y + Math.floor(r.height / 2));
        } else await app.key(letter);
        const ch = letter.toUpperCase();
        await app.waitFor((s) => s.contains(`${ch} is in the word`) || s.contains(`No ${ch}`) || outcome.test(s.text()), { timeoutMs: 8000 });
      }
      await app.waitForText(outcome, { timeoutMs: 8000 });
      await app.waitForText('Next round', { timeoutMs: 5000 });
      await app.key('enter');
      await app.waitForText('Bot is choosing a word', { timeoutMs: 3000 });
      await app.key('esc');
      await app.waitForText('Paused', { timeoutMs: 3000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('swaps roles with Tab, picks a word with a digit, and the bot guesses it (Terminal.app 80×24)', async () => {
    const app = await play('terminal-app', 80, 24);
    try {
      await app.waitForText('Type a letter', { timeoutMs: 20_000 });
      await app.key('tab');
      await app.waitForText('Pick a word', { timeoutMs: 3000 });
      await app.key('2');
      await app.waitForText('Bot is guessing', { timeoutMs: 3000 });
      await app.key('esc');
      await app.waitForText('Paused', { timeoutMs: 3000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);
});
