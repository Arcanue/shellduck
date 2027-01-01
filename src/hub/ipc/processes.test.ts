// Multi-process tests: real hub and `sudocade open` processes (the fixtures, run with tsx) racing on
// one temporary home: what a killed hub leaves, five clients at once, and a restart through the
// launcher. Runs against the endpoint of this platform (a Unix socket in the temp home; on Windows
// the named pipe derived from it) and through this platform's launcher (sh, or cmd.exe on the .cmd).
//
// Not asserted on Windows (`if (posix)` inside tests that otherwise run everywhere), because the
// thing does not exist there: the socket file a killed hub leaves behind and the `refused` connect
// it causes. A pipe goes with its owner, so there the endpoint is simply `absent` after the kill.
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readHubInfo } from './hub-info.js';
import { callHub, connectHub } from './client.js';
import { runOpenFlow } from './open-flow.js';
import { startHubServer } from './server.js';
import { createAtomicWriter, ensureHome, installLauncher, launcherArgv } from '../home/index.js';
import { fakeHandler, fixtureArgv, makeTempHome, REPO_ROOT, waitFor, type TempHome } from './testing/helpers.js';
import type { OpenResult } from '../contracts/open.js';

const posix = process.platform !== 'win32';
let home: TempHome | undefined;
const children: ChildProcess[] = [];
const extraPids: number[] = [];

