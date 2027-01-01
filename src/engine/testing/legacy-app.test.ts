// The harness against a real app: the classic Ink CLI (`src/cli.tsx snake`). Doubles as the worked
// example in scripts/harness/README.md. It runs FROM SOURCE (node --import tsx), so it never skips
// for a missing dist/ (CI tests before it builds) and never passes against a stale build.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRegion, expectRestored } from './expect.js';
import { REPO_ROOT, ptySupported } from './paths.js';
import { spawnPty } from './pty.js';
import { replay } from './replay.js';

const CLI = join(REPO_ROOT, 'src', 'cli.tsx');
const home = mkdtempSync(join(tmpdir(), 'sudocade-legacy-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe.skipIf(!ptySupported())('legacy Ink app under the harness', () => {
  it('plays Snake in a Ghostty-sized window and restores the terminal on SIGTERM', async () => {
    const app = await spawnPty([process.execPath, '--import', 'tsx', CLI, 'snake'], {
      cols: 100,
      rows: 34,
      profile: 'ghostty',
      cwd: REPO_ROOT,
      // A throwaway save directory, and no desktop windows from the legacy launcher.
      env: { CLAUDE_GAME_HOME: home, SUDOCADE_HOME: home, SUDOCADE_NO_WINDOWS: '1' },
      timeoutMs: 30_000,
    });
    try {
      // The whole first screen: a slow machine can deliver it in pieces, the bottom border last.
      const first = await app.waitFor((s) => s.contains('STATS') && s.contains('steer'), { timeoutMs: 10_000, what: 'the first screen' });
      expect(first.buffer).toBe('alternate');
      // The hint bar along the bottom border.
      const hint = first.find('steer');
      expect(hint).toBeDefined();
      expectRegion(first, { x: hint!.x, y: hint!.y, width: 5, height: 1 }, 'steer');

      await app.key('down');
      // Snake animates every step, so the output never goes idle: waiting for quiet would just run
      // out its timeout, and under a loaded test run the snake can reach the wall by then. Mark as
      // soon as the side panel shows the running game instead.
      await app.waitForText('LENGTH', { timeoutMs: 2000 });
      await app.mark('after-down');

      await app.signal('TERM');
      const exit = await app.waitForExit({ timeoutMs: 5000 });
      // Stopped by a signal: 128 + SIGTERM, once the terminal has taken the restore (run.tsx).
      expect(exit.code).toBe(143);
      expectRestored(app.recording);
      expectNoViolations(app.recording);

      const stats = app.stats();
      expect(stats.frames).toBeGreaterThanOrEqual(2);
      expect(stats.frameMethod).toBe('sync');

      // Any moment can be looked at again later, from the recording alone.
      const atMark = await replay(app.recording, { mark: 'after-down' });
      expect(atMark.contains('LENGTH')).toBe(true);
    } finally {
      await app.close();
    }
  }, 30_000);
});
