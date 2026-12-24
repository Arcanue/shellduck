/**
 * Self-registration: what the hub records about its own window at start so `focusSelf` can raise it
 * when `/play` arrives (IPC `focus`), and what goes into `run/hub.json` (`HubInfo.terminal`).
 *
 * - tty: `ps -o tty= -p <hub pid>` (a hub in a terminal always has one);
 * - the terminal's whitelisted variables (`pickTerminalEnv`) and, on Linux, the emulator above the
 *   hub: its pid, and its name when the variables do not say it;
 * - Ghostty ≥ 1.4 on macOS: the AppleScript id of the hub's own terminal, asked of Ghostty by the
 *   hub itself (Ghostty → Ghostty: never a prompt), so a later focus does not depend on a `whose` scan;
 * - Windows Terminal: the named window, when the wt adapter opened it (`DUCKY_WT_WINDOW`).
 */

import {
  HUB_APP_ID,
  HUB_WINDOW_TITLE,
  isSafeTtyPath,
  pickTerminalEnv,
  WT_WINDOW_NAME,
  type AdapterContext,
  type SelfTarget,
  type WindowTarget,
} from '../contracts/index.js';
import { runAppleScript, versionAtLeast } from './applescript.js';
import { GHOSTTY_ID_SCRIPT, GHOSTTY_MAC_MIN_VERSION, isGhosttyTerminalId } from './adapters/ghostty-mac.js';
import { WT_WINDOW_ENV } from './adapters/windows.js';
import { bundleIdFor, envOnTerminal, identifyTerminal, TERMINALS } from './identify.js';
import { ancestorsOf, findEmulator, processTable, ttyOfPid } from './procinfo.js';
import type { ChainTarget } from './types.js';

/** What `resolveSelfTarget` needs. */
export interface SelfTargetOptions {
  /** The hub's pid (`process.pid`). */
  readonly pid: number;
  /** The hub's whole environment (`process.env`); only terminal variables are kept. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The adapter context (the chain's `context`): platform, runner, clock. */
  readonly ctx: AdapterContext;
  /** The tty when the caller already knows it. */
  readonly tty?: string;
  /** The hub's working directory. */
  readonly cwd?: string;
}

/** Builds the hub's SelfTarget. Never throws; unknown facts are left out. */
export async function resolveSelfTarget(o: SelfTargetOptions): Promise<SelfTarget & ChainTarget> {
  const { ctx } = o;
  let env = pickTerminalEnv(o.env);
  let tty = o.tty !== undefined && isSafeTtyPath(o.tty) ? o.tty : undefined;
  if (tty === undefined) {
    try {
      const found = await ttyOfPid(ctx, o.pid);
      if (typeof found === 'string') tty = found;
    } catch {
      // Unknown tty: focusSelf falls back to compositors and app activation.
    }
  }
  let emulatorPid: number | undefined;
  let ancestorPids: readonly number[] = [];
  if (ctx.platform !== 'darwin' && ctx.platform !== 'win32' && env.TMUX === undefined) {
    try {
      const table = await processTable(ctx);
      const emulator = table === undefined ? undefined : findEmulator(table, o.pid, ctx.platform);
      emulatorPid = emulator?.pid;
      if (table !== undefined && emulator === undefined) ancestorPids = ancestorsOf(table, o.pid);
      if (emulator !== undefined) env = envOnTerminal(env, emulator.terminal, emulator.bundleId);
    } catch {
      emulatorPid = undefined;
    }
  }
  let target: WindowTarget | undefined;
  const terminal = identifyTerminal(env);
  if (ctx.platform === 'darwin' && terminal === 'ghostty' && tty !== undefined && (env.TERM_PROGRAM_VERSION === undefined || versionAtLeast(env.TERM_PROGRAM_VERSION, GHOSTTY_MAC_MIN_VERSION))) {
    const out = await runAppleScript(ctx, GHOSTTY_ID_SCRIPT, [tty]);
    const id = out.kind === 'ok' && out.out.startsWith('ok ') ? out.out.slice(3).trim() : '';
    if (isGhosttyTerminalId(id)) target = { kind: 'ghostty-mac-terminal', id, precision: 'exact', adapter: 'ghostty-mac', app: TERMINALS.ghostty.bundleId!, resolvedAt: ctx.now() };
  }
  if (ctx.platform === 'win32' && o.env[WT_WINDOW_ENV] === WT_WINDOW_NAME) {
    target = { kind: 'wt', id: WT_WINDOW_NAME, precision: 'window', adapter: 'wt', resolvedAt: ctx.now() };
  }
  return {
    agent: 'ducky',
    id: 'hub',
    pid: o.pid,
    windowTitle: HUB_WINDOW_TITLE,
    appId: HUB_APP_ID,
    env,
    ...(o.cwd !== undefined ? { cwd: o.cwd } : {}),
    ...(tty !== undefined ? { tty } : {}),
    ...(emulatorPid !== undefined ? { emulatorPid } : {}),
    ...(ancestorPids.length > 0 ? { ancestorPids } : {}),
    ...(target !== undefined ? { target } : {}),
  };
}

/** The hub's terminal for `HubInfo.terminal` in `run/hub.json`. */
export function hubTerminalFacts(self: SelfTarget): { program?: string; version?: string; bundleId?: string; tty?: string } {
  const id = identifyTerminal(self.env);
  const bundleId = bundleIdFor(self.env);
  const version = self.env.TERM_PROGRAM_VERSION;
  return {
    ...(id !== undefined ? { program: id } : {}),
    ...(version !== undefined && /^[\w.+-]{1,32}$/.test(version) ? { version } : {}),
    ...(bundleId !== undefined ? { bundleId } : {}),
    ...(self.tty !== undefined ? { tty: self.tty } : {}),
  };
}
