/**
 * A fake ModIo for the mod's unit tests: files are real (a temp folder, through node:fs), the clock
 * is manual, and toasts, notifications and process runs are recorded. `run` answers from a script
 * the test gives (or really runs the program, for the detach tests).
 */

import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import type { ModIo, RunResult, SessionInfo, Timer } from '../../plugin/src/api.js';
import { MOD_TERMINAL_ENV_NAMES } from '../../plugin/src/terminal-env.js';

interface FakeTimer {
  due: number;
  readonly every?: number;
  readonly fn: () => void;
  cancelled: boolean;
}

/** One recorded process run. */
export interface RecordedRun {
  readonly argv: readonly string[];
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
}

/** Options of `createFakeIo`. */
export interface FakeIoOptions {
  readonly pluginRoot?: string;
  readonly hookEnv?: Record<string, string>;
  readonly info?: SessionInfo;
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly homeVars?: Awaited<ReturnType<ModIo['homeVars']>>;
  readonly terminal?: Readonly<Record<string, string>>;
  /** Answers `run`; default: exit 0. Throw to simulate a program that cannot start. */
  readonly run?: (run: RecordedRun) => RunResult | Promise<RunResult>;
  readonly now?: number;
}

/** The fake, with what it recorded and a manual clock. */
export interface FakeIo extends ModIo {
  readonly toasts: { readonly text: string; readonly timeoutMs?: number }[];
  readonly notifies: { readonly text: string; readonly title: string }[];
  readonly runs: RecordedRun[];
  /** The `cwd` the session reports (tests change it). */
  sessionCwd: string;
  /** Live timers. */
  timerCount(): number;
  /** Moves the clock on by `ms`, firing due timers in order and letting their work settle. */
  advance(ms: number): Promise<void>;
  /** Lets queued promise work run. */
  flush(): Promise<void>;
}

/** Lets pending promise callbacks (and real fs work) run. */
export async function flushAsync(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** A new fake. */
export function createFakeIo(options: FakeIoOptions = {}): FakeIo {
  let now = options.now ?? 1_800_000_000_000;
  const timers: FakeTimer[] = [];
  const toasts: FakeIo['toasts'] = [];
  const notifies: FakeIo['notifies'] = [];
  const runs: RecordedRun[] = [];
  const terminal = options.terminal ?? {};
  // Real fs work the mod started through this io: `advance` and `flush` wait for all of it, so a
  // loaded machine (the whole suite runs pty tests in parallel) cannot outrun a fixed number of turns.
  const inFlight = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>): Promise<T> => {
    inFlight.add(p);
    const done = (): void => void inFlight.delete(p);
    p.then(done, done);
    return p;
  };
  const settle = async (): Promise<void> => {
    for (let quiet = 0; quiet < 3; ) {
      await flushAsync();
      if (inFlight.size === 0) quiet++;
      else {
        quiet = 0;
        await Promise.allSettled([...inFlight]);
      }
    }
  };
  const addTimer = (ms: number, fn: () => void, every: boolean): Timer => {
    const t: FakeTimer = { due: now + Math.max(1, ms), fn, cancelled: false, ...(every ? { every: Math.max(1, ms) } : {}) };
    timers.push(t);
    return {
      cancel: () => {
        t.cancelled = true;
      },
    };
  };
  const io: FakeIo = {
    pluginRoot: options.pluginRoot ?? '/plugin-root',
    toasts,
    notifies,
    runs,
    sessionCwd: options.cwd ?? '/work/project',
    async exists(path) {
      return track(
        stat(path).then(
          () => true,
          () => false,
        ),
      );
    },
    async read(path) {
      return track(readFile(path, 'utf8'));
    },
    async write(path, data) {
      await track(writeFile(path, data, { mode: 0o600 }));
    },
    async rename(from, to) {
      await track(rename(from, to));
    },
    async remove(path) {
      await track(rm(path));
    },
    async now() {
      return now;
    },
    after: (ms, fn) => addTimer(ms, fn, false),
    every: (ms, fn) => addTimer(ms, fn, true),
    toast(text, timeoutMs) {
      toasts.push(timeoutMs !== undefined ? { text, timeoutMs } : { text });
    },
    async notify(text, title) {
      notifies.push({ text, title });
      return { isSent: true };
    },
    async run(argv, env, timeoutMs) {
      const run = { argv: [...argv], env, timeoutMs };
      runs.push(run);
      return options.run !== undefined ? options.run(run) : { exitCode: 0, stdout: '', stderr: '' };
    },
    async hookEnv() {
      return { ...(options.hookEnv ?? {}) };
    },
    async sessionId() {
      if (options.sessionId === undefined) throw new Error('no session id');
      return options.sessionId;
    },
    async cwd() {
      return io.sessionCwd;
    },
    async info() {
      return options.info ?? { platform: 'macos', isHosted: false };
    },
    async homeVars() {
      return options.homeVars ?? {};
    },
    async terminalVars() {
      return MOD_TERMINAL_ENV_NAMES.map((name) => terminal[name]);
    },
    timerCount: () => timers.filter((t) => !t.cancelled).length,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = timers.filter((t) => !t.cancelled && t.due <= end).sort((a, b) => a.due - b.due)[0];
        if (next === undefined) break;
        now = next.due;
        if (next.every !== undefined) next.due += next.every;
        else next.cancelled = true;
        next.fn();
        await settle();
      }
      now = end;
      await settle();
    },
    flush: () => settle(),
  };
  return io;
}

/** Creates `<home>/sessions` and `<home>/run/raise` (what `sudocade setup` / the hub create). */
export async function makeHomeDirs(home: string): Promise<void> {
  await mkdir(`${home}/sessions`, { recursive: true, mode: 0o700 });
  await mkdir(`${home}/run/raise`, { recursive: true, mode: 0o700 });
}
