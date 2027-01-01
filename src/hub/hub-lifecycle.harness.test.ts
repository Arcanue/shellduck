// The hub's lifecycle under the harness pty (`sudocade hub` from source, windows faked): signals at
// every point of the startup, signals and an IPC quit once it runs (with a classic game holding the
// terminal), a crash in the middle of a game, the refusal on a terminal that cannot show it, and
// what the composition root wires while it runs (the preview under a dialog, the bell during a
// classic game, the pause clock, Ctrl+Z in a hand-over under `sudocade open --here`). Each test names
// the revert it catches. Skipped when there is no pty (no python3) and on Windows (POSIX signals).
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { ptySupported } from '../engine/testing/paths.js';
import type { PtySession } from '../engine/testing/pty.js';
import { eventsOf, findFrames, recordingFromEvents, type RecordingEvent } from '../engine/testing/recording.js';
import { sudocadePaths } from './contracts/home.js';
import { callHub } from './ipc/index.js';
import { atHome, codexHookEvent, expectCleanExit, makeHubHome, openGamePage, outputAfterAltScreen, playGame, quitHub, selectGame, shot, startSudocade, waitForHome, type HubHome } from './testing/hub-harness.js';

let homes: HubHome[] = [];
afterEach(() => {
  for (const h of homes) h.cleanup();
  homes = [];
});
const home = (): HubHome => {
  const h = makeHubHome();
  homes.push(h);
  return h;
};

const EXIT_CODES = { INT: 130, TERM: 143, HUP: 129 } as const;

/** The repository root: the working directory `startSudocade` runs the hub in. */
const REPO = resolve(import.meta.dirname, '..', '..');

/** The hub's paths for a harness home (the same SUDOCADE_HOME and HOME the hub got). */
function pathsOf(h: HubHome) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  return { paths: sudocadePaths({ env: h.env, platform: process.platform, homedir: h.dir, ...(uid !== undefined ? { uid } : {}) }), owner: { platform: process.platform, ...(uid !== undefined ? { uid } : {}) } };
}

