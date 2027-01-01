/**
 * Runs a classic (legacy Ink) game as a child process on the hub's own terminal (hub.md §9.4).
 *
 * The hand-over, in order:
 * 1. `host.quiesce()`: the hub stops drawing (frame loop paused, presenter disposed, writer worker
 *    detached), so nothing of ours is in flight when the terminal changes hands.
 * 2. `terminal.suspend()`: the session's teardown (main screen, modes off, cooked mode).
 * 3. `stdin.pause()`: the hub stops reading fd 0, so every key reaches the child.
 * 4. Signal guard on: Ctrl+C, Ctrl+\ and Ctrl+Z in cooked mode signal the whole foreground process
 *    group, the hub included; while the child runs they are the child's business.
 * 5. Spawn `sudocade classic <id>` with stdin and stdout inherited (stderr piped, its tail kept for the
 *    crash message) and wait for it to exit.
 * 6. Guard off; after an abnormal exit, and always when the hub is closing, a defensive teardown
 *    (the child may have died in its own alternate screen with mouse modes on, or exited with its
 *    restore still queued); `stdin.resume()`; `terminal.resume()` (alternate screen and modes back,
 *    then the session asks for a full repaint); `host.afterResume()` (the hub rebuilds its presenter
 *    and repaints).
 * Every step after spawning runs in a `finally`, so the hub gets its terminal back whatever happens.
 * The sidebar's data and the IPC server keep running in the background the whole time.
 *
 * **Ctrl+Z.** The terminal is in cooked mode from the suspend until the child switches to raw mode
 * (and again after its app unmounts, until it exits). A Ctrl+Z in that gap stops the whole
 * foreground process group, and nothing would ever continue the child (the launcher has no job
 * control), so the hub would wait on it forever. The hub gets the same SIGTSTP through the guard,
 * so it answers with SIGCONT to the child (once now, once `CLASSIC_CONT_RETRY_MS` later). Node
 * resets ignored signal dispositions at start-up, so spawning the child with SIGTSTP ignored would
 * not help.
 *
 * **Closing.** When the hub itself is ending (a signal, a window close, an IPC quit) it calls
 * `close()` and awaits it before it disposes the presenter and restores the terminal: the child gets
 * SIGTERM once (SIGKILL after `CLASSIC_KILL_GRACE_MS`; a second `close()` waits for the first and
 * signals nothing), and step 6 then only drops the guard (without putting the engine's signal
 * handlers back: the session is uninstalling them) and writes the defensive teardown, however the
 * child ended: nobody repaints a closing hub, the session believes the terminal is already restored
 * (it suspended for the child), and a child that exited 0 may still have lost its own restore. It
 * never resumes stdin or the terminal and never calls `afterResume`, so nothing is rebuilt on a hub
 * that is going away and the process can exit.
 *
 * Everything that touches the process is injected (`ClassicDeps`), so the tests drive it with a
 * fake child; node.ts has the real implementations.
 */

/** What the hub does around the hand-over. */
export interface ClassicHost {
  /** The terminal session (engine `TerminalSession.suspend/resume`). */
  readonly terminal: { suspend(): void; resume(): void };
  /** The hub's reading of fd 0 (process.stdin). */
  readonly stdin: { pause(): void; resume(): void };
  /** Before the suspend: stop frames, dispose the presenter, detach the writer worker. */
  quiesce?(): void | Promise<void>;
  /** After the resume: a new presenter and a full repaint. */
  afterResume?(outcome: ClassicOutcome): void | Promise<void>;
  /** Raw bytes to the terminal (for the defensive teardown after a crash). */
  writeRaw?(text: string): void;
}

/** A running child, as the runner sees it. */
export interface ClassicChild {
  /** Resolves when the child is gone: exit code or the signal that ended it. */
  readonly exited: Promise<{ readonly code: number | null; readonly signal: string | null }>;
  /** The last few KB the child wrote to stderr (sanitised by the runner before display). */
  stderrTail(): string;
  /**
   * Sends the child a signal: SIGTERM (the default) or SIGKILL end it (the hub is quitting under
   * it); SIGCONT wakes it from a job-control stop, and is a no-op where there is no job control
   * (Windows, where any other signal would kill the child outright).
   */
  kill(signal?: string): void;
}

/** How to start a child: argv, environment, working directory. Throws (or rejects) when it cannot start. */
export type SpawnChild = (argv: readonly string[], env: Readonly<Record<string, string | undefined>>, cwd: string) => ClassicChild;

