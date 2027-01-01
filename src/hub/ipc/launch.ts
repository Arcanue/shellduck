/**
 * What `sudocade open` starts when no hub answers: the arguments of `sudocade hub`, the window spec the
 * window adapters open (contracts/windows.ts `OpenWindowSpec`), and the inline run.
 *
 * Both go through the installed launcher (`<home>/bin/sudocade-hub`, home/launcher.ts), refreshed on
 * every launch so it always runs the sudocade that is launching it. When the launcher cannot be
 * written (or on Windows a path is unsafe on a cmd.exe line) the hub runs directly from
 * `CommandHost.self` instead: it still works, just without the restart loop and the hard-kill
 * restore.
 */

import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { signalExitCode } from '../../engine/app/index.js';
import type { ExitSignal } from '../../engine/term/index.js';
import type { AtomicWriter, SudocadePaths } from '../contracts/home.js';
import type { OpenArgs } from '../contracts/open.js';
import { pickTerminalEnv } from '../contracts/sessions.js';
import { HUB_APP_ID, HUB_WINDOW_TITLE, hubWindowEnv, type OpenWindowSpec, type WindowChain } from '../contracts/windows.js';
import { installLauncher, launcherArgv, type LauncherInstall } from '../home/index.js';

/** The part of the window service `sudocade open` needs (src/hub/windows implements WindowChain). */
export type HubWindowOpener = Pick<WindowChain, 'openWindow'>;

/**
 * `sudocade hub` arguments for a launch. A window gets `--window` and no game (the client sends `open`
 * once the hub answers, so the game starts exactly once); an inline run gets the game, because no
 * request follows it.
 */
export function hubArgsFor(args: OpenArgs, inline: boolean): string[] {
  const out = inline ? ['hub'] : ['hub', '--window'];
  out.push('--from', args.from);
  if (args.session !== undefined) out.push('--session', args.session);
  if (inline && args.game !== undefined) out.push('--game', args.game);
  return out;
}

/** What preparing a launch needs. */
export interface LaunchContext {
  readonly paths: SudocadePaths;
  readonly platform: string;
  /** The environment of `sudocade open` (the invoking terminal's). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** How to run this sudocade (CommandHost.self). */
  readonly self: readonly string[];
  readonly writer: AtomicWriter;
  /** Working directory of the new window (the user's home directory). */
  readonly cwd: string;
}

/**
 * (Re)writes `<home>/bin/sudocade-hub` for this sudocade. Besides every launch, the open flow calls it
 * right before it asks an older hub to restart: the launcher runs its file again on exit 75, so the
 * hub that comes back is this sudocade, not the old one (home/launcher.ts).
 */
export async function installHubLauncher(ctx: LaunchContext): Promise<LauncherInstall> {
  const target = { kind: 'self' as const, self: ctx.self, ...(ctx.paths.homeSource === 'env' ? { home: ctx.paths.home } : {}) };
  return installLauncher(ctx.paths, ctx.platform, target, ctx.writer);
}

/** The argv that runs `sudocade` with `hubArgs`: through the launcher when it is installed. */
export async function hubCommand(ctx: LaunchContext, hubArgs: readonly string[], inline: boolean): Promise<{ readonly argv: readonly string[]; readonly launcher: LauncherInstall }> {
  const launcher = await installHubLauncher(ctx);
  if (launcher.ok) {
    // Inline on POSIX: through sh, so a home on a noexec mount still works.
    if (inline && ctx.platform !== 'win32') return { argv: ['/bin/sh', launcher.path, ...hubArgs], launcher };
    const argv = launcherArgv(ctx.paths, ctx.platform, hubArgs, ctx.env);
    if (argv !== undefined) return { argv, launcher };
  }
  return { argv: [...ctx.self, ...hubArgs], launcher };
}

/** The extra variables a hub started from this home needs (SUDOCADE_HOME when it was overridden). */
export function hubHomeEnv(paths: SudocadePaths): Record<string, string> {
  return paths.homeSource === 'env' ? { SUDOCADE_HOME: paths.home } : {};
}

