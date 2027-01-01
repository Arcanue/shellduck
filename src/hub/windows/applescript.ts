/**
 * macOS helpers shared by the AppleScript adapters (research 07 §3.2–§3.3 and §5).
 *
 * - Scripts are constants. Values reach them only as `osascript -e <script> <arg>…`, read by
 *   `on run argv`, so a tty path, a title or a command line can never become AppleScript.
 * - Every call is async with OSASCRIPT_TIMEOUT_MS. A call that runs into the timeout usually means a
 *   macOS consent dialog is up, which is reported as a PermissionHint, never retried in a loop.
 * - Before any `tell application`, the app must be running (`pgrep -a -x`): `tell` would launch it.
 * - Error -1743 is a sticky Automation denial; its fix names the exact System Settings switch.
 */

import { OSASCRIPT_TIMEOUT_MS, type AdapterContext, type CommandResult, type PermissionHint } from '../contracts/index.js';
import { identifyTerminal, TERMINALS } from './identify.js';

/** How an osascript call ended. */
export type AppleScriptOutcome =
  | { readonly kind: 'ok'; readonly out: string }
  /** Automation was denied (-1743) or would need consent that cannot be asked now (-1744). */
  | { readonly kind: 'denied'; readonly code: number; readonly detail: string }
  /** It ran past the timeout: most likely a consent dialog is waiting. */
  | { readonly kind: 'timeout'; readonly detail: string }
  /** The app is not running (-600) or not installed (-1728 on the app itself). */
  | { readonly kind: 'not-running'; readonly code: number; readonly detail: string }
  /** The dictionary lacks a term or the app refused the event (old version, AppleScript disabled). */
  | { readonly kind: 'unsupported'; readonly code: number; readonly detail: string }
  /** Anything else (osascript missing, killed, an unknown error). */
  | { readonly kind: 'failed'; readonly code?: number; readonly detail: string };

/**
 * An AppleScript handler for the scripts that grow a new window: `fitted(bounds, screen)` moves and,
 * if it must, shrinks a window's bounds so that all of it is on the screen. Both are
 * {left, top, right, bottom}; the screen's come from argv as text.
 */
export const FIT_HANDLER = `on fitted(b, screenEdges)
	set {x1, y1, x2, y2} to b
	set edgeLeft to (item 1 of screenEdges) as integer
	set edgeTop to (item 2 of screenEdges) as integer
	set edgeRight to (item 3 of screenEdges) as integer
	set edgeBottom to (item 4 of screenEdges) as integer
	set theWidth to x2 - x1
	set theHeight to y2 - y1
	if theWidth > (edgeRight - edgeLeft) then set theWidth to edgeRight - edgeLeft
	if theHeight > (edgeBottom - edgeTop) then set theHeight to edgeBottom - edgeTop
	if (x1 + theWidth) > edgeRight then set x1 to edgeRight - theWidth
	if x1 < edgeLeft then set x1 to edgeLeft
	if (y1 + theHeight) > edgeBottom then set y1 to edgeBottom - theHeight
	if y1 < edgeTop then set y1 to edgeTop
	return {x1, y1, x1 + theWidth, y1 + theHeight}
end fitted`;

/** The AppleScript error number at the end of an osascript error line ("… (-1743)"). */
export function appleScriptErrorCode(stderr: string): number | undefined {
  const m = /\((-?\d+)\)\s*$/.exec(stderr.trim());
  return m === null ? undefined : Number(m[1]);
}

/** Classifies an osascript result. */
export function classifyOsascript(result: CommandResult): AppleScriptOutcome {
  if (result.timedOut) return { kind: 'timeout', detail: 'osascript timed out (a macOS permission prompt may be open)' };
  if (result.error !== undefined) return { kind: 'failed', detail: `osascript: ${result.error}` };
  if (result.code === 0) return { kind: 'ok', out: result.stdout.trim() };
  const code = appleScriptErrorCode(result.stderr);
  const detail = `osascript error ${code ?? result.code ?? '?'}`;
  switch (code) {
    case -1743:
    case -1744:
      return { kind: 'denied', code, detail };
    case -1712:
      return { kind: 'timeout', detail: 'the app did not answer in time (error -1712)' };
    case -600:
    case -1728:
      return { kind: 'not-running', code, detail };
    case -1708:
    case -2740:
    case -2741:
    case -2753:
    case -10000:
      return { kind: 'unsupported', code, detail };
    case undefined:
      return { kind: 'failed', detail };
    default:
      return { kind: 'failed', code, detail };
  }
}

