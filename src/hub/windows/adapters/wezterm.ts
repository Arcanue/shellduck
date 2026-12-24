/**
 * WezTerm through `wezterm cli` (research 07 §3.1): `list --format json` finds the pane (by
 * `WEZTERM_PANE`, else by tty), then `activate-tab` and `activate-pane` select it inside the GUI.
 * The CLI cannot raise the OS window, so this is an in-window step (`stop: false`): the compositor or
 * app layer raises it, helped by the window title and window count WezTerm reported. Opening uses
 * `wezterm cli spawn --new-window` into the running GUI, else a new `wezterm start --class …`. A new
 * window's size is the CLI's own `initial_cols` and `initial_rows` (wezterm/src/cli/spawn_command.rs
 * reads them from its configuration), so `--config` asks for the hub's size without touching the user's.
 *
 * Always the GUI the caller runs in (its `WEZTERM_UNIX_SOCKET`), and never `cli` without
 * `--no-auto-start`: a CLI that finds no GUI starts a server without windows and spawns there. The hub
 * then ran, was reported as open, and nobody could see it (WezTerm 20240203, found 2026-12-23).
 */

import { HUB_APP_ID, isSafeTtyPath, terminalEnvArg, type AdapterContext, type FocusResult, type FocusTarget, type TerminalEnv } from '../../contracts/index.js';
import { identifyTerminal } from '../identify.js';
import { envPrefixedArgv, findProgram, spawnWindow } from '../launch.js';
import { LINUX_WINDOW_CELLS } from '../linux-open.js';
import { hubWindowSize, macDefaultUsable, openMacApp } from '../mac-open.js';
import { failed, type ChainTarget, type DuckyWindowAdapter } from '../types.js';
import { isObject, parseJson, str } from './compositor-common.js';

/** The environment that names the GUI of `env`. */
function guiEnv(env: TerminalEnv): Record<string, string> {
  const socket = terminalEnvArg(env, 'WEZTERM_UNIX_SOCKET');
  return socket !== undefined && /^[/\\]|^[A-Za-z]:[\\/]/.test(socket) ? { WEZTERM_UNIX_SOCKET: socket } : {};
}

const MAC_WEZTERM = '/Applications/WezTerm.app/Contents/MacOS/wezterm';

/** One pane from `wezterm cli list --format json`. */
export interface WeztermPane {
  readonly paneId: number;
  readonly tabId: number;
  readonly windowId: number;
  readonly tty?: string;
  readonly windowTitle?: string;
}

/** Parses `wezterm cli list --format json`. */
export function parseWeztermList(stdout: string): WeztermPane[] {
  const data = parseJson(stdout);
  if (!Array.isArray(data)) return [];
  const out: WeztermPane[] = [];
  const n = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);
  for (const p of data) {
    if (!isObject(p)) continue;
    const paneId = n(p.pane_id);
    const tabId = n(p.tab_id);
    const windowId = n(p.window_id);
    if (paneId === undefined || tabId === undefined || windowId === undefined) continue;
    const tty = str(p, 'tty_name');
    const windowTitle = str(p, 'window_title');
    out.push({ paneId, tabId, windowId, ...(tty !== undefined && isSafeTtyPath(tty) ? { tty } : {}), ...(windowTitle !== undefined ? { windowTitle } : {}) });
  }
  return out;
}

