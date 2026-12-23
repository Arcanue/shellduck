/**
 * Process hooks that make the terminal come back on every exit path (Phase 0 gate): normal exit,
 * SIGINT/SIGTERM/SIGHUP (and SIGQUIT, or SIGBREAK on Windows), uncaught exceptions and unhandled
 * rejections, and job control (SIGTSTP stops with the terminal restored, SIGCONT re-enters).
 *
 * Design notes:
 * - Raw mode turns Ctrl+C and Ctrl+Z into keys, so these signals only come from `kill`, a closing
 *   window (SIGHUP) or the shell. Ctrl+C as a key is the app's business (contracts/input.ts).
 * - Uncaught exceptions use 'uncaughtExceptionMonitor', which runs before Node's default handler
 *   without replacing it: the process still crashes with the usual stack trace and exit code, but
 *   the trace prints on a restored terminal. Unhandled rejections reach it too (Node's default
 *   `--unhandled-rejections=throw` raises them as uncaught exceptions).
 * - A terminating signal restores the terminal, removes our listeners and re-raises the signal, so
 *   the exit status is the one a shell expects (130 for SIGINT, …). `onSignal` lets the app take
 *   over instead (save and exit itself).
 * - SIGTSTP: once a listener exists Node no longer stops by default, so after the teardown we stop
 *   ourselves with SIGSTOP (which cannot be caught). The stop may wait: for a writer worker to write
 *   the teardown queued behind its slot, and for replies still in flight (frame fences), which would
 *   otherwise land on the shell's cooked-mode tty and echo as `^[[0n`. `suspend(stopNow)` returns
 *   the longest wait; the app calls `stopNow` as soon as it knows nothing more is coming, and
 *   `beforeStop` runs right before the SIGSTOP either way (where the app finally goes cooked).
 *   A SIGCONT inside that wait cancels the pending stop: the app has already re-entered by then, and
 *   stopping it afterwards would hand the shell a terminal still in raw mode with game modes on.
 * - Two strengths of restore. `restore()` is final (exit, crash, a re-raised signal): everything
 *   synchronously, now. `restoreSoon()` is for a signal the app handles itself (`onSignal` returns
 *   true): the process lives on a little, so the session may keep reading stdin until the probe's
 *   replies in flight have landed instead of letting them echo into the user's shell.
 */

/** Signals that end the process. */
export type ExitSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP' | 'SIGQUIT' | 'SIGBREAK';

/** The subset of `process` the hooks use (a seam for tests). */
export interface ProcessLike {
  readonly pid: number;
  readonly platform: string;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
  kill(pid: number, signal: string): unknown;
}

/** The real process, typed as ProcessLike. */
export function nodeProcess(): ProcessLike {
  const p = process;
  type Listener = (...args: unknown[]) => void;
  return {
    get pid() {
      return p.pid;
    },
    platform: p.platform,
    on: (event: string, listener: Listener) => p.on(event as 'exit', listener as never),
    removeListener: (event: string, listener: Listener) => p.removeListener(event as 'exit', listener as never),
    kill: (pid: number, signal: string) => p.kill(pid, signal as NodeJS.Signals),
  };
}

/** What the hooks call. */
export interface ExitHookHandlers {
  /** Restores the terminal completely, at once: synchronous and idempotent (the process is ending). */
  restore(): void;
  /**
   * Restores the terminal for an app that will exit by itself (`onSignal` returned true). The screen
   * comes back at once; cooked mode may follow a moment later, once replies in flight are read.
   * Default: `restore`.
   */
  restoreSoon?(): void;
  /**
   * Teardown before stopping. Returns the most ms to wait before SIGSTOP; `stopNow` stops at once
   * (ignored after a SIGCONT cancelled the stop, or once it happened).
   */
  suspend(stopNow: () => void): number;
  /** Runs right before our own SIGSTOP (cooked mode goes here when `suspend` kept raw mode on). */
  beforeStop?(): void;
  /** After SIGCONT: re-enter (or re-assert raw mode after a stop we did not initiate). */
  resume(): void;
  /**
   * Called after `restore()` on a terminating signal. Return true when the app exits by itself;
   * otherwise the signal is re-raised with its default action.
   */
  onSignal?(signal: ExitSignal): boolean;
}

