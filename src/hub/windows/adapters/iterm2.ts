/**
 * iTerm2 through AppleScript (research 07 §3.3): find the session whose `id` is the GUID from
 * `ITERM_SESSION_ID` (the part after ':'; the `wNtNpN` prefix goes stale) or whose `tty` matches,
 * then `select` its window, tab and session and `activate`: exact to the split. Opening runs
 * `create window with default profile command …` and grows the session to the hub's size (`columns`
 * and `rows` of a session: iTerm2.sdef). Self-targeted (no prompt) when the hub is in iTerm2.
 */

import { isSafeTtyPath, type AdapterContext, type FocusResult, type FocusTarget } from '../../contracts/index.js';
import { automationHint, FIT_HANDLER, isProcessRunning, posixCommandLine, runAppleScript, type AppleScriptOutcome } from '../applescript.js';
import { identifyTerminal, TERMINALS } from '../identify.js';
import { envPrefixedArgv } from '../launch.js';
import { hubWindowSize, sizeArgs } from '../mac-open.js';
import { failed, type SudocadeWindowAdapter } from '../types.js';

const PROCESS = TERMINALS.iterm2.macProcess!;
const BUNDLE = TERMINALS.iterm2.bundleId!;

/** argv: session GUID or "", tty or "". Prints "ok" or "missing". */
export const ITERM_FOCUS_SCRIPT = `on run argv
	set wantId to item 1 of argv
	set wantTty to item 2 of argv
	tell application id "com.googlecode.iterm2"
		repeat with w in windows
			repeat with t in tabs of w
				repeat with s in sessions of t
					if (wantId is not "" and (id of s) is wantId) or (wantTty is not "" and (tty of s) is wantTty) then
						select w
						select t
						select s
						activate
						return "ok"
					end if
				end repeat
			end repeat
		end repeat
	end tell
	return "missing"
end run`;

/** argv: command line, title, columns, rows, then the screen's left, top, right, bottom (or none). Prints "ok". */
export const ITERM_OPEN_SCRIPT = `on run argv
	set theCommand to item 1 of argv
	set theTitle to item 2 of argv
	set wantColumns to (item 3 of argv) as integer
	set wantRows to (item 4 of argv) as integer
	tell application id "com.googlecode.iterm2"
		set w to (create window with default profile command theCommand)
		set s to current session of w
		try
			tell s to set name to theTitle
		end try
		try
			if (columns of s) < wantColumns then set columns of s to wantColumns
			if (rows of s) < wantRows then set rows of s to wantRows
			if (count of argv) > 7 then set bounds of w to my fitted(bounds of w, items 5 thru 8 of argv)
		end try
		activate
	end tell
	return "ok"
end run

${FIT_HANDLER}`;

/** The GUID part of `ITERM_SESSION_ID` (`w0t1p0:<GUID>`), when well-formed. */
export function itermSessionGuid(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const guid = value.includes(':') ? value.slice(value.indexOf(':') + 1) : value;
  return /^[0-9A-Fa-f-]{8,64}$/.test(guid) ? guid : undefined;
}

/** `cd <dir> && exec <argv>` as one command for terminals that run a command string. */
export function cdAndExec(dir: string, argv: readonly string[]): string {
  return posixCommandLine(['/bin/sh', '-c', 'cd -- "$1" 2>/dev/null; shift; exec "$@"', 'sh', dir, ...argv]);
}

/** The iTerm2 adapter. */
export function createITerm2Adapter(): SudocadeWindowAdapter {
  const run = async (target: Pick<FocusTarget, 'tty' | 'env'>, ctx: AdapterContext): Promise<FocusResult> => {
    const guid = itermSessionGuid(target.env.ITERM_SESSION_ID);
    const tty = target.tty !== undefined && isSafeTtyPath(target.tty) ? target.tty : undefined;
    if (guid === undefined && tty === undefined) return failed('no iTerm2 session id or tty');
    const running = await isProcessRunning(ctx, PROCESS);
    if (running !== true) return failed(running === false ? 'iTerm2 is not running' : 'cannot tell whether iTerm2 is running');
    const out: AppleScriptOutcome = await runAppleScript(ctx, ITERM_FOCUS_SCRIPT, [guid ?? '', tty ?? '']);
    if (out.kind === 'ok' && out.out === 'ok') {
      return {
        ok: true,
        precision: 'exact',
        detail: 'selected the iTerm2 session',
        resolved: { kind: 'iterm2', id: guid ?? tty!, precision: 'exact', adapter: 'iterm2', app: BUNDLE },
      };
    }
    if (out.kind === 'ok') return failed('no iTerm2 session matches');
    return failed(out.detail, automationHint(ctx, 'iTerm2', out));
  };

  return {
    id: 'iterm2',
    label: 'iTerm2 (AppleScript)',
    layer: 'terminal',
    order: 20,
    platforms: ['darwin'],
    promises: 'exact',
    raises: true,
    defaultOpen: { order: 20, usable: async (ctx) => (await isProcessRunning(ctx, PROCESS)) === true },
    async detect(ctx) {
      if ((await ctx.runner.which('osascript')) === undefined) return { available: false, reason: 'osascript is missing' };
      return (await isProcessRunning(ctx, PROCESS)) === true ? { available: true } : { available: true, reason: 'iTerm2 is not running' };
    },
    matches: (target) => identifyTerminal(target.env) === 'iterm2',
    focusTarget: (target, ctx) => run(target, ctx),
    focusSelf: (self, ctx) => run(self, ctx),
    async openWindow(spec, ctx) {
      if ((await isProcessRunning(ctx, PROCESS)) !== true) return { ok: false, detail: 'iTerm2 is not running' };
      const size = await hubWindowSize(ctx);
      const out = await runAppleScript(ctx, ITERM_OPEN_SCRIPT, [cdAndExec(spec.cwd, envPrefixedArgv(spec)), spec.title, ...sizeArgs(size)]);
      if (out.kind === 'ok') return { ok: true, detail: 'new iTerm2 window' };
      const permission = automationHint(ctx, 'iTerm2', out);
      return { ok: false, detail: out.detail, ...(permission !== undefined ? { permission } : {}) };
    },
  };
}
