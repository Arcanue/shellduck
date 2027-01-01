// End to end: Beak Brawl Tactics from source (dev-play.ts --mode tactics) in a real pty, a whole
// match against each computer level, picking by keys and by mouse in turn:
// - Easy, Ghostty 120×40: number keys and clicks on the options; the how-to card from its button.
// - Normal, Terminal.app 80×24 (no key releases): arrows and Enter, and clicks.
// - Hard, Ghostty 80×24 with NO_COLOR: number keys and clicks; nothing on the wire sets a colour.
// Each checks the planning panel never names the opponent's pick, the reveal names both, and the
// match reaches the result screen. Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../../engine/testing/paths.js';
import { spawnPty, type PtyOptions, type PtySession } from '../../../engine/testing/pty.js';
import type { ScreenSnapshot } from '../../../engine/testing/screen.js';
import { tacticsLayout } from './layout.js';
import { OPTION_NAMES } from './rules.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-beak-tactics-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number, level: string, env: Readonly<Record<string, string>> = {}) {
  return spawnPty(
    [process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'beak-brawl', 'dev-play.ts'), '--seed', '11', '--start', 'fight', '--mode', 'tactics', '--fighter', 'quill', '--foe', 'zip', '--level', level],
    { cols, rows, profile, cwd: REPO_ROOT, env: { SUDOCADE_HOME: home, HOME: home, ...env }, timeoutMs: 280_000 },
  );
}

async function quit(app: PtySession): Promise<void> {
  await app.key('q');
  const exit = await app.waitForExit({ timeoutMs: 8000 });
  expect(exit.code).toBe(0);
  expectRestored(app.recording);
  expectNoViolations(app.recording);
}

/** A move is being picked: the line about the opponent is there only then. */
const planning = (s: ScreenSnapshot): boolean => s.lines.some((line) => /\(CPU\): (thinking|picked)/.test(line));
/** The whole result card: its first buttons can be read before the frame that brings them is complete. */
const resultCard = (s: ScreenSnapshot): boolean => s.contains('Rematch') && s.contains('Rounds');
/** The verdict on the beat being shown. A large view has both moves in pixel letters over it. */
const verdict = (s: ScreenSnapshot): boolean => !planning(s) && s.lines.some((line) => /You: [A-Z].* vs /.test(line));

/**
 * Plays to the result screen: each beat, pick option `(beat * 3) % 8` by `how(beat)`.
 * Returns how many beats were picked by keys and by mouse.
 */
async function playMatch(app: PtySession, cols: number, rows: number, how: (beat: number) => 'digit' | 'arrows' | 'mouse'): Promise<{ keys: number; mouse: number; reveals: number }> {
  // The game's view is the window less the host's strip of three columns and its hint row.
  const lay = tacticsLayout(cols - 3, rows - 1);
  let keys = 0;
  let mouse = 0;
  let reveals = 0;
  let cursor = 0;
  for (let beat = 0; beat < 120; beat++) {
    const screen = await app.waitFor((s) => planning(s) || s.contains('Rematch'), { timeoutMs: 40_000 });
    if (screen.contains('Rematch')) break;
    // While planning, the opponent shows as thinking or picked, never as a named move.
    const foeLine = screen.lines.find((line) => /\(CPU\): /.test(line)) ?? '';
    expect(foeLine).toMatch(/thinking|picked/);
    for (const name of OPTION_NAMES) expect(foeLine.includes(name), foeLine).toBe(false);
    const want = (beat * 3) % OPTION_NAMES.length;
    const way = how(beat);
    if (way === 'mouse') {
      const spot = lay.options[want]!;
      await app.click(spot.x + 2, spot.y);
      mouse++;
    } else if (way === 'digit') {
      await app.key(String(want + 1));
      keys++;
    } else {
      // The highlight starts on the last pick: walk right to the one wanted, then Enter.
      const steps = (want - cursor + OPTION_NAMES.length) % OPTION_NAMES.length;
      for (let i = 0; i < steps; i++) {
        await app.key('right');
        await app.run('wait 120ms');
      }
      await app.key('enter');
      keys++;
    }
    cursor = want;
    await app.waitFor((s) => !planning(s), { timeoutMs: 5000 });
    const shown = await app.waitFor((s) => verdict(s) || s.contains('Rematch'), { timeoutMs: 30_000 });
    if (verdict(shown)) {
      reveals++;
      // It names both picks: ours (possibly by its fighter's name for it) first.
      expect(shown.lines.some((l) => /You: [A-Z].* vs Zip \(CPU\): [A-Z]/.test(l))).toBe(true);
    }
  }
  return { keys, mouse, reveals };
}

