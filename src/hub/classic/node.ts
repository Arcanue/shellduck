/**
 * The real process pieces behind ClassicRunner: spawning `sudocade classic <id>` with the terminal
 * inherited, ignoring job-control signals in the hub meanwhile, killing the child if the hub exits,
 * and the hub's stdin. Tests use fakes instead (runner.test.ts); the harness test runs these.
 */

import { spawn as nodeSpawn } from 'node:child_process';

import { teardownSequence } from '../../engine/term/index.js';
import { STDERR_TAIL_BYTES, type ClassicChild, type ClassicDeps, type SignalGuard, type SpawnChild } from './runner.js';

/** Spawns with stdin and stdout inherited (the child owns the terminal) and stderr piped (kept for messages). */
export const spawnInherited: SpawnChild = (argv, env, cwd) => {
  const [cmd, ...args] = argv;
  if (cmd === undefined) throw new Error('empty command');
  const child = nodeSpawn(cmd, args, { stdio: ['inherit', 'inherit', 'pipe'], env: { ...env }, cwd, windowsHide: false });
  let tail = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    tail = (tail + chunk).slice(-STDERR_TAIL_BYTES);
  });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    let settled = false;
    child.once('error', (e) => {
      if (settled) return;
      settled = true;
      reject(e);
    });
    // 'close' waits for stderr to drain too, so the tail is complete.
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      resolve({ code, signal });
    });
  });
  const handle: ClassicChild = {
    exited,
    stderrTail: () => tail,
    kill: (signal) => {
      // Windows has no job control, and there any signal but a few kills the child outright.
      if (signal === 'SIGCONT' && process.platform === 'win32') return;
      if (child.exitCode === null && child.signalCode === null) child.kill((signal ?? 'SIGTERM') as NodeJS.Signals);
    },
  };
  return handle;
};

/** The signals a terminal sends the whole foreground process group from the keyboard. */
export function guardedSignals(platform: string): readonly NodeJS.Signals[] {
  return platform === 'win32' ? ['SIGINT'] : ['SIGINT', 'SIGQUIT', 'SIGTSTP'];
}

/** What the signal guard needs from `process` (injected in tests). */
export interface SignalTarget {
  listeners(signal: NodeJS.Signals): ((...args: unknown[]) => void)[];
  removeAllListeners(signal: NodeJS.Signals): unknown;
  on(signal: NodeJS.Signals, listener: (...args: unknown[]) => void): unknown;
  removeListener(signal: NodeJS.Signals, listener: (...args: unknown[]) => void): unknown;
}

/**
 * While held, the hub ignores keyboard signals: the engine's own handlers (restore and exit) are set
 * aside and a listener that only tells `onSignal` stands in, so a Ctrl+C meant for the child cannot
 * take the hub down (and a Ctrl+Z can be answered with SIGCONT to the child). Released,
 * the handlers come back in their original order, unless `{ restore: false }` (the hub is closing:
 * its session removed its hooks meanwhile, and handlers put back now would be stale ones that keep
 * swallowing Ctrl+C).
 */
export function processSignalGuard(target: SignalTarget = process as unknown as SignalTarget, platform: string = process.platform): SignalGuard {
  return {
    hold(onSignal) {
      const saved = new Map<NodeJS.Signals, ((...args: unknown[]) => void)[]>();
      const stand = new Map<NodeJS.Signals, () => void>();
      for (const sig of guardedSignals(platform)) {
        saved.set(sig, target.listeners(sig));
        target.removeAllListeners(sig);
        const listener = (): void => {
          try {
            onSignal?.(sig);
          } catch {
            // A failing listener must not take the hub down while a child owns the terminal.
          }
        };
        stand.set(sig, listener);
        target.on(sig, listener);
      }
      let released = false;
      return (options) => {
        if (released) return;
        released = true;
        const restore = options?.restore !== false;
        for (const [sig, listeners] of saved) {
          const listener = stand.get(sig);
          if (listener !== undefined) target.removeListener(sig, listener);
          if (restore) for (const l of listeners) target.on(sig, l);
        }
      };
    },
  };
}

/** The real deps: node spawn, the process signal guard, an exit hook, the engine's teardown. */
export function nodeClassicDeps(): ClassicDeps {
  return {
    spawn: spawnInherited,
    signals: processSignalGuard(),
    onHubExit: (hook) => {
      process.once('exit', hook);
      return () => void process.removeListener('exit', hook);
    },
    teardown: teardownSequence({ images: false }),
  };
}

/** The hub's stdin as the runner pauses and resumes it. */
export const processStdin = {
  pause: (): void => void process.stdin.pause(),
  resume: (): void => void process.stdin.resume(),
};
