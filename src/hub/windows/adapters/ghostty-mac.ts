/**
 * Ghostty on macOS through its AppleScript dictionary (Ghostty ≥ 1.4; research 07 §3.2, checked
 * against /Applications/Ghostty.app/Contents/Resources/Ghostty.sdef 1.4.0):
 * - focus: `focus (every terminal whose tty is …)` then `activate`: exact to the split;
 * - open: `new window with configuration` (command, initial working directory, environment
 *   variables), then a `name override` of "Sudocade";
 * - below 1.4 (AppleScript was a preview in 1.3, `tty` arrived in 1.4) or when AppleScript is refused,
 *   it opens a separate Ghostty process with `open -n -b … --args -e …` instead, which needs no Apple
 *   Events at all. Only that way can ask for a size (`window-width` and `window-height`, in cells:
 *   ghostty.org/docs/config/reference); the dictionary has none, so a scripted window gets the size
 *   the user configured.
 * When the hub and the sessions both run in Ghostty, every Apple Event goes Ghostty → Ghostty, which
 * macOS never prompts for.
 */

import { isSafeTtyPath, type AdapterContext, type FocusResult, type OpenWindowResult, type OpenWindowSpec } from '../../contracts/index.js';
import {
  automationHint,
  isProcessRunning,
  posixCommandLine,
  runAppleScript,
  runningAppVersion,
  versionAtLeast,
  type AppleScriptOutcome,
} from '../applescript.js';
import { identifyTerminal, TERMINALS } from '../identify.js';
import { argvEnvPairs, envPrefixedArgv } from '../launch.js';
import { hubWindowSize, macDefaultUsable } from '../mac-open.js';
import { failed, type SudocadeWindowAdapter } from '../types.js';

const BUNDLE = TERMINALS.ghostty.bundleId!;
const PROCESS = TERMINALS.ghostty.macProcess!;
const MAC_GHOSTTY = '/Applications/Ghostty.app/Contents/MacOS/ghostty';
/** First version with `tty`/`pid` on terminals and a non-preview dictionary. */
export const GHOSTTY_MAC_MIN_VERSION = [1, 4, 0] as const;
/** How long a looked-up version is reused. */
const VERSION_TTL_MS = 60_000;

/**
 * argv: tty [, terminal id]. Prints "ok <terminal id>" or "missing". A terminal whose command ended
 * keeps the name of its tty, which macOS gives out again; its pid is 0.
 */
export const GHOSTTY_FOCUS_SCRIPT = `on run argv
	set ttyPath to item 1 of argv
	set termId to ""
	if (count of argv) > 1 then set termId to item 2 of argv
	tell application id "com.mitchellh.ghostty"
		set found to {}
		if termId is not "" then set found to (every terminal whose id is termId)
		if (count of found) is 0 and ttyPath is not "" then set found to (every terminal whose tty is ttyPath and pid is not 0)
		if (count of found) is 0 then return "missing"
		set t to item 1 of found
		focus t
		activate
		return "ok " & (id of t)
	end tell
end run`;

/** argv: command line, working directory, title, KEY=VALUE…. Prints "ok <terminal id> <tty>". */
export const GHOSTTY_OPEN_SCRIPT = `on run argv
	set theCommand to item 1 of argv
	set theDir to item 2 of argv
	set theTitle to item 3 of argv
	set theEnv to {}
	repeat with i from 4 to (count of argv)
		set end of theEnv to (item i of argv)
	end repeat
	tell application id "com.mitchellh.ghostty"
		set cfg to new surface configuration
		set command of cfg to theCommand
		set initial working directory of cfg to theDir
		set environment variables of cfg to theEnv
		set w to new window with configuration cfg
		set t to focused terminal of selected tab of w
		try
			set name override of t to theTitle
		end try
		activate
		return "ok " & (id of t) & " " & (tty of t)
	end tell
end run`;

/** argv: tty. Prints "ok <terminal id>" or "missing" (the hub's self-registration, self-targeted). */
export const GHOSTTY_ID_SCRIPT = `on run argv
	set ttyPath to item 1 of argv
	tell application id "com.mitchellh.ghostty"
		set found to (every terminal whose tty is ttyPath and pid is not 0)
		if (count of found) is 0 then return "missing"
		return "ok " & (id of item 1 of found)
	end tell
end run`;

/** A Ghostty AppleScript terminal id (a UUID in 1.4). */
export function isGhosttyTerminalId(id: string): boolean {
  return /^[0-9A-Za-z-]{8,64}$/.test(id);
}