/** Ignores the terminal's job-control signals in the hub while a child runs. */
export interface SignalGuard {
  /**
   * Starts ignoring; returns the function that stops. `release({ restore: false })` stops ignoring
   * without putting the set-aside handlers back (the hub is closing and its session uninstalled
   * them meanwhile: re-adding them would leave stale handlers that swallow Ctrl+C). `onSignal`
   * hears each guarded signal the hub receives while held (the runner wakes a child that a Ctrl+Z
   * stopped: see `ClassicRunner`).
   */
  hold(onSignal?: (signal: string) => void): (options?: { readonly restore?: boolean }) => void;
}

/** The process-facing pieces (node.ts: `nodeClassicDeps()`). */
export interface ClassicDeps {
  readonly spawn: SpawnChild;
  readonly signals: SignalGuard;
  /** Registers a hook for the hub's own exit (kills the child); returns the unregister function. */
  readonly onHubExit: (hook: () => void) => () => void;
  /** The teardown to write after an abnormal exit (engine `teardownSequence`). */
  readonly teardown: string;
}

/** What to run. */
export interface ClassicLaunch {
  /** The classic game's legacy id (`HubGameEntry.runtime.legacyId`). */
  readonly legacyId: string;
  /** How to run this same `sudocade` again (`CommandHost.self`). */
  readonly self: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  /** Shown in messages ("Snake"); defaults to the id. */
  readonly title?: string;
}

/** How a classic game ended. */
export type ClassicOutcome =
  | { readonly kind: 'exited' }
  | { readonly kind: 'failed'; readonly code: number | null; readonly signal: string | null; readonly message: string; readonly detail: string }
  | { readonly kind: 'spawn-error'; readonly message: string }
  | { readonly kind: 'busy'; readonly message: string };

/** Ids the runner will launch: the same rule as game ids (kebab-case, at most 32 characters). */
export const CLASSIC_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Environment marker the child sees (the legacy app may use it for a single-game mode). */
export const CLASSIC_ENV = 'SUDOCADE_CLASSIC';

/** How long `close()` gives the child after SIGTERM before SIGKILL, and then how long it waits at most. */
export const CLASSIC_KILL_GRACE_MS = 1_500;
export const CLASSIC_CLOSE_WAIT_MS = 1_000;

/** After a Ctrl+Z, the child gets SIGCONT at once and once more this much later (the stop may land after the hub's handler ran). */
export const CLASSIC_CONT_RETRY_MS = 50;

/** Most stderr kept from a child, and most shown in a message. */
export const STDERR_TAIL_BYTES = 4096;
export const DETAIL_CHARS = 600;

/** The argv that runs classic game `legacyId` through this same `sudocade`. */
export function classicArgv(self: readonly string[], legacyId: string): string[] {
  if (self.length === 0) throw new Error('classic: no way to run sudocade again (empty self)');
  if (!CLASSIC_ID.test(legacyId)) throw new Error(`classic: bad game id "${legacyId}"`);
  return [...self, 'classic', legacyId];
}

/** Printable text only: escape sequences and control characters out, tabs and newlines kept. */
export function sanitize(text: string): string {
  return (
    text
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g, '')
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  );
}

/** The last meaningful lines of a child's stderr, for a message. */
export function stderrDetail(tail: string): string {
  const clean = sanitize(tail).trim();
  return clean.length <= DETAIL_CHARS ? clean : `…${clean.slice(clean.length - DETAIL_CHARS + 1)}`;
}

/**
 * Runs classic games one at a time on a host. `run` resolves when the hub has its terminal back.
 */
export class ClassicRunner {
  private current: string | undefined;
  private child: ClassicChild | undefined;
  private active: Promise<ClassicOutcome> | undefined;
  private closing = false;
  /** The one close in progress (or done): later `close()` calls share it. */
  private closeRun: Promise<void> | undefined;
  private readonly host: ClassicHost;
  private readonly deps: ClassicDeps;

  constructor(host: ClassicHost, deps: ClassicDeps) {
    this.host = host;
    this.deps = deps;
  }

  /** The legacy id of the game running now, if any. */
  get running(): string | undefined {
    return this.current;
  }

  /** `close()` was called: no new game starts, and a running one is being ended. */
  get closed(): boolean {
    return this.closing;
  }

  run(launch: ClassicLaunch): Promise<ClassicOutcome> {
    if (this.closing) return Promise.resolve({ kind: 'spawn-error', message: 'The hub is closing.' });
    if (this.current !== undefined) return Promise.resolve({ kind: 'busy', message: `${this.current} is already running.` });
    const run = this.runOnce(launch);
    this.active = run;
    void run.finally(() => {
      if (this.active === run) this.active = undefined;
    });
    return run;
  }

  /**
   * The hub is ending: ends the running child (SIGTERM, then SIGKILL after CLASSIC_KILL_GRACE_MS)
   * and resolves once `run` has finished without handing the terminal back (see the file comment),
   * or after the waits ran out. Idempotent: the child is signalled by the first call only, and every
   * call resolves with it. Later `run` calls are refused.
   */
  close(): Promise<void> {
    this.closing = true;
    this.closeRun ??= this.endChild();
    return this.closeRun;
  }