describe.skipIf(!ptySupported())('Beak Brawl Tactics under the harness', () => {
  it('Easy, Ghostty 120×40: a whole match by number keys and clicks, and the how-to card', async () => {
    const app = await play('ghostty', 120, 40, 'easy');
    try {
      const first = await app.waitFor(planning, { timeoutMs: 30_000 });
      expect(first.contains('BEAT 1/20')).toBe(true);
      expect(first.contains('MID RANGE')).toBe(true);
      const lay = tacticsLayout(117, 39);
      await app.click(lay.how.x + 2, lay.how.y);
      const help = await app.waitForText('TACTICS: HOW TO PLAY', { timeoutMs: 3000 });
      expect(help.contains('Strike beats Throw')).toBe(true);
      await app.run('wait 250ms');
      await app.key('?');
      const closed = await app.waitFor((s) => !s.contains('TACTICS: HOW TO PLAY'), { timeoutMs: 3000 });
      if (closed.contains('PAUSED')) {
        await app.key('p');
        await app.waitFor((s) => !s.contains('PAUSED'), { timeoutMs: 3000 });
      }
      const r = await playMatch(app, 120, 40, (beat) => (beat % 2 === 0 ? 'digit' : 'mouse'));
      await app.waitFor(resultCard, { timeoutMs: 30_000, what: 'the result with its table' });
      expect(r.keys).toBeGreaterThan(4);
      expect(r.mouse).toBeGreaterThan(4);
      expect(r.reveals).toBeGreaterThan(8);
      await quit(app);
    } finally {
      await app.close();
    }
  }, 300_000);

  it('Normal, Terminal.app 80×24: a whole match by arrows and Enter, and clicks', async () => {
    const app = await play('terminal-app', 80, 24, 'normal');
    try {
      await app.waitFor(planning, { timeoutMs: 30_000 });
      const r = await playMatch(app, 80, 24, (beat) => (beat % 2 === 0 ? 'arrows' : 'mouse'));
      await app.waitFor(resultCard, { timeoutMs: 30_000, what: 'the result with its table' });
      expect(r.keys).toBeGreaterThan(4);
      expect(r.mouse).toBeGreaterThan(4);
      await quit(app);
    } finally {
      await app.close();
    }
  }, 300_000);

  it('Hard, NO_COLOR at 80×24: a whole match by keys and clicks, and nothing on the wire sets a colour', async () => {
    const app = await play('ghostty', 80, 24, 'hard', { NO_COLOR: '1' });
    try {
      await app.waitFor(planning, { timeoutMs: 30_000 });
      const r = await playMatch(app, 80, 24, (beat) => (beat % 3 === 0 ? 'mouse' : 'digit'));
      await app.waitFor(resultCard, { timeoutMs: 30_000, what: 'the result with its table' });
      expect(r.keys).toBeGreaterThan(4);
      expect(r.mouse).toBeGreaterThan(2);
      const text = new TextDecoder().decode(app.output());
      expect(text).not.toMatch(/\x1b\[[0-9;:]*[34]8[;:][25][;:]/);
      expect(text).not.toMatch(/\x1b\[(?:[0-9;]*;)?(?:3[0-7]|4[0-7]|9[0-7]|10[0-7])m/);
      await quit(app);
    } finally {
      await app.close();
    }
  }, 300_000);
});