const hubLog = (h: HubHome): string => {
  try {
    return readFileSync(join(h.sudocade, 'log', 'hub.log'), 'utf8');
  } catch {
    return '';
  }
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Frames (synchronized updates) written after the mark `from`. */
function framesSince(app: PtySession, from: string): number {
  const rec = recordingFromEvents(app.events);
  const at = eventsOf(rec, 'mark').find((m) => m.label === from)?.t;
  expect(at, `mark ${from}`).toBeDefined();
  return findFrames(rec).frames.filter((f) => f.t > at!).length;
}

/** Standalone BEL bytes in `bytes` (not the terminator of an OSC string). */
function bells(bytes: Uint8Array): number {
  return Buffer.from(bytes).toString('latin1').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').split('\x07').length - 1;
}

/** The command line of a process, or '' when it is gone. */
function commandOf(pid: number): string {
  try {
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  } catch {
    return '';
  }
}

/** The process state letters (`ps -o stat=`) of `pids` that still exist. */
function states(pids: readonly number[]): string[] {
  return pids.flatMap((pid) => {
    try {
      return [`${pid}:${execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim()}`];
    } catch {
      return [];
    }
  });
}

/** Nothing but the close sentinel (DA1 query) may follow the last `?1049l`; nothing at all if it never entered. */
function expectNothingAfterTeardown(app: PtySession): void {
  const text = Buffer.from(app.output()).toString('latin1');
  if (text.includes('\x1b[?1049h')) expect(['', '\x1b[c']).toContain(outputAfterAltScreen(app));
  else expect(text, 'no frame without the alternate screen').not.toMatch(/\x1b\[\?2026h|\x1b\[\?25l|\x1b\[38;2;/);
}

describe.skipIf(!ptySupported() || process.platform === 'win32')('the hub lifecycle under the harness', () => {
  // RT-01: catches a revert of TermSession.attachWriter's "closed is final" check or of main.ts
  // skipping the display after a signal: a frame then lands on the main screen after the teardown
  // (cursor hidden, SGR set), while the exit code says the hub restored.
  for (const sig of ['INT', 'TERM', 'HUP'] as const) {
    it(`a SIG${sig} 0-40 ms after the first output byte restores the terminal every time, and nothing follows the teardown`, async () => {
      for (const offset of [0, 6, 12, 20, 40]) {
        const h = home();
        const app = await startSudocade(h, ['hub']);
        try {
          await app.waitForEvent((e): e is RecordingEvent => e.type === 'out', { timeoutMs: 30_000 });
          if (offset > 0) await app.run(`wait ${offset}ms`);
          await app.signal(sig);
          const exit = await app.waitForExit({ timeoutMs: 8000 });
          expect(exit.code, `exit after SIG${sig} at +${offset} ms`).toBe(EXIT_CODES[sig]);
          expectCleanExit(app, EXIT_CODES[sig]);
          expectNothingAfterTeardown(app);
          // The socket and hub.json are gone: the next `sudocade` starts a new hub at once.
          const { paths } = pathsOf(h);
          expect(existsSync(paths.hubInfo), `hub.json after SIG${sig} at +${offset} ms`).toBe(false);
        } finally {
          await app.close();
        }
      }
    }, 120_000);
  }

  // RT-23 + RT-13: whole-hub SIGTERM once the hub runs: restored, exit 143, socket gone, and the log
  // names the signal (catches a revert to reason 'quit' for signals).
  it('a SIGTERM to the whole job restores, exits 143 and logs the signal', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub']);
    try {
      await waitForHome(app);
      await app.signal('TERM');
      await app.waitForExit({ timeoutMs: 8000 });
      expectCleanExit(app, 143);
      const log = hubLog(h);
      expect(log).toContain('closing (signal SIGTERM)');
      expect(log).toContain('hub stopped {"code":143}');
      expect(existsSync(pathsOf(h).paths.hubInfo)).toBe(false);
    } finally {
      await app.close();
    }
  }, 60_000);

  // RT-23: a SIGTERM to the hub's pid alone (a supervisor, `kill <pid>`), not its group.
  it('a SIGTERM to the hub process alone restores and exits 143', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub']);
    try {
      await waitForHome(app);
      const info = JSON.parse(readFileSync(pathsOf(h).paths.hubInfo, 'utf8')) as { pid: number };
      process.kill(info.pid, 'SIGTERM');
      await app.waitForExit({ timeoutMs: 8000 });
      expectCleanExit(app, 143);
      expect(hubLog(h)).toContain('closing (signal SIGTERM)');
    } finally {
      await app.close();
    }
  }, 60_000);

  // RT-23 + RT-12: an IPC quit while a classic game holds the terminal ends the classic child, the
  // endpoint answers 'shutting-down' until the hub has saved, and the terminal comes back.
  it('an IPC quit during a classic game ends the classic child and restores the terminal', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 100, rows: 34 });
    try {
      await waitForHome(app);
      await playGame(app, 'Block Drop');
      await app.waitFor((s) => !atHome(s) && s.contains('PRESS SPACE TO START'), { timeoutMs: 30_000, what: 'the classic Block Drop' });
      const { paths, owner } = pathsOf(h);
      const info = JSON.parse(readFileSync(paths.hubInfo, 'utf8')) as { pid: number };
      const children = execFileSync('pgrep', ['-P', String(info.pid)], { encoding: 'utf8' })
        .trim()
        .split('\n')
        .map(Number)
        .filter((n) => n > 0);
      expect(children.length).toBeGreaterThan(0);
      const quit = await callHub('quit', {}, { paths, owner });
      expect(quit.kind).toBe('ok');
      await app.waitForExit({ timeoutMs: 10_000 });
      expectCleanExit(app, 0);
      for (let i = 0; i < 50 && children.some(alive); i++) await new Promise((r) => setTimeout(r, 50));
      expect(children.filter(alive), 'the classic child is gone').toEqual([]);
      expect(hubLog(h)).toContain('ipc: closing (quit)');
    } finally {
      await app.close();
    }
  }, 120_000);

  // RT-02 (DEC-22): catches a revert of the passive-terminal refusal: the hub then paints a frame in
  // the normal buffer of a TERM=dumb terminal and ignores every key.
  for (const args of [['hub'], ['open', '--here']] as const) {
    it(`\`sudocade ${args.join(' ')}\` on TERM=dumb exits 1 at once with one plain line and no escape`, async () => {
      const h = home();
      const started = Date.now();
      const app = await startSudocade(h, args, { profile: 'dumb', cols: 80, rows: 24 });
      try {
        const exit = await app.waitForExit({ timeoutMs: 8000 });
        expect(exit.code).toBe(1);
        const text = Buffer.from(app.output()).toString('latin1');
        expect(text).not.toContain('\x1b');
        expect(text.trim()).toBe('Sudocade needs a full terminal (TERM=dumb). Try `sudocade list` or `sudocade status`.');
        expect(app.restore().ok).toBe(true);
        // From source (tsx compiles on start) this takes longer than the built CLI's < 1 s.
        expect(Date.now() - started).toBeLessThan(8000);
      } finally {
        await app.close();
      }
    }, 30_000);
  }

  // RT-14: catches a revert of the synchronous drain in TermSession.restoreNow (the reply to a frame
  // fence written just before the crash then lands on the cooked tty and echoes `^[[0n` at the
  // prompt), and a drain that cannot really read the tty (its own sentinel's reply would echo as
  // `^[[?62;…c` on every run). The crash is an uncaught exception thrown on SIGUSR2, mid-flight in
  // Cloud Hopper, on a terminal that answers 10 ms late so a fence is usually still out.
  it('a crash in the middle of a game echoes no terminal reply at the prompt and leaves a "hub crashed" line', async () => {
    for (let run = 0; run < 3; run++) {
      const h = home();
      const preload = join(h.dir, 'crash-on-usr2.mjs');
      writeFileSync(
        preload,
        "import { isMainThread } from 'node:worker_threads';\nif (isMainThread) process.on('SIGUSR2', () => setImmediate(() => { throw new Error('test: injected crash token=sk-test-0123456789abcdef'); }));\n",
      );
      const app = await startSudocade(h, ['hub', '--game', 'cloud-hopper'], { replyDelayMs: 10, env: { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` } });
      try {
        await app.waitForText('GET READY', { timeoutMs: 30_000 });
        await app.key('space');
        await app.run('wait 150ms');
        await app.key('space');
        await app.run(`wait ${60 + run * 7}ms`);
        await app.signal('USR2');
        const exit = await app.waitForExit({ timeoutMs: 10_000 });
        expect(exit.code, 'an uncaught exception exits 1').toBe(1);
        expectCleanExit(app, 1);
        // Node's own trace prints on the restored terminal, after the alternate screen was left.
        expect(outputAfterAltScreen(app)).toContain('test: injected crash');
        // One synchronous line in the log, redacted.
        const log = hubLog(h);
        expect(log).toMatch(/hub crashed: .*test: injected crash/);
        expect(log).not.toContain('sk-test-0123456789abcdef');
        expect(existsSync(join(h.sudocade, 'saves')), 'the home is intact').toBe(true);
      } finally {
        await app.close();
      }
    }
  }, 120_000);

  // RT-07: catches a revert of onOverlayChange's preview.pause('overlay'): the attract demo then
  // keeps animating under the help sheet, the search and a dialog (36 frames in 3 s each, measured
  // before the fix). The pond behind the page holds still with it. The dialog is the question before
  // the hub quits: choosing an opponent becomes a page of its own.
  it('freezes the demo of a game’s page under ?, the search and a dialog at 120×36, and it runs again after closing', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 120, rows: 36 });
    // The demo's screen, inside its bezel at the right of the page.
    const box = { x: 60, y: 5, width: 50, height: 25 };
    const demo = async (): Promise<string> => (await app.snapshot()).region(box).join('\n');
    const moves = async (from: string, what: string, timeoutMs: number): Promise<void> => void (await app.waitFor((s) => s.region(box).join('\n') !== from, { timeoutMs, what }));
    /** Opens an overlay, watches it for 2 s, closes it, and waits for the demo to run again. */
    const under = async (name: string, open: () => Promise<void>, shown: string, backWithin: number): Promise<void> => {
      await open();
      await app.waitForText(shown, { timeoutMs: 3000 });
      await app.waitForIdle(500, { timeoutMs: 4000 });
      await app.mark(`${name}-open`);
      const frozen = await demo();
      await sleep(2000);
      expect(await demo(), `0 changed demo cells in 2 s under ${name}`).toBe(frozen);
      expect(framesSince(app, `${name}-open`), `frames written in 2 s under ${name}`).toBe(0);
      await shot(app, `overlay-${name}-preview-frozen`);
      await app.key('escape');
      // Past the frames that take the dialog off, what still moves is the demo.
      await app.waitFor((s) => !s.contains(shown), { timeoutMs: 1500, what: `${name} closed` });
      await sleep(300);
      await moves(await demo(), `the demo to run again after closing ${name}`, backWithin);
    };
    try {
      await openGamePage(app, 'Cloud Hopper');
      await moves(await demo(), 'the demo to run', 5000);
      await under('help', () => app.key('?'), 'Everywhere', 1000);
      await under('search', () => app.key('ctrl+k'), 'Find a game, a session, a screen', 1000);
      await app.key('1');
      await openGamePage(app, 'Tic-Tac-Toe');
      // This demo is a slow one: a mark every second or two.
      await moves(await demo(), 'the demo to run', 8000);
      await under('quit', () => app.key('ctrl+c'), 'Quit Sudocade?', 6000);
      await quitHub(app, 'q');
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 120_000);

  // RT-08 (harness S3 F): catches a revert of the classic branch of the alert wiring: with default
  // settings a permission request during a classic game then rings nothing at all.
  it('rings the bell within a second when a session needs you during a classic game, and nothing else', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub'], { cols: 100, rows: 34 });
    try {
      await waitForHome(app);
      await playGame(app, 'Block Drop');
      await app.waitFor((s) => !atHome(s) && s.contains('PRESS SPACE TO START'), { timeoutMs: 30_000, what: 'the classic Block Drop' });
      await codexHookEvent(h, 'start', { session_id: 'codex-thread-9', cwd: '/work/api' });
      await sleep(300);
      const before = app.output().length;
      expect(bells(app.output()), 'no bell before anyone needs you').toBe(0);
      await codexHookEvent(h, 'permission', { session_id: 'codex-thread-9', cwd: '/work/api', tool_name: 'Bash', tool_input: { command: 'npm publish' } });
      const asked = Date.now();
      while (bells(app.output().subarray(before)) === 0 && Date.now() - asked < 1000) await sleep(20);
      const during = app.output().subarray(before);
      expect(bells(during), 'a BEL within 1 s').toBe(1);
      // No desktop notification is written onto the classic game's screen.
      expect(Buffer.from(during).toString('latin1')).not.toMatch(/\x1b\](?:9|99|777);/);
      await app.key('q');
      await waitForHome(app, 15_000);
      await quitHub(app, 'q');
      expectCleanExit(app);
      expect(bells(app.output())).toBe(1);
    } finally {
      await app.close();
    }
  }, 120_000);

  // RT-10: catches a revert to wall time for the pause menu's clock (0:01 became 0:06 after five
  // paused seconds).
  it('the pause menu clock does not advance during five paused seconds', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub', '--game', 'cloud-hopper']);
    try {
      await app.waitForText('GET READY', { timeoutMs: 30_000 });
      await app.key('space');
      await sleep(900);
      await app.key('escape');
      const menu = await app.waitFor((s) => s.contains('PAUSED · Cloud Hopper'), { timeoutMs: 5000, what: 'the pause menu' });
      const clock = (text: string): string | undefined => /PAUSED · Cloud Hopper[^\n]*?(\d+:\d\d)/.exec(text)?.[1];
      const at = clock(menu.text());
      expect(at, 'the pause menu shows a clock').toMatch(/^0:0\d$/);
      await sleep(5000);
      // Repaint the menu (a key that moves its selection), then read the clock again.
      await app.key('down');
      await app.waitForIdle(150, { timeoutMs: 2000 });
      const later = await app.snapshot();
      expect(clock(later.text())).toBe(at);
      await shot(app, 'pause-menu-clock-after-5s');
      await quitHub(app);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 120_000);

  // A folder that cannot be written stands in for a full disk. Before, the run was gone with a line in the log.
  it('Quit loses no run without a word: it says what could not be saved, stays, and goes once it can', async () => {
    const h = home();
    const saves = join(h.sudocade, 'saves');
    const app = await startSudocade(h, ['hub', '--game', 'snake']);
    const quit = async (): Promise<void> => {
      await app.key('ctrl+c');
      await app.waitForText('Quit Sudocade?', { timeoutMs: 5000 });
      await app.key('ctrl+c');
    };
    try {
      await app.waitFor((s) => s.contains('Pause'), { timeoutMs: 30_000, what: 'Snake' });
      await app.key('enter');
      await sleep(900);
      chmodSync(saves, 0o555);
      await quit();
      const asked = await app.waitForText('Quit anyway', { timeoutMs: 5000 });
      expect(asked.contains('Snake could not be saved')).toBe(true);
      expect(asked.contains('You can still continue it')).toBe(false);
      await sleep(900);
      expect((await app.snapshot()).contains('Quit now and it is lost.')).toBe(true);
      await shot(app, 'quit-unsaved');
      // Enter is Stay.
      await app.key('enter');
      await app.waitFor((s) => !s.contains('Quit anyway'), { timeoutMs: 5000, what: 'the dialog gone' });
      expect(app.exit).toBeUndefined();
      chmodSync(saves, 0o755);
      await app.key('ctrl+c');
      await app.waitForText('Quit Sudocade?', { timeoutMs: 5000 });
      await app.key('ctrl+c');
      await app.waitForExit({ timeoutMs: 10_000 });
      expectCleanExit(app);
      expect(readdirSync(saves)).toContain('snake.json');
    } finally {
      chmodSync(saves, 0o755);
      await app.close();
    }
  }, 90_000);

  // RT-06: catches a revert of runInline ignoring SIGTSTP (`sudocade open --here` then stops with the
  // foreground job on a Ctrl+Z in the cooked hand-over gap, and nothing ever continues it).
  it('a Ctrl+Z in the classic hand-over under `sudocade open --here` stops nothing: the game plays and quitting exits 0', async () => {
    for (const gap of [80, 150]) {
      const h = home();
      const app = await startSudocade(h, ['open', '--here'], { cols: 100, rows: 34 });
      try {
        await waitForHome(app);
        await selectGame(app, 'Block Drop');
        const { paths } = pathsOf(h);
        const hub = (JSON.parse(readFileSync(paths.hubInfo, 'utf8')) as { pid: number }).pid;
        const parent = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(hub)], { encoding: 'utf8' }).trim());
        await app.key('enter');
        await app.run(`wait ${gap}ms`);
        // What the tty does with ^Z while it is cooked: SIGTSTP to the whole foreground job.
        await app.signal('TSTP');
        await sleep(400);
        // tsx's esbuild service (a helper that exists only when running from source, started when the hub
        // first loads a TypeScript game such as the first one in the list) shares the job but is not the hub's.
        const listed = (...args: string[]): number[] => execFileSync('pgrep', args, { encoding: 'utf8' }).trim().split('\n').map(Number).filter((n) => n > 0);
        const children = listed('-P', String(hub)).filter((n) => !commandOf(n).includes('esbuild'));
        // The ^Z did stop those helpers, the game's own too: one left stopped holds the game's output open,
        // and the hub would wait for the end of it. They exist only here, so the test wakes them.
        const group = execFileSync('ps', ['-o', 'pgid=', '-p', String(hub)], { encoding: 'utf8' }).trim();
        for (const n of listed('-g', group)) if (commandOf(n).includes('esbuild')) process.kill(n, 'SIGCONT');
        const stopped = states([parent, hub, ...children]).filter((line) => /:T/.test(line));
        expect(stopped, `stopped processes after ^Z at +${gap} ms`).toEqual([]);
        expect(eventsOf(recordingFromEvents(app.events), 'state').filter((e) => e.state === 'stopped'), 'the job never stopped').toEqual([]);
        await app.waitFor((s) => s.contains('PRESS SPACE TO START'), { timeoutMs: 30_000, what: 'the classic Block Drop' });
        await app.key('space');
        await app.waitFor((s) => !s.contains('PRESS SPACE TO START'), { timeoutMs: 5000, what: 'the game to play' });
        await app.key('q');
        await waitForHome(app, 15_000);
        await quitHub(app, 'q');
        expectCleanExit(app, 0);
      } finally {
        await app.close();
      }
    }
  }, 180_000);

  // RT-16: catches a revert of the home warning in the hub (a relative SUDOCADE_HOME was ignored
  // without a word). Every default-home variable points into the temp directory, so the home the
  // hub falls back to is never the developer's.
  it('says once that a relative SUDOCADE_HOME is ignored, before the UI, and writes it to the log of the home it uses', async () => {
    const h = home();
    const relative = 'sudocade-rt16-hub-relative/home';
    mkdirSync(join(h.dir, 'xdg-run'), { mode: 0o700 });
    const env = { SUDOCADE_HOME: relative, XDG_STATE_HOME: join(h.dir, 'xdg-state'), XDG_RUNTIME_DIR: join(h.dir, 'xdg-run'), XDG_CONFIG_HOME: join(h.dir, 'xdg-config'), LOCALAPPDATA: join(h.dir, 'local') };
    const app = await startSudocade(h, ['hub'], { env });
    try {
      await waitForHome(app);
      await quitHub(app, 'q');
      expectCleanExit(app);
      const warning = `Sudocade: SUDOCADE_HOME must be an absolute path; ignoring "${relative}"`;
      const out = Buffer.from(app.output()).toString('latin1');
      expect(out.split(warning).length - 1, 'printed once').toBe(1);
      expect(out.indexOf(warning), 'before the alternate screen').toBeLessThan(out.indexOf('\x1b[?1049h'));
      // The default home under the temp HOME was used, and its log has the warning.
      const logs = [join(h.dir, '.sudocade', 'log', 'hub.log'), join(h.dir, 'xdg-state', 'sudocade', 'log', 'hub.log')].filter((f) => existsSync(f));
      expect(logs).toHaveLength(1);
      expect(readFileSync(logs[0]!, 'utf8')).toContain('SUDOCADE_HOME must be an absolute path');
      // Nothing may appear under the relative path (resolved against the working directory).
      const stray = existsSync(join(REPO, 'sudocade-rt16-hub-relative')) ? (readdirSync(join(REPO, 'sudocade-rt16-hub-relative'), { recursive: true }) as string[]) : undefined;
      expect(stray, 'files created under the relative SUDOCADE_HOME').toBeUndefined();
      expect(existsSync(join(h.sudocade, 'log', 'hub.log')), 'the temp SUDOCADE_HOME of the other tests was not used').toBe(false);
    } finally {
      await app.close();
      rmSync(join(REPO, 'sudocade-rt16-hub-relative'), { recursive: true, force: true });
    }
  }, 90_000);

  // Gate §11 O9: a hub had left the alternate screen and its process was still there 10 s after `q`.
  // Here one file operation of the exit path never returns (rm() first sits in open(2) on a FIFO
  // nobody writes to, in a thread of libuv's pool: what a disk that does not answer looks like).
  // Before the fix that kept the hub for as long as the call took: every step after the terminal
  // restore was awaited without a limit, and the backstop's process.exit() itself waits for the
  // pool. Now the steps have HUB_EXIT_DRAIN_MS (3 s) and the backstop (2 s after) leaves through
  // execve, so the hub is gone about 5 s after its screen, with its own exit code.
  it.skipIf(typeof process.execve !== 'function')('a file operation that never returns on the way out does not keep the hub: screen back at once, process gone within seconds, exit 0', async () => {
    const h = home();
    const fifo = join(h.dir, 'never-written');
    execFileSync('mkfifo', [fifo]);
    const marker = join(h.dir, 'stall-now');
    const preload = join(h.dir, 'stalled-disk.mjs');
    writeFileSync(
      preload,
      `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { isMainThread } from 'node:worker_threads';
if (isMainThread) {
  const open = fs.promises.open;
  const rm = fs.promises.rm;
  fs.promises.rm = async function (...args) {
    if (fs.existsSync(${JSON.stringify(marker)})) await open(${JSON.stringify(fifo)}, 'r').then((handle) => handle.close(), () => undefined);
    return rm.apply(this, args);
  };
  syncBuiltinESMExports();
}
`,
    );
    const app = await startSudocade(h, ['hub'], { env: { NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` } });
    try {
      await waitForHome(app);
      writeFileSync(marker, '1');
      const asked = Date.now();
      await app.key('q');
      // The user's terminal is back at once: the wait is not in front of the restore.
      await app.waitFor((s) => s.buffer === 'normal', { timeoutMs: 2000, what: 'the alternate screen left' });
      expect(Date.now() - asked, 'time from q to the restored terminal').toBeLessThan(2000);
      const exit = await app.waitForExit({ timeoutMs: 12_000 });
      const took = Date.now() - asked;
      expect(exit.code).toBe(0);
      // The limit was used (the step really waited), and the backstop ended it.
      expect(took, 'time from q to the process exit').toBeGreaterThan(3000);
      expect(took, 'time from q to the process exit').toBeLessThan(10_000);
      expectCleanExit(app);
      expect(hubLog(h)).toMatch(/WARN\s+exit waited \d+ ms: ipc gave up \(limit 3000 ms\); not waited for: sessions, settings, library/);
    } finally {
      await app.close();
    }
  }, 60_000);

  // RT-09: a stopped hub exits by itself, well before the 2 s exit backstop would end it (catches a
  // housekeeping timer that is not unref'd or not cleared).
  it('quits clean after all that, without help from the exit backstop', async () => {
    const h = home();
    const app = await startSudocade(h, ['hub']);
    try {
      await waitForHome(app);
      const asked = Date.now();
      await quitHub(app, 'q');
      expect(Date.now() - asked, 'time from q to the process exit').toBeLessThan(1500);
      expectCleanExit(app);
    } finally {
      await app.close();
    }
  }, 60_000);
});
