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
import { failed, ownerPids, type DuckyWindowAdapter } from '../types.js';
import { chooseSelfWindow, chooseSessionWindow, int, isObject, parseJson, str, type CompositorWindow } from './compositor-common.js';

const TIMEOUT_MS = 2_000;
const MAX_PROBES = 8;
/** How long a window manager may take to say which window is active now. */
const LOOK_AGAIN_MS = 60;
const LOOKS = 6;
/** Smaller than this in either direction, an X11 window is a toolkit's helper. */
const MIN_WINDOW_PX = 50;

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
export function createKdeAdapter(): DuckyWindowAdapter {
  const kdotool = (ctx: AdapterContext, args: readonly string[]) => ctx.runner.run(['kdotool', ...args], { timeoutMs: TIMEOUT_MS, cleanEnv: true });
  const search = async (ctx: AdapterContext, flag: '--class' | '--name' | '--pid', value: string): Promise<string[]> => {
    // A pid counts only with --all: without it, kdotool also matches the empty pattern, so every window.
    const r = await kdotool(ctx, flag === '--pid' ? ['search', '--all', '--pid', value] : ['search', flag, value]);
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
  /** The windows of the first process that owns any. */
  const ofOwners = async (ctx: AdapterContext, target: FocusTarget): Promise<CompositorWindow[]> => {
    for (const pid of ownerPids(target)) {
      const windows = (await describe(ctx, await search(ctx, '--pid', String(pid)))).filter((w) => w.pid === pid);
      if (windows.length > 0) return windows;
    }
    return [];
  };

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
      const own = await ofOwners(ctx, target);
      if (own.length === 0 && cls === undefined) return failed('no window belongs to the terminal process');
      // Windows found by class alone carry it, so that they count as the terminal's.
      const windows = own.length > 0 ? own : (await describe(ctx, await search(ctx, '--class', cls!))).map((w) => ({ ...w, appIds: [cls!] }));
      const choice = chooseSessionWindow(windows, target, 'kde');
      if (choice.window === undefined) return failed(choice.why);
      return (await activate(ctx, choice.window.id)) ? ok('kde', choice.window.id, choice.why) : failed('kdotool windowactivate failed');
    },
    async focusSelf(self: SelfTarget, ctx) {
      const ids = [...(await search(ctx, '--class', self.appId)), ...(await search(ctx, '--name', `^${escapeRegex(self.windowTitle)}$`))];
      // Konsole's titles end in its own name: "Shellduck — Konsole".
      const id = ids[0] ?? chooseSelfWindow(await ofOwners(ctx, self), self)?.id;
      if (id === undefined) return failed('no window titled "Shellduck"');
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
export function createGnomeShellAdapter(): DuckyWindowAdapter {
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
      if (mine === undefined) return failed('no window titled "Shellduck"');
      return (await activate(ctx, mine.id)) ? ok('gnome-shell', mine.id, 'the hub window') : failed('Window Calls Activate failed');
    },
  };
}

// ─── X11 ──────────────────────────────────────────────────────────────────────────────────────────

