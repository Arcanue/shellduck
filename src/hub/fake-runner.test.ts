import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CommandRunner } from './contracts/index.js';
import { createFakeWindowRunner, runnerForEnv, wantsFakeRunner, type FakeRunnerEntry } from './fake-runner.js';

const realStub = (): CommandRunner & { calls: string[][] } => {
  const calls: string[][] = [];
  return {
    calls,
    run: async (argv) => (calls.push([...argv]), { code: 0, signal: null, stdout: 'ps out', stderr: '', timedOut: false }),
    spawnDetached: async () => ({ ok: true }),
    which: async (p) => `/usr/bin/${p}`,
  };
};

describe('the fake window runner (harness, CI, SUDOCADE_NO_WINDOWS)', () => {
  it('runs nothing, answers "failed" and records every command', async () => {
    const log: FakeRunnerEntry[] = [];
    const real = realStub();
    const r = createFakeWindowRunner({ record: (e) => log.push(e), real, now: () => 7 });
    expect(await r.run(['osascript', '-e', 'tell application "Ghostty" to activate'], { timeoutMs: 100 })).toMatchObject({ code: 1, stdout: '' });
    expect(await r.spawnDetached(['open', '-na', 'Ghostty'])).toMatchObject({ ok: false, error: 'spawn-failed' });
    expect(await r.which('wezterm')).toBe('/fake/bin/wezterm');
    expect(await r.which('../x')).toBeUndefined();
    expect(real.calls).toEqual([]);
    expect(log.map((e) => [e.kind, e.argv[0]])).toEqual([
      ['run', 'osascript'],
      ['spawn', 'open'],
      ['which', 'wezterm'],
      ['which', '../x'],
    ]);
    expect(log[0]!.at).toBe(7);
  });

  it('passes read-only process lookups (ps) through to the real runner', async () => {
    const real = realStub();
    const r = createFakeWindowRunner({ real });
    expect(await r.run(['/bin/ps', '-o', 'tty=', '-p', '1'], { timeoutMs: 100 })).toMatchObject({ code: 0, stdout: 'ps out' });
    expect(await r.which('ps')).toBe('/usr/bin/ps');
    expect(real.calls).toEqual([['/bin/ps', '-o', 'tty=', '-p', '1']]);
  });

  it('is what the environment asks for, and always under vitest', async () => {
    expect(wantsFakeRunner({ SUDOCADE_NO_WINDOWS: '1' }, {})).toBe(true);
    expect(wantsFakeRunner({ SUDOCADE_FAKE_RUNNER: '/tmp/x' }, {})).toBe(true);
    expect(wantsFakeRunner({}, {})).toBe(false);
    expect(wantsFakeRunner({}, { VITEST: 'true' })).toBe(true);
    expect(wantsFakeRunner({})).toBe(true);
    const dir = await mkdtemp(join(tmpdir(), 'sudocade-fake-'));
    try {
      const file = join(dir, 'runs.ndjson');
      const r = runnerForEnv({ SUDOCADE_FAKE_RUNNER: file }, realStub);
      await r.run(['wmctrl', '-a', 'x'], { timeoutMs: 10 });
      const lines = (await readFile(file, 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as FakeRunnerEntry);
      expect(lines.map((l) => l.argv)).toEqual([['wmctrl', '-a', 'x']]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