/** The OpenWindowSpec for a new hub window, or why there is none. */
export async function hubWindowSpec(ctx: LaunchContext, args: OpenArgs): Promise<{ readonly ok: true; readonly spec: OpenWindowSpec } | { readonly ok: false; readonly reason: string }> {
  if (ctx.self.length === 0) return { ok: false, reason: 'unknown-command' };
  const { argv } = await hubCommand(ctx, hubArgsFor(args, false), false);
  return {
    ok: true,
    spec: {
      argv,
      title: HUB_WINDOW_TITLE,
      appId: HUB_APP_ID,
      cwd: ctx.cwd,
      env: hubWindowEnv(ctx.env, ctx.platform, hubHomeEnv(ctx.paths)),
      invoking: pickTerminalEnv(ctx.env),
    },
  };
}

/** What an inline run needs from the process (injected; tests pass fakes). */
export interface InlineProcess {
  /** `process.platform` (default: this process's). */
  readonly platform?: string;
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  removeListener(signal: NodeJS.Signals, listener: () => void): unknown;
}

const EXIT_SIGNALS: ReadonlySet<string> = new Set<ExitSignal>(['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGTERM', 'SIGBREAK']);

/**
 * The status a shell reports for a child killed by `signal`: the engine's `signalExitCode` for the
 * exit signals (the same codes the hub exits with), else 128 + the signal's number on this
 * platform (SIGKILL 137, SIGSEGV 139), 129 for an unknown name.
 */
export function childSignalStatus(signal: string): number {
  if (EXIT_SIGNALS.has(signal)) return signalExitCode(signal as ExitSignal);
  const n = (constants.signals as Readonly<Record<string, number | undefined>>)[signal];
  return 128 + (n ?? 1);
}

/**
 * Runs the hub in this terminal (inherited stdio) and resolves to its exit status (128+n after a
 * signal, like a shell). While it runs, this process ignores the keyboard signals the terminal sends
 * to the whole foreground group (the hub handles them): INT and QUIT, and TSTP, so a Ctrl+Z typed
 * while a classic game hands the terminal over (cooked for a moment) cannot stop `sudocade open` and
 * leave the hub orphaned in a stopped job. HUP and TERM are passed on to the hub.
 */
export function runInline(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, proc: InlineProcess = process): Promise<number> {
  return new Promise((resolve) => {
    const [program, ...rest] = argv;
    if (program === undefined) return resolve(1);
    const child = spawn(program, rest, { stdio: 'inherit', env: env as NodeJS.ProcessEnv, windowsHide: false });
    const ignore = (): void => undefined;
    const forward = (signal: NodeJS.Signals) => (): void => {
      child.kill(signal);
    };
    const onHup = forward('SIGHUP');
    const onTerm = forward('SIGTERM');
    const handlers: [NodeJS.Signals, () => void][] = [
      ['SIGINT', ignore],
      ['SIGQUIT', ignore],
      ['SIGHUP', onHup],
      ['SIGTERM', onTerm],
      // Windows has no job control (and no SIGTSTP to watch).
      ...((proc.platform ?? process.platform) !== 'win32' ? ([['SIGTSTP', ignore]] as [NodeJS.Signals, () => void][]) : []),
    ];
    const installed: [NodeJS.Signals, () => void][] = [];
    for (const [s, h] of handlers) {
      try {
        proc.on(s, h);
        installed.push([s, h]);
      } catch {
        // Not a signal this platform can watch (SIGQUIT on Windows).
      }
    }
    const done = (code: number): void => {
      for (const [s, h] of installed.splice(0)) proc.removeListener(s, h);
      resolve(code);
    };
    child.once('error', () => done(127));
    child.once('exit', (code, signal) => done(code ?? (signal !== null ? childSignalStatus(signal) : 1)));
  });
}
