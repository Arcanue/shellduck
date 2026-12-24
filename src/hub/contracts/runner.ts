/**
 * The command runner: the only way hub code starts another program (osascript, hyprctl, gdbus,
 * `claude agents --json`, `ps`, `wt.exe`, a terminal emulator). Research 07 §3.4 and the security
 * rules in synthesis §3.12 make three things non-negotiable:
 *
 * - **argv arrays, never a shell string.** `argv[0]` is the program, every other element one
 *   argument, passed straight to `execve`/`CreateProcess` (`shell: false`). A path or a session title
 *   can then never inject a command, and PowerShell's `;` cannot split a `wt` command line.
 * - **A timeout on every call.** osascript blocks while a macOS consent dialog is up; a hung
 *   compositor must not hang the hub. Timeouts kill the child and resolve with `timedOut: true`.
 * - **Injectable.** Adapters, session sources and `ducky open` take a CommandRunner, so tests run
 *   against recorded fixtures (`createFakeRunner` in testing.ts) and never touch a real window,
 *   compositor or agent. The real runner lives in `src/hub/windows/runner.ts`.
 */

/** Timeout for one command when the caller's `timeoutMs` is not a positive number (the runner uses it). */
export const DEFAULT_RUN_TIMEOUT_MS = 5_000;

/** The `code` of a Node system error ('ENOENT', 'EPERM'…), if any: the one errno reading of hub code. */
export function errnoCode(error: unknown): string | undefined {
  return error !== null && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : undefined;
}

/** Output kept per stream; anything past it is dropped and `truncated` set. */
export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

/** Options for `CommandRunner.run`. */
export interface RunOptions {
  /** Kill the child after this long (required: there is no "wait forever"). */
  readonly timeoutMs: number;
  /** Written to the child's stdin, which is then closed. Without it stdin is closed at once. */
  readonly input?: string;
  /**
   * Environment for the child. Merged over the hub's own environment unless `cleanEnv` is set.
   * Values that are undefined remove the variable.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * Start from the hub's environment cut to CLEAN_ENV_KEYS (`cleanEnvFor`) instead of all of it:
   * enough to find programs, the user's session bus and compositor, nothing else.
   */
  readonly cleanEnv?: boolean;
  readonly cwd?: string;
  /** Per-stream output cap (default DEFAULT_MAX_OUTPUT_BYTES). */
  readonly maxOutputBytes?: number;
}

/** Why a command could not run at all. */
/** `exited`: it started, and ended with an error while `DetachedOptions.watchMs` was running. */
export type SpawnError = 'not-found' | 'permission' | 'spawn-failed' | 'bad-argv' | 'exited';

/** How a command ended. Never thrown: every outcome is a value. */
export interface CommandResult {
  /** Exit code, or null when killed by a signal (including the timeout) or never started. */
  readonly code: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** Set when the program could not be started (then `code` is null). */
  readonly error?: SpawnError;
  /** Output was cut at `maxOutputBytes`. */
  readonly truncated?: boolean;
  /** Wall time, for the focus chain's attempt log. */
  readonly ms?: number;
}

/** Options for a detached child (a new terminal window that must outlive `ducky open`). */
export interface DetachedOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cleanEnv?: boolean;
  readonly cwd?: string;
  /**
   * Wait this long before answering, and answer `exited` when the child ends with an error meanwhile. A
   * child that ends well, or is still running by then, started. Unset: answer as soon as it runs.
   */
  readonly watchMs?: number;
}

/** The outcome of starting a detached child. */
export type DetachedResult = { readonly ok: true; readonly pid?: number } | { readonly ok: false; readonly error: SpawnError; readonly detail?: string };

/**
 * Runs programs. Implementations must:
 * - reject a bad argv (`validateArgv(argv, platform)`) with `error: 'bad-argv'` instead of running
 *   anything. On Windows that includes a `.cmd` / `.bat` program: Node refuses to spawn one without a
 *   shell (CVE-2024-27980), and through cmd.exe every argument would be reparsed. Start such a file
 *   through a real program instead (`wt.exe … <file>`, or `cmd.exe /d /s /c` with every argument
 *   passing `cmdArgProblems`);
 * - never use a shell, never inherit the hub's TTY (stdin closed or piped, stdout/stderr piped), so
 *   a child can never write escape codes into the hub's terminal or read its keys;
 * - kill the whole child on timeout and resolve, not reject.
 */
export interface CommandRunner {
  run(argv: readonly string[], options: RunOptions): Promise<CommandResult>;
  /**
   * Starts a child that outlives this process: `detached: true`, stdio ignored, `unref()`ed, so a
   * Claude mod's `$.process.run` waiting on `ducky open` returns at once (research 07 §6.2).
   */
  spawnDetached(argv: readonly string[], options?: DetachedOptions): Promise<DetachedResult>;
  /** The absolute path of `program` on PATH (PATHEXT on Windows), or undefined. Never runs it. */
  which(program: string): Promise<string | undefined>;
}

/**
 * Problems with an argv (empty when it may run). With `platform` 'win32' a batch-file program
 * (`isWindowsBatch`) is refused too (see CommandRunner).
 */
