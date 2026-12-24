/**
 * The real CommandRunner (contracts/runner.ts): the only place hub code starts other programs.
 *
 * - argv only, `shell: false`, a bad argv (`validateArgv(argv, platform)`, which refuses `.cmd`/`.bat`
 *   programs on Windows) resolves `bad-argv` without starting anything;
 * - the child never shares the hub's terminal: stdin is /dev/null or a pipe, stdout and stderr are
 *   pipes, and on POSIX it starts in its own session (`detached`, so `setsid`), so it has no
 *   controlling tty at all and cannot write escape codes to the hub's screen or read its keys;
 * - every call has a timeout that kills the whole process group (POSIX) or tree (`taskkill /T`), and
 *   every outcome is a resolved CommandResult;
 * - output is capped per stream, environments are merged (undefined deletes) or cut to the clean set.
 */

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions, type StdioOptions } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, lstat, stat } from 'node:fs/promises';
import { posix as posixPath, win32 as winPath } from 'node:path';
import {
  cleanEnvFor,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_RUN_TIMEOUT_MS,
  errnoCode,
  spawnFailure,
  validateArgv,
  type CommandResult,
  type CommandRunner,
  type DetachedOptions,
  type DetachedResult,
  type RunOptions,
  type SpawnError,
} from '../contracts/index.js';

/** Longest timeout a caller may ask for (a stuck child must not outlive the session). */
export const MAX_RUN_TIMEOUT_MS = 10 * 60_000;
/** How long `run` waits for the output pipes to close after the child exited (a grandchild may hold them). */
export const CLOSE_GRACE_MS = 250;

/** Options of `createNodeRunner`. */
export interface NodeRunnerOptions {
  /** `process.platform` by default. */
  readonly platform?: string;
  /** The base environment (default `process.env`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** For tests: a spawn with Node's signature. */
  readonly spawn?: typeof nodeSpawn;
  /** For tests of `which`: is `file` an executable regular file? (Default: `isExecutableFile` over node:fs.) */
  readonly isExecutable?: (file: string, platform: string) => Promise<boolean>;
}

/** The file system calls `isExecutableFile` makes (node:fs/promises by default; injectable for tests). */
export interface ExecutableFs {
  stat(file: string): Promise<{ isFile(): boolean }>;
  lstat(file: string): Promise<{ isFile(): boolean; isSymbolicLink(): boolean; isDirectory?(): boolean }>;
  access(file: string, mode: number): Promise<void>;
}

const NODE_FS: ExecutableFs = { stat, lstat, access };

/** stat errors that, on Windows, an app execution alias (an AppExecLink reparse point) gives. */
const ALIAS_STAT_ERRORS = new Set(['EACCES', 'EPERM', 'UNKNOWN', 'EINVAL', 'EISDIR', 'ELOOP']);

