/**
 * Terminal.app through AppleScript (research 07 §3.3, checked against Terminal.sdef on macOS 27):
 * find the tab whose `tty` matches, `set selected of t to true`, `set index of w to 1`, `activate`:
 * tab precision (Terminal has no splits). Opening runs `do script` in a new window, which types a
 * line into the user's shell; then the tab grows to the hub's size (`number of columns` and `number
 * of rows` of a tab: Terminal.sdef).
 *
 * macOS keeps only 1024 bytes of a line typed before the shell is ready, and the hub's command holds
 * the whole PATH. So the command goes into a private file, and the line only runs that file.
 */

import { isSafeTtyPath, type AdapterContext, type FocusResult, type FocusTarget } from '../../contracts/index.js';
import { automationHint, FIT_HANDLER, isProcessRunning, posixCommandLine, posixQuote, runAppleScript } from '../applescript.js';
import { identifyTerminal, TERMINALS } from '../identify.js';
import { envPrefixedArgv } from '../launch.js';
import { hubWindowSize, sizeArgs } from '../mac-open.js';
import { failed, type SudocadeWindowAdapter } from '../types.js';

const PROCESS = TERMINALS['terminal-app'].macProcess!;
const BUNDLE = TERMINALS['terminal-app'].bundleId!;

/**
 * argv: tty. Prints "ok" or "missing". An ended tab keeps the name of its tty, which macOS gives out
 * again: the tab in which something runs is taken first, then one with a shell, never an ended one.
 */
export const TERMINAL_FOCUS_SCRIPT = `on run argv
	set wantTty to item 1 of argv
	tell application id "com.apple.Terminal"
		set theWindow to missing value
		repeat with w in windows
			repeat with t in tabs of w
				if (tty of t) is wantTty and (count of (processes of t as list)) > 0 then
					if theWindow is missing value or (busy of t) then
						set theWindow to contents of w
						set theTab to contents of t
					end if
					if busy of t then exit repeat
				end if
			end repeat
			if theWindow is not missing value then
				if busy of theTab then exit repeat
			end if
		end repeat
		if theWindow is missing value then return "missing"
		set selected of theTab to true
		set index of theWindow to 1
		activate
		return "ok"
	end tell
end run`;

/** argv: shell command, title, columns, rows, then the screen's left, top, right, bottom (or none). Prints "ok". */
export const TERMINAL_OPEN_SCRIPT = `on run argv
	set theCommand to item 1 of argv
	set theTitle to item 2 of argv
	set wantColumns to (item 3 of argv) as integer
	set wantRows to (item 4 of argv) as integer
	tell application id "com.apple.Terminal"
		set t to do script theCommand
		try
			set custom title of t to theTitle
		end try
		activate
		try
			if (number of columns of t) < wantColumns then set number of columns of t to wantColumns
			if (number of rows of t) < wantRows then set number of rows of t to wantRows
			set w to front window
			if (count of argv) > 7 and (tty of selected tab of w) is (tty of t) then set bounds of w to my fitted(bounds of w, items 5 thru 8 of argv)
		end try
	end tell
	return "ok"
end run

${FIT_HANDLER}`;

/** $1: the command. Writes a file only the user can read, which deletes itself when it runs. Prints its path. */
export const TERMINAL_WRITE_SCRIPT = `umask 077
f=$(mktemp -t sudocade-window) && printf 'rm -f "$0"\\n%s\\n' "$1" > "$f" && printf %s "$f"`;

/** The command that starts the hub, with every word single-quoted. */
export function terminalAppCommand(cwd: string, argv: readonly string[]): string {
  return `cd ${posixQuote(cwd)} && exec ${posixCommandLine(argv)}`;
}

/** The Terminal.app adapter. */
export function createTerminalAppAdapter(): SudocadeWindowAdapter {
  const run = async (target: Pick<FocusTarget, 'tty'>, ctx: AdapterContext): Promise<FocusResult> => {
    const tty = target.tty;
    if (tty === undefined || !isSafeTtyPath(tty)) return failed('no known tty');
    const running = await isProcessRunning(ctx, PROCESS);
    if (running !== true) return failed(running === false ? 'Terminal is not running' : 'cannot tell whether Terminal is running');
    const out = await runAppleScript(ctx, TERMINAL_FOCUS_SCRIPT, [tty]);
    if (out.kind === 'ok' && out.out === 'ok') {
      return { ok: true, precision: 'tab', detail: `selected the Terminal tab on ${tty}`, resolved: { kind: 'terminal-app', id: tty, precision: 'tab', adapter: 'terminal-app', app: BUNDLE } };
    }
    if (out.kind === 'ok') return failed(`no Terminal tab on ${tty}`);
    return failed(out.detail, automationHint(ctx, 'Terminal', out));
  };

  return {
    id: 'terminal-app',
    label: 'Terminal (AppleScript)',
    layer: 'terminal',
    order: 30,
    platforms: ['darwin'],
    promises: 'tab',
    raises: true,
    // The last macOS default: always there, but it reports no key releases, so any other terminal the
    // user has comes first. Opening it here is deliberate, not by accident.
    defaultOpen: { order: 90, usable: async () => 'installed' },
    async detect(ctx) {
      return (await ctx.runner.which('osascript')) === undefined ? { available: false, reason: 'osascript is missing' } : { available: true };
    },
    matches: (target) => identifyTerminal(target.env) === 'terminal-app',
    focusTarget: (target, ctx) => run(target, ctx),
    focusSelf: (self, ctx) => run(self, ctx),
    async openWindow(spec, ctx) {
      const size = await hubWindowSize(ctx);
      const command = terminalAppCommand(spec.cwd, envPrefixedArgv(spec));
      const file = await ctx.runner.run(['/bin/sh', '-c', TERMINAL_WRITE_SCRIPT, 'sh', command], { timeoutMs: 2_000, cleanEnv: true });
      const line = file.code === 0 && !file.timedOut && file.stdout.startsWith('/') ? `exec /bin/sh ${posixQuote(file.stdout)}` : command;
      const out = await runAppleScript(ctx, TERMINAL_OPEN_SCRIPT, [line, spec.title, ...sizeArgs(size)]);
      if (out.kind === 'ok') return { ok: true, detail: 'new Terminal window' };
      const permission = automationHint(ctx, 'Terminal', out);
      return { ok: false, detail: out.detail, ...(permission !== undefined ? { permission } : {}) };
    },
  };
}
