// End to end: `sudocade play cloud-hopper` in a real pty, as Ghostty and as Terminal.app. Covers the
// Phase 0 gate (probe, worker presenter, fences, F2 sidebar, quit keys, signals, restore).
//
// It runs sudocade FROM SOURCE (node --import tsx src/main.ts), like the hub harness tests. It used to
// run dist/main.js and skip itself when dist/ was missing: CI runs the tests before the build, so
// these tests never ran there, and locally they ran against whatever stale build was lying around.
// The built bundle gets its own smoke run in CI after `npm run build` (.github/workflows/ci.yml).
// Skipped only where there is no pty (Windows).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from './expect.js';
import { REPO_ROOT, ptySupported } from './paths.js';
import { spawnPty, type PtyOptions } from './pty.js';

const MAIN = join(REPO_ROOT, 'src', 'main.ts');
const home = mkdtempSync(join(tmpdir(), 'sudocade-play-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function play(profile: NonNullable<PtyOptions['profile']>, extra: Partial<PtyOptions> = {}) {
  return spawnPty([process.execPath, '--import', 'tsx', MAIN, 'play', 'cloud-hopper', '--seed', '7'], {
    cols: 120,
    rows: 40,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home },
    timeoutMs: 30_000,
    ...extra,
  });
}

describe.skipIf(!ptySupported())('sudocade play cloud-hopper under the harness', () => {
  it('shows the title, flies, toggles the sidebar and quits on Ctrl+C with the terminal restored', async () => {
    const app = await play('ghostty');
    try {
      // The hint bar under the game names the keys (and the sidebar strip shows its F2 chip). All of it in
      // one wait: a snapshot can fall into the middle of the first frame.
      const ready = await app.waitFor((s) => ['GET READY', 'Flap', 'Restart'].every((t) => s.contains(t)), { timeoutMs: 10_000, what: 'the title and its hint bar' });
      expect(ready.buffer).toBe('alternate');
      await app.key('space');
      await app.waitForIdle(100, { timeoutMs: 1000 }).catch(() => undefined);
      await app.key('f2');
      // The standalone panel points at the hub (DEC-17); the text itself is app copy, so match its stem.
      await app.waitFor((s) => s.contains('Sessions') && s.contains('show in the hub'), { timeoutMs: 3000, what: 'the sessions panel' });
      await app.key('f2');
      // Back to the strip: the panel's text goes (the hint bar's "F2 Sessions" chip stays).
      await app.waitFor((s) => !s.contains('show in the hub'), { timeoutMs: 3000 });
      await app.key('ctrl+c');
      const exit = await app.waitForExit({ timeoutMs: 5000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
      const stats = app.stats();
      expect(stats.frameMethod).toBe('sync');
      // Exact counts depend on how fast the keys went in (the suite runs files in parallel);
      // what matters is that frames went out and every one was fenced.
      expect(stats.frames).toBeGreaterThanOrEqual(2);
      expect(stats.fences).toBeGreaterThanOrEqual(1);
    } finally {
      await app.close();
    }
  }, 30_000);

  it('never sends DCS to Terminal.app, quits on q and restores', async () => {
    const app = await play('terminal-app');
    try {
      await app.waitForText('GET READY', { timeoutMs: 10_000 });
      await app.key('space');
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 5000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 30_000);

  it('exits 143 on SIGTERM with the terminal restored', async () => {
    const app = await play('alacritty', { cols: 80, rows: 24 });
    try {
      await app.waitForText('GET READY', { timeoutMs: 10_000 });
      await app.signal('TERM');
      const exit = await app.waitForExit({ timeoutMs: 5000 });
      expect(exit.code).toBe(143);
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 30_000);
});
