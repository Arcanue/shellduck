// End to end in a real pty: as Ghostty (key releases: hold to fly), and as macOS Terminal.app (none:
// tap to fly). First card, a wave, shield, pause, quit, and the terminal restored. Needs python3.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';

const home = mkdtempSync(join(tmpdir(), 'ducky-beamcatcher-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const play = (profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) =>
  spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'games', 'beamcatcher', 'dev-play.ts'), '--seed', '7'], { cols, rows, profile, cwd: REPO_ROOT, env: { DUCKY_HOME: home, HOME: home }, timeoutMs: 40_000 });

describe.skipIf(!ptySupported())('Beamcatcher under the harness', () => {
  it.each([
    ['ghostty', 120, 40, 'fly, the gun fires by itself'],
    ['terminal-app', 80, 24, 'tap to fly'],
  ] as const)('%s at %i×%i: starts, shields, pauses and quits with the terminal restored', async (profile, cols, rows, words) => {
    const app = await play(profile, cols, rows);
    try {
      const ready = await app.waitForText('Catch their beams', { timeoutMs: 20_000 });
      expect(ready.buffer).toBe('alternate');
      await app.waitForText(words, { timeoutMs: 3000 });
      await app.key('space');
      await app.waitForText('Dusk', { timeoutMs: 3000 });
      await app.key('left');
      await app.key('space');
      await app.waitForText('Shield up', { timeoutMs: 3000 });
      await app.key('p');
      await app.waitForText('Paused', { timeoutMs: 3000 });
      // Without key releases, a second press right after the first is the key repeating.
      await new Promise((done) => setTimeout(done, 900));
      await app.key('p');
      await app.waitFor((s) => !s.contains('Paused'), { timeoutMs: 3000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);
});
