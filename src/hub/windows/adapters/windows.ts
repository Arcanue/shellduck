/**
 * Windows (research 07 §3.4, hub.md §13):
 * - Windows Terminal: the hub lives in the named window `wt -w sudocade`; dispatching any command
 *   line to it summons it (`focus-tab -t 0`), so raising the hub is window-precise. `wt` splits its
 *   own command line at `;` in any shell, so every argument after `wt` goes through `escapeWtArgs`.
 *   When wt hands the new tab to a window that is already running, the tab gets that window's
 *   environment, not the one wt.exe was started with: so the tab's own command line sets SUDOCADE_HUB
 *   and SUDOCADE_WT_WINDOW (`cmd.exe /d /c set "SUDOCADE_HUB=1" && set "SUDOCADE_WT_WINDOW=sudocade" &&
 *   <launcher> …`), and the launcher's arguments must pass `cmdArgProblems`.
 *   A new window is asked for at the hub's size (`--size`, as on macOS); wt ignores it for a window
 *   that is already there. A session's `WT_SESSION` cannot be addressed: win-window finds its tab.
 * - conhost fallback: `cmd.exe /d /s /c start "" <launcher> …`, only when every argument
 *   passes `cmdArgProblems` (cmd.exe expands % and ! even inside quotes).
 * - win-window: the window (and the Windows Terminal tab) a session's process runs in, by its pid
 *   (win-window.ts), the counterpart of the macOS adapters that go by tty.
 * - AppActivate: when the pid is not known. A constant PowerShell script that reads the title from `$env:SUDOCADE_ARG_TITLE`, so a
 *   session title can never become PowerShell code. It matches the exact title, then a prefix, then a
 *   suffix (Claude adds a spinner glyph in front of its title).
 */

import {
  cleanUntrustedText,
  cmdArgProblems,
  escapeWtArgs,
  HUB_WINDOW_CELLS,
  WT_WINDOW_NAME,
  type AdapterContext,
  type FocusResult,
  type OpenWindowSpec,
} from '../../contracts/index.js';
import { identifyTerminal } from '../identify.js';
import { detachedOptions } from '../launch.js';
import { failed, type SudocadeWindowAdapter } from '../types.js';
import { powershellOf, raiseWindowOf, winHubWindowSize } from '../win-window.js';
import type { HubWindowSize } from '../mac-open.js';

/** Set in the hub window's environment when the wt adapter opened it (self-registration reads it). */
export const WT_WINDOW_ENV = 'SUDOCADE_WT_WINDOW';

/** What the hub tab must find in its environment, whichever wt window process starts it. */
export const WT_TAB_ENV: Readonly<Record<string, string>> = Object.freeze({ SUDOCADE_HUB: '1', [WT_WINDOW_ENV]: WT_WINDOW_NAME });

type Cells = Pick<HubWindowSize, 'columns' | 'rows'>;

function wtNewTab(spec: OpenWindowSpec, size: Cells): string[] {
  return ['-w', WT_WINDOW_NAME, '--size', `${size.columns},${size.rows}`, 'new-tab', '--title', spec.title, '--suppressApplicationTitle', '-d', spec.cwd];
}

/** The argv after `wt.exe` that opens the hub tab running the launcher directly (already escaped). */
export function wtOpenArgs(spec: OpenWindowSpec, size: Cells = HUB_WINDOW_CELLS): string[] {
  return escapeWtArgs([...wtNewTab(spec, size), ...spec.argv]);
}

/**
 * The argv after `wt.exe` whose tab sets WT_TAB_ENV itself, through `cmd` (an absolute cmd.exe), then
 * runs the launcher; or why it cannot (a launcher argument cmd.exe would expand or split).
 */
