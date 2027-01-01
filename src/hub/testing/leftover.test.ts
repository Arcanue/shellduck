import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { processesUnder, waitForNoneUnder } from './leftover.js';

const posix = process.platform !== 'win32';
let dir: string | undefined;
let pid: number | undefined;

afterEach(() => {
  if (pid !== undefined) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  pid = undefined;
  dir = undefined;
});

/** A fake program run out of a new temporary directory, as the launcher tests run their fake hub. */
function startFake(body: string): { dir: string; pid: number } {
  dir = mkdtempSync(join(tmpdir(), 'sudocade-leftover-'));
  const fake = join(dir, 'fake-sudocade');
  writeFileSync(fake, `#!/bin/sh\n${body}\n`);
  chmodSync(fake, 0o755);
  const child = spawn('/bin/sh', [fake, 'hub'], { stdio: 'ignore', detached: true });
  child.unref();
  pid = child.pid;
  return { dir, pid: pid! };
}

describe('processes a test left running', () => {
  it.skipIf(!posix)('finds a fake program that is still running, and no longer once it is killed', async () => {
    // Capped (5 s), so that this test can never leave one either.
    const fake = startFake('n=0; while [ "$n" -lt 100 ]; do sleep 0.05; n=$((n + 1)); done');
    // Still there after the wait: this is what the launcher tests' afterAll reports.
    const left = await waitForNoneUnder([fake.dir], 300);
    expect(left.length).toBeGreaterThanOrEqual(1);
    expect(left.some((line) => line.startsWith(`${fake.pid} `) && line.includes(join(fake.dir, 'fake-sudocade')))).toBe(true);
    process.kill(-fake.pid, 'SIGKILL');
    expect(await waitForNoneUnder([fake.dir])).toEqual([]);
  });

  it.skipIf(!posix)('does not report a program that ended by itself, or another directory', async () => {
    const fake = startFake('exit 0');
    expect(await waitForNoneUnder([fake.dir])).toEqual([]);
    expect(processesUnder([join(fake.dir, 'no-such-place')])).toEqual([]);
  });

  it('reports nothing for no directories', async () => {
    expect(processesUnder([])).toEqual([]);
    expect(await waitForNoneUnder([], 10)).toEqual([]);
  });
});
