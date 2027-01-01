/**
 * `sudocade hub`: runs the hub in this terminal (src/hub/main.ts). `sudocade open` starts it in a window
 * (through the launcher, with `--window`) or inline; a second `sudocade hub` hands its request to the
 * running hub and exits 0. The hub is loaded lazily, so other commands never pay for React.
 *
 * Once the hub has stopped, the process must end: a handle something forgot to release (a child, a
 * worker, a paused-then-resumed stdin) would otherwise keep a hub without a window or socket alive
 * forever. `exitBackstop` ends it HUB_EXIT_BACKSTOP_MS later with the hub's code; the timer is
 * unref'd, so a clean shutdown exits on its own first and the timer never fires.
 *
 * **The backstop must not be something that can wait.** `process.exit()` can: before the process
 * ends, Node joins libuv's thread pool and its worker threads, and a thread inside a system call
 * that does not return (a file operation on a disk that is not answering, a write to a terminal
 * nobody reads) holds that join for as long as the call takes. Measured on Node 24: with one such
 * thread, `process.exit()` and `process.reallyExit()` had not ended the process after 6 s. That is
 * the one way found for a hub to stay after its screen has gone (gate §11 O9). So where the
 * platform has it, the backstop leaves through `process.execve()` instead: the process image
 * becomes `sh -c 'exit <code>'`, the kernel drops every other thread without waiting for it, and
 * the parent (the launcher, a shell) reads the hub's own exit code from the same pid. The hub has
 * restored its terminal, saved, and given its stores their time by then (src/hub/exit-drain.ts).
 */

import type { HubArgs } from './router.js';
import type { CommandContext } from './io.js';

/** How long a stopped hub may take to drain before the backstop ends the process. */
export const HUB_EXIT_BACKSTOP_MS = 2_000;

/** What the backstop needs (tests pass fakes). */
export interface ExitBackstopDeps {
  setTimer(run: () => void, ms: number): { unref?(): unknown };
  exit(code: number): void;
}

/** What `hardExit` needs of the process (tests pass fakes). */
export interface HardExitDeps {
  readonly platform: string;
  /** `process.execve` (Node 22.15+, not on Windows); undefined where there is none. */
  readonly execve: ((file: string, args: readonly string[], env: Record<string, string>) => void) | undefined;
  /** Tells the `'exit'` listeners, as `process.exit` would have. */
  emitExit(code: number): void;
  exit(code: number): void;
}

/** Where `sh` is on every POSIX system this runs on. */
export const HARD_EXIT_SHELL = '/bin/sh';

const processHardExit: HardExitDeps = {
  platform: process.platform,
  execve: typeof process.execve === 'function' ? (file, args, env) => process.execve!(file, args, env) : undefined,
  emitExit: (code) => {
    process.exitCode = code;
    process.emit('exit', code);
  },
  exit: (code) => process.exit(code),
};

/**
 * Ends the process with `code` without waiting for any thread (see the file comment): through
 * `execve` of `sh -c 'exit <code>'` where there is one, else `process.exit`. The `'exit'` listeners
 * are told first; a failing one, or an `execve` that fails, falls through to `process.exit`.
 */
export function hardExit(code: number, deps: HardExitDeps = processHardExit): void {
  const status = Number.isInteger(code) && code >= 0 && code <= 255 ? code : 1;
  if (deps.platform !== 'win32' && deps.execve !== undefined) {
    try {
      deps.emitExit(status);
      deps.execve(HARD_EXIT_SHELL, ['sh', '-c', `exit ${status}`], {});
    } catch {
      // No execve after all (a sandbox, a missing shell): the ordinary exit below.
    }
  }
  deps.exit(status);
}

const processBackstop: ExitBackstopDeps = {
  setTimer: (run, ms) => setTimeout(run, ms),
  exit: (code) => hardExit(code),
};

/** Ends the process `ms` from now with `code` unless it has exited by itself (the timer is unref'd). */
export function exitBackstop(code: number, deps: ExitBackstopDeps = processBackstop, ms: number = HUB_EXIT_BACKSTOP_MS): void {
  const timer = deps.setTimer(() => deps.exit(code), ms);
  timer.unref?.();
}

/** Runs `sudocade hub`; resolves to the exit code (75 asks the launcher to restart it). */
export async function runHub(args: HubArgs, ctx: CommandContext, backstop: ExitBackstopDeps = processBackstop): Promise<number> {
  const { runHubMain } = await import('../hub/main.js');
  const code = await runHubMain(args, ctx);
  exitBackstop(code, backstop);
  return code;
}
