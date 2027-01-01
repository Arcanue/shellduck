// End to end: Quack Bluff from source (dev-play.ts) in a real pty, against 1, 3 and 5 bots at each
// level: keys and the mouse (clicks on the wheel and buttons, the scroll wheel on the quantity) bid,
// the bots answer, Bluff! reveals and counts, the verdict lands, and q quits with the terminal
// restored. Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { qbLayout } from './layout.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-qb-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const MY_TURN = /Your turn: (open the bidding|raise, or call Bluff!)/;
const VERDICT = /the bid holds|a bluff!|Exactly \d|found, not/;
/** What the table says when a match ends ("Reed wins the match!", "You win the match!"). */
const MATCH_OVER = /wins the match!|You win the match!/;

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, args: readonly string[]) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'quack-bluff', 'dev-play.ts'), ...args], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 280_000,
  });
}

type App = Awaited<ReturnType<typeof play>>;

/**
 * Waits for my turn; on an opening, bids the wheel's pick, else calls (or bids, every other time).
 * Returns true when the match ended (my last die lost, or the last opponent out).
 */
async function takeTurns(app: App, turns: number, how: 'keys' | 'mouse'): Promise<boolean> {
  for (let t = 0; t < turns; t++) {
    const s = await app.waitFor((x) => MY_TURN.test(x.text()) || MATCH_OVER.test(x.text()), { timeoutMs: 30_000, what: 'my turn' });
    if (MATCH_OVER.test(s.text())) return true;
    const opening = s.contains('open the bidding');
    if (how === 'keys') {
      if (opening) await app.key('up', 'enter');
      else await app.key('b');
    } else {
      const target = opening ? s.find('BID') : (s.find('BLUFF!') ?? s.find('BLUFF'));
      expect(target, 'button on screen').toBeDefined();
      await app.click(target!.x + 1, target!.y);
    }
    if (!opening) {
      const v = await app.waitFor((x) => VERDICT.test(x.text()) || MATCH_OVER.test(x.text()), { timeoutMs: 15_000, what: 'the verdict' });
      if (MATCH_OVER.test(v.text())) return true;
      await app.key('enter');
    }
  }
  return false;
}

describe.skipIf(!ptySupported())('Quack Bluff under the harness', () => {
  it('plays by keys against 3 normal bots: bid, Bluff!, count, verdict, next round (Ghostty 120×40)', async () => {
    const app = await play('ghostty', 120, 40, ['--seed', '5', '--bots', '3', '--level', 'normal']);
    try {
      const first = await app.waitForText(MY_TURN, { timeoutMs: 25_000 });
      expect(first.buffer).toBe('alternate');
      expect(first.contains('Reed') || first.contains('Bramble') || first.contains('Nettle') || first.contains('Dotty') || first.contains('Flapjack') || first.contains('Marbles')).toBe(true);
      // Pick 3 × 4 with keys: digits set the face, arrows the quantity.
      await app.key('4', 'up', 'up');
      await app.waitForText(/BID 3×4/, { timeoutMs: 3000 });
      await app.key('enter');
      await app.waitForText(/Three 4s, bid by You|bid by (?!You)/, { timeoutMs: 15_000 });
      await takeTurns(app, 2, 'keys');
      const after = await app.snapshot();
      expect(after.contains('Round 2') || after.contains('Round 3') || MATCH_OVER.test(after.text())).toBe(true);
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 120_000);

  it('plays by mouse against 5 hard bots: scroll the quantity, click BID, click BLUFF! (Ghostty 160×48)', async () => {
    const app = await play('ghostty', 160, 48, ['--seed', '9', '--bots', '5', '--level', 'hard']);
    try {
      let s = await app.waitForText(MY_TURN, { timeoutMs: 40_000 });
      // Scroll up twice on the quantity, then click BID (or BLUFF! when there is a bid to doubt).
      const QTY = /BID (\d+)×/;
      const qty = qbLayout(157, 47, 6, 0).wheel!.qty;
      const before = QTY.exec(s.text())![1]!;
      await app.run(`scroll up ${qty.x + 1} ${qty.y + 2}`);
      await app.run(`scroll up ${qty.x + 1} ${qty.y + 2}`);
      s = await app.waitFor((x) => Number(QTY.exec(x.text())?.[1]) === Number(before) + 2, { timeoutMs: 3000, what: 'quantity scrolled' });
      await takeTurns(app, 2, 'mouse');
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 120_000);

  it('plays a heads-up match against 1 easy bot to its end on a plain 80×24 terminal (Terminal.app)', async () => {
    const app = await play('terminal-app', 80, 24, ['--seed', '4', '--bots', '1', '--level', 'easy']);
    try {
      await app.waitForText(MY_TURN, { timeoutMs: 25_000 });
      await app.key('?');
      await app.waitForText('How to play', { timeoutMs: 3000 });
      // Without key-release events a second press of the same key within about a second reads as
      // the key held down (engine held-key inference), so a person's second press comes later.
      await new Promise((r) => setTimeout(r, 1500));
      await app.key('?');
      await app.waitFor((x) => !x.contains('How to play ─'), { timeoutMs: 3000, what: 'the help card closed' });
      // Ten dice between two ducks: at most nine rounds, each a die lost by someone.
      expect(await takeTurns(app, 40, 'keys'), 'the match ended').toBe(true);
      const end = await app.waitForText(MATCH_OVER, { timeoutMs: 15_000 });
      expect(/(You|\w+) wins? the match!/.test(end.text())).toBe(true);
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 300_000);
});