/** Signals that end the process on this platform (Windows cannot listen for SIGQUIT). */
export function exitSignals(platform: string): readonly ExitSignal[] {
  return platform === 'win32' ? ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] : ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
}

/** Runs `run` after `ms`; returns a function that cancels it (a no-op once it ran). */
export type Schedule = (ms: number, run: () => void) => () => void;

/** `setTimeout`, cancellable. */
const timerSchedule: Schedule = (ms, run) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/**
 * Installs the hooks; returns a function that removes them all (idempotent). `schedule` delays the
 * SIGSTOP while a writer worker drains (default `setTimeout`).
 */
export function installExitHooks(proc: ProcessLike, handlers: ExitHookHandlers, schedule: Schedule = timerSchedule): () => void {
  const installed: [string, (...args: unknown[]) => void][] = [];
  const add = (event: string, listener: (...args: unknown[]) => void): void => {
    try {
      proc.on(event, listener);
      installed.push([event, listener]);
    } catch {
      // Some signals cannot be listened for on some platforms; the rest still protect the terminal.
    }
  };
  /** The SIGSTOP a SIGTSTP scheduled and that has not fired yet. */
  let cancelStop: (() => void) | undefined;
  /** The latest SIGTSTP's stop, until it fired or was cancelled. */
  let pendingStop: { pending: boolean } | undefined;
  let removed = false;
  const uninstall = (): void => {
    if (removed) return;
    removed = true;
    if (pendingStop !== undefined) pendingStop.pending = false;
    pendingStop = undefined;
    cancelStop?.();
    cancelStop = undefined;
    for (const [event, listener] of installed) proc.removeListener(event, listener);
    installed.length = 0;
  };

  add('exit', () => handlers.restore());
  add('uncaughtExceptionMonitor', () => handlers.restore());
  for (const signal of exitSignals(proc.platform)) {
    add(signal, () => {
      if (handlers.onSignal === undefined) {
        handlers.restore();
      } else {
        (handlers.restoreSoon ?? handlers.restore)();
        if (handlers.onSignal(signal)) return;
        // Re-raising ends the process now: nothing may be left half-restored.
        handlers.restore();
      }
      uninstall();
      proc.kill(proc.pid, signal);
    });
  }
  if (proc.platform !== 'win32') {
    add('SIGTSTP', () => {
      cancelStop?.();
      cancelStop = undefined;
      // One stop per SIGTSTP: `pending` goes false once it fired or a SIGCONT cancelled it.
      const token = { pending: true };
      pendingStop = token;
      const stop = (): void => {
        if (!token.pending) return;
        token.pending = false;
        cancelStop?.();
        cancelStop = undefined;
        handlers.beforeStop?.();
        proc.kill(proc.pid, 'SIGSTOP');
      };
      let stopped = false;
      const wait = handlers.suspend(() => {
        stopped = true;
        stop();
      });
      if (stopped) return; // stopNow ran inside suspend
      if (!token.pending || wait <= 0) {
        // Not pending any more means `suspend` closed the session, which uninstalled us: nothing is
        // left to wait for, but the stop the signal asked for still happens.
        token.pending = true;
        stop();
        return;
      }
      cancelStop = schedule(wait, stop);
    });
    add('SIGCONT', () => {
      // A SIGCONT before our own SIGSTOP fired: the stop is moot (we were never stopped), and firing
      // it after resume() re-entered would leave the shell a raw-mode, game-mode terminal.
      if (pendingStop !== undefined) pendingStop.pending = false;
      pendingStop = undefined;
      cancelStop?.();
      cancelStop = undefined;
      handlers.resume();
    });
  }
  return uninstall;
}
