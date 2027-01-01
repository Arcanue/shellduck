import { realpathSync } from 'node:fs';

/**
 * The I/O a command may perform, injected so commands are testable without touching the real
 * process streams. Commands print plain lines only: anything that draws a UI goes through the
 * engine's terminal session instead.
 */
export interface CommandIO {
  /** Writes a line to stdout. */
  out(line: string): void;
  /** Writes a line to stderr. */
  err(line: string): void;
}

/** The part of a writable stream `streamIO` uses (process.stdout, process.stderr). */
export interface LineStream {
  write(chunk: string): unknown;
  on(event: 'error', listener: (error: NodeJS.ErrnoException) => void): unknown;
}

/**
 * CommandIO over two streams. A reader that goes away (`sudocade status | head -1`: head exits after
 * one line) makes the next write fail with EPIPE, emitted as an 'error' event that, unhandled, kills
 * the process with a stack trace. Here it only marks that stream gone: later lines to it are
 * dropped and the command ends normally with its own exit code. Any other stream error is dropped
 * the same way (there is nowhere left to report it). The listener is attached on the first write.
 */
export function streamIO(stdout: LineStream, stderr: LineStream): CommandIO {
  const writer = (stream: LineStream): ((line: string) => void) => {
    let gone = false;
    let guarded = false;
    return (line) => {
      if (gone) return;
      if (!guarded) {
        guarded = true;
        stream.on('error', () => {
          gone = true;
        });
      }
      try {
        stream.write(`${line}\n`);
      } catch {
        gone = true;
      }
    };
  };
  return { out: writer(stdout), err: writer(stderr) };
}

/** CommandIO over the process streams (`streamIO`: a closed pipe ends output quietly). */
export const processIO: CommandIO = streamIO(process.stdout, process.stderr);

/** Facts about the running process the hub commands need (injected; tests pass fakes). */
export interface CommandHost {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** `process.platform`. */
  readonly platform: string;
  readonly cwd: string;
  /**
   * How to run this same `sudocade` again: the runtime, its flags and the entry script
   * (`[process.execPath, ...process.execArgv, process.argv[1]]`). Launchers and child processes
   * (`sudocade classic`, `sudocade hub` in a new window) start from it, so a dev build runs the dev build.
   */
  readonly self: readonly string[];
}

/** What every hub command receives. */
export interface CommandContext extends CommandHost {
  readonly io: CommandIO;
  /** The package version. */
  readonly version: string;
}

/**
 * The entry script with symlinks resolved. An npm bin (`…/bin/sudocade`, from `npm link` or a global
 * install) is a link to `dist/main.js`, and `process.argv[1]` keeps the link's path. Everything
 * that looks beside the script needs the real file: the classic games' CLI (`cli.js`), the
 * marketplace `sudocade setup` installs from, and the launcher that runs this same sudocade again.
 * A path that cannot be resolved is kept as it is.
 */
export function realEntryScript(script: string, realpath: (path: string) => string = realpathSync): string {
  try {
    return realpath(script);
  } catch {
    return script;
  }
}

/** The real process. */
export function processHost(): CommandHost {
  const script = process.argv[1] === undefined ? undefined : realEntryScript(process.argv[1]);
  return {
    env: process.env,
    platform: process.platform,
    cwd: process.cwd(),
    self: script === undefined ? [process.execPath, ...process.execArgv] : [process.execPath, ...process.execArgv, script],
  };
}

/** A host with nothing in it (dispatch's default; tests override what they need). */
export const EMPTY_HOST: CommandHost = Object.freeze({ env: Object.freeze({}), platform: 'unknown', cwd: '.', self: Object.freeze([]) });
