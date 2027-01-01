/**
 * `sudocade report <agent> <event> [--session <id>]`: the hook writer built into the sudocade CLI, for
 * hooks you wire up yourself (the plugins' hooks run their own writers, plugin/libexec/sudocade-report
 * and sudocade-report.mjs, which follow the same rules). The work is in src/hub/sessions/report.ts;
 * this file wires the real process to it. Being a hook, it always exits 0 and prints `{}` (nothing
 * for 'permission', so it never answers an allow/deny question), whatever happens.
 */

import { homedir } from 'node:os';
import { sudocadePaths } from '../hub/contracts/home.js';
import { readStdinCapped, reportHookEvent, type ReportDeps, type ReportOutcome, type StdinLike } from '../hub/sessions/index.js';
import type { ReportArgs } from './dispatch.js';
import type { CommandContext } from './io.js';

/** Process facts `runReport` uses (tests replace them). */
export interface ReportRuntime {
  readonly stdin: StdinLike;
  readonly pid: number;
  readonly ppid: number;
  readonly homedir: string;
  now(): number;
  /** Called with what happened (tests); the hook itself prints nothing about it. */
  onOutcome?(outcome: ReportOutcome): void;
}

/** Runs `sudocade report`; always resolves to 0. */
export async function runReport(args: ReportArgs, ctx: CommandContext, runtime: Partial<ReportRuntime> = {}): Promise<number> {
  let outcome: ReportOutcome = 'failed';
  try {
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
    const paths = sudocadePaths({ env: ctx.env, platform: ctx.platform, homedir: runtime.homedir ?? homedir(), ...(uid !== undefined ? { uid } : {}) });
    const deps: ReportDeps = {
      paths,
      platform: ctx.platform,
      env: ctx.env,
      cwd: ctx.cwd,
      pid: runtime.pid ?? process.pid,
      ppid: runtime.ppid ?? process.ppid,
      now: runtime.now ?? (() => Date.now()),
      // process.stdin is touched only when the event is read (an internal or bad call never opens it).
      readStdin: (maxBytes, timeoutMs) => readStdinCapped(runtime.stdin ?? process.stdin, maxBytes, timeoutMs),
    };
    outcome = await reportHookEvent(args.agent, args.event, args.args, deps);
  } catch {
    outcome = 'failed';
  }
  runtime.onOutcome?.(outcome);
  if (args.event !== 'permission') ctx.io.out('{}');
  return 0;
}
