import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, openSync, closeSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { REPO_ROOT } from '../engine/testing/paths.js';
import { HARD_EXIT_SHELL, HUB_EXIT_BACKSTOP_MS, exitBackstop, hardExit, type HardExitDeps } from './hub.js';

describe('the stopped hub’s exit backstop', () => {
  it('ends the process with the hub’s code after the drain time, on an unref’d timer', () => {
    const timers: { run: () => void; ms: number; unrefd: boolean }[] = [];
    const exits: number[] = [];
    exitBackstop(75, {
      setTimer: (run, ms) => {
        const t = { run, ms, unrefd: false };
        timers.push(t);
        return { unref: () => void (t.unrefd = true) };
      },
      exit: (code) => void exits.push(code),
    });
    expect(timers).toHaveLength(1);
    expect(timers[0]).toMatchObject({ ms: HUB_EXIT_BACKSTOP_MS, unrefd: true });
    expect(exits).toEqual([]);
    timers[0]!.run();
    expect(exits).toEqual([75]);
  });
});

// Gate §11 O9: a hub that had left the alternate screen was still a process 10 s after `q`. The
// backstop was `process.exit()`, and Node joins its threads before it ends: one thread inside a
// system call that does not return holds the whole exit.
describe('hardExit(): the backstop’s way out', () => {
  function fake(over: Partial<HardExitDeps> = {}) {
    const calls: string[] = [];
    const deps: HardExitDeps = {
      platform: 'darwin',
      execve: (file, args, env) => void calls.push(`execve ${file} ${JSON.stringify(args)} ${JSON.stringify(env)}`),
      emitExit: (code) => void calls.push(`emit ${code}`),
      exit: (code) => void calls.push(`exit ${code}`),
      ...over,
    };
    return { deps, calls };
  }

  it('leaves through execve of `sh -c "exit <code>"`, after telling the exit listeners', () => {
    const { deps, calls } = fake();
    hardExit(75, deps);
    // A real execve never returns; the fake does, so the ordinary exit follows with the same code.
    expect(calls).toEqual(['emit 75', `execve ${HARD_EXIT_SHELL} ["sh","-c","exit 75"] {}`, 'exit 75']);
  });

  it('uses the ordinary exit on Windows, on a Node without execve, and when execve or a listener fails', () => {
    const win = fake({ platform: 'win32' });
    hardExit(0, win.deps);
    expect(win.calls).toEqual(['exit 0']);

    const old = fake({ execve: undefined });
    hardExit(143, old.deps);
    expect(old.calls).toEqual(['exit 143']);

    const refused = fake({
      execve: () => {
        throw new Error('EPERM');
      },
    });
    hardExit(1, refused.deps);
    expect(refused.calls).toEqual(['emit 1', 'exit 1']);

    const listener = fake({
      emitExit: () => {
        throw new Error('listener');
      },
    });
    hardExit(0, listener.deps);
    expect(listener.calls).toEqual(['exit 0']);
  });

  it('never hands the shell anything but a status from 0 to 255', () => {
    for (const bad of [-1, 256, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const { deps, calls } = fake();
      hardExit(bad, deps);
      expect(calls).toEqual(['emit 1', `execve ${HARD_EXIT_SHELL} ["sh","-c","exit 1"] {}`, 'exit 1']);
    }
  });

  // The real thing, in a child process: a thread of libuv's pool is inside open(2) on a FIFO nobody
  // writes to (what a file operation on a disk that does not answer looks like), and the backstop
  // must still end the process, with the hub's code.
  const canExecve = process.platform !== 'win32' && typeof process.execve === 'function';
  it.skipIf(!canExecve)(
    'ends a process whose thread pool is stuck in a system call, with the hub’s exit code',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'sudocade-backstop-'));
      const fifo = join(dir, 'never-written');
      execFileSync('mkfifo', [fifo]);
      const script = join(dir, 'child.mts');
      writeFileSync(
        script,
        `import { open } from 'node:fs/promises';
import { exitBackstop } from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'src/commands/hub.ts')).href)};
void open(${JSON.stringify(fifo)}, 'r').then((h) => h.close(), () => undefined);
setTimeout(() => {
  process.stdout.write('armed;');
  if (process.argv[2] === 'plain') process.exit(75);
  else exitBackstop(75, undefined, 50);
}, 200);
`,
      );
      const run = (mode: string, waitMs: number): Promise<{ code: number | null; signal: string | null; out: string; ended: boolean; kill(): void }> =>
        new Promise((resolve) => {
          const child = spawn(process.execPath, ['--import', 'tsx', script, mode], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
          let out = '';
          let done = false;
          child.stderr.on('data', (d: Buffer) => void (out += `[stderr] ${d.toString()}`));
          child.stdout.on('data', (d: Buffer) => {
            out += d.toString();
            // The clock starts when the child is about to leave, not while tsx loads.
            if (out.includes('armed') && !done) setTimeout(() => finish(null, null, false), waitMs);
          });
          const finish = (code: number | null, signal: string | null, ended: boolean): void => {
            if (done) return;
            done = true;
            resolve({ code, signal, out, ended, kill: () => void child.kill('SIGKILL') });
          };
          child.on('exit', (code, signal) => finish(code, signal, true));
        });
      try {
        const hard = await run('backstop', 5_000);
        if (!hard.ended) hard.kill();
        expect(hard.out).toContain('armed');
        expect(hard.ended, 'the backstop ended the process').toBe(true);
        expect(hard.code).toBe(75);
        expect(hard.signal).toBeNull();

        // Why it is needed: the ordinary exit, in the same state, does not end the process.
        const plain = await run('plain', 1_500);
        expect(plain.out).toContain('armed');
        expect(plain.ended, 'process.exit() with a stuck pool thread is still waiting').toBe(false);
        plain.kill();
      } finally {
        // Let any thread still in open(2) go (a writer appears), then remove the FIFO.
        try {
          closeSync(openSync(fifo, 'r+'));
        } catch {
          // Nothing was waiting.
        }
        rmSync(dir, { recursive: true, force: true });
      }
    },
    40_000,
  );
});