export function wtTabArgs(spec: OpenWindowSpec, cmd: string, size: Cells = HUB_WINDOW_CELLS): string[] | string {
  for (const a of spec.argv) {
    const problem = cmdArgProblems(a);
    if (problem !== undefined) return `an argument ${problem}`;
  }
  // `set "NAME=value"`: the quotes keep the space before && out of the value.
  const sets = Object.entries(WT_TAB_ENV).flatMap(([k, v]) => ['set', `"${k}=${v}"`, '&&']);
  return escapeWtArgs([...wtNewTab(spec, size), cmd, '/d', '/c', ...sets, ...spec.argv]);
}

/** The Windows Terminal adapter. `screenFile`: the screen the last hub saw (win-window.ts). */
export function createWindowsTerminalAdapter(screenFile?: string): SudocadeWindowAdapter {
  const wt = (ctx: AdapterContext) => ctx.runner.which('wt');
  return {
    id: 'wt',
    label: 'Windows Terminal (wt -w sudocade)',
    layer: 'terminal',
    order: 10,
    platforms: ['win32'],
    promises: 'window',
    raises: true,
    defaultOpen: { order: 10, usable: async (ctx) => (await wt(ctx)) !== undefined },
    async detect(ctx) {
      return (await wt(ctx)) === undefined ? { available: false, reason: 'Windows Terminal (wt.exe) is not installed' } : { available: true };
    },
    matches: (target) => identifyTerminal(target.env) === 'wt',
    async focusSelf(self, ctx) {
      // Only the window this adapter opened is named; asking for a missing name would open a new one.
      if (self.target?.kind !== 'wt' || self.target.id !== WT_WINDOW_NAME) return failed('the hub is not in the named Windows Terminal window');
      const program = await wt(ctx);
      if (program === undefined) return failed('wt.exe is missing');
      const r = await ctx.runner.run([program, ...escapeWtArgs(['-w', WT_WINDOW_NAME, 'focus-tab', '-t', '0'])], { timeoutMs: 3_000, cleanEnv: true });
      return r.code === 0 ? { ok: true, precision: 'window', detail: 'summoned the sudocade window' } : failed('wt focus-tab failed');
    },
    async openWindow(spec, ctx) {
      const program = await wt(ctx);
      if (program === undefined) return { ok: false, detail: 'wt.exe is missing' };
      const cmd = (await ctx.runner.which('cmd')) ?? (await ctx.runner.which('cmd.exe'));
      const size = await winHubWindowSize(ctx, screenFile);
      const tab = cmd === undefined ? 'cmd.exe is missing' : wtTabArgs(spec, cmd, size);
      // Without cmd.exe (or with a launcher path cmd.exe would mangle) the tab runs the launcher
      // directly: it still finds the variables when wt opens a new window for it.
      const args = typeof tab === 'string' ? wtOpenArgs(spec, size) : tab;
      const r = await ctx.runner.spawnDetached([program, ...args], detachedOptions(spec, ctx.platform, WT_TAB_ENV));
      const note = typeof tab === 'string' ? ` (the tab's own command line could not set its variables: ${tab})` : '';
      return r.ok ? { ok: true, detail: `Windows Terminal window sudocade${note}` } : { ok: false, detail: `wt: ${r.error}` };
    },
  };
}

/** The argv of the conhost fallback, or why it cannot be used. */
export function conhostArgv(cmd: string, spec: OpenWindowSpec): string[] | string {
  // `start` reads its first argument as the title only when it is quoted, and Node quotes only
  // arguments with spaces; an empty title is always quoted (the hub sets its title itself).
  const title = /\s/.test(spec.title) ? spec.title : '';
  const args = ['start', title, ...spec.argv];
  for (const a of [title, ...spec.argv]) {
    const problem = cmdArgProblems(a);
    if (problem !== undefined) return `an argument ${problem}`;
  }
  return [cmd, '/d', '/s', '/c', ...args];
}

