/**
 * Helpers for opening the hub window (research 07 §6.2).
 *
 * Two ways the hub window gets its environment (OpenWindowSpec.env, built by `hubWindowEnv`):
 * - a terminal started as our own child (`spawnDetached`) gets it through execve, where only this
 *   user can read it, scrubbed once more here (`scrubHubEnv`, DEC-24) whoever built the spec: an
 *   agent session's tokens, sockets and markers never reach a hub window;
 * - a terminal reached through IPC (AppleScript, `ghostty +new-window`, `kitten @ launch`, `wezterm
 *   cli spawn`) needs the values in an argument, which `ps` shows to every user on most Linux
 *   systems. Those get only ARGV_ENV_KEYS: what the hub needs to find its home, its socket and its
 *   programs, never a credential.
 */

import type { AdapterContext, DetachedOptions, OpenWindowResult, OpenWindowSpec } from '../contracts/index.js';
import { DUCKY_HUB_ENV, scrubHubEnv } from '../contracts/index.js';
import { namesTerminalsByProcess } from './procinfo.js';

/** Variables passed in argv to a hub window opened over IPC (no secrets; see the file comment). */
export const ARGV_ENV_KEYS: readonly string[] = Object.freeze([
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TMPDIR',
  'XDG_RUNTIME_DIR',
  'XDG_STATE_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'DUCKY_HOME',
  DUCKY_HUB_ENV,
  'DUCKY_WT_WINDOW',
]);

/** `KEY=VALUE` pairs from `spec.env` for an argv-carried environment (DUCKY_HUB=1 always). */
export function argvEnvPairs(spec: Pick<OpenWindowSpec, 'env'>): string[] {
  const out: string[] = [];
  for (const key of ARGV_ENV_KEYS) {
    const value = key === DUCKY_HUB_ENV ? '1' : spec.env[key];
    if (value === undefined || value === '' || /[\0\r\n]/.test(value)) continue;
    out.push(`${key}=${value}`);
  }
  return out;
}

/** The absolute `env` program on macOS and Linux. */
export const ENV_PROGRAM = '/usr/bin/env';

/** `spec.argv` behind `/usr/bin/env K=V …`, for terminals that run an argv but take no environment. */
export function envPrefixedArgv(spec: Pick<OpenWindowSpec, 'env' | 'argv'>): string[] {
  return [ENV_PROGRAM, ...argvEnvPairs(spec), ...spec.argv];
}

/**
 * Options for a terminal started as our own child: the hub window env without any agent-session
 * variable (DEC-24), nothing else. `platform` decides how names compare (undefined: case-insensitively).
 */
export function detachedOptions(spec: Pick<OpenWindowSpec, 'env' | 'cwd'>, platform?: string, extra: Readonly<Record<string, string>> = {}): DetachedOptions {
  return { cleanEnv: true, env: { ...scrubHubEnv(spec.env, platform), ...extra }, cwd: spec.cwd };
}

/**
 * How long a new terminal on Linux is watched for an error. One that cannot run says so at once: foot
 * without Wayland in 30 ms, Warp (which `xdg-terminal-exec` may choose, though it runs no command) in 60.
 */
export const WINDOW_WATCH_MS = 600;

/** `detachedOptions`, and on Linux a look at whether the terminal really stays: the next one is tried when not. */
export function windowOptions(spec: Pick<OpenWindowSpec, 'env' | 'cwd'>, platform: string): DetachedOptions {
  const options = detachedOptions(spec, platform);
  return namesTerminalsByProcess(platform) ? { ...options, watchMs: WINDOW_WATCH_MS } : options;
}

/** Starts `argv` detached with the hub window environment. */
export async function spawnWindow(ctx: AdapterContext, argv: readonly string[], spec: OpenWindowSpec, what: string): Promise<OpenWindowResult> {
  const r = await ctx.runner.spawnDetached(argv, windowOptions(spec, ctx.platform));
  return r.ok ? { ok: true, detail: what } : { ok: false, detail: `${what}: ${r.error}${r.detail !== undefined && r.error === 'exited' ? ` (${r.detail})` : ''}`, ...(r.error === 'exited' ? { exited: true } : {}) };
}

/** The first of `candidates` that `which` finds (names on PATH or absolute paths). */
export async function findProgram(ctx: AdapterContext, candidates: readonly string[]): Promise<string | undefined> {
  for (const c of candidates) {
    const found = await ctx.runner.which(c);
    if (found !== undefined) return found;
  }
  return undefined;
}
