// End to end: the hub shell (testing/demo-main.ts, from source, fake data) in a real pty. Home at
// Ghostty 80×24 (screen keys, Ctrl+C twice under the kitty keyboard flags), the play screen at
// 120×36 (F2 through the hub-global route, a click on a session jumps, the pause menu over the
// running stand-in game) and Sessions on Terminal.app (no kitty keys). Temp SUDOCADE_HOME / HOME;
// skipped without a pty.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectNoViolations, expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type PtyOptions } from '../../engine/testing/pty.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-shell-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function shell(args: string[], profile: NonNullable<PtyOptions['profile']>, cols: number, rows: number) {
  return spawnPty([process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'hub', 'app', 'testing', 'demo-main.ts'), ...args], {
    cols,
    rows,
    profile,
    cwd: REPO_ROOT,
    env: { SUDOCADE_HOME: home, HOME: home },
    timeoutMs: 40_000,
  });
}

describe.skipIf(!ptySupported())('the hub shell under the harness', () => {
  it('Home at 80×24: screen keys, Ctrl+C twice quits (Ghostty, kitty keys)', async () => {
    const app = await shell(['--story', 'games'], 'ghostty', 80, 24);
    try {
      const ready = await app.waitForText('Next tab', { timeoutMs: 20_000 });
      expect(ready.buffer).toBe('alternate');
      await app.key('2');
      await app.waitForText('Allow `npm test`?', { timeoutMs: 3000 });
      await app.key('1');
      await app.waitForText('Next tab', { timeoutMs: 3000 });
      await app.key('ctrl+c');
      await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 });
      await app.key('ctrl+c');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);

  it('the play screen at 120×36: F2 cycles the sidebar, a click jumps, Esc opens the pause menu', async () => {
    const app = await shell(['--story', 'play-panel'], 'ghostty', 120, 36);
    try {
      await app.waitForText('api-server', { timeoutMs: 20_000 });
      await app.key('f2');
      await app.waitFor((s) => !s.contains('api-server'), { timeoutMs: 3000 });
      await app.key('f2');
      await app.key('f2');
      const panel = await app.waitForText('api-server', { timeoutMs: 3000 });
      const infra = panel.find('infra');
      expect(infra).toBeDefined();
      await app.click(infra!.x, infra!.y);
      await app.waitForText('G Resume', { timeoutMs: 3000 });
      await app.key('G');
      await app.waitForText('Esc Pause', { timeoutMs: 3000 });
      await app.key('escape');
      const menu = await app.waitForText('PAUSED · Cloud Hopper', { timeoutMs: 3000 });
      expect(menu.contains('Exit game')).toBe(true);
      await app.key('2');
      await app.waitForText('Allow `npm test`?', { timeoutMs: 3000 });
      await app.key('q');
      await app.waitForText('Quit Sudocade?', { timeoutMs: 3000 });
      await app.key('enter');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
      expectNoViolations(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);

  it('Sessions on Terminal.app 80×24: x hides one, Enter jumps to the next, q quits', async () => {
    const app = await shell(['--story', 'sessions'], 'terminal-app', 80, 24);
    try {
      await app.waitForText('web-app', { timeoutMs: 20_000 });
      await app.waitForText('Allow `npm test`?', { timeoutMs: 3000 });
      await app.key('x');
      await app.waitFor((s) => !s.contains('Allow `npm test`?') && s.contains('duck-camera'), { timeoutMs: 3000 });
      await app.key('enter');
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
