/**
 * `ducky open` (and a bare `ducky`, `/play` in Claude Code, `!ducky` in Codex): focus the running hub,
 * or open its window, or run it here (docs/architecture/hub.md §7, contracts/open.ts).
 *
 * This file only wires real dependencies into the driver (`runOpenFlow`, src/hub/ipc) and prints the
 * result: one line, or one JSON `OpenResult` with `--json`. Agent callers (`--from claude|codex`) get
 * fixed wording only (the state machine never quotes untrusted text to them) and, with `--json`, no
 * `directions` either: what they print lands in a model's context.
 *
 * The window step goes through the window service (`HubWindowOpener`, the windows builder's
 * `WindowChain`), injected through `OpenCommandDeps.windows`; `loadWindowOpener` is where the
 * integrator wires the real chain. Without one, opening a window fails and the flow runs the hub
 * here (in a terminal) or prints OPEN_NO_TERMINAL_MESSAGE (agents).
 */

import { fingerprintEnvironment, passiveReason } from '../engine/term/index.js';
import { fullTerminalProblem, isRemoteSession, OPEN_TIMINGS, type OpenArgs, type OpenResult } from '../hub/contracts/open.js';
import type { HubTerminalSetting } from '../hub/contracts/windows.js';
import { claimLaunch, createAtomicWriter, currentUid, ensureHome, homeEnvOf, homeWarningOf, readSettingsOnce, releaseLaunch, type HomeHost } from '../hub/home/index.js';
import { hubArgsFor, hubCommand, hubHomeEnv, hubWindowSpec, installHubLauncher, runInline, runOpenFlow, type HubWindowOpener, type LaunchContext } from '../hub/ipc/index.js';
import { duckyPaths, WIN_LAUNCH_CLAIM_GRACE_MS } from '../hub/contracts/home.js';
import type { CommandContext, CommandHost, CommandIO } from './io.js';

/** What `runOpen` lets tests (and the integrator) replace. */
export interface OpenCommandDeps {
  /** The window service; default `loadWindowOpener`. Undefined from it means "no adapters". */
  readonly windows?: (host: CommandHost) => Promise<HubWindowOpener | undefined>;
  /** stdin and stdout are TTYs (default: the real process's). */
  readonly interactive?: boolean;
  /** Runs the hub inline (default `runInline`: inherited stdio, waits for it). */
  readonly runInline?: (argv: readonly string[], env: Readonly<Record<string, string | undefined>>) => Promise<number>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly pid?: number;
  readonly uid?: number;
  /** The user's home directory (default `os.homedir()`). */
  readonly homedir?: string;
  /** How long a missing hub token is retried (default 1 s). */
  readonly tokenWaitMs?: number;
}

/**
 * The window service for new hub windows: the real window chain (built-in adapters and the
 * `hub.terminal` setting). With `DUCKY_NO_WINDOWS=1` or `DUCKY_FAKE_RUNNER` (tests, the pty harness)
 * it runs nothing: opening fails and the flow runs the hub inline.
 */
export async function loadWindowOpener(host: CommandHost): Promise<HubWindowOpener | undefined> {
  const [{ createNodeRunner, createWindowChain }, { runnerForEnv }] = await Promise.all([import('../hub/windows/index.js'), import('../hub/fake-runner.js')]);
  const runner = runnerForEnv(host.env, () => createNodeRunner({ platform: host.platform }));
  const uid = currentUid();
  const { screen } = duckyPaths(homeEnvOf({ env: host.env, platform: host.platform, ...(uid !== undefined ? { uid } : {}) }));
  return createWindowChain({ platform: host.platform, env: host.env, runner, now: Date.now, builtins: { screenFile: screen }, invokingPids: invokingPids(host.env, process.pid) });
}

/**
 * Processes in the terminal this command was asked from. `/play` starts it detached from Claude Code
 * (plugin/libexec/detach.mjs), so nothing is above it; `CLAUDE_PID` then names the session's process.
 */
