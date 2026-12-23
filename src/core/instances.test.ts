import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Instance, InstanceKind } from './instances.js';

// Every claude-game path is derived from CLAUDE_GAME_HOME at import time: point it at a temp dir first.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-game-instances-'));
process.env.CLAUDE_GAME_HOME = home;

const spawned: string[][] = [];
vi.mock('./shell.js', async (orig) => ({
  ...(await orig<typeof import('./shell.js')>()),
  spawnDetached: (cmd: string, args: string[]) => void spawned.push([cmd, ...args]),
  selfCommand: () => ['node', '/opt/claude-game/dist/cli.js'],
}));

const inst = await import('./instances.js');
const { updateJson, readJson } = await import('./paths.js');
const { isHeadless, runHook } = await import('./hooks.js');
const { readSessions } = await import('./status.js');

const reset = () => {
  for (const d of ['instances', 'notified', 'sessions']) fs.rmSync(path.join(home, d), { recursive: true, force: true });
  spawned.length = 0;
};

beforeEach(() => {
  reset();
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

/** A real, live process that is not us (so it looks like another open game). */
function otherProcess(): { pid: number; kill: () => void } {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  return { pid: child.pid!, kill: () => child.kill() };
}

function fakeInstance(pid: number, kind: InstanceKind, extra: Partial<Instance> = {}): void {
  fs.mkdirSync(path.join(home, 'instances'), { recursive: true });
  const i: Instance = { pid, kind, startedAt: Date.now(), ...extra };
  fs.writeFileSync(path.join(home, 'instances', `${pid}.json`), JSON.stringify(i));
}

describe('instance registry', () => {
  it('registers and unregisters this process', () => {
    const off = inst.registerInstance({ kind: 'terminal' });
    expect(inst.liveInstances().map((i) => i.pid)).toEqual([process.pid]);
    off();
    expect(inst.liveInstances()).toEqual([]);
  });

  it('prunes games that died without cleaning up', () => {
    const p = otherProcess();
    p.kill();
    fakeInstance(p.pid, 'terminal');
    fakeInstance(2 ** 22 + 7, 'terminal'); // a pid that does not exist
    return new Promise<void>((done) =>
      setTimeout(() => {
        expect(inst.liveInstances()).toEqual([]);
        expect(fs.readdirSync(path.join(home, 'instances'))).toEqual([]);
        done();
      }, 100),
    );
  });

  it('ignores a pid that was recycled by another program', () => {
    const p = otherProcess();
    fakeInstance(p.pid, 'terminal', { script: '/somewhere/else/claude-game/cli.js' });
    expect(inst.liveInstances()).toEqual(process.platform === 'linux' ? [] : inst.liveInstances());
    p.kill();
  });
});

describe('a prompt hook (legacy settings hooks still call it)', () => {
  it('records the session as working and opens nothing: auto-open, the tmux split and snooze are gone', async () => {
    const stdin = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    // As an interactive session's hook would run (this test may itself run under an agent).
    vi.stubEnv('CLAUDE_GAME_INTERNAL', '');
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'cli');
    vi.stubEnv('CLAUDE_AGENT_SDK_VERSION', '');
    try {
      await runHook('prompt');
    } finally {
      vi.unstubAllEnvs();
      if (stdin !== undefined) Object.defineProperty(process.stdin, 'isTTY', stdin);
      else delete (process.stdin as { isTTY?: boolean }).isTTY;
    }
    expect(readSessions().map((x) => x.state)).toEqual(['working']);
    expect(spawned).toEqual([]);
    expect(fs.existsSync(path.join(home, 'locks'))).toBe(false);
    expect(fs.existsSync(path.join(home, 'snooze.json'))).toBe(false);
    expect('claimLaunch' in inst || 'snooze' in inst || 'isSnoozed' in inst).toBe(false);
    expect(fs.existsSync(new URL('./launcher.ts', import.meta.url))).toBe(false);
  });
});

describe('notify once', () => {
  it('lets only the first open game notify', () => {
    expect(inst.claimOnce('s1-done-123')).toBe(true);
    expect(inst.claimOnce('s1-done-123')).toBe(false);
    expect(inst.claimOnce('s1-done-456')).toBe(true);
  });
});

describe('updateJson', () => {
  it('applies updates in turn and leaves no lock behind', () => {
    const f = path.join(home, 'counter.json');
    for (let i = 0; i < 20; i++) updateJson<{ n: number }>(f, { n: 0 }, (c) => ({ n: c.n + 1 }));
    expect(readJson(f, { n: 0 }).n).toBe(20);
    expect(fs.existsSync(`${f}.lock`)).toBe(false);
  });

  it('breaks a lock left by a crashed writer', () => {
    const f = path.join(home, 'stale.json');
    fs.writeFileSync(`${f}.lock`, '');
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(`${f}.lock`, old, old);
    updateJson<{ ok?: boolean }>(f, {}, () => ({ ok: true }));
    expect(readJson<{ ok?: boolean }>(f, {}).ok).toBe(true);
  });
});

describe('isHeadless', () => {
  it('skips claude -p and SDK runs, keeps interactive sessions and IDEs', () => {
    expect(isHeadless({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' })).toBe(true);
    expect(isHeadless({ CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' })).toBe(true);
    expect(isHeadless({ CLAUDE_AGENT_SDK_VERSION: '1.0.0' })).toBe(true);
    expect(isHeadless({ CLAUDE_CODE_ENTRYPOINT: 'cli' })).toBe(false);
    expect(isHeadless({ CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' })).toBe(false);
    expect(isHeadless({})).toBe(false);
  });
});