afterEach(async () => {
  for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  for (const pid of extraPids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
  await home?.cleanup();
  home = undefined;
});

interface Run {
  readonly child: ChildProcess;
  readonly stdout: () => string;
  readonly exited: Promise<number | null>;
}

function run(argv: readonly string[], env: Record<string, string>): Run {
  const [cmd, ...args] = argv as [string, ...string[]];
  const child = spawn(cmd, args, { cwd: REPO_ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let out = '';
  child.stdout?.setEncoding('utf8').on('data', (d: string) => (out += d));
  child.stderr?.setEncoding('utf8').on('data', () => undefined);
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, stdout: () => out, exited };
}

const logLines = (file: string): string[] => {
  try {
    return readFileSync(file, 'utf8').trimEnd().split('\n').filter(Boolean);
  } catch {
    return [];
  }
};

const status = (h: TempHome) => callHub('status', {}, { paths: h.paths, owner: h.owner, timeoutMs: 2_000, tokenWaitMs: 0 });

describe('hub processes', () => {
  it('takes over the endpoint a killed hub (kill -9) left behind', async () => {
    const h = (home = await makeTempHome());
    const first = run(fixtureArgv('hub-process.ts'), h.env);
    await waitFor(() => (first.stdout().startsWith('started') ? true : undefined), 15_000);
    first.child.kill('SIGKILL');
    await first.exited;
    // hub.json stays (with the dead hub's pid and token); nothing answers.
    expect((await readHubInfo(h.paths))?.pid).toBe(first.child.pid);
    // POSIX: the socket file stays too, and a connect to it is refused. Windows: the pipe is gone.
    const left = posix ? 'refused' : 'absent';
    if (posix) expect((await stat(h.paths.endpoint.path)).isSocket()).toBe(true);
    const probe = await connectHub(h.paths.endpoint, h.owner, 150);
    expect(probe).toMatchObject({ ok: false, reason: left });
    expect(await status(h)).toMatchObject({ kind: 'unreachable', reason: left });

    const r = await startHubServer({ paths: h.paths, platform: process.platform, version: '0.3.1', handler: fakeHandler('0.3.1') });
    expect(r.kind).toBe('started');
    if (r.kind !== 'started') return;
    expect((await readHubInfo(h.paths))?.pid).toBe(process.pid);
    expect(await status(h)).toMatchObject({ kind: 'ok', result: { hub: { version: '0.3.1' } } });
    await r.server.close();
  }, 30_000);

  it('lets exactly one of five hubs started at once (after a killed one; on POSIX on its stale socket) run', async () => {
    const h = (home = await makeTempHome());
    const log = join(h.dir, 'starts.log');
    const first = run(fixtureArgv('hub-process.ts'), h.env);
    await waitFor(() => (first.stdout().startsWith('started') ? true : undefined), 15_000);
    first.child.kill('SIGKILL');
    await first.exited;

    const five = Array.from({ length: 5 }, () => run(fixtureArgv('hub-process.ts'), { ...h.env, FIXTURE_LOG: log }));
    await waitFor(() => (logLines(log).length === 5 ? true : undefined), 20_000);
    const kinds = logLines(log).map((l) => l.split(' ')[0]);
    expect(kinds.filter((k) => k === 'started')).toHaveLength(1);
    expect(kinds.filter((k) => k === 'duplicate')).toHaveLength(4);
    // The duplicates exit 0; the one hub keeps answering.
    const codes = await Promise.all(five.filter((f) => !f.stdout().startsWith('started')).map((f) => f.exited));
    expect(codes).toEqual([0, 0, 0, 0]);
    expect(await status(h)).toMatchObject({ kind: 'ok' });
    expect(await callHub('quit', {}, { paths: h.paths, owner: h.owner, timeoutMs: 2_000 })).toMatchObject({ kind: 'ok' });
    expect(await five.find((f) => f.stdout().startsWith('started'))?.exited).toBe(0);
  }, 40_000);

  it('opens exactly one hub window when five `sudocade open` run at once', async () => {
    const h = (home = await makeTempHome());
    const log = join(h.dir, 'events.log');
    const env = { ...h.env, FIXTURE_LOG: log };
    const clients = Array.from({ length: 5 }, () => run(fixtureArgv('open-process.ts'), env));
    const codes = await Promise.all(clients.map((c) => c.exited));
    const results = clients.map((c) => JSON.parse(c.stdout().trim()) as OpenResult);
    for (const p of logLines(log).filter((l) => l.startsWith('window ') || l.startsWith('started '))) extraPids.push(Number(p.split(' ')[1]));
    expect(codes).toEqual([0, 0, 0, 0, 0]);
    expect(logLines(log).filter((l) => l.startsWith('window '))).toHaveLength(1);
    expect(logLines(log).filter((l) => l.startsWith('started '))).toHaveLength(1);
    expect(results.filter((r) => r.outcome === 'launched')).toHaveLength(1);
    expect(results.filter((r) => r.outcome === 'focused')).toHaveLength(4);
    expect(await callHub('quit', {}, { paths: h.paths, owner: h.owner, timeoutMs: 2_000 })).toMatchObject({ kind: 'ok' });
  }, 60_000);

  it('restarts an older hub through the launcher when a newer client asks (version handshake)', async () => {
    const h = (home = await makeTempHome());
    const log = join(h.dir, 'starts.log');
    const versionFile = join(h.dir, 'version');
    await writeFile(versionFile, '0.3.0\n');
    await ensureHome(h.paths, h.owner);
    const installed = await installLauncher(h.paths, process.platform, { kind: 'self', self: fixtureArgv('hub-process.ts'), home: h.dir }, createAtomicWriter());
    expect(installed.ok).toBe(true);
    // The launcher as this platform runs it: the sh script, or the .cmd through cmd.exe.
    const hubArgs = ['hub', '--window', '--from', 'shell'];
    const launcherCommand = posix ? ['/bin/sh', h.paths.launcher, ...hubArgs] : launcherArgv(h.paths, 'win32', hubArgs, process.env);
    if (launcherCommand === undefined) throw new Error(`the temp home ${h.dir} is not safe on a cmd.exe line`);
    const launcher = run(launcherCommand, { FIXTURE_VERSION_FILE: versionFile, FIXTURE_LOG: log });
    await waitFor(() => (logLines(log).length === 1 ? true : undefined), 15_000);
    expect(logLines(log)[0]).toMatch(/^started \d+ 0\.3\.0$/);

    // A newer sudocade is installed, and its `sudocade open` finds the old hub.
    await writeFile(versionFile, '0.4.0\n');
    let windows = 0;
    const result = await runOpenFlow(
      { from: 'shell', json: true, here: false },
      {
        paths: h.paths,
        owner: h.owner,
        version: '0.4.0',
        interactive: false,
        remote: false,
        now: Date.now,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        claim: async () => ({ won: false, reason: 'held' }),
        release: async () => undefined,
        openWindow: async () => {
          windows++;
          return { ok: false, reason: 'not in this test' };
        },
        runHere: async () => 1,
      },
    );
    expect(windows).toBe(0);
    expect(result).toMatchObject({ outcome: 'focused', exitCode: 0, hubVersion: '0.4.0' });
    expect(result.steps).toContain('restart');
    const starts = logLines(log);
    expect(starts).toHaveLength(2);
    expect(starts[1]).toMatch(/^started \d+ 0\.4\.0$/);
    expect((await readHubInfo(h.paths))?.version).toBe('0.4.0');
    // The launcher is still there, running the new hub; quitting ends both.
    expect(launcher.child.exitCode).toBeNull();
    expect(await callHub('quit', {}, { paths: h.paths, owner: h.owner, timeoutMs: 2_000 })).toMatchObject({ kind: 'ok' });
    expect(await launcher.exited).toBe(0);
  }, 60_000);
});
