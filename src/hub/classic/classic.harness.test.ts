// The classic hand-over in a real pty: a stand-in hub (testing/host-fixture.ts) on the engine's
// terminal session hands the terminal to a child and takes it back.
// - A key-echo child proves the keys reach the child (the hub's stdin is paused) and the hub repaints
//   after a clean exit; a crash brings the hub back with the child's stderr in the message and the
//   terminal restored.
// - The real chain, `src/main.ts classic snake` (the legacy Ink Snake from source), shows a classic
//   game playable from the hub and the hub back as soon as the game quits (single-game mode).
// Skipped when there is no pty (no python3).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { expectRestored } from '../../engine/testing/expect.js';
import { REPO_ROOT, ptySupported } from '../../engine/testing/paths.js';
import { spawnPty } from '../../engine/testing/pty.js';

const home = mkdtempSync(join(tmpdir(), 'sudocade-classic-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const HOST = join(REPO_ROOT, 'src', 'hub', 'classic', 'testing', 'host-fixture.ts');
const KEY_CHILD = join(REPO_ROOT, 'src', 'hub', 'classic', 'testing', 'key-child.mjs');
const ENV = { HOME: home, SUDOCADE_HOME: home, CLAUDE_GAME_HOME: home, CLAUDE_GAME_NO_LAUNCH: '1' };

function hub(legacyId: string, self: readonly string[], cols = 100, rows = 30) {
  return spawnPty([process.execPath, '--import', 'tsx', HOST, legacyId, JSON.stringify(self)], { cols, rows, profile: 'ghostty', cwd: REPO_ROOT, env: ENV, timeoutMs: 60_000 });
}

describe.skipIf(!ptySupported())('classic game hand-over under the harness', () => {
  it('gives the child every key, then repaints the hub after a clean exit', async () => {
    const app = await hub('keys', [process.execPath, KEY_CHILD]);
    try {
      await app.waitForText('HUB SCREEN', { timeoutMs: 20_000 });
      await app.key('c');
      const child = await app.waitForText('CHILD READY', { timeoutMs: 10_000 });
      expect(child.buffer).toBe('alternate');
      await app.type('abc');
      const got = await app.waitForText('GOT', { timeoutMs: 5000 });
      // Every key reached the child: none was swallowed by the paused hub.
      await app.waitFor((s) => s.contains('"c"') || s.contains('abc'), { timeoutMs: 5000 });
      expect(got.contains('GOT')).toBe(true);
      await app.type('x');
      const back = await app.waitForText('HUB BACK: exited', { timeoutMs: 10_000 });
      expect(back.buffer).toBe('alternate');
      // The hub reads keys again: q quits it, terminal restored.
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);

  it('comes back from a crashing child with its stderr and a clean terminal', async () => {
    const app = await hub('keys', [process.execPath, KEY_CHILD]);
    try {
      await app.waitForText('HUB SCREEN', { timeoutMs: 20_000 });
      await app.key('c');
      await app.waitForText('CHILD READY', { timeoutMs: 10_000 });
      await app.type('!');
      const back = await app.waitForText('HUB BACK: failed', { timeoutMs: 10_000 });
      expect(back.contains('exit code 3')).toBe(true);
      expect(back.contains('kaboom')).toBe(true);
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      // The child's mouse modes were turned off again on the way back.
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);

  // Regression: a Ctrl+Z while the child was still in cooked mode stopped it (the whole foreground
  // group gets SIGTSTP), and the hub, which only ignored the signal, then waited on it forever.
  it('a Ctrl+Z before the child takes raw mode does not leave it stopped: the hub wakes it', async () => {
    const app = await hub('keys', [process.execPath, KEY_CHILD, '--slow']);
    try {
      await app.waitForText('HUB SCREEN', { timeoutMs: 20_000 });
      await app.key('c');
      await app.waitForText('CHILD STARTING', { timeoutMs: 10_000 });
      await app.raw('\x1a');
      const ready = await app.waitForText('CHILD READY', { timeoutMs: 10_000 });
      expect(ready.buffer).toBe('alternate');
      await app.type('x');
      await app.waitForText('HUB BACK: exited', { timeoutMs: 10_000 });
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 60_000);

  it('plays the legacy Snake through `sudocade classic snake` and returns to the hub', async () => {
    const app = await hub('snake', [process.execPath, '--import', 'tsx', join(REPO_ROOT, 'src', 'main.ts')], 100, 34);
    try {
      await app.waitForText('HUB SCREEN', { timeoutMs: 20_000 });
      await app.key('c');
      const game = await app.waitForText('STATS', { timeoutMs: 30_000 });
      expect(game.buffer).toBe('alternate');
      await app.key('down');
      await app.waitForText('LENGTH', { timeoutMs: 5000 });
      // Single-game mode (SUDOCADE_CLASSIC=1): quitting the game ends the legacy app, straight back to the hub.
      await app.key('q');
      const back = await app.waitForText('HUB BACK: exited', { timeoutMs: 15_000 });
      expect(back.contains('surprise me')).toBe(false);
      await app.key('q');
      const exit = await app.waitForExit({ timeoutMs: 8000 });
      expect(exit.code).toBe(0);
      expectRestored(app.recording);
    } finally {
      await app.close();
    }
  }, 90_000);
});
