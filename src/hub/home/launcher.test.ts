// The hub launcher (home/launcher.ts): the generated sh script and .cmd, the checked-in package
// copies, and the installed file.
//
// Each script is run by its own interpreter only where that exists: the sh launcher tests are
// `it.skipIf(!posix)` (they run a fake sudocade written in sh, send signals and check stty), the .cmd
// tests are the "under cmd.exe" suite, skipped everywhere but Windows (restart on 75, 75 then 0; a
// failure status 2; the hand-over status; the restart limit). The text of both scripts, the
// checked-in copies and `launcherArgv` are checked on every platform. The 0700 mode of the installed
// launcher is asserted on POSIX only.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { TEARDOWN_SEQUENCE } from '../../engine/contracts/index.js';
import { ptySupported } from '../../engine/testing/paths.js';
import { spawnPty, type TerminalProfileName } from '../../engine/testing/pty.js';
import { sudocadePaths } from '../contracts/home.js';
import { HUB_DUPLICATE_EXIT_CODE, HUB_RESTART_EXIT_CODE, LAUNCHER_RESTART_LIMIT } from '../contracts/ipc.js';
import { makeTempHome, REPO_ROOT, type TempHome } from '../ipc/testing/helpers.js';
import { waitForNoneUnder } from '../testing/leftover.js';
import { createAtomicWriter } from './atomic.js';
import { hubLauncherCmd, hubLauncherSh, installLauncher, launcherArgv, PACKAGE_LAUNCHER_MAIN, shQuote } from './launcher.js';

const posix = process.platform !== 'win32';
let home: TempHome | undefined;
/** Process groups the signal tests started (launcher + fake hub); none may outlive its test. */
const groups = new Set<number>();

/** Kills a whole process group started with `detached: true`; fine if it is already gone. */
function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
  groups.delete(pid);
}

/**
 * A fake hub's wait loop. It is capped (about 15 s) so that a fake hub can never outlive a test run
 * that was itself killed before `afterEach`: an endless `while :` loop once left six of them
 * spinning for hours after an interrupted run.
 */
const CAPPED_WAIT = 'n=0; while [ "$n" -lt 300 ]; do sleep 0.05; n=$((n + 1)); done';

/** Every temporary home of this run: a fake hub runs as `<home>/fake-sudocade`, so its command line names one. */
const homesUsed: string[] = [];

/** A new temporary home, remembered for the check after the last test. */
async function launcherHome(): Promise<TempHome> {
  const h = await makeTempHome('sudocade-launcher-');
  homesUsed.push(h.dir);
  return h;
}

afterEach(async () => {
  for (const pid of [...groups]) killGroup(pid);
  await home?.cleanup();
  home = undefined;
});

// The leak this file once had (six fake hubs, started by the signal tests, still looping 14 hours
// after the run that made them) had no test: every test passed while the processes stayed.
afterAll(async () => {
  if (!posix) return;
  // A killed group is gone within milliseconds; two seconds are allowed on a busy machine.
  expect(await waitForNoneUnder(homesUsed), 'processes started by the launcher tests are still running').toEqual([]);
});