  private async endChild(): Promise<void> {
    const run = this.active;
    if (run === undefined) return;
    // A child stopped by Ctrl+Z would only die after the SIGKILL grace: wake it so SIGTERM lands now.
    this.child?.kill('SIGCONT');
    this.child?.kill('SIGTERM');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = (ms: number): Promise<'timeout'> =>
      new Promise((resolve) => {
        timer = setTimeout(() => resolve('timeout'), ms);
      });
    try {
      if ((await Promise.race([run, waited(CLASSIC_KILL_GRACE_MS)])) !== 'timeout') return;
      clearTimeout(timer);
      this.child?.kill('SIGKILL');
      await Promise.race([run, waited(CLASSIC_CLOSE_WAIT_MS)]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Ctrl+Z reached the process group while the child runs: continue the child (see the file comment). */
  private wakeChild(): void {
    const child = this.child;
    if (child === undefined) return;
    child.kill('SIGCONT');
    const again = setTimeout(() => {
      if (this.child === child) child.kill('SIGCONT');
    }, CLASSIC_CONT_RETRY_MS);
    (again as { unref?: () => void }).unref?.();
  }

  private async runOnce(launch: ClassicLaunch): Promise<ClassicOutcome> {
    const title = launch.title ?? launch.legacyId;
    let argv: string[];
    try {
      argv = classicArgv(launch.self, launch.legacyId);
    } catch (e) {
      return { kind: 'spawn-error', message: e instanceof Error ? e.message : String(e) };
    }
    this.current = launch.legacyId;
    let outcome: ClassicOutcome = { kind: 'spawn-error', message: `${title} did not start.` };
    let suspended = false;
    let paused = false;
    let release: ((options?: { readonly restore?: boolean }) => void) | undefined;
    let unhook: (() => void) | undefined;
    try {
      await this.host.quiesce?.();
      if (this.closing) {
        outcome = { kind: 'spawn-error', message: 'The hub is closing.' };
        return outcome;
      }
      this.host.terminal.suspend();
      suspended = true;
      this.host.stdin.pause();
      paused = true;
      release = this.deps.signals.hold((signal) => {
        if (signal === 'SIGTSTP') this.wakeChild();
      });
      let child: ClassicChild;
      try {
        child = this.deps.spawn(argv, { ...launch.env, [CLASSIC_ENV]: '1' }, launch.cwd);
      } catch (e) {
        outcome = { kind: 'spawn-error', message: `${title} could not start: ${e instanceof Error ? e.message : String(e)}` };
        return outcome;
      }
      this.child = child;
      unhook = this.deps.onHubExit(() => {
        child.kill('SIGCONT');
        child.kill('SIGTERM');
      });
      let ended: { readonly code: number | null; readonly signal: string | null };
      try {
        ended = await child.exited;
      } catch (e) {
        outcome = { kind: 'spawn-error', message: `${title} could not start: ${e instanceof Error ? e.message : String(e)}` };
        return outcome;
      }
      if (ended.code === 0 && ended.signal === null) outcome = { kind: 'exited' };
      else {
        const how = ended.signal !== null ? `was stopped by ${ended.signal}` : `quit unexpectedly (exit code ${ended.code ?? '?'})`;
        outcome = { kind: 'failed', code: ended.code, signal: ended.signal, message: `${title} ${how}.`, detail: stderrDetail(child.stderrTail()) };
      }
      return outcome;
    } catch (e) {
      // A host step failed (quiesce, suspend, the guard): still give the terminal back, never reject.
      outcome = { kind: 'spawn-error', message: `${title} could not start: ${e instanceof Error ? e.message : String(e)}` };
      return outcome;
    } finally {
      this.child = undefined;
      unhook?.();
      // Closing: the session is (or will be) uninstalling the handlers the guard set aside.
      release?.({ restore: !this.closing });
      // A child that died abnormally may have left its own screen and modes behind. On a closing
      // hub the teardown goes out whatever the child said: nothing repaints after it.
      if ((outcome.kind !== 'exited' || this.closing) && suspended) {
        try {
          this.host.writeRaw?.(this.deps.teardown);
        } catch {
          // A terminal that hung up takes no teardown; the rest of the hand-back still runs.
        }
      }
      this.current = undefined;
      // A hub that is going away gets nothing back: no reading, no alternate screen, no presenter.
      if (!this.closing) {
        if (paused) this.host.stdin.resume();
        if (suspended) this.host.terminal.resume();
        await this.host.afterResume?.(outcome);
      }
    }
  }
}
