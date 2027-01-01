// End to end: the engine Four in a Row from source (dev-play.ts; playGame seats the bot as plum) in
// a real pty: digits and arrows drop, the bot answers, Esc pauses and resumes, the round is played to
// its end, and q quits with the terminal restored. Skipped when there is no pty (no python3).
//
// The bot is deterministic in the match seed and the position (no clocks), so the test plans its
// own moves ahead of time on a headless match with the same seed and seats, then types them.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { createMatch } from '../../engine/game/match.js';
import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';
import { fourInARow } from './engine.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-fiar-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const SEED = 3;

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'four-in-a-row', 'dev-play.ts'), '--seed', String(SEED), '--level', 'easy'], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 60_000,
  });
}

/** The columns the local seat plays (the engine's best each turn) in the match dev-play will run. */
function plan(): { cols: number[]; outcome: string } {
  const match = createMatch({
    game: fourInARow,
    seed: SEED,
    opts: {
      mode: 'vs-ai',
      seats: [
        { kind: 'local', name: 'You' },
        { kind: 'bot', name: 'Bot', level: 'easy' },
      ],
      viewport: { width: 120, height: 39 },
      options: {},
      perks: [],
    },
  });
  const cols: number[] = [];
  for (let i = 0; i < 30 * 120 && match.state.phase === 'play'; i++) {
    if (match.state.turn === 0) {
      const best = fourInARow.candidates!(match.state, 0)[0]!;
      if (best.input.kind === 'drop') cols.push(best.input.col);
      match.queue(0, best.input);
    }
    match.step();
  }
  const st = match.state;
  return { cols, outcome: st.winner === 0 ? 'You win!' : st.winner === 1 ? 'wins' : 'Draw' };
}

describe.skipIf(!ptySupported())('engine Four in a Row under the harness', () => {
  it('drops, the bot answers, pauses and resumes, plays the round out, and quits restored (Ghostty 120×40)', async () => {
    const { cols, outcome } = plan();
    expect(cols.length).toBeGreaterThan(3);
    const app = await play('ghostty', 120, 40);
    try {
      const first = await app.waitForText('Your move', { timeoutMs: 20_000 });
      expect(first.buffer).toBe('alternate');
      expect(first.contains('You  0')).toBe(true);
      // Pause and resume before the first move.
      await app.key('esc');
      await app.waitForText('Paused', { timeoutMs: 3000 });
      await app.key('esc');
      await app.waitFor((s) => !s.contains('Paused'), { timeoutMs: 3000 });
      for (const [k, col] of cols.entries()) {
        await app.waitForText('Your move', { timeoutMs: 8000 });
        await app.key(String(col + 1));
        if (k === 0) await app.waitForText('Bot is thinking', { timeoutMs: 3000 });
        else await app.waitFor((s) => !s.contains('Your move'), { timeoutMs: 3000 });
      }
      await app.waitForText(outcome, { timeoutMs: 8000 });
      // The next-round hint shows once Enter is taken.
      await app.waitForText('Enter: next round', { timeoutMs: 3000 });
      await app.key('enter');
      await app.waitFor((s) => !s.contains(outcome) && (s.contains('Your move') || s.contains('is thinking')), { timeoutMs: 3000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 90_000);

  it('plays on a plain 80×24 terminal with arrows and Enter (Terminal.app)', async () => {
    const app = await play('terminal-app', 80, 24);
    try {
      await app.waitForText('Your move', { timeoutMs: 20_000 });
      await app.key('left');
      await app.key('left');
      await app.key('enter');
      await app.waitForText('Bot is thinking', { timeoutMs: 3000 });
      await app.waitForText('Your move', { timeoutMs: 5000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);
});