/** The Ghostty macOS adapter. */
export function createGhosttyMacAdapter(): SudocadeWindowAdapter {
  let versionMemo: { at: number; value: string | undefined } | undefined;

  const version = async (ctx: AdapterContext): Promise<string | undefined> => {
    if (versionMemo !== undefined && ctx.now() - versionMemo.at < VERSION_TTL_MS) return versionMemo.value;
    let value = await runningAppVersion(ctx, PROCESS);
    if (value === undefined && identifyTerminal(ctx.env) === 'ghostty') value = ctx.env.TERM_PROGRAM_VERSION;
    versionMemo = { at: ctx.now(), value };
    return value;
  };

  /** Running and new enough; else why not. */
  const ready = async (ctx: AdapterContext): Promise<string | undefined> => {
    const running = await isProcessRunning(ctx, PROCESS);
    if (running === false) return 'Ghostty is not running';
    if (running === undefined) return 'cannot tell whether Ghostty is running';
    const v = await version(ctx);
    if (v !== undefined && !versionAtLeast(v, GHOSTTY_MAC_MIN_VERSION)) return `Ghostty ${v} cannot switch by tty (needs 1.4)`;
    return undefined;
  };

  const interpret = (out: AppleScriptOutcome, tty: string, ctx: AdapterContext): FocusResult => {
    if (out.kind === 'ok' && out.out.startsWith('ok')) {
      return {
        ok: true,
        precision: 'exact',
        detail: `focused the Ghostty terminal on ${tty}`,
        resolved: { kind: 'ghostty-mac', id: tty, precision: 'exact', adapter: 'ghostty-mac', app: BUNDLE },
      };
    }
    if (out.kind === 'ok') return failed(`no Ghostty terminal on ${tty}`);
    if (out.kind === 'unsupported') return failed(`Ghostty refused the script (AppleScript off or too old): ${out.detail}`);
    return failed(out.detail, automationHint(ctx, 'Ghostty', out));
  };

  const openWithScript = async (spec: OpenWindowSpec, ctx: AdapterContext): Promise<{ result?: OpenWindowResult; outcome?: AppleScriptOutcome }> => {
    if ((await isProcessRunning(ctx, PROCESS)) !== true) return {};
    const v = await version(ctx);
    if (v !== undefined && !versionAtLeast(v, GHOSTTY_MAC_MIN_VERSION)) return {};
    const out = await runAppleScript(ctx, GHOSTTY_OPEN_SCRIPT, [posixCommandLine(spec.argv), spec.cwd, spec.title, ...argvEnvPairs(spec)]);
    if (out.kind === 'ok' && out.out.startsWith('ok')) return { result: { ok: true, detail: 'new Ghostty window' } };
    return { outcome: out };
  };

  return {
    id: 'ghostty-mac',
    label: 'Ghostty (AppleScript)',
    layer: 'terminal',
    order: 10,
    platforms: ['darwin'],
    promises: 'exact',
    raises: true,
    defaultOpen: { order: 10, usable: (ctx) => macDefaultUsable(ctx, 'ghostty', [MAC_GHOSTTY]) },

    async detect(ctx) {
      if ((await ctx.runner.which('osascript')) === undefined) return { available: false, reason: 'osascript is missing' };
      const running = await isProcessRunning(ctx, PROCESS);
      if (running !== true) return { available: true, reason: 'Ghostty is not running' };
      const v = await version(ctx);
      if (v !== undefined && !versionAtLeast(v, GHOSTTY_MAC_MIN_VERSION)) {
        return { available: true, version: v, reason: `Ghostty ${v}: update to 1.4 to switch to exact splits` };
      }
      return { available: true, ...(v !== undefined ? { version: v } : {}) };
    },

    matches: (target) => identifyTerminal(target.env) === 'ghostty',

    async focusTarget(target, ctx) {
      const tty = target.tty;
      if (tty === undefined || !isSafeTtyPath(tty)) return failed('the session has no known tty');
      const why = await ready(ctx);
      if (why !== undefined) return failed(why);
      return interpret(await runAppleScript(ctx, GHOSTTY_FOCUS_SCRIPT, [tty]), tty, ctx);
    },

    async focusSelf(self, ctx) {
      const tty = self.tty !== undefined && isSafeTtyPath(self.tty) ? self.tty : '';
      const id = self.target?.kind === 'ghostty-mac-terminal' && isGhosttyTerminalId(self.target.id) ? self.target.id : '';
      if (tty === '' && id === '') return failed('the hub has no known tty');
      const why = await ready(ctx);
      if (why !== undefined) return failed(why);
      return interpret(await runAppleScript(ctx, GHOSTTY_FOCUS_SCRIPT, id !== '' ? [tty, id] : [tty]), tty || id, ctx);
    },

    async openWindow(spec, ctx) {
      const scripted = await openWithScript(spec, ctx);
      if (scripted.result !== undefined) return scripted.result;
      const permission = scripted.outcome !== undefined ? automationHint(ctx, 'Ghostty', scripted.outcome) : undefined;
      // A separate Ghostty process needs no Apple Events (`-e` must come last).
      const { columns, rows } = await hubWindowSize(ctx);
      const size = [`--window-width=${columns}`, `--window-height=${rows}`];
      const r = await ctx.runner.run(['open', '-n', '-b', BUNDLE, '--args', `--title=${spec.title}`, `--working-directory=${spec.cwd}`, ...size, '-e', ...envPrefixedArgv(spec)], {
        timeoutMs: 5_000,
        cleanEnv: true,
      });
      if (r.code === 0 && !r.timedOut) return { ok: true, detail: 'new Ghostty process (open -n)', ...(permission !== undefined ? { permission } : {}) };
      return { ok: false, detail: `Ghostty: ${scripted.outcome === undefined ? 'AppleScript not used' : scripted.outcome.kind === 'ok' ? 'AppleScript gave no window' : scripted.outcome.detail}; open -n failed`, ...(permission !== undefined ? { permission } : {}) };
    },
  };
}