/** Installs a launcher whose "sudocade" is a sh script with `body`, and runs it with `args`. */
async function runWithFakeSudocade(body: string, args: readonly string[] = ['hub'], env: Record<string, string> = {}): Promise<{ status: number | null; stdout: string; stderr: string; runs: string[]; h: TempHome }> {
  const h = (home = await launcherHome());
  await mkdir(h.paths.bin, { recursive: true });
  const fake = join(h.dir, 'fake-sudocade');
  const runs = join(h.dir, 'runs');
  writeFileSync(fake, `#!/bin/sh\necho "run $*" >> ${shQuote(runs)}\n${body}\n`);
  chmodSync(fake, 0o755);
  const r = await installLauncher(h.paths, process.platform, { kind: 'self', self: [fake], home: h.dir }, createAtomicWriter());
  expect(r.ok).toBe(true);
  // No TTY here: stty fails quietly, and the window pause (needs a TTY) never waits.
  const p = spawnSync('sh', [h.paths.launcher, ...args], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', RUNS: runs, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 });
  let lines: string[] = [];
  try {
    lines = readFileSync(runs, 'utf8').trimEnd().split('\n');
  } catch {
    lines = [];
  }
  return { status: p.status, stdout: p.stdout, stderr: p.stderr, runs: lines, h };
}

describe('hubLauncherSh', () => {
  it('quotes every value and embeds the canonical teardown', () => {
    const text = hubLauncherSh({ kind: 'self', self: ['/opt/node', "/it's/main.js", '--flag'], home: '/tmp/a b' });
    expect(text.startsWith('#!/bin/sh\n')).toBe(true);
    expect(text).toContain(`'/opt/node' '/it'\\''s/main.js' '--flag' "$@"`);
    expect(text).toContain("SUDOCADE_HOME='/tmp/a b'\nexport SUDOCADE_HOME");
    expect(text).toContain(TEARDOWN_SEQUENCE.replaceAll('\x1b', '\\033'));
    expect(hubLauncherSh({ kind: 'self', self: ['/n'] })).not.toContain('SUDOCADE_HOME');
    expect(() => hubLauncherSh({ kind: 'self', self: [] })).toThrow();
  });

  it.skipIf(!posix)('is valid sh', async () => {
    home = await launcherHome();
    const file = join(home.dir, 'l.sh');
    writeFileSync(file, hubLauncherSh({ kind: 'self', self: ['/n', 'x'], home: '/h' }));
    expect(spawnSync('sh', ['-n', file]).status).toBe(0);
  });

  it.skipIf(!posix)('passes arguments and the exit status through, with SUDOCADE_HOME exported', async () => {
    const r = await runWithFakeSudocade('echo "home=$SUDOCADE_HOME"; exit 3', ['hub', '--window', "it's"]);
    expect(r.status).toBe(3);
    expect(r.runs).toEqual(["run hub --window it's"]);
    expect(r.stdout).toBe(`home=${r.h.dir}\n`);
  });

  it.skipIf(!posix)(`starts the hub again after exit ${HUB_RESTART_EXIT_CODE}`, async () => {
    const r = await runWithFakeSudocade(`n=$(wc -l < "$RUNS"); if [ "$n" -lt 3 ]; then exit ${HUB_RESTART_EXIT_CODE}; fi; exit 0`);
    expect(r.status).toBe(0);
    expect(r.runs).toHaveLength(3);
    expect(r.stderr).toBe('');
  });

  it.skipIf(!posix)('stops after 3 restarts within 60 s and says why', async () => {
    const r = await runWithFakeSudocade(`exit ${HUB_RESTART_EXIT_CODE}`);
    expect(r.runs).toHaveLength(4);
    expect(r.status).toBe(HUB_RESTART_EXIT_CODE);
    expect(r.stderr).toMatch(/asked to restart more than 3 times within 60 s/);
  });

  it.skipIf(!posix)(`runs the rewritten launcher after exit ${HUB_RESTART_EXIT_CODE} (an upgrade restart brings the new version back)`, async () => {
    const h = (home = await launcherHome());
    await mkdir(h.paths.bin, { recursive: true });
    const runs = join(h.dir, 'runs');
    const v1 = join(h.dir, 'sudocade-v1');
    const v2 = join(h.dir, 'sudocade-v2');
    const next = join(h.dir, 'launcher.v2');
    writeFileSync(next, hubLauncherSh({ kind: 'self', self: [v2], home: h.dir }));
    // v1 is what `sudocade open` from a newer sudocade finds: the launcher is replaced (atomically, as
    // installLauncher does) and the old hub asked to restart.
    writeFileSync(v1, `#!/bin/sh\necho "v1 $*" >> ${shQuote(runs)}\ncp ${shQuote(next)} ${shQuote(h.paths.launcher)}.tmp && mv ${shQuote(h.paths.launcher)}.tmp ${shQuote(h.paths.launcher)}\nexit ${HUB_RESTART_EXIT_CODE}\n`);
    writeFileSync(v2, `#!/bin/sh\necho "v2 $*" >> ${shQuote(runs)}\nexit 0\n`);
    chmodSync(v1, 0o755);
    chmodSync(v2, 0o755);
    expect((await installLauncher(h.paths, process.platform, { kind: 'self', self: [v1], home: h.dir }, createAtomicWriter())).ok).toBe(true);
    const p = spawnSync('sh', [h.paths.launcher, 'hub', '--window'], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 });
    expect(p.status).toBe(0);
    expect(readFileSync(runs, 'utf8').trimEnd().split('\n')).toEqual(['v1 hub --window', 'v2 hub --window']);
    expect(p.stderr).toBe('');
  });

  it.skipIf(!posix)('counts restarts across the re-exec, and ignores a restart count from the environment that is not its own', async () => {
    const r = await runWithFakeSudocade(`exit ${HUB_RESTART_EXIT_CODE}`, ['hub'], { SUDOCADE_HUB_RESTARTS: '$(touch /nonexistent/x) 9 9' });
    expect(r.runs).toHaveLength(4);
    expect(r.stderr).toMatch(/asked to restart more than 3 times within 60 s/);
  });

  it.skipIf(!posix)('restores the terminal after a hard kill, keeping the status', async () => {
    const r = await runWithFakeSudocade('kill -9 $$');
    expect(r.status).toBe(137);
    expect(r.stdout.endsWith(TEARDOWN_SEQUENCE)).toBe(true);
    expect(r.runs).toHaveLength(1);
  });

  it.skipIf(!posix)('restores after a crash signal (SEGV, ABRT): nothing ran in the hub', async () => {
    for (const [sig, status] of [['SEGV', 139], ['ABRT', 134]] as const) {
      const r = await runWithFakeSudocade(`kill -${sig} $$`);
      expect(r.status, sig).toBe(status);
      expect(r.stdout.endsWith(TEARDOWN_SEQUENCE), sig).toBe(true);
      expect(r.runs, sig).toHaveLength(1);
      await home?.cleanup();
      home = undefined;
    }
  });

  it.skipIf(!posix)('does not restore twice after a signal the hub handled, and never restarts on it', async () => {
    // The hub restores on HUP, INT, QUIT and TERM and exits 128+n, by itself or by re-raising.
    for (const [body, status] of [
      ['exit 130', 130],
      ['exit 143', 143],
      ['exit 129', 129],
      ['exit 131', 131],
      ['kill -TERM $$', 143],
    ] as const) {
      const r = await runWithFakeSudocade(`echo hub; ${body}`);
      expect(r.status, body).toBe(status);
      expect(r.stdout, body).toBe('hub\n');
      expect(r.runs, body).toHaveLength(1);
      await home?.cleanup();
      home = undefined;
    }
  });

  it('puts back the saved line settings rather than `stty sane`', () => {
    const script = hubLauncherSh({ kind: 'self', self: ['/n'] });
    expect(script).toContain('sudocade_stty=$(stty -g 2>/dev/null)');
    // `stty sane` only when nothing was saved (stdin was not a terminal).
    expect(script).toContain('if [ -n "$sudocade_stty" ] && stty "$sudocade_stty" 2>/dev/null; then :; else stty sane 2>/dev/null; fi');
  });

  it.skipIf(!posix)('writes nothing extra after a normal exit (the hub restored already)', async () => {
    const r = await runWithFakeSudocade('echo bye; exit 3');
    expect(r.status).toBe(3);
    expect(r.stdout).toBe('bye\n');
  });

  // Regression: the launcher's traps only recorded a HUP or TERM aimed at it alone (`sudocade open
  // --here` passing on its own, `kill`, a supervisor), so the hub never heard of it and played on.
  const shells = ['/bin/sh', '/bin/dash', '/bin/bash'].filter((sh) => posix && existsSync(sh));
  for (const sh of shells) {
    for (const sig of ['SIGTERM', 'SIGHUP'] as const) {
      it(`passes a ${sig} aimed at the launcher alone on to the hub (${sh})`, async () => {
        const h = (home = await launcherHome());
        await mkdir(h.paths.bin, { recursive: true });
        const fake = join(h.dir, 'fake-sudocade');
        const runs = join(h.dir, 'runs');
        const code = sig === 'SIGTERM' ? 143 : 129;
        const name = sig.slice(3);
        writeFileSync(fake, `#!/bin/sh\ntrap 'echo "got ${name}" >> ${shQuote(runs)}; exit ${code}' ${name}\necho "run $*" >> ${shQuote(runs)}\n${CAPPED_WAIT}\nexit 9\n`);
        chmodSync(fake, 0o755);
        expect((await installLauncher(h.paths, process.platform, { kind: 'self', self: [fake] }, createAtomicWriter())).ok).toBe(true);
        // detached: its own process group, so a failed or cut-off test can kill the launcher AND the
        // fake hub it started (killing the launcher alone used to leave the hub looping for good).
        const child = spawn(sh, [h.paths.launcher, 'hub'], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
        if (child.pid !== undefined) groups.add(child.pid);
        const exited = new Promise<number | null>((resolve) => child.once('exit', (c) => resolve(c)));
        for (let i = 0; i < 200 && !(existsSync(runs) && readFileSync(runs, 'utf8').includes('run hub')); i++) await new Promise((r) => setTimeout(r, 10));
        // The launcher's pid only, not its process group.
        child.kill(sig);
        const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 5_000));
        const status = await Promise.race([exited, timeout]);
        killGroup(child.pid);
        expect(status).toBe(code);
        expect(readFileSync(runs, 'utf8').trimEnd().split('\n')).toEqual(['run hub', `got ${name}`]);
      }, 15_000);
    }

    // RT-06: catches a revert of the `kill -0` wait loop (the launcher left on the first trapped
    // signal: exit 130 under a live hub) or of the INT/QUIT traps (QUIT killed the launcher).
    for (const sig of ['SIGINT', 'SIGQUIT', 'SIGTSTP'] as const) {
      it(`a ${sig} to the whole group leaves the launcher waiting for the hub, which decides (${sh})`, async () => {
        const h = (home = await launcherHome());
        await mkdir(h.paths.bin, { recursive: true });
        // The "hub" ignores the signal (as the real one does in raw mode), plays on, then exits 3.
        const fake = join(h.dir, 'fake-sudocade');
        const runs = join(h.dir, 'runs');
        const name = sig.slice(3);
        writeFileSync(fake, `#!/bin/sh
trap '' ${name}
echo "run $*" >> ${shQuote(runs)}
sleep 0.6
echo "done" >> ${shQuote(runs)}
exit 3
`);
        chmodSync(fake, 0o755);
        expect((await installLauncher(h.paths, process.platform, { kind: 'self', self: [fake] }, createAtomicWriter())).ok).toBe(true);
        // detached: its own process group, so the group signal reaches the launcher and the hub only.
        const child = spawn(sh, [h.paths.launcher, 'hub'], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
        if (child.pid !== undefined) groups.add(child.pid);
        const exited = new Promise<number | null>((resolve) => child.once('exit', (c) => resolve(c)));
        for (let i = 0; i < 200 && !(existsSync(runs) && readFileSync(runs, 'utf8').includes('run hub')); i++) await new Promise((r) => setTimeout(r, 10));
        process.kill(-child.pid!, sig);
        const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 5_000));
        const status = await Promise.race([exited, timeout]);
        killGroup(child.pid);
        // Not stopped, not gone early: the hub's own status, after the hub ended.
        expect(status).toBe(3);
        expect(readFileSync(runs, 'utf8').trimEnd().split('\n')).toEqual(['run hub', 'done']);
      }, 15_000);
    }

    it(`hands the hub its own stdin although it runs in the background (${sh})`, async () => {
      const h = (home = await launcherHome());
      await mkdir(h.paths.bin, { recursive: true });
      const fake = join(h.dir, 'fake-sudocade');
      writeFileSync(fake, '#!/bin/sh\nread -r line\necho "read=$line"\n');
      chmodSync(fake, 0o755);
      expect((await installLauncher(h.paths, process.platform, { kind: 'self', self: [fake] }, createAtomicWriter())).ok).toBe(true);
      const p = spawnSync(sh, [h.paths.launcher, 'hub'], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, input: 'quack\n', encoding: 'utf8', timeout: 10_000 });
      expect(p.status).toBe(0);
      expect(p.stdout).toBe('read=quack\n');
      expect(p.stderr).toBe('');
    });
  }

  it.skipIf(!posix)(`passes the hand-over status ${HUB_DUPLICATE_EXIT_CODE} through (another hub took the request)`, async () => {
    const r = await runWithFakeSudocade(`exit ${HUB_DUPLICATE_EXIT_CODE}`, ['hub']);
    expect(r.status).toBe(HUB_DUPLICATE_EXIT_CODE);
    expect(r.runs).toHaveLength(1);
    expect(hubLauncherSh({ kind: 'self', self: ['/n'] })).toContain(`0|${HUB_DUPLICATE_EXIT_CODE}|129|130|131|143) ;;`);
  });

  it.skipIf(!posix)('never waits for Enter without a terminal, even in a hub window', async () => {
    const r = await runWithFakeSudocade('exit 1', ['hub'], { SUDOCADE_HUB: '1' });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe('');
  });
});