export function validateArgv(argv: readonly unknown[], platform?: string): string[] {
  const problems: string[] = [];
  if (!Array.isArray(argv) || argv.length === 0) return ['argv is empty'];
  argv.forEach((a, i) => {
    if (typeof a !== 'string') problems.push(`argv[${i}] is not a string`);
    else if (a.includes('\0')) problems.push(`argv[${i}] contains a NUL byte`);
  });
  if (typeof argv[0] === 'string' && argv[0].trim() === '') problems.push('argv[0] (the program) is empty');
  if (platform === 'win32' && typeof argv[0] === 'string' && isWindowsBatch(argv[0])) problems.push('argv[0] is a batch file; Windows runs those only through cmd.exe');
  return problems;
}

/** True for a program Windows runs through cmd.exe (`.cmd`, `.bat`). */
export function isWindowsBatch(program: string): boolean {
  return /\.(cmd|bat)$/i.test(program.trim());
}

/**
 * Why `arg` cannot be passed on a `cmd.exe /d /s /c` command line safely, or undefined. cmd.exe
 * expands `%VAR%` (and `!VAR!` with delayed expansion) even inside double quotes, a quote or line
 * break ends the quoting, and Node only quotes arguments that contain spaces, so `& | < > ^` could
 * reach cmd.exe unquoted.
 */
export function cmdArgProblems(arg: string): string | undefined {
  if (/["\r\n]/.test(arg)) return 'contains a quote or a line break';
  if (/[%!]/.test(arg)) return 'contains % or !, which cmd.exe expands even inside quotes';
  if (/[&|<>^]/.test(arg)) return 'contains a cmd.exe operator (& | < > ^)';
  return undefined;
}

/**
 * One value quoted for a line of a `.cmd` file (the Windows launcher `bin\ducky-hub.cmd`): wrapped in
 * double quotes (so `& | < > ^` are literal), with `%` doubled (inside a batch file `%%` is a literal
 * `%`). The launcher never enables delayed expansion, so `!` stays literal. Undefined when the value
 * cannot be quoted safely (a quote or a line break).
 */
export function quoteCmdArg(arg: string): string | undefined {
  if (/["\r\n]/.test(arg)) return undefined;
  return `"${arg.replace(/%/g, '%%')}"`;
}

/**
 * Variables a `cleanEnv` child keeps from the hub. POSIX: finding programs, the locale, the user's
 * D-Bus session and the compositor sockets that gdbus, hyprctl, swaymsg and niri need. Windows: what
 * Windows programs (PowerShell included) cannot start without.
 */
export const CLEAN_ENV_KEYS: Readonly<Record<'posix' | 'win32', readonly string[]>> = Object.freeze({
  posix: Object.freeze([
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TMPDIR',
    'XDG_RUNTIME_DIR',
    'XDG_CURRENT_DESKTOP',
    'XDG_SESSION_TYPE',
    'DBUS_SESSION_BUS_ADDRESS',
    'DISPLAY',
    // The X cookie file: without it no X11 client (xdotool, wmctrl, a new terminal window) can
    // connect under display managers that keep it outside ~/.Xauthority (GDM: /run/user/<uid>/gdm).
    'XAUTHORITY',
    'WAYLAND_DISPLAY',
    'HYPRLAND_INSTANCE_SIGNATURE',
    'SWAYSOCK',
    'NIRI_SOCKET',
    // kdotool refuses to run ("Unsupported KDE version") when it cannot read a 6 here, and Qt programs
    // (a new Konsole window) take their looks from Plasma only when they see its session.
    'KDE_SESSION_VERSION',
    'KDE_FULL_SESSION',
  ]),
  win32: Object.freeze([
    'PATH',
    'PATHEXT',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'SYSTEMDRIVE',
    'USERPROFILE',
    'USERNAME',
    'USERDOMAIN',
    'HOMEDRIVE',
    'HOMEPATH',
    'LOCALAPPDATA',
    'APPDATA',
    'PROGRAMDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'TEMP',
    'TMP',
    'PSMODULEPATH',
  ]),
});

/** `env` cut to CLEAN_ENV_KEYS for `platform` (names compared case-insensitively on Windows). */
export function cleanEnvFor(env: Readonly<Record<string, string | undefined>>, platform: string): Record<string, string> {
  const win = platform === 'win32';
  const keep = new Set(win ? CLEAN_ENV_KEYS.win32 : CLEAN_ENV_KEYS.posix);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && keep.has(win ? k.toUpperCase() : k)) out[k] = v;
  return out;
}

/** True when the command ran and exited 0 in time. */
export function commandOk(result: CommandResult): boolean {
  return result.code === 0 && !result.timedOut && result.error === undefined;
}

/** A result for a command that never started (for runners and fakes). */
export function spawnFailure(error: SpawnError, stderr = ''): CommandResult {
  return { code: null, signal: null, stdout: '', stderr, timedOut: false, error };
}

/** A one-line description of a result for logs and `ducky doctor` (no output bodies). */
export function describeResult(argv: readonly string[], result: CommandResult): string {
  const what = argv[0] ?? '?';
  if (result.error !== undefined) return `${what}: ${result.error}`;
  if (result.timedOut) return `${what}: timed out`;
  if (result.signal !== null) return `${what}: killed by ${result.signal}`;
  return `${what}: exit ${String(result.code)}`;
}
