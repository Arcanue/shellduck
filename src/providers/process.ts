/**
 * Child processes for the provider layer: a one-shot run for probes (`claude --version`,
 * `codex login status`) and a long-lived line process for a match's warm CLI.
 *
 * - Nothing goes through a shell: argv arrays only, so no prompt text is ever parsed as a command.
 * - Every live child is tracked. `stopAllProviderProcesses()` (hub shutdown) and a last-resort
 *   `process.on('exit')` hook kill what is left, so the hub never leaves an opponent running.
 * - Output is capped (a probe's stdout, one line of a warm process, the stderr tail kept for the log).
 * - A child's stdin is a pipe: when the hub itself dies, the child sees the end of its input and
 *   exits by itself.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

type Env = Readonly<Record<string, string | undefined>>;

/** Finds `program` on PATH without running anything. Returns the full path, or undefined. */
export function findOnPath(program: string, env: Env, platform: string = process.platform): string | undefined {
  const exts = platform === 'win32' ? (env.PATHEXT ?? env.Pathext ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((e) => e !== '') : [''];
  const usable = (file: string): boolean => {
    try {
      if (!statSync(file).isFile()) return false;
      if (platform !== 'win32') accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  const candidates = (base: string): string[] => (platform === 'win32' && !/\.[A-Za-z0-9]{1,4}$/.test(base) ? exts.map((e) => base + e) : [base]);
  if (isAbsolute(program) || /[\\/]/.test(program)) return candidates(program).find(usable);
  const path = env.PATH ?? env.Path ?? '';
  for (const dir of path.split(delimiter)) {
    if (dir === '') continue;
    const found = candidates(join(dir, program)).find(usable);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** True for a Windows batch shim (`claude.cmd`): Node cannot start one without a shell, and Shellduck never uses a shell. */
export function isBatchFile(file: string): boolean {
  return /\.(cmd|bat)$/i.test(file);
}

/** How to start a CLI: the program, and the arguments that go before the caller's own. */
export interface CliCommand {
  readonly file: string;
  readonly args: readonly string[];
}

/** The program line of an npm shim: `"%_prog%"  "%dp0%\node_modules\…\codex.js" %*` (older npm: `%~dp0\`). */
const NPM_SHIM_TARGET = /"%(?:~dp0|dp0%)\\?([^"%\r\n]+\.(?:[cm]?js|exe))"\s+%\*/i;

/**
 * How to start `file` without a shell. A program starts as it is. On Windows `npm install -g` leaves a
 * batch shim that only runs `node <script> %*` (or an .exe): that target is started directly, so the
 * CLI works as it does elsewhere and still no shell sees an argument. Undefined for any other batch file.
 */
export function cliCommand(file: string, env: Env, platform: string = process.platform): CliCommand | undefined {
  if (!isBatchFile(file)) return { file, args: [] };
  try {
    if (statSync(file).size > 16 * 1024) return undefined;
    const target = NPM_SHIM_TARGET.exec(readFileSync(file, 'utf8'))?.[1];
    if (target === undefined) return undefined;
    const program = join(dirname(file), target);
    if (!statSync(program).isFile()) return undefined;
    if (/\.exe$/i.test(program)) return { file: program, args: [] };
    // The shim prefers a node.exe beside itself, then the one on PATH.
    const node = findOnPath(join(dirname(file), 'node.exe'), env, platform) ?? findOnPath('node', env, platform);
    return node === undefined || isBatchFile(node) ? undefined : { file: node, args: [program] };
  } catch {
    return undefined;
  }
}

/** The outcome of a one-shot run. */
export interface RunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** The process could not be started at all. */
  readonly spawnError?: string;
}

/** Options of `runOnce`. */
export interface RunOptions {
  readonly env: Record<string, string>;
  readonly cwd: string;
  readonly timeoutMs: number;
  /** Bytes of stdout kept (default 256 KiB). */
  readonly maxStdout?: number;
}

const live = new Set<ChildProcess>();
let exitHook = false;

function track(child: ChildProcess): void {
  live.add(child);
  const drop = (): void => void live.delete(child);
  child.once('exit', drop);
  child.once('error', drop);
  if (!exitHook) {
    exitHook = true;
    process.on('exit', () => stopAllProviderProcesses());
  }
}

/** Kills every provider child still running (hub shutdown). Synchronous. */
export function stopAllProviderProcesses(): void {
  for (const child of [...live]) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
  }
  live.clear();
}

/** Pids of the provider children running now (tests: nothing is left after a match). */
export function liveProviderPids(): number[] {
  return [...live].map((c) => c.pid).filter((p): p is number => p !== undefined);
}

/** Runs a command to its end and collects its output. Never rejects. */
export function runOnce(file: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const maxStdout = options.maxStdout ?? 256 * 1024;
    let child: ChildProcess;
    try {
      child = spawn(file, [...args], { cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, spawnError: error instanceof Error ? error.message : String(error) });
      return;
    }
    track(child);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let timedOut = false;
    let done = false;
    const finish = (result: RunResult): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    }, options.timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (outBytes < maxStdout) out.push(chunk.subarray(0, maxStdout - outBytes));
      outBytes += chunk.length;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (errBytes < 16 * 1024) err.push(chunk.subarray(0, 16 * 1024 - errBytes));
      errBytes += chunk.length;
    });
    child.once('error', (error) => finish({ code: null, stdout: '', stderr: '', timedOut, spawnError: error.message }));
    child.once('close', (code) => finish({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), timedOut }));
  });
}