/** The console-host fallback (a plain console window; the hub sets its title once it runs). */
export function createConhostAdapter(): SudocadeWindowAdapter {
  const cmd = async (ctx: AdapterContext) => (await ctx.runner.which('cmd')) ?? (await ctx.runner.which('cmd.exe'));
  return {
    id: 'conhost',
    label: 'Console window (cmd start)',
    layer: 'app',
    order: 90,
    platforms: ['win32'],
    defaultOpen: { order: 90, usable: async (ctx) => (await cmd(ctx)) !== undefined },
    async detect(ctx) {
      return (await cmd(ctx)) === undefined ? { available: false, reason: 'cmd.exe is missing' } : { available: true };
    },
    matches: () => false,
    async openWindow(spec, ctx) {
      const program = await cmd(ctx);
      if (program === undefined) return { ok: false, detail: 'cmd.exe is missing' };
      const argv = conhostArgv(program, spec);
      if (typeof argv === 'string') return { ok: false, detail: `cannot start through cmd.exe: ${argv}` };
      const r = await ctx.runner.spawnDetached(argv, detachedOptions(spec, ctx.platform));
      return r.ok ? { ok: true, detail: 'new console window' } : { ok: false, detail: `cmd: ${r.error}` };
    },
  };
}

/** The window a process runs in, by pid (and its tab in Windows Terminal). */
export function createWinWindowAdapter(): SudocadeWindowAdapter {
  const raise = async (pid: number | undefined, ctx: AdapterContext, self: boolean): Promise<FocusResult> => {
    const r = await raiseWindowOf(ctx, pid);
    if (!r.ok) return r;
    return {
      ...r,
      // Only the app came forward: the session layer may still ask the session to say where it is.
      stop: self || r.precision !== 'app',
      resolved: { kind: 'win-window', id: String(pid), precision: r.precision, adapter: 'win-window' },
    };
  };
  return {
    id: 'win-window',
    label: 'Window of the session (Windows Terminal tab)',
    layer: 'app',
    order: 10,
    platforms: ['win32'],
    promises: 'tab',
    raises: true,
    async detect(ctx) {
      return (await powershellOf(ctx)) === undefined ? { available: false, reason: 'PowerShell is missing' } : { available: true };
    },
    focusTarget: (target, ctx) => raise(target.agentPid, ctx, false),
    focusSelf: (self, ctx) => raise(self.pid, ctx, true),
  };
}

/** The constant AppActivate script; the title arrives in $env:SUDOCADE_ARG_TITLE. */
export const APP_ACTIVATE_SCRIPT =
  "$ErrorActionPreference='Stop'; $s = New-Object -ComObject WScript.Shell; if ($s.AppActivate($env:SUDOCADE_ARG_TITLE)) { 'ok' } else { 'missing' }";

/** Shortest session title AppActivate may look for (shorter ones match too much). */
const MIN_TITLE = 4;

/** The AppActivate adapter (window by title). */
export function createAppActivateAdapter(): SudocadeWindowAdapter {
  const activate = async (title: string, ctx: AdapterContext, stop: boolean): Promise<FocusResult> => {
    const program = await powershellOf(ctx);
    if (program === undefined) return failed('PowerShell is missing');
    const r = await ctx.runner.run([program, '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', APP_ACTIVATE_SCRIPT], {
      timeoutMs: 5_000,
      cleanEnv: true,
      env: { SUDOCADE_ARG_TITLE: title },
    });
    if (r.code === 0 && r.stdout.trim() === 'ok') return { ok: true, precision: 'window', detail: 'activated the window by its title', stop };
    return failed(r.timedOut ? 'PowerShell timed out' : 'no window with that title');
  };
  return {
    id: 'win-activate',
    label: 'Window by title (AppActivate)',
    layer: 'app',
    order: 20,
    platforms: ['win32'],
    promises: 'window',
    raises: true,
    async detect(ctx) {
      return (await powershellOf(ctx)) === undefined ? { available: false, reason: 'PowerShell is missing' } : { available: true };
    },
    async focusTarget(target, ctx) {
      const title = cleanUntrustedText(target.title ?? '', 120);
      if (title.length < MIN_TITLE) return failed('the session has no usable title');
      return activate(title, ctx, true);
    },
    focusSelf: (self, ctx) => activate(self.windowTitle, ctx, true),
  };
}