/** The WezTerm adapter. */
export function createWeztermAdapter(): DuckyWindowAdapter {
  const program = (ctx: AdapterContext) => findProgram(ctx, ['wezterm', ...(ctx.platform === 'darwin' ? [MAC_WEZTERM] : [])]);

  const focus = async (target: FocusTarget, ctx: AdapterContext): Promise<FocusResult> => {
    const wezterm = await program(ctx);
    if (wezterm === undefined) return failed('wezterm is not on PATH');
    const env = guiEnv(target.env);
    const cli = (args: readonly string[]) => ctx.runner.run([wezterm, 'cli', '--no-auto-start', ...args], { timeoutMs: 3_000, cleanEnv: true, env });
    const listed = await cli(['list', '--format', 'json']);
    if (listed.code !== 0) return failed('wezterm cli could not reach the GUI');
    const panes = parseWeztermList(listed.stdout);
    const wanted = terminalEnvArg(target.env, 'WEZTERM_PANE');
    const pane = panes.find((p) => (wanted !== undefined ? String(p.paneId) === wanted : target.tty !== undefined && p.tty === target.tty));
    if (pane === undefined) return failed('the WezTerm pane is gone');
    const tab = await cli(['activate-tab', '--tab-id', String(pane.tabId)]);
    const act = await cli(['activate-pane', '--pane-id', String(pane.paneId)]);
    if (act.code !== 0) return failed('wezterm cli activate-pane failed');
    const windows = new Set(panes.map((p) => p.windowId)).size;
    const next: ChainTarget = { ...target, appWindows: windows, ...(pane.windowTitle !== undefined ? { windowTitle: pane.windowTitle } : {}) };
    return {
      ok: true,
      precision: tab.code === 0 ? 'exact' : 'tab',
      stop: false,
      detail: `activated WezTerm pane ${pane.paneId}`,
      next,
      resolved: { kind: 'wezterm', id: String(pane.paneId), precision: 'exact', adapter: 'wezterm' },
    };
  };

  return {
    id: 'wezterm',
    label: 'WezTerm (wezterm cli)',
    layer: 'terminal',
    order: 50,
    promises: 'exact',
    defaultOpen: {
      order: 60,
      usable: async (ctx) => (ctx.platform === 'darwin' ? macDefaultUsable(ctx, 'wezterm', ['wezterm', MAC_WEZTERM]) : ctx.platform !== 'win32' && (await ctx.runner.which('wezterm')) !== undefined),
    },
    async detect(ctx) {
      return (await program(ctx)) === undefined ? { available: false, reason: 'WezTerm is not installed' } : { available: true };
    },
    matches: (target) => identifyTerminal(target.env) === 'wezterm',
    focusTarget: (target, ctx) => focus(target, ctx),
    focusSelf: (self, ctx) => focus(self, ctx),
    async openWindow(spec, ctx) {
      const wezterm = await program(ctx);
      const size = ctx.platform === 'darwin' ? await hubWindowSize(ctx) : ctx.platform === 'win32' ? undefined : LINUX_WINDOW_CELLS;
      const config = size !== undefined ? ['--config', `initial_cols=${size.columns}`, '--config', `initial_rows=${size.rows}`] : [];
      if (wezterm === undefined) return ctx.platform === 'darwin' ? openMacApp(ctx, 'wezterm', [...config, 'start', '--cwd', spec.cwd, '--', ...envPrefixedArgv(spec)], spec) : { ok: false, detail: 'WezTerm is not installed' };
      if (ctx.platform !== 'win32' && identifyTerminal(spec.invoking) === 'wezterm') {
        const r = await ctx.runner.run([wezterm, ...config, 'cli', '--no-auto-start', 'spawn', '--new-window', '--cwd', spec.cwd, '--', ...envPrefixedArgv(spec)], { timeoutMs: 5_000, cleanEnv: true, env: guiEnv(spec.invoking) });
        if (r.code === 0 && !r.timedOut) return { ok: true, detail: 'new WezTerm window (wezterm cli)' };
      }
      if (ctx.platform === 'darwin') return openMacApp(ctx, 'wezterm', [...config, 'start', '--cwd', spec.cwd, '--', ...envPrefixedArgv(spec)], spec, wezterm);
      return spawnWindow(ctx, [wezterm, ...config, 'start', '--class', spec.appId || HUB_APP_ID, '--cwd', spec.cwd, '--', ...spec.argv], spec, 'new WezTerm process');
    },
  };
}