export function invokingPids(env: Readonly<Record<string, string | undefined>>, pid: number): number[] {
  const claude = /^\d{1,10}$/.test(env.CLAUDE_PID ?? '') ? Number(env.CLAUDE_PID) : 0;
  return [pid, ...(claude > 1 ? [claude] : [])];
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs the open flow with real dependencies and returns its result (nothing printed). */
export async function openHub(args: OpenArgs, ctx: CommandContext, deps: OpenCommandDeps = {}): Promise<OpenResult> {
  const uid = deps.uid ?? currentUid();
  const host: HomeHost = { env: ctx.env, platform: ctx.platform, ...(deps.homedir !== undefined ? { homedir: deps.homedir } : {}), ...(uid !== undefined ? { uid } : {}) };
  const homeEnv = homeEnvOf(host);
  const paths = duckyPaths(homeEnv);
  const owner = { platform: ctx.platform, ...(uid !== undefined ? { uid } : {}) };
  const pid = deps.pid ?? process.pid;
  const now = deps.now ?? Date.now;
  const writer = createAtomicWriter({ platform: ctx.platform, pid });
  const launch: LaunchContext = { paths, platform: ctx.platform, env: ctx.env, self: ctx.self, writer, cwd: homeEnv.homedir };
  const interactive = deps.interactive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  // TERM=dumb or CI: the terminal layer would stay passive, so the hub must not run here (DEC-22).
  const passive = passiveReason(fingerprintEnvironment({ env: ctx.env, isTTY: interactive, platform: ctx.platform, vtInput: true }));
  const hereRefused = fullTerminalProblem(passive === 'not-a-tty' ? undefined : passive);
  const warning = homeWarningOf(homeEnv);
  if (warning !== undefined) ctx.io.err(warning);

  return runOpenFlow(args, {
    paths,
    owner,
    version: ctx.version,
    interactive,
    remote: isRemoteSession(ctx.env, ctx.platform),
    ...(hereRefused !== undefined ? { hereRefused } : {}),
    ...(ctx.platform === 'win32' ? { windowWaitMs: OPEN_TIMINGS.winWindowWaitMs } : {}),
    now,
    sleep: deps.sleep ?? realSleep,
    ...(deps.tokenWaitMs !== undefined ? { tokenWaitMs: deps.tokenWaitMs } : {}),
    async claim() {
      const home = await ensureHome(paths, owner);
      if (!home.ok) return { won: false, reason: 'error', detail: home.problems[0] ?? 'the home is not private' };
      return claimLaunch(paths.launchLock, { pid, now, platform: ctx.platform, ...(ctx.platform === 'win32' ? { graceMs: WIN_LAUNCH_CLAIM_GRACE_MS } : {}) });
    },
    async release() {
      await releaseLaunch(paths.launchLock, pid);
    },
    async openWindow() {
      const opener = await (deps.windows ?? loadWindowOpener)(ctx);
      if (opener === undefined) return { ok: false, reason: 'no-adapters' };
      const spec = await hubWindowSpec(launch, args);
      if (!spec.ok) return { ok: false, reason: spec.reason };
      const setting: HubTerminalSetting = (await readSettingsOnce(paths.config)).settings.hub.terminal;
      const r = await opener.openWindow(spec.spec, setting);
      return r.ok ? { ok: true, adapter: r.adapter ?? 'unknown' } : { ok: false, reason: r.detail ?? 'failed' };
    },
    async prepareRestart() {
      if (ctx.self.length === 0) return;
      const home = await ensureHome(paths, owner);
      if (!home.ok) return;
      await installHubLauncher(launch);
    },
    async runHere() {
      // The hub checks the home itself and says what is wrong; this only makes sure bin/ exists.
      await ensureHome(paths, owner);
      const { argv } = await hubCommand(launch, hubArgsFor(args, true), true);
      return (deps.runInline ?? runInline)(argv, { ...ctx.env, ...hubHomeEnv(paths) });
    },
  });
}

/**
 * The result as printed. Agent callers never get `directions` (untrusted text) in JSON, and their
 * `steps` are reduced to step names ("window", not "window:ghostty-mac" or a failure reason): what
 * they print lands in a model's context, and adapter internals do not belong there.
 */
export function printableOpenResult(result: OpenResult, args: OpenArgs): OpenResult {
  if (args.from === 'shell') return result;
  const { directions: _directions, steps, ...rest } = result;
  return { ...rest, steps: steps.map((step) => step.split(':')[0] ?? step) };
}

/** Prints the result: one JSON object, or one line (stdout on success, stderr on failure). */
export function printOpenResult(result: OpenResult, args: OpenArgs, io: CommandIO): void {
  if (args.json) {
    io.out(JSON.stringify(printableOpenResult(result, args)));
    return;
  }
  if (result.outcome === 'failed') io.err(result.message);
  else io.out(result.message);
}

/** Runs `ducky open`; resolves to the exit code. */
export async function runOpen(args: OpenArgs, ctx: CommandContext, deps: OpenCommandDeps = {}): Promise<number> {
  const result = await openHub(args, ctx, deps);
  printOpenResult(result, args, ctx.io);
  return result.exitCode;
}