// Ghostty and Terminal.app keep a window whose command ended, so the launcher closes its own. Run in a
// simulated terminal, with an `osascript` that only writes down what it was asked.
describe.skipIf(!posix || !ptySupported())('the end of a hub window', () => {
  async function endOfWindow(profile: TerminalProfileName, options: { readonly body?: string; readonly env?: Record<string, string>; readonly answer?: string; readonly keys?: string } = {}): Promise<{ readonly status: number | null | undefined; readonly asked: () => string[]; readonly tty: string }> {
    const h = (home = await launcherHome());
    await mkdir(h.paths.bin, { recursive: true });
    const tools = join(h.dir, 'tools');
    await mkdir(tools);
    const asked = join(h.dir, 'asked');
    const write = (path: string, text: string): void => {
      writeFileSync(path, text);
      chmodSync(path, 0o755);
    };
    write(join(tools, 'osascript'), `#!/bin/sh\nfor a in "$@"; do last=$a; done\necho "$4 <- $last" >> ${shQuote(asked)}\necho ${shQuote(options.answer ?? '')}\n`);
    const fake = join(h.dir, 'fake-sudocade');
    write(fake, `#!/bin/sh\ntty > ${shQuote(join(h.dir, 'tty'))}\n${options.body ?? 'exit 0'}\n`);
    expect((await installLauncher(h.paths, process.platform, { kind: 'self', self: [fake], home: h.dir }, createAtomicWriter())).ok).toBe(true);
    const s = await spawnPty(['sh', h.paths.launcher, 'hub'], { cols: 80, rows: 24, profile, env: { PATH: `${tools}:${process.env.PATH ?? '/usr/bin:/bin'}`, SUDOCADE_HUB: '1', ...options.env } });
    try {
      if (options.keys !== undefined) {
        await s.waitForText('Press Enter to close this window.');
        expect(existsSync(asked)).toBe(false);
        await s.press(options.keys);
      }
      const status = await s.waitForExit();
      return {
        status: status.code,
        asked: () => (existsSync(asked) ? readFileSync(asked, 'utf8').trimEnd().split('\n') : []),
        tty: readFileSync(join(h.dir, 'tty'), 'utf8').trim(),
      };
    } finally {
      await s.close();
    }
  }

  it('Ghostty: closes the terminal on its own tty, and the status stays the hub\'s', async () => {
    const r = await endOfWindow('ghostty');
    expect(r.status).toBe(0);
    expect(r.tty).toMatch(/^\/dev\//);
    expect(r.asked()).toEqual([`if application id "com.mitchellh.ghostty" is running then tell application id "com.mitchellh.ghostty" to close (first terminal whose tty is (item 1 of argv) and pid is not 0) <- ${r.tty}`]);
  });

  it('Terminal.app: closes its window after the script ended, and only one without other tabs', async () => {
    const r = await endOfWindow('terminal-app', { answer: '4711' });
    expect(r.status).toBe(0);
    await expect.poll(() => r.asked().length, { timeout: 5_000 }).toBe(2);
    const [find, close] = r.asked();
    expect(find).toContain('is not running then return');
    expect(find).toContain(`<- ${r.tty}`);
    expect(close).toBe('tell application id "com.apple.Terminal" to close (first window whose id is ((item 1 of argv) as integer)) saving no <- 4711');
  });

  it('Terminal.app: leaves the window alone when it was not found', async () => {
    const r = await endOfWindow('terminal-app');
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(r.asked()).toHaveLength(1);
  });

  it('a failure is read first: the window closes after Enter', async () => {
    const r = await endOfWindow('ghostty', { body: 'exit 2', keys: 'enter' });
    expect(r.status).toBe(2);
    expect(r.asked()).toHaveLength(1);
  });

  it('asks nobody in another terminal, or in a terminal the player opened', async () => {
    expect((await endOfWindow('kitty')).asked()).toEqual([]);
    expect((await endOfWindow('ghostty', { env: { SUDOCADE_HUB: '' } })).asked()).toEqual([]);
  });
});

describe('shQuote', () => {
  it('quotes for sh', () => {
    expect(shQuote('plain')).toBe("'plain'");
    expect(shQuote("a'b")).toBe("'a'\\''b'");
    expect(shQuote('$HOME `x`')).toBe("'$HOME `x`'");
  });
});

describe('hubLauncherCmd', () => {
  it('quotes for cmd.exe, doubles percent signs and uses CRLF', () => {
    const text = hubLauncherCmd({ kind: 'self', self: ['C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\A&B 100%\\main.js'], home: 'C:\\Users\\A&B\\sudocade' })!;
    expect(text.split('\r\n').length).toBeGreaterThan(30);
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
    expect(text).toContain('setlocal EnableExtensions DisableDelayedExpansion');
    expect(text).toContain('"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\A&B 100%%\\main.js" %*');
    expect(text).toContain('set "SUDOCADE_HOME=C:\\Users\\A&B\\sudocade"');
    expect(text).toContain(`if not "%sudocade_status%"=="${HUB_RESTART_EXIT_CODE}" goto sudocade_done`);
    expect(text).toContain('if %sudocade_status% LSS 0 "C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\A&B 100%%\\main.js" term-reset');
    expect(text).not.toMatch(/EnableDelayedExpansion/);
  });

  it('refuses values cmd.exe cannot hold', () => {
    expect(hubLauncherCmd({ kind: 'self', self: ['C:\\a"b\\node.exe'] })).toBeUndefined();
    expect(hubLauncherCmd({ kind: 'self', self: ['C:\\node.exe'], home: 'C:\\x\ny' })).toBeUndefined();
    expect(hubLauncherCmd({ kind: 'self', self: [] })).toBeUndefined();
  });

  it('matches the checked-in scripts/launcher/sudocade-hub.cmd', () => {
    expect(readFileSync(join(REPO_ROOT, 'scripts', 'launcher', 'sudocade-hub.cmd'), 'utf8')).toBe(hubLauncherCmd({ kind: 'package' }));
  });

  // RT-06: the package copies live in scripts/launcher/, two levels below the repo's dist/.
  it('keeps %~dp0 an expansion in the package launcher, pointing at the repo\'s dist/', () => {
    expect(hubLauncherCmd({ kind: 'package' })).toContain('set "sudocade_main=%~dp0..\\..\\dist\\main.js"');
    expect(PACKAGE_LAUNCHER_MAIN).toBe('../../dist/main.js');
  });

  it(`never keeps a hub window open after a hand-over (${HUB_DUPLICATE_EXIT_CODE}) or a handled signal`, () => {
    expect(hubLauncherCmd({ kind: 'package' })).toContain(`if "%SUDOCADE_HUB%"=="1" if not "%sudocade_status%"=="0" if not "%sudocade_status%"=="${HUB_DUPLICATE_EXIT_CODE}"`);
  });

  it('gives Windows Terminal a clean exit, which closes the tab', () => {
    const lines = hubLauncherCmd({ kind: 'package' })!.split('\r\n');
    expect(lines[lines.indexOf('exit /b %sudocade_status%') - 1]).toBe('if defined SUDOCADE_WT_WINDOW exit /b 0');
  });

  // RT-04: the generated .cmd really runs under cmd.exe. The stub "sudocade" is node with a script, as
  // the installed launcher's command is (node.exe and main.js): it records every run and exits with
  // the next status of a list. (A .cmd stub would not do: a batch file run from a batch file without
  // `call` never returns to it.) Windows only, so it is skipped everywhere else.
  describe.skipIf(process.platform !== 'win32')('under cmd.exe', () => {
    /** Installs the launcher for a node stub that exits with `statuses` in turn, and runs it. */
    async function runCmd(statuses: readonly number[], args: readonly string[] = ['hub', '--window']): Promise<{ status: number | null; stderr: string; runs: string[] }> {
      const h = (home = await launcherHome());
      await mkdir(h.paths.bin, { recursive: true });
      const runs = join(h.dir, 'runs.txt');
      const stub = join(h.dir, 'stub.mjs');
      writeFileSync(
        stub,
        [
          "import { appendFileSync, readFileSync } from 'node:fs';",
          `const runs = ${JSON.stringify(runs)};`,
          `const statuses = ${JSON.stringify(statuses)};`,
          "appendFileSync(runs, `${process.argv.slice(2).join(' ')} home=${process.env.SUDOCADE_HOME ?? ''}\\n`);",
          "const n = readFileSync(runs, 'utf8').trimEnd().split('\\n').length;",
          'process.exit(statuses[Math.min(n, statuses.length) - 1]);',
          '',
        ].join('\n'),
      );
      const installed = await installLauncher(h.paths, 'win32', { kind: 'self', self: [process.execPath, stub], home: h.dir }, createAtomicWriter());
      expect(installed.ok).toBe(true);
      const argv = launcherArgv(h.paths, 'win32', args, process.env);
      if (argv === undefined) throw new Error(`the temp home ${h.dir} is not safe on a cmd.exe line`);
      const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
      let lines: string[] = [];
      try {
        lines = readFileSync(runs, 'utf8').trimEnd().split(/\r?\n/);
      } catch {
        lines = [];
      }
      return { status: r.status, stderr: r.stderr, runs: lines };
    }

    it(`starts the hub again after exit ${HUB_RESTART_EXIT_CODE}, twice, then passes 0 through; every run gets the arguments and SUDOCADE_HOME`, async () => {
      const r = await runCmd([HUB_RESTART_EXIT_CODE, HUB_RESTART_EXIT_CODE, 0]);
      expect(r.status).toBe(0);
      expect(r.runs).toHaveLength(3);
      for (const line of r.runs) expect(line).toBe(`hub --window home=${home!.dir}`);
      expect(r.stderr).toBe('');
    }, 60_000);

    it('passes a failure status through without a restart', async () => {
      const r = await runCmd([2]);
      expect(r.status).toBe(2);
      expect(r.runs).toHaveLength(1);
    }, 60_000);

    it(`passes the hand-over status ${HUB_DUPLICATE_EXIT_CODE} through`, async () => {
      const r = await runCmd([HUB_DUPLICATE_EXIT_CODE]);
      expect(r.status).toBe(HUB_DUPLICATE_EXIT_CODE);
      expect(r.runs).toHaveLength(1);
    }, 60_000);

    it(`stops after ${LAUNCHER_RESTART_LIMIT.max} restarts within ${LAUNCHER_RESTART_LIMIT.windowMs / 1000} s and says why`, async () => {
      const r = await runCmd([HUB_RESTART_EXIT_CODE]);
      expect(r.status).toBe(HUB_RESTART_EXIT_CODE);
      expect(r.runs).toHaveLength(LAUNCHER_RESTART_LIMIT.max + 1);
      expect(r.stderr).toContain('restart');
    }, 60_000);
  });
});

describe('the checked-in package launchers (scripts/launcher)', () => {
  it('sudocade-hub.sh is the generator\'s package launcher, byte for byte', () => {
    expect(readFileSync(join(REPO_ROOT, 'scripts', 'launcher', 'sudocade-hub.sh'), 'utf8')).toBe(hubLauncherSh({ kind: 'package' }));
  });

  it.skipIf(!posix)('sudocade-hub.sh is valid sh and runs SUDOCADE_MAIN with SUDOCADE_NODE from any directory', async () => {
    const script = join(REPO_ROOT, 'scripts', 'launcher', 'sudocade-hub.sh');
    expect(spawnSync('sh', ['-n', script]).status).toBe(0);
    home = await launcherHome();
    const node = join(home.dir, 'fake-node');
    writeFileSync(node, '#!/bin/sh\necho "main=$1 args=$2 $3"\n');
    chmodSync(node, 0o755);
    const r = spawnSync('sh', [script, 'hub', '--window'], { cwd: home.dir, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', SUDOCADE_NODE: node }, encoding: 'utf8', timeout: 10_000 });
    expect(r.status).toBe(0);
    // The default entry is the repo's own dist/main.js (scripts/launcher → ../../dist).
    expect(r.stdout).toBe(`main=${join(REPO_ROOT, 'scripts', 'launcher')}/../../dist/main.js args=hub --window\n`);
    const custom = spawnSync('sh', [script, 'x'], { cwd: '/', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', SUDOCADE_NODE: node, SUDOCADE_MAIN: '/opt/main.js' }, encoding: 'utf8', timeout: 10_000 });
    expect(custom.stdout).toBe('main=/opt/main.js args=x \n');
  });
});

describe('installLauncher', () => {
  it('writes the launcher 0700 once and rewrites it only when it changes', async () => {
    home = await launcherHome();
    await mkdir(home.paths.bin, { recursive: true });
    const w = createAtomicWriter();
    const a = await installLauncher(home.paths, process.platform, { kind: 'self', self: ['/n', '/m.js'] }, w);
    expect(a).toEqual({ ok: true, path: home.paths.launcher, changed: true });
    if (posix) expect((await stat(home.paths.launcher)).mode & 0o777).toBe(0o700);
    expect((await installLauncher(home.paths, process.platform, { kind: 'self', self: ['/n', '/m.js'] }, w)).ok && true).toBe(true);
    expect(await installLauncher(home.paths, process.platform, { kind: 'self', self: ['/n', '/m.js'] }, w)).toMatchObject({ changed: false });
    expect(await installLauncher(home.paths, process.platform, { kind: 'self', self: ['/n2', '/m.js'] }, w)).toMatchObject({ changed: true });
    // The command as this platform's launcher quotes it: sh on POSIX, cmd.exe in the .cmd.
    expect(await readFile(home.paths.launcher, 'utf8')).toContain(posix ? "'/n2'" : '"/n2"');
  });

  it('says why it cannot install', async () => {
    home = await launcherHome();
    expect(await installLauncher(home.paths, process.platform, { kind: 'self', self: [] }, createAtomicWriter())).toEqual({ ok: false, reason: 'unknown command' });
    expect(await installLauncher(home.paths, process.platform, { kind: 'self', self: ['/n'] }, createAtomicWriter())).toMatchObject({ ok: false, reason: expect.stringMatching(/cannot write/) });
  });
});

describe('launcherArgv', () => {
  const posixPaths = sudocadePaths({ env: { SUDOCADE_HOME: '/h' }, platform: 'linux', homedir: '/home/d', uid: 1 });
  const winPaths = sudocadePaths({ env: { SUDOCADE_HOME: 'C:\\Users\\D\\sudocade' }, platform: 'win32', homedir: 'C:\\Users\\D', username: 'd' });

  it('runs the script directly on POSIX', () => {
    expect(launcherArgv(posixPaths, 'linux', ['hub', '--window'])).toEqual(['/h/bin/sudocade-hub', 'hub', '--window']);
  });

  it('runs the .cmd through cmd.exe on Windows, never as the program', () => {
    expect(launcherArgv(winPaths, 'win32', ['hub', '--window'], { ComSpec: 'C:\\Windows\\system32\\cmd.exe' })).toEqual([
      'C:\\Windows\\system32\\cmd.exe',
      '/d',
      '/c',
      'C:\\Users\\D\\sudocade\\bin\\sudocade-hub.cmd',
      'hub',
      '--window',
    ]);
    expect(launcherArgv(winPaths, 'win32', ['hub'])?.[0]).toBe('cmd.exe');
    const percent = sudocadePaths({ env: { SUDOCADE_HOME: 'C:\\100%\\sudocade' }, platform: 'win32', homedir: 'C:\\', username: 'd' });
    expect(launcherArgv(percent, 'win32', ['hub'])).toBeUndefined();
  });
});
