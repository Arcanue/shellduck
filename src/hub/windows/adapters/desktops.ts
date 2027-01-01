/**
 * Best-effort window focus on KDE Plasma, GNOME and plain X11 (research 07 §4):
 * - KDE: the optional `kdotool` (KWin scripting over D-Bus): `search --class`, `getwindowpid`,
 *   `getwindowname`, `windowactivate`. KWin may downgrade a raise to "demands attention".
 * - GNOME (Wayland): only with the optional "Window Calls" extension: `…Windows.List` (JSON in a
 *   GVariant string) and `…Windows.Activate <id>`. Without it there is no public API.
 * - X11: `WINDOWID` / `ALACRITTY_WINDOW_ID` name the exact window (checked against the emulator pid
 *   when known, because the variable can be inherited); else `xdotool search --pid`. `wmctrl` is the
 *   fallback when xdotool is missing.
 */

import { escapeRegex, HUB_APP_ID, terminalEnvArg, type AdapterContext, type FocusResult, type FocusTarget, type SelfTarget } from '../../contracts/index.js';
import { identifyTerminal, TERMINALS } from '../identify.js';
import { failed, type SudocadeWindowAdapter } from '../types.js';
import { chooseSelfWindow, chooseSessionWindow, int, isObject, parseJson, str, type CompositorWindow } from './compositor-common.js';

const TIMEOUT_MS = 2_000;
const MAX_PROBES = 8;

const ok = (kind: string, id: string, why: string): FocusResult => ({
  ok: true,
  precision: 'window',
  detail: `focused the window (${why})`,
  resolved: { kind, id, precision: 'window', adapter: kind },
});

// ─── KDE ──────────────────────────────────────────────────────────────────────────────────────────

/** A KWin window id as kdotool prints it. */
export function isKwinId(id: string): boolean {
  return /^\{?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}?$/.test(id);
}

/** The KDE (kdotool) adapter. */
export function createKdeAdapter(): SudocadeWindowAdapter {
  const kdotool = (ctx: AdapterContext, args: readonly string[]) => ctx.runner.run(['kdotool', ...args], { timeoutMs: TIMEOUT_MS, cleanEnv: true });
  const search = async (ctx: AdapterContext, flag: '--class' | '--name', value: string): Promise<string[]> => {
    const r = await kdotool(ctx, ['search', flag, value]);
    return r.code === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(isKwinId).slice(0, MAX_PROBES) : [];
  };
  const describe = async (ctx: AdapterContext, ids: readonly string[]): Promise<CompositorWindow[]> => {
    const out: CompositorWindow[] = [];
    for (const id of ids) {
      const pid = Number((await kdotool(ctx, ['getwindowpid', id])).stdout.trim());
      const name = (await kdotool(ctx, ['getwindowname', id])).stdout.trim();
      out.push({ id, ...(Number.isInteger(pid) && pid > 0 ? { pid } : {}), appIds: [], titles: [name] });
    }
    return out;
  };
  const activate = async (ctx: AdapterContext, id: string) => (await kdotool(ctx, ['windowactivate', id])).code === 0;

  return {
    id: 'kde',
    label: 'KDE Plasma (kdotool)',
    layer: 'compositor',
    order: 40,
    platforms: ['linux', 'freebsd'],
    promises: 'window',
    raises: true,
    async detect(ctx) {
      if (!/KDE/i.test(ctx.env.XDG_CURRENT_DESKTOP ?? '')) return { available: false, reason: 'not a KDE Plasma session' };
      return (await ctx.runner.which('kdotool')) === undefined ? { available: false, reason: 'install kdotool for window switching on KDE' } : { available: true };
    },
    async focusTarget(target: FocusTarget, ctx) {
      const terminal = identifyTerminal(target.env);
      const cls = terminal !== undefined ? TERMINALS[terminal].appClass : undefined;
      if (cls === undefined) return failed('unknown terminal window class');
      const windows = await describe(ctx, await search(ctx, '--class', cls));
      const choice = chooseSessionWindow(windows, target, 'kde');
      if (choice.window === undefined) return failed(choice.why);
      return (await activate(ctx, choice.window.id)) ? ok('kde', choice.window.id, choice.why) : failed('kdotool windowactivate failed');
    },
    async focusSelf(self: SelfTarget, ctx) {
      const ids = [...(await search(ctx, '--class', self.appId)), ...(await search(ctx, '--name', `^${escapeRegex(self.windowTitle)}$`))];
      const id = ids[0];
      if (id === undefined) return failed('no window titled "Sudocade"');
      return (await activate(ctx, id)) ? ok('kde', id, 'the hub window') : failed('kdotool windowactivate failed');
    },
  };
}

