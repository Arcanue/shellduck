import { render } from 'ink';
import React from 'react';
import { registerInstance } from '../core/instances.js';
import { inHub } from '../core/mode.js';
import { App, type AppProps } from './App.js';

const ENTER_ALT = '\x1b[?1049h\x1b[H\x1b[?25l';
const LEAVE_ALT = '\x1b[?25h\x1b[?1049l';
/** Ends a synchronized update a dropped or half-written frame may have left open, then leaves. */
const RESTORE = `\x1b[?2026l\x1b[0m${LEAVE_ALT}`;

/** The exit code of a run ended by a signal, as a shell reports it (128 + the signal's number). */
export const SIGNAL_EXIT_CODES: Readonly<Record<'SIGHUP' | 'SIGINT' | 'SIGTERM', number>> = Object.freeze({ SIGHUP: 129, SIGINT: 130, SIGTERM: 143 });

/**
 * How long a run ended by a signal waits for the terminal to take what is still queued (a frame,
 * then the restore) before it exits anyway. Shorter than the hub's CLASSIC_KILL_GRACE_MS.
 */
export const EXIT_FLUSH_MS = 1000;

export type RunProps = AppProps;

/** What `installRestore` needs from the process (injected in the tests). */
export interface RestoreTarget {
  /** Writes to the terminal; `done` is called once the bytes are out (or the write failed). */
  readonly write: (text: string, done?: () => void) => void;
  readonly on: (event: 'exit' | 'uncaughtException' | 'SIGTERM' | 'SIGHUP' | 'SIGINT', listener: (...args: unknown[]) => void) => void;
  readonly exit: (code: number) => void;
  readonly setTimeout: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout: (id: unknown) => void;
  readonly error: (...args: unknown[]) => void;
}

/** The restore of a classic run. */
export interface Restore {
  /** Leaves the alternate screen (once); `done` runs when the terminal has the bytes. */
  restore(done?: () => void): void;
  /** A signal or a crash is ending the run: nothing more may be drawn. */
  readonly ending: boolean;
}

/**
 * Puts the terminal back on every way out: a normal exit, SIGTERM/SIGHUP/SIGINT and a crash.
 *
 * A signal must not `process.exit` at once: stdout can still hold most of a frame, and an exit
 * drops that queue and the restore written behind it. The terminal then stays on the alternate
 * screen with the cursor hidden and a synchronized update open.
 *
 * **Why a terminal's stdout holds anything.** Node writes to a TTY with a blocking `write(2)`, so
 * a frame is normally out when `stdout.write` returns. A signal that lands during that call makes
 * the kernel return a short count, and the stream is blocking only through its descriptor (libuv
 * does not loop on a short write for it): Node tries once more, the next signal cuts that write
 * short as well, and the rest of the frame is left in the stream's queue for the event loop. The
 * signal handler then runs with the queue still full. It takes several signals within one frame,
 * which is what a closing hub delivers: the signal to the whole job, and the hub's own SIGTERM to
 * its classic child (before CR-10 it sent that twice). Measured with a 4 MB frame and three
 * SIGTERMs 15 ms apart, exiting at once: under half of the frame reached the terminal and the
 * restore never did, 6 runs of 6; one or two signals lost nothing. It has nothing to do with the
 * hub's descriptors: a classic game's stdin, stdout are its own, blocking, with or without a hub.
 *
 * So the restore is queued behind the frame, drawing stops, and the process exits from the
 * write's callback (or after EXIT_FLUSH_MS when the terminal takes nothing any more: a window
 * that closed), with 128 + the signal so the parent can tell it was stopped. run.harness.test.ts
 * holds it with real signals on a real terminal.
 */
export function installRestore(target: RestoreTarget, unregister: () => void): Restore {
  let restored = false;
  let ending = false;
  const restore = (done?: () => void): void => {
    if (restored) {
      done?.();
      return;
    }
    restored = true;
    try {
      unregister();
    } catch {
      // The registry is a courtesy; the terminal comes first.
    }
    target.write(RESTORE, done);
  };
  /** Restores, waits for the terminal to take it, then exits with `code`. */
  const leave = (code: number, before?: () => void): void => {
    if (ending) return;
    ending = true;
    let left = false;
    const exit = (): void => {
      if (left) return;
      left = true;
      target.clearTimeout(cap);
      before?.();
      target.exit(code);
    };
    const cap = target.setTimeout(exit, EXIT_FLUSH_MS);
    restore(exit);
  };
  target.on('exit', () => restore());
  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) target.on(sig, () => leave(SIGNAL_EXIT_CODES[sig]));
  // A bug in a game must not leave the terminal in the alternate screen with a hidden cursor.
  target.on('uncaughtException', (e) => leave(1, () => target.error('sudocade (classic games) crashed:', e instanceof Error ? (e.stack ?? e.message) : e)));
  return {
    restore,
    get ending() {
      return ending;
    },
  };
}

/** The real process as a `RestoreTarget`; `rawWrite` is stdout's own write, before any wrapping. */
export function processRestoreTarget(rawWrite: (...a: unknown[]) => boolean): RestoreTarget {
  return {
    write: (text, done) => {
      try {
        rawWrite(text, () => done?.());
      } catch {
        // A terminal that is gone takes no restore.
        done?.();
      }
    },
    on: (event, listener) => void process.on(event, listener),
    exit: (code) => process.exit(code),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    error: (...args) => console.error(...args),
  };
}

export async function runApp(props: RunProps): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('sudocade: the classic games need an interactive terminal.');
    process.exitCode = 1;
    return;
  }

  // The old instance registry (`sudocade status` of 0.2, one desktop notification per finish) is for the
  // direct legacy CLI only: a classic game the hub runs is the hub's child, and the hub tracks it.
  const unregister = inHub() ? () => {} : registerInstance({ kind: props.embedded ? 'embedded' : 'terminal', sessionId: props.sessionId });

  const rawWrite = process.stdout.write.bind(process.stdout) as (...a: unknown[]) => boolean;
  rawWrite(ENTER_ALT);
  const guard = installRestore(processRestoreTarget(rawWrite), unregister);

  // Synchronized output (DEC 2026): the terminal paints each frame at once, so no flicker. Once a
  // signal is ending the run nothing more is drawn: a frame behind the restore would land on the
  // shell's screen.
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (guard.ending) {
      const done = rest.find((r): r is () => void => typeof r === 'function');
      done?.();
      return true;
    }
    return typeof chunk === 'string' && chunk.length > 32 ? rawWrite(`\x1b[?2026h${chunk}\x1b[?2026l`, ...rest) : rawWrite(chunk, ...rest);
  }) as typeof process.stdout.write;

  const inst = render(<App {...props} />, {
    exitOnCtrlC: true,
    patchConsole: true,
    maxFps: 30,
  });
  await inst.waitUntilExit();
  guard.restore();
}