/** How a line process ended. */
export interface ProcessExit {
  readonly code: number | null;
  readonly signal: string | null;
  /** It never started (the command is missing, or not runnable). */
  readonly spawnError?: string;
}

/** A long-lived child that talks in lines (JSON per line) on stdin and stdout. */
export interface LineProcess {
  readonly pid: number | undefined;
  /** False once the process ended or was stopped. */
  readonly alive: boolean;
  /** Resolves when the process is gone. Never rejects. */
  readonly exited: Promise<ProcessExit>;
  /** Writes one line (a newline is added). False when the process is gone. */
  write(line: string): boolean;
  /** The next handler for stdout lines (one at a time; the last one set wins). */
  onLine(handler: (line: string) => void): void;
  /** The last of stderr, cleaned, for the log. */
  stderrTail(): string;
  /** Ends the process: closes its stdin, then kills it after `graceMs` (default 300). Idempotent. */
  stop(graceMs?: number): Promise<ProcessExit>;
}

/** Options of `spawnLines`. */
export interface LineProcessOptions {
  readonly env: Record<string, string>;
  readonly cwd: string;
  /** Bytes of one stdout line at most (default 1 MiB); a longer line ends the process. */
  readonly maxLineBytes?: number;
}

/** Starts a line process. Spawn failures show up as `exited` with `spawnError`. */
export function spawnLines(file: string, args: readonly string[], options: LineProcessOptions): LineProcess {
  const maxLine = options.maxLineBytes ?? 1024 * 1024;
  let handler: (line: string) => void = () => undefined;
  let alive = true;
  let stderr = '';
  let pending = '';
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveExit: (exit: ProcessExit) => void = () => undefined;
  const exited = new Promise<ProcessExit>((resolve) => (resolveExit = resolve));
  const end = (exit: ProcessExit): void => {
    alive = false;
    if (stopTimer !== undefined) clearTimeout(stopTimer);
    resolveExit(exit);
  };

  let child: ChildProcess | undefined;
  try {
    child = spawn(file, [...args], { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  } catch (error) {
    end({ code: null, signal: null, spawnError: error instanceof Error ? error.message : String(error) });
  }
  const kill = (): void => {
    try {
      child?.kill('SIGKILL');
    } catch {
      // Already gone.
    }
  };
  if (child !== undefined) {
    track(child);
    child.once('error', (error) => end({ code: null, signal: null, spawnError: error.message }));
    child.once('close', (code, signal) => end({ code, signal }));
    // A closed pipe must never crash the hub: writes to a dead child are answered by `write` returning false.
    child.stdin?.on('error', () => undefined);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      pending += chunk;
      let at = pending.indexOf('\n');
      while (at >= 0) {
        const line = pending.slice(0, at).replace(/\r$/, '');
        pending = pending.slice(at + 1);
        if (line !== '') handler(line);
        at = pending.indexOf('\n');
      }
      if (pending.length > maxLine) {
        pending = '';
        kill();
      }
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-2_000);
    });
  }

  return {
    get pid() {
      return child?.pid;
    },
    get alive() {
      return alive;
    },
    exited,
    write(line) {
      if (!alive || child?.stdin === null || child?.stdin === undefined || child.stdin.destroyed) return false;
      try {
        child.stdin.write(`${line}\n`);
        return true;
      } catch {
        return false;
      }
    },
    onLine(next) {
      handler = next;
    },
    stderrTail: () => stderr.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trim().slice(-400),
    stop(graceMs = 300) {
      if (alive && child !== undefined) {
        // Not usable from here on, although the process takes a moment to go.
        alive = false;
        handler = () => undefined;
        try {
          child.stdin?.end();
        } catch {
          // The pipe is gone already.
        }
        stopTimer = setTimeout(kill, graceMs);
      }
      return exited;
    },
  };
}