// ─── GNOME (Window Calls extension) ─────────────────────────────────────────────────────────────

const WINDOWS_DEST = ['--session', '--dest', 'org.gnome.Shell', '--object-path', '/org/gnome/Shell/Extensions/Windows'];

/** The JSON inside gdbus's `('…',)` reply, unescaped. */
export function gvariantString(stdout: string): string | undefined {
  const m = /^\(\s*'([\s\S]*)',?\s*\)\s*$/.exec(stdout.trim());
  if (m === null) return undefined;
  return m[1]!.replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\\(['"\\])/g, '$1');
}

/** Parses the extension's `List` reply. */
export function parseWindowCalls(stdout: string): CompositorWindow[] {
  const text = gvariantString(stdout);
  const data = text === undefined ? undefined : parseJson(text);
  if (!Array.isArray(data)) return [];
  const out: CompositorWindow[] = [];
  for (const w of data) {
    if (!isObject(w) || typeof w.id !== 'number' || !Number.isInteger(w.id) || w.id < 0) continue;
    const pid = int(w, 'pid');
    out.push({
      id: String(w.id),
      ...(pid !== undefined ? { pid } : {}),
      appIds: [str(w, 'wm_class'), str(w, 'wm_class_instance')].filter((x): x is string => x !== undefined),
      titles: [str(w, 'title') ?? ''],
      focused: w.focus === true,
    });
  }
  return out;
}

/** The GNOME Shell (Window Calls) adapter. */
export function createGnomeShellAdapter(): SudocadeWindowAdapter {
  const call = (ctx: AdapterContext, method: string, args: readonly string[] = []) =>
    ctx.runner.run(['gdbus', 'call', ...WINDOWS_DEST, '--method', `org.gnome.Shell.Extensions.Windows.${method}`, ...args], { timeoutMs: TIMEOUT_MS, cleanEnv: true });
  const list = async (ctx: AdapterContext): Promise<CompositorWindow[] | undefined> => {
    const r = await call(ctx, 'List');
    return r.code === 0 ? parseWindowCalls(r.stdout) : undefined;
  };
  const activate = async (ctx: AdapterContext, id: string) => /^\d+$/.test(id) && (await call(ctx, 'Activate', [id])).code === 0;

  return {
    id: 'gnome-shell',
    label: 'GNOME Shell (Window Calls extension)',
    layer: 'compositor',
    order: 50,
    platforms: ['linux', 'freebsd'],
    promises: 'window',
    raises: true,
    async detect(ctx) {
      if (!/GNOME/i.test(ctx.env.XDG_CURRENT_DESKTOP ?? '')) return { available: false, reason: 'not a GNOME session' };
      if ((await ctx.runner.which('gdbus')) === undefined) return { available: false, reason: 'gdbus is missing' };
      return (await list(ctx)) === undefined ? { available: false, reason: 'install the "Window Calls" GNOME extension for window switching' } : { available: true };
    },
    async focusTarget(target, ctx) {
      const windows = await list(ctx);
      if (windows === undefined) return failed('the Window Calls extension did not answer');
      const choice = chooseSessionWindow(windows, target, 'gnome-shell');
      if (choice.window === undefined) return failed(choice.why);
      return (await activate(ctx, choice.window.id)) ? ok('gnome-shell', choice.window.id, choice.why) : failed('Window Calls Activate failed');
    },
    async focusSelf(self, ctx) {
      const windows = await list(ctx);
      const mine = windows === undefined ? undefined : chooseSelfWindow(windows, self);
      if (mine === undefined) return failed('no window titled "Sudocade"');
      return (await activate(ctx, mine.id)) ? ok('gnome-shell', mine.id, 'the hub window') : failed('Window Calls Activate failed');
    },
  };
}

// ─── X11 ──────────────────────────────────────────────────────────────────────────────────────────

/** The X11 (xdotool / wmctrl) adapter. */
export function createX11Adapter(): SudocadeWindowAdapter {
  const run = (ctx: AdapterContext, argv: readonly string[]) => ctx.runner.run(argv, { timeoutMs: TIMEOUT_MS, cleanEnv: true });
  const tools = async (ctx: AdapterContext) => ({ xdotool: await ctx.runner.which('xdotool'), wmctrl: await ctx.runner.which('wmctrl') });
  const activate = async (ctx: AdapterContext, id: string, t: { xdotool: string | undefined; wmctrl: string | undefined }): Promise<boolean> => {
    if (!/^\d{1,20}$/.test(id)) return false;
    if (t.xdotool !== undefined) return (await run(ctx, ['xdotool', 'windowactivate', id])).code === 0;
    if (t.wmctrl !== undefined) return (await run(ctx, ['wmctrl', '-i', '-a', `0x${Number(id).toString(16)}`])).code === 0;
    return false;
  };
  const ids = (stdout: string): string[] => stdout.split('\n').map((l) => l.trim()).filter((l) => /^\d{1,20}$/.test(l)).slice(0, MAX_PROBES);

  return {
    id: 'x11',
    label: 'X11 (xdotool / wmctrl)',
    layer: 'compositor',
    order: 90,
    platforms: ['linux', 'freebsd', 'openbsd', 'netbsd'],
    promises: 'window',
    raises: true,
    async detect(ctx) {
      if (ctx.env.DISPLAY === undefined) return { available: false, reason: 'no X11 display' };
      const t = await tools(ctx);
      return t.xdotool === undefined && t.wmctrl === undefined ? { available: false, reason: 'install xdotool or wmctrl' } : { available: true };
    },
    async focusTarget(target, ctx) {
      const t = await tools(ctx);
      const known = terminalEnvArg(target.env, 'WINDOWID') ?? terminalEnvArg(target.env, 'ALACRITTY_WINDOW_ID');
      if (known !== undefined) {
        // The variable can be inherited from another terminal: check it belongs to the emulator.
        let belongs = target.emulatorPid === undefined || t.xdotool === undefined;
        if (!belongs) belongs = Number((await run(ctx, ['xdotool', 'getwindowpid', known])).stdout.trim()) === target.emulatorPid;
        if (belongs && (await activate(ctx, known, t))) return ok('x11', known, 'the window id the terminal exported');
      }
      if (t.xdotool === undefined || target.emulatorPid === undefined) return failed('no X11 window id for this session');
      const found = ids((await run(ctx, ['xdotool', 'search', '--pid', String(target.emulatorPid)])).stdout);
      const windows: CompositorWindow[] = [];
      for (const id of found) windows.push({ id, pid: target.emulatorPid, appIds: [], titles: [(await run(ctx, ['xdotool', 'getwindowname', id])).stdout.trim()] });
      const choice = chooseSessionWindow(windows, target, 'x11');
      if (choice.window === undefined) return failed(choice.why);
      return (await activate(ctx, choice.window.id, t)) ? ok('x11', choice.window.id, choice.why) : failed('could not activate the X11 window');
    },
    async focusSelf(self, ctx) {
      const t = await tools(ctx);
      if (t.xdotool !== undefined) {
        const found = [...ids((await run(ctx, ['xdotool', 'search', '--class', self.appId || HUB_APP_ID])).stdout), ...ids((await run(ctx, ['xdotool', 'search', '--name', `^${escapeRegex(self.windowTitle)}$`])).stdout)];
        if (found[0] !== undefined && (await activate(ctx, found[0], t))) return ok('x11', found[0], 'the hub window');
        return failed('no window titled "Sudocade"');
      }
      if (t.wmctrl !== undefined && (await run(ctx, ['wmctrl', '-F', '-a', self.windowTitle])).code === 0) return { ok: true, precision: 'window', detail: 'focused the hub window (wmctrl)' };
      return failed('no X11 tool could focus the hub');
    },
  };
}