/** The X11 (xdotool / wmctrl) adapter. */
export function createX11Adapter(): DuckyWindowAdapter {
  const run = (ctx: AdapterContext, argv: readonly string[]) => ctx.runner.run(argv, { timeoutMs: TIMEOUT_MS, cleanEnv: true });
  const tools = async (ctx: AdapterContext) => ({ xdotool: await ctx.runner.which('xdotool'), wmctrl: await ctx.runner.which('wmctrl') });
  const activate = async (ctx: AdapterContext, id: string, t: { xdotool: string | undefined; wmctrl: string | undefined }): Promise<boolean> => {
    if (!/^\d{1,20}$/.test(id)) return false;
    if (t.xdotool !== undefined) return (await run(ctx, ['xdotool', 'windowactivate', id])).code === 0;
    if (t.wmctrl !== undefined) return (await run(ctx, ['wmctrl', '-i', '-a', `0x${Number(id).toString(16)}`])).code === 0;
    return false;
  };
  /**
   * `ids` without the windows no terminal can be in. A GTK program owns a hidden 10x10 window besides
   * its real ones, with the same pid: GNOME Terminal with one window looked like it had two. An Electron
   * one (VS Code, Cursor, Hyper) owns a hidden 200x200 window: no window manager ever put that on a
   * desktop. Going by these (and not `--onlyvisible`) keeps a minimized window.
   */
  const realWindows = async (ctx: AdapterContext, list: readonly string[]): Promise<string[]> => {
    if (list.length < 2) return [...list];
    const out: string[] = [];
    for (const id of list) {
      const size = /WIDTH=(\d+)\s+HEIGHT=(\d+)/.exec((await run(ctx, ['xdotool', 'getwindowgeometry', '--shell', id])).stdout);
      if (size === null || (Number(size[1]) >= MIN_WINDOW_PX && Number(size[2]) >= MIN_WINDOW_PX)) out.push(id);
    }
    if (out.length < 2) return out;
    const managed: string[] = [];
    for (const id of out) {
      // Without a desktop it fails and prints 0; on every desktop at once it fails too, and prints -1.
      const desktop = await run(ctx, ['xdotool', 'get_desktop_for_window', id]);
      if (desktop.code === 0 || desktop.stdout.trim() === '-1') managed.push(id);
    }
    // A window manager without desktops says it of none.
    return managed.length > 0 ? managed : out;
  };
  /** The windows of one process, with their titles. */
  const ofProcess = async (ctx: AdapterContext, pid: number): Promise<CompositorWindow[]> => {
    const windows: CompositorWindow[] = [];
    for (const id of await realWindows(ctx, ids((await run(ctx, ['xdotool', 'search', '--pid', String(pid)])).stdout))) {
      windows.push({ id, pid, appIds: [], titles: [(await run(ctx, ['xdotool', 'getwindowname', id])).stdout.trim()] });
    }
    return windows;
  };
  /** The windows of the first process that owns any. */
  const ofOwners = async (ctx: AdapterContext, target: FocusTarget): Promise<CompositorWindow[]> => {
    for (const pid of ownerPids(target)) {
      const windows = await ofProcess(ctx, pid);
      if (windows.length > 0) return windows;
    }
    return [];
  };
  /**
   * Activates a session's window and looks whether it came to the front. xdotool says it worked in any
   * case: for a drop-down terminal that is hidden (Guake), and for a `WINDOWID` that is a widget inside
   * the real window (PuTTY's pterm).
   */
  const activateAndLook = async (ctx: AdapterContext, id: string, t: { xdotool: string | undefined; wmctrl: string | undefined }): Promise<boolean> => {
    if (!(await activate(ctx, id, t))) return false;
    if (t.xdotool === undefined) return true;
    for (let look = 0; look < LOOKS; look++) {
      const active = await run(ctx, ['xdotool', 'getactivewindow']);
      // A window manager that does not tell which window is active: take xdotool's word.
      if (active.code !== 0 && look === LOOKS - 1) return true;
      if (active.stdout.trim() === id) return true;
      await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
    }
    return false;
  };
  /** The hub's window in a terminal that adds its name to the title (COSMIC Terminal, Contour). */
  const ownWindow = async (ctx: AdapterContext, self: SelfTarget): Promise<string | undefined> => chooseSelfWindow(await ofOwners(ctx, self), self)?.id;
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
        // The variable can be inherited from another terminal: check it belongs to this one.
        const owners = ownerPids(target);
        const pid = t.xdotool === undefined ? 0 : Number((await run(ctx, ['xdotool', 'getwindowpid', known])).stdout.trim()) || 0;
        const its = t.xdotool === undefined || pid === 0 || owners.length === 0 || owners.includes(pid);
        if (its && (await activateAndLook(ctx, known, t))) return ok('x11', known, 'the window id the terminal exported');
      }
      if (t.xdotool === undefined || ownerPids(target).length === 0) return failed('no X11 window id for this session');
      const choice = chooseSessionWindow(await ofOwners(ctx, target), target, 'x11');
      if (choice.window === undefined) return failed(choice.why);
      return (await activateAndLook(ctx, choice.window.id, t)) ? ok('x11', choice.window.id, choice.why) : failed('the X11 window did not come to the front');
    },
    async focusSelf(self, ctx) {
      const t = await tools(ctx);
      if (t.xdotool !== undefined) {
        const named = [...ids((await run(ctx, ['xdotool', 'search', '--class', self.appId || HUB_APP_ID])).stdout), ...ids((await run(ctx, ['xdotool', 'search', '--name', `^${escapeRegex(self.windowTitle)}$`])).stdout)];
        const found = (await realWindows(ctx, [...new Set(named)]))[0] ?? (await ownWindow(ctx, self));
        if (found !== undefined && (await activate(ctx, found, t))) return ok('x11', found, 'the hub window');
        return failed('no window titled "Shellduck"');
      }
      if (t.wmctrl !== undefined && (await run(ctx, ['wmctrl', '-F', '-a', self.windowTitle])).code === 0) return { ok: true, precision: 'window', detail: 'focused the hub window (wmctrl)' };
      return failed('no X11 tool could focus the hub');
    },
  };
}
