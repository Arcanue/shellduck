/**
 * Hyprland (Omarchy's compositor; research 07 §4): `hyprctl -j clients` lists windows with
 * `address`, `pid`, `class`, `title`; focusing dispatches by exact address, which also switches
 * workspace. Hyprland 0.55 moved the config to Lua: there the dispatcher is the Lua call
 * `hl.dsp.focus({ window = "address:0x…" })`; the hyprlang form `focuswindow address:0x…` (what
 * Omarchy itself still uses) is tried when the other answers anything but "ok". After a terminal
 * presented a surface (Ghostty D-Bus, kitty), Hyprland usually only marks the window urgent
 * (`misc:focus_on_activate` is off by default), so the urgent window is focused then.
 * Addresses come from hyprctl and are checked to be `0x` + hex before they go into a dispatcher.
 */

import type { AdapterContext, FocusResult, FocusTarget, SelfTarget } from '../../contracts/index.js';
import { versionAtLeast } from '../applescript.js';
import { failed, type SudocadeWindowAdapter } from '../types.js';
import { chooseSelfWindow, chooseSessionWindow, int, isObject, parseJson, str, type CompositorWindow } from './compositor-common.js';

const TIMEOUT_MS = 2_000;
/** The first Hyprland whose config is Lua (its dispatchers are Lua calls). */
export const HYPRLAND_LUA_VERSION = [0, 55, 0] as const;

/** True for a Hyprland window address. */
export function isHyprAddress(a: string): boolean {
  return /^0x[0-9a-fA-F]{1,16}$/.test(a);
}

/** Parses `hyprctl -j clients` (mapped, visible-or-hidden windows). */
export function parseHyprClients(stdout: string): CompositorWindow[] {
  const data = parseJson(stdout);
  if (!Array.isArray(data)) return [];
  const out: CompositorWindow[] = [];
  for (const c of data) {
    if (!isObject(c)) continue;
    const address = str(c, 'address');
    if (address === undefined || !isHyprAddress(address) || c.mapped === false) continue;
    const pid = int(c, 'pid');
    out.push({
      id: address,
      ...(pid !== undefined ? { pid } : {}),
      appIds: [str(c, 'class'), str(c, 'initialClass')].filter((x): x is string => x !== undefined),
      titles: [str(c, 'title') ?? '', str(c, 'initialTitle')].filter((x): x is string => x !== undefined),
      focused: c.focusHistoryID === 0,
    });
  }
  return out;
}

/** The Hyprland adapter. */
export function createHyprlandAdapter(): SudocadeWindowAdapter {
  let versionMemo: string | undefined;

  const hyprctl = (ctx: AdapterContext, args: readonly string[]) => ctx.runner.run(['hyprctl', ...args], { timeoutMs: TIMEOUT_MS, cleanEnv: true });

  const version = async (ctx: AdapterContext): Promise<string | undefined> => {
    if (versionMemo !== undefined) return versionMemo;
    const r = await hyprctl(ctx, ['-j', 'version']);
    const data = r.code === 0 ? parseJson(r.stdout) : undefined;
    const v = isObject(data) ? (str(data, 'version') ?? str(data, 'tag')) : undefined;
    if (v !== undefined) versionMemo = v.replace(/^v/, '');
    return versionMemo;
  };

  /** Runs a dispatch in both syntaxes (newest first) until one answers "ok". */
  const dispatch = async (ctx: AdapterContext, lua: string, hyprlang: readonly string[]): Promise<boolean> => {
    const luaFirst = versionAtLeast(await version(ctx), HYPRLAND_LUA_VERSION);
    const forms: (readonly string[])[] = luaFirst ? [['dispatch', lua], ['dispatch', ...hyprlang]] : [['dispatch', ...hyprlang], ['dispatch', lua]];
    for (const form of forms) {
      const r = await hyprctl(ctx, form);
      if (r.code === 0 && r.stdout.trim() === 'ok') return true;
    }
    return false;
  };

  const focusAddress = (ctx: AdapterContext, address: string) =>
    dispatch(ctx, `hl.dsp.focus({ window = "address:${address}" })`, ['focuswindow', `address:${address}`]);
  const focusUrgent = (ctx: AdapterContext) => dispatch(ctx, 'hl.dsp.focus({ urgent_or_last = true })', ['focusurgentorlast']);

  const clients = async (ctx: AdapterContext): Promise<CompositorWindow[] | undefined> => {
    const r = await hyprctl(ctx, ['-j', 'clients']);
    return r.code === 0 ? parseHyprClients(r.stdout) : undefined;
  };

  const sameInstance = (target: FocusTarget, ctx: AdapterContext): boolean => {
    const theirs = target.env.HYPRLAND_INSTANCE_SIGNATURE;
    return theirs === undefined || theirs === ctx.env.HYPRLAND_INSTANCE_SIGNATURE;
  };

  const focused = (window: CompositorWindow, why: string): FocusResult => ({
    ok: true,
    precision: 'window',
    detail: `focused the Hyprland window (${why})`,
    resolved: { kind: 'hyprland', id: window.id, precision: 'window', adapter: 'hyprland' },
  });

  return {
    id: 'hyprland',
    label: 'Hyprland (hyprctl)',
    layer: 'compositor',
    order: 10,
    platforms: ['linux', 'freebsd'],
    promises: 'window',
    raises: true,
    async detect(ctx) {
      if (ctx.env.HYPRLAND_INSTANCE_SIGNATURE === undefined) return { available: false, reason: 'not running under Hyprland' };
      if ((await ctx.runner.which('hyprctl')) === undefined) return { available: false, reason: 'hyprctl is missing' };
      const v = await version(ctx);
      return { available: true, ...(v !== undefined ? { version: v } : {}) };
    },
    async focusTarget(target, ctx) {
      if (!sameInstance(target, ctx)) return failed('the session runs under another Hyprland instance');
      const windows = await clients(ctx);
      if (windows === undefined) return failed('hyprctl clients failed');
      const choice = chooseSessionWindow(windows, target, 'hyprland');
      if (choice.window !== undefined) {
        if (choice.window.focused === true) return focused(choice.window, 'already in front');
        return (await focusAddress(ctx, choice.window.id)) ? focused(choice.window, choice.why) : failed('hyprctl dispatch was refused');
      }
      if (choice.tryUrgent) {
        // The terminal just presented the surface; it is the urgent window unless it already got focus.
        const active = await hyprctl(ctx, ['-j', 'activewindow']);
        const a = active.code === 0 ? parseJson(active.stdout) : undefined;
        if (isObject(a) && target.emulatorPid !== undefined && int(a, 'pid') === target.emulatorPid) {
          return { ok: true, precision: 'window', detail: 'the terminal already brought its window to the front' };
        }
        if (await focusUrgent(ctx)) return { ok: true, precision: 'window', detail: 'focused the urgent window the terminal raised' };
      }
      return failed(choice.why);
    },
    async focusSelf(self: SelfTarget, ctx) {
      const windows = await clients(ctx);
      if (windows === undefined) return failed('hyprctl clients failed');
      const mine = chooseSelfWindow(windows, self);
      if (mine === undefined) return failed('no window titled "Sudocade"');
      if (mine.focused === true) return focused(mine, 'already in front');
      return (await focusAddress(ctx, mine.id)) ? focused(mine, 'the hub window') : failed('hyprctl dispatch was refused');
    },
  };
}