/** Runs a constant script with values as `on run argv` arguments. */
export async function runAppleScript(ctx: AdapterContext, script: string, args: readonly string[]): Promise<AppleScriptOutcome> {
  const r = await ctx.runner.run(['osascript', '-e', script, ...args], { timeoutMs: OSASCRIPT_TIMEOUT_MS, cleanEnv: true });
  return classifyOsascript(r);
}

/**
 * `pgrep` for a process named exactly `name`, on macOS. `-a` includes pgrep's own ancestors, which
 * macOS's pgrep leaves out by default: `sudocade open` run from a session inside Ghostty has Ghostty
 * as an ancestor, so without `-a` the terminal the user is sitting in counted as "not running" and
 * the hub opened in a second Ghostty process instead of a new window of theirs. (This module is
 * macOS-only; on Linux `-a` means something else.)
 */
export function pgrepExact(name: string): string[] {
  return ['pgrep', '-a', '-x', name];
}

/**
 * Whether a process named exactly `name` runs (`pgrep -a -x`): true, false, or undefined when it
 * cannot be told (then callers must not `tell` the app).
 */
export async function isProcessRunning(ctx: AdapterContext, name: string): Promise<boolean | undefined> {
  const r = await ctx.runner.run(pgrepExact(name), { timeoutMs: 1_500, cleanEnv: true });
  if (r.error !== undefined || r.timedOut) return undefined;
  if (r.code === 0) return true;
  if (r.code === 1) return false;
  return undefined;
}

/** The app name of the hub's own terminal (the sender macOS attributes Apple Events to). */
export function senderAppName(ctx: Pick<AdapterContext, 'env'>): string {
  const id = identifyTerminal(ctx.env);
  return id !== undefined ? TERMINALS[id].name : 'your terminal';
}

/** The hint for a denied or pending Automation permission (sender → target). */
export function automationHint(ctx: Pick<AdapterContext, 'env'>, target: string, outcome: AppleScriptOutcome): PermissionHint | undefined {
  const sender = senderAppName(ctx);
  if (outcome.kind === 'denied') {
    return {
      app: `${sender} → ${target}`,
      message: `macOS does not let ${sender} switch ${target} windows for Sudocade.`,
      fix: `Open System Settings › Privacy & Security › Automation › ${sender} and turn on ${target}, then jump again.`,
    };
  }
  if (outcome.kind === 'timeout') {
    return {
      app: `${sender} → ${target}`,
      message: `macOS may be asking whether ${sender} may control ${target}.`,
      fix: `Answer the macOS prompt (Sudocade only uses it to switch windows), then jump again.`,
    };
  }
  return undefined;
}

/** "1.4.0", "1.4.0-main+abc" → [1, 4, 0]; undefined when unparsable. Pre-release tags are ignored. */
export function parseVersion(text: string | undefined): readonly [number, number, number] | undefined {
  if (text === undefined) return undefined;
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  return m === null ? undefined : [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

/** True when `version` is at least `min` (unparsable versions are not). */
export function versionAtLeast(version: string | undefined, min: readonly [number, number, number]): boolean {
  const v = parseVersion(version);
  if (v === undefined) return false;
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i]! > min[i]!;
  return true;
}

/**
 * The version of a running macOS app, read from its bundle's Info.plist (no Apple Event, so no
 * consent prompt): `pgrep -a -x` → `ps -o comm=` → `plutil -extract CFBundleShortVersionString`.
 */
export async function runningAppVersion(ctx: AdapterContext, processName: string): Promise<string | undefined> {
  const pg = await ctx.runner.run(pgrepExact(processName), { timeoutMs: 1_500, cleanEnv: true });
  const pid = pg.code === 0 ? /^\d+/m.exec(pg.stdout.trim())?.[0] : undefined;
  if (pid === undefined) return undefined;
  const ps = await ctx.runner.run(['ps', '-o', 'comm=', '-p', pid], { timeoutMs: 1_500, cleanEnv: true });
  const exe = ps.code === 0 ? ps.stdout.trim() : '';
  const m = /^(\/.+?\.app)\/Contents\/MacOS\/[^/]+$/.exec(exe);
  if (m === null) return undefined;
  const plist = await ctx.runner.run(['plutil', '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', `${m[1]}/Contents/Info.plist`], {
    timeoutMs: 1_500,
    cleanEnv: true,
  });
  const version = plist.code === 0 ? plist.stdout.trim() : '';
  return /^\d+\.\d+[\w.+-]*$/.test(version) ? version : undefined;
}

/** POSIX single-quoting of one word for `/bin/sh` (and zsh, bash; fish reads `'\''` too). */
export function posixQuote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/** An argv as one POSIX command line (for terminals whose scripting takes a command string). */
export function posixCommandLine(argv: readonly string[]): string {
  return argv.map(posixQuote).join(' ');
}
