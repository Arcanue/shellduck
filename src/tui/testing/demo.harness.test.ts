// End to end: the UI host demo (demo-main.ts, from source) in a real pty. The chrome story as
// Ghostty at 120×36 (palette, preview slot under a toast, theme switch, quit through the confirm
// dialog) and the gallery as Terminal.app at 80×24 (mouse click, restore). Skipped without a pty.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';

const home = mkdtempSync(join(tmpdir(), 'ducky-tui-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function demo(args: string[], profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'tui', 'testing', 'demo-main.ts'), ...args], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { DUCKY_HOME: home, HOME: home },
    timeoutMs: 40_000,
  });
}

describe.skipIf(!ptySupported())('UI host demo under the harness', () => {
  it('drives the chrome story: palette, preview slot under a toast, quit confirm (Ghostty 120×36)', async () => {
    const app = await demo(['--story', 'chrome'], 'ghostty', 120, 36);
    try {
      const ready = await app.waitForText('Ducky Games', { timeoutMs: 20_000 });
      expect(ready.buffer).toBe('alternate');
      expect(ready.contains('Cloud Hopper')).toBe(true);
      // The preview slot animates (a fake slot owner) and the toast stays on top of it.
      const pond = await app.waitForText('<o)', { timeoutMs: 5000 });
      expect(pond.contains('needs you: approve')).toBe(true);
      await app.key('ctrl+k');
      await app.waitForText('Type a command', { timeoutMs: 3000 });
      await app.type('sett');
      await app.waitFor((s) => s.contains('Open Settings') && !s.contains('Play Snake'), { timeoutMs: 3000 });
      await app.key('escape');
      await app.waitFor((s) => !s.contains('Type a command'), { timeoutMs: 3000 });
      await app.key('q');
      await app.waitForText('Quit Ducky Games?', { timeoutMs: 3000 });
      await app.key('right');
      await app.key('enter');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
      expect(app.stats().frames).toBeGreaterThanOrEqual(3);
    } finally {
      await app.close();
    }
  }, 60_000);

  it('shows the gallery, presses a button with the mouse and quits on q (Terminal.app 80×24)', async () => {
    const app = await demo(['--story', 'gallery'], 'terminal-app', 80, 24);
    try {
      const ready = await app.waitForText('Widget gallery', { timeoutMs: 20_000 });
      const at = ready.find('Secondary');
      expect(at).toBeDefined();
      await app.click(at!.x, at!.y);
      await app.waitForText('pressed 1', { timeoutMs: 3000 });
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