/** Merges `extra` over `base` (undefined removes); names compare case-insensitively on Windows. */
export function mergeEnv(
  base: Readonly<Record<string, string | undefined>>,
  extra: Readonly<Record<string, string | undefined>> | undefined,
  platform: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined) out[k] = v;
  if (extra === undefined) return out;
  const win = platform === 'win32';
  for (const [k, v] of Object.entries(extra)) {
    if (win) {
      for (const existing of Object.keys(out)) {
        if (existing.toUpperCase() === k.toUpperCase()) delete out[existing];
      }
    } else {
      delete out[k];
    }
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function childEnv(
  base: Readonly<Record<string, string | undefined>>,
  options: { readonly env?: Readonly<Record<string, string | undefined>>; readonly cleanEnv?: boolean },
  platform: string,
): Record<string, string> {
  const start = options.cleanEnv === true ? cleanEnvFor(base, platform) : base;
  return mergeEnv(start, options.env, platform);
}

function spawnErrorOf(error: unknown): SpawnError {
  const code = errnoCode(error);
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'not-found';
  if (code === 'EACCES' || code === 'EPERM') return 'permission';
  return 'spawn-failed';
}

/** Collects one output stream up to a byte cap, draining the rest. */
function collector(max: number): { push(chunk: Buffer): void; text(): string; truncated(): boolean } {
  const chunks: Buffer[] = [];
  let size = 0;
  let cut = false;
  return {
    push(chunk) {
      if (cut) return;
      if (size + chunk.length > max) {
        chunks.push(chunk.subarray(0, Math.max(0, max - size)));
        size = max;
        cut = true;
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    },
    text: () => Buffer.concat(chunks).toString('utf8'),
    truncated: () => cut,
  };
}

/**
 * Whether `file` is a program `which` may return: a regular file (executable for its owner on POSIX).
 *
 * On Windows the programs from the Store (wt.exe, winget.exe, python.exe…) are app execution aliases
 * in %LOCALAPPDATA%\Microsoft\WindowsApps: AppExecLink reparse points that `stat` cannot follow (it
 * throws EACCES, EPERM, UNKNOWN or EINVAL). CreateProcess starts them all the same, so there a failed
 * stat falls back to lstat (the link itself is there; a directory is still refused) or, failing that
 * too, to access(F_OK).
 */
export async function isExecutableFile(file: string, platform: string, fs: ExecutableFs = NODE_FS): Promise<boolean> {
  try {
    const s = await fs.stat(file);
    if (!s.isFile()) return false;
    if (platform === 'win32') return true;
    await fs.access(file, fsConstants.X_OK);
    return true;
  } catch (error) {
    if (platform !== 'win32') return false;
    const code = errnoCode(error);
    if (code === undefined || !ALIAS_STAT_ERRORS.has(code)) return false;
    try {
      const l = await fs.lstat(file);
      // A directory whose stat failed is still no program.
      if (l.isDirectory?.() === true) return false;
      return l.isSymbolicLink() || l.isFile() || (await existsVia(fs, file));
    } catch {
      return existsVia(fs, file);
    }
  }
}

async function existsVia(fs: ExecutableFs, file: string): Promise<boolean> {
  try {
    await fs.access(file, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function defaultIsExecutable(file: string, platform: string): Promise<boolean> {
  return isExecutableFile(file, platform);
}

function lookup(env: Readonly<Record<string, string | undefined>>, key: string, platform: string): string | undefined {
  if (platform !== 'win32') return env[key];
  for (const [k, v] of Object.entries(env)) if (k.toUpperCase() === key) return v;
  return undefined;
}

/** A CommandRunner backed by `child_process.spawn`. */
export function createNodeRunner(options: NodeRunnerOptions = {}): CommandRunner {
  const platform = options.platform ?? process.platform;
  const baseEnv = options.env ?? process.env;
  const spawn = options.spawn ?? nodeSpawn;
  const isExecutable = options.isExecutable ?? defaultIsExecutable;
  const win = platform === 'win32';

  const killTree = (child: ChildProcess): void => {
    const pid = child.pid;
    if (pid === undefined) return;
    if (win) {
      try {
        spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, shell: false }).on('error', () => {});
      } catch {
        // Fall through to the direct kill.
      }
      child.kill();
      return;
    }
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  };

  const run = (argv: readonly string[], opts: RunOptions): Promise<CommandResult> => {
    const started = performance.now();
    const elapsed = (): number => Math.round(performance.now() - started);
    const problems = validateArgv(argv, platform);
    if (problems.length > 0) return Promise.resolve({ ...spawnFailure('bad-argv', problems.join('; ')), ms: 0 });
    // A timeout that is no positive number gets the contract's default (never "wait forever").
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? Math.min(opts.timeoutMs, MAX_RUN_TIMEOUT_MS) : DEFAULT_RUN_TIMEOUT_MS;
    const max = opts.maxOutputBytes !== undefined && opts.maxOutputBytes >= 0 ? opts.maxOutputBytes : DEFAULT_MAX_OUTPUT_BYTES;
    const stdio: StdioOptions = [opts.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'];
    const spawnOptions: SpawnOptions = {
      shell: false,
      windowsHide: true,
      detached: !win,
      stdio,
      env: childEnv(baseEnv, opts, platform),
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    };

    return new Promise<CommandResult>((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(argv[0]!, argv.slice(1), spawnOptions);
      } catch (error) {
        resolve({ ...spawnFailure(spawnErrorOf(error), (error as Error)?.message ?? ''), ms: elapsed() });
        return;
      }
      const out = collector(max);
      const err = collector(max);
      let settled = false;
      let timedOut = false;
      let exit: { code: number | null; signal: string | null } | undefined;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;

      const finish = (code: number | null, signal: string | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (graceTimer !== undefined) clearTimeout(graceTimer);
        child.stdout?.destroy();
        child.stderr?.destroy();
        const truncated = out.truncated() || err.truncated();
        resolve({
          code: timedOut ? null : code,
          signal: timedOut ? (signal ?? 'SIGKILL') : signal,
          stdout: out.text(),
          stderr: err.text(),
          timedOut,
          ...(truncated ? { truncated: true } : {}),
          ms: elapsed(),
        });
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
        // A child that ignores the kill (or a pipe a grandchild holds) must not hold the caller.
        graceTimer = setTimeout(() => finish(exit?.code ?? null, exit?.signal ?? 'SIGKILL'), CLOSE_GRACE_MS * 4);
      }, timeoutMs);

      child.stdout?.on('data', (c: Buffer) => out.push(c));
      child.stderr?.on('data', (c: Buffer) => err.push(c));
      child.on('error', (error) => {
        if (child.pid === undefined && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ...spawnFailure(spawnErrorOf(error), error.message), ms: elapsed() });
        }
      });
      child.on('exit', (code, signal) => {
        exit = { code, signal };
        if (graceTimer === undefined) graceTimer = setTimeout(() => finish(code, signal), CLOSE_GRACE_MS);
      });
      child.on('close', (code, signal) => finish(exit?.code ?? code, exit?.signal ?? signal));

      if (opts.input !== undefined && child.stdin) {
        child.stdin.on('error', () => {});
        child.stdin.end(opts.input);
      }
    });
  };

  const spawnDetached = (argv: readonly string[], opts: DetachedOptions = {}): Promise<DetachedResult> => {
    const problems = validateArgv(argv, platform);
    if (problems.length > 0) return Promise.resolve({ ok: false, error: 'bad-argv', detail: problems.join('; ') });
    return new Promise<DetachedResult>((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(argv[0]!, argv.slice(1), {
          shell: false,
          detached: true,
          windowsHide: true,
          stdio: 'ignore',
          env: childEnv(baseEnv, opts, platform),
          ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
        });
      } catch (error) {
        resolve({ ok: false, error: spawnErrorOf(error), detail: (error as Error)?.message ?? '' });
        return;
      }
      child.once('error', (error) => resolve({ ok: false, error: spawnErrorOf(error), detail: error.message }));
      child.once('spawn', () => {
        child.unref();
        const started = (): void => resolve(child.pid !== undefined ? { ok: true, pid: child.pid } : { ok: true });
        if (opts.watchMs === undefined || opts.watchMs <= 0) {
          started();
          return;
        }
        const timer = setTimeout(started, opts.watchMs);
        child.once('exit', (code, signal) => {
          clearTimeout(timer);
          if (code === 0) started();
          else resolve({ ok: false, error: 'exited', detail: signal !== null ? `ended by ${signal}` : `exit code ${code}` });
        });
      });
    });
  };

  const which = async (program: string): Promise<string | undefined> => {
    if (program.trim() === '' || program.includes('\0')) return undefined;
    const p = win ? winPath : posixPath;
    const hasExt = /\.[^\\/.]+$/.test(program);
    const exts = win && !hasExt ? (lookup(baseEnv, 'PATHEXT', platform) ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((e) => e !== '') : [''];
    const tryFile = async (base: string): Promise<string | undefined> => {
      for (const ext of exts) {
        const file = base + ext;
        if (await isExecutable(file, platform)) return file;
      }
      return undefined;
    };
    const hasSep = program.includes('/') || (win && program.includes('\\'));
    if (hasSep) return p.isAbsolute(program) ? tryFile(program) : undefined;
    const dirs = (lookup(baseEnv, 'PATH', platform) ?? '').split(win ? ';' : ':').filter((d) => d !== '' && p.isAbsolute(d));
    for (const dir of dirs) {
      const found = await tryFile(p.join(dir, program));
      if (found !== undefined) return found;
    }
    return undefined;
  };

  return { run, spawnDetached, which };
}
