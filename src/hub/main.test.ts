// runHubMain's failure paths (no pty: a fake TermIO whose raw mode fails after the socket is bound).
// The hub must not stay behind as a listener that answers nothing: it closes its socket and returns 1.
// Runs on every platform against that platform's endpoint (a Unix socket in the temp home; on
// Windows the named pipe derived from it); nothing here depends on modes, symlinks or signals.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { TermIO } from '../engine/contracts/index.js';
import type { CommandContext } from '../commands/io.js';
import { createFakeWindowRunner } from './fake-runner.js';
import { currentUid, pathsFor } from './home/index.js';
import { callHub, startHubServer } from './ipc/index.js';
import { ensureHome } from './home/index.js';
import { fakeHandler, makeTempHome } from './ipc/testing/helpers.js';
import { focusRunningHub, runHubMain } from './main.js';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe('runHubMain', () => {
  it('closes its socket and returns 1 when the terminal cannot be opened after the bind (no zombie hub)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'sudocade-main-'));
    dirs.push(home);
    const env = { SUDOCADE_HOME: home, HOME: home, SUDOCADE_NO_WINDOWS: '1', PATH: process.env.PATH };
    const io: TermIO = {
      isTTY: true,
      platform: process.platform,
      env,
      outFd: 1,
      vtInput: true,
      size: () => ({ width: 80, height: 24 }),
      write: () => undefined,
      onData: () => () => undefined,
      onResize: () => () => undefined,
      setRawMode: () => {
        throw Object.assign(new Error('setRawMode EIO'), { code: 'EIO' });
      },
    };
    const errors: string[] = [];
    const ctx: CommandContext = { env, platform: process.platform, cwd: home, self: [], version: '9.9.9', io: { out: () => undefined, err: (l) => void errors.push(l) } };
    expect(await runHubMain({ window: false } as never, ctx, { io, runner: createFakeWindowRunner(), writer: 'inline' })).toBe(1);
    expect(errors.join('\n')).toContain('stopped with an error');
    const uid = currentUid();
    const paths = pathsFor({ env, platform: process.platform, ...(uid !== undefined ? { uid } : {}) });
    const call = await callHub('status', {} as never, { paths, owner: { platform: process.platform, ...(uid !== undefined ? { uid } : {}) }, timeoutMs: 2000 });
    expect(call.kind).toBe('unreachable');
    // The socket file is gone (a pipe is never a file: the unreachable call above covers it).
    if (paths.endpoint.kind === 'unix') expect(existsSync(paths.endpoint.path)).toBe(false);
    expect(existsSync(paths.hubInfo)).toBe(false);
    expect(readFileSync(paths.hubLog, 'utf8')).toContain('setRawMode EIO');
  }, 30_000);

  // Regression: a duplicate hub gave the running one the 2 s default to focus (osascript may take
  // 5 s), printed "did not answer" and exited 1, so its launcher kept the extra window open.
  describe('a second hub finds one running', () => {
    async function runningHub(focusMs: number | 'never') {
      const h = await makeTempHome('sudocade-dup-');
      await ensureHome(h.paths, h.owner);
      const handler = fakeHandler('9.9.9', {
        focus: () =>
          new Promise((resolve) => {
            if (focusMs !== 'never') setTimeout(() => resolve({ hubVersion: '9.9.9', precision: 'window', game: { status: 'idle' } }), focusMs);
          }),
      });
      const r = await startHubServer({ paths: h.paths, platform: process.platform, version: '9.9.9', handler, ...(h.owner.uid !== undefined ? { uid: h.owner.uid } : {}) });
      if (r.kind !== 'started') throw new Error(`stand-in hub did not start: ${r.kind}`);
      return { h, close: async () => { await r.server.close(); await h.cleanup(); } };
    }

    it('waits as long as a focus may take (osascript) and exits 0', async () => {
      const hub = await runningHub(2_500);
      try {
        const errors: string[] = [];
        const env = { ...hub.h.env, HOME: hub.h.dir, SUDOCADE_NO_WINDOWS: '1', PATH: process.env.PATH };
        const io: TermIO = { isTTY: true, platform: process.platform, env, outFd: 1, vtInput: true, size: () => ({ width: 80, height: 24 }), write: () => undefined, onData: () => () => undefined, onResize: () => () => undefined, setRawMode: () => undefined };
        const ctx: CommandContext = { env, platform: process.platform, cwd: hub.h.dir, self: [], version: '9.9.9', io: { out: () => undefined, err: (l) => void errors.push(l) } };
        expect(await runHubMain({ window: true, from: 'claude' } as never, ctx, { io, runner: createFakeWindowRunner(), writer: 'inline' })).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await hub.close();
      }
    }, 30_000);

    it('a hub that took the request but is still raising its window counts as found (0, with a note)', async () => {
      const hub = await runningHub('never');
      try {
        const errors: string[] = [];
        expect(await focusRunningHub({ from: 'shell' }, { paths: hub.h.paths, owner: hub.h.owner }, (l) => errors.push(l), 200)).toBe(0);
        expect(errors).toEqual(['sudocade hub: another hub is running; it is still bringing its window to the front.']);
      } finally {
        await hub.close();
      }
    }, 30_000);

    it('a hub that cannot be reached is an error (1)', async () => {
      const h = await makeTempHome('sudocade-dup-');
      try {
        await ensureHome(h.paths, h.owner);
        const errors: string[] = [];
        expect(await focusRunningHub({ from: 'shell' }, { paths: h.paths, owner: h.owner }, (l) => errors.push(l), 200)).toBe(1);
        expect(errors[0]).toMatch(/another hub is running but did not answer/);
      } finally {
        await h.cleanup();
      }
    });
  });
});
