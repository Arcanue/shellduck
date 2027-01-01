// End to end: the engine Chess from source (dev-play.ts; playGame seats an easy bot as Black) in a
// real pty: the setup card starts the game, Esc pauses and resumes, typed moves play a whole game to
// checkmate against the bot, the mouse starts a game and moves a piece on a plain 80×24 terminal,
// and the menu's Quit leaves the terminal restored. Skipped when there is no pty (no python3).
//
// The bot is deterministic in the match seed and the position (no clock, no random source), so the
// test plans its own moves ahead of time on a headless match with the same seed and seats, then
// types them.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { createMatch } from '../../engine/game/match.js';
import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';
import { chess } from './engine.js';
import { parseSq } from './logic.js';
import { turnSeat } from './module-state.js';
import { cellRect, chessLayout, setupLayout } from './surface-layout.js';
import { glyphCol, glyphRow } from './surface-render.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-chess-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const SEED = 3;

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'chess', 'dev-play.ts'), '--seed', String(SEED), '--level', 'easy'], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 90_000,
  });
}

/** The moves (SAN, without check marks) White plays in the match dev-play will run: the top candidate each turn. */
function plan(): { sans: string[]; mated: boolean } {
  const match = createMatch({
    game: chess,
    seed: SEED,
    opts: {
      mode: 'vs-ai',
      seats: [
        { kind: 'local', name: 'You' },
        { kind: 'bot', name: 'Bot', level: 'easy' },
      ],
      viewport: { width: 117, height: 39 },
      options: {},
      perks: [],
    },
  });
  match.queue(0, { kind: 'start' });
  const sans: string[] = [];
  let planned = -1;
  for (let i = 0; i < 30 * 600 && match.state.phase !== 'over'; i++) {
    const st = match.state;
    if (st.phase === 'play' && turnSeat(st) === 0 && planned !== st.moves.length) {
      planned = st.moves.length;
      const best = chess.candidates!(st, 0)[0]!;
      if (best.input.kind === 'play') {
        const { from, to, promo } = best.input;
        const k = st.legal.findIndex((m) => (m & 63) === from && ((m >> 6) & 63) === to && ((m >> 12) & 7) === promo);
        sans.push(st.legalSan[k]!.replace(/[+#]$/, ''));
      }
      match.queue(0, best.input);
    }
    match.step();
  }
  return { sans, mated: match.state.reason === 'checkmate' && match.state.winner === 0 };
}

describe.skipIf(!ptySupported())('engine Chess under the harness', () => {
  it('starts, pauses and resumes, plays a whole game to mate by typed moves, and quits restored (Ghostty 120×40)', async () => {
    const { sans, mated } = plan();
    expect(mated).toBe(true);
    expect(sans.length).toBeGreaterThan(3);
    const app = await play('ghostty', 120, 40);
    try {
      const first = await app.waitForText('NEW GAME', { timeoutMs: 30_000 });
      expect(first.buffer).toBe('alternate');
      await app.key('enter');
      await app.waitForText('Your move', { timeoutMs: 5000 });
      // Pause and resume before the first move.
      await app.key('esc');
      await app.waitForText('Paused', { timeoutMs: 3000 });
      await app.key('esc');
      await app.waitFor((s) => !s.contains('Paused'), { timeoutMs: 3000 });
      for (const [k, san] of sans.entries()) {
        await app.waitForText('Your move', { timeoutMs: 10_000 });
        await app.type(san);
        await app.waitForText(`Enter plays ${san}`, { timeoutMs: 3000 });
        await app.key('enter');
        if (k === 0) await app.waitForText('Bot is thinking', { timeoutMs: 3000 });
        else await app.waitFor((s) => !s.contains('Your move'), { timeoutMs: 3000 });
      }
      await app.waitForText('Checkmate · You win', { timeoutMs: 10_000 });
      await app.waitForText('Enter: new game', { timeoutMs: 3000 });
      await app.key('enter');
      // Back on the setup card, which now keeps the score.
      await app.waitForText('GAME 2', { timeoutMs: 3000 });
      await app.waitForText('You 1 · Bot 0', { timeoutMs: 3000 });
      await app.key('esc');
      await app.waitForText('Quit', { timeoutMs: 3000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 150_000);

  it('starts with a click and moves with the mouse and the cursor on a plain 80×24 terminal (Terminal.app)', async () => {
    const app = await play('terminal-app', 80, 24);
    try {
      await app.waitForText('NEW GAME', { timeoutMs: 30_000 });
      // The game's view: the whole window but the collapsed sessions column and the hint row.
      const W = 77;
      const H = 23;
      const card = setupLayout(W, H);
      await app.click(card.start.x + 3, card.start.y);
      const ready = await app.waitForText('Your move', { timeoutMs: 5000 });
      const lay = chessLayout(W, H);
      // The board is where the layout says (rank 1 is labelled on the bottom row).
      expect(ready.lines[glyphRow(lay, 7)]![lay.rankX]).toBe('1');
      const at = (sq: string): [number, number] => {
        const r = cellRect(lay, parseSq(sq));
        return [glyphCol(lay, parseSq(sq) & 7), r.y + Math.floor(r.height / 2)];
      };
      await app.click(...at('g1'));
      await app.click(...at('f3'));
      await app.waitForText('Nf3', { timeoutMs: 3000 });
      await app.waitForText('Bot is thinking', { timeoutMs: 3000 });
      await app.waitForText('Your move', { timeoutMs: 10_000 });
      // The cursor stayed on f3 where the knight landed: over to e2, pick the pawn up, two squares
      // up, put it down.
      await app.key('left');
      await app.key('down');
      await app.key('enter');
      await app.key('up');
      await app.key('up');
      await app.key('enter');
      await app.waitForText(/2\.\s+e4/, { timeoutMs: 3000 });
      await app.key('esc');
      await app.waitForText('Quit', { timeoutMs: 3000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 90_000);
});
