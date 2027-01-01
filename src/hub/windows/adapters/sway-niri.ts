/**
 * sway and niri (research 07 §4). sway: `swaymsg -t get_tree -r` lists every container (`pid`,
 * `app_id` or X11 `window_properties.class`, `name`, `id`, `focused`, `urgent`), focusing is the
 * command `[con_id=N] focus`, and after a terminal presented a surface `[urgent=latest] focus`
 * (sway's `focus_on_window_activation` defaults to urgent). niri: `niri msg --json windows`, then
 * `niri msg action focus-window --id N`. Ids are digits from the compositor's own output.
 */

import type { AdapterContext, FocusResult, FocusTarget } from '../../contracts/index.js';
import { failed, type SudocadeWindowAdapter } from '../types.js';
import { chooseSelfWindow, chooseSessionWindow, int, isObject, parseJson, str, type CompositorWindow } from './compositor-common.js';

const TIMEOUT_MS = 2_000;

/** Parses `swaymsg -t get_tree -r` into its leaf windows. */
export function parseSwayTree(stdout: string): CompositorWindow[] {
  const out: CompositorWindow[] = [];
  const walk = (node: unknown, depth: number): void => {
    if (!isObject(node) || depth > 64) return;
    const kids = [...(Array.isArray(node.nodes) ? node.nodes : []), ...(Array.isArray(node.floating_nodes) ? node.floating_nodes : [])];
    const id = int(node, 'id');
    const pid = int(node, 'pid');
    if (kids.length === 0 && id !== undefined && pid !== undefined && (node.type === 'con' || node.type === 'floating_con')) {
      const props = isObject(node.window_properties) ? node.window_properties : {};
      out.push({
        id: String(id),
        pid,
        appIds: [str(node, 'app_id'), str(props, 'class')].filter((x): x is string => x !== undefined),
        titles: [str(node, 'name') ?? ''],
        focused: node.focused === true,
        urgent: node.urgent === true,
      });
    }
    for (const k of kids) walk(k, depth + 1);
  };
  walk(parseJson(stdout), 0);
  return out;
}

/** Parses `niri msg --json windows`. */
export function parseNiriWindows(stdout: string): CompositorWindow[] {
  const data = parseJson(stdout);
  if (!Array.isArray(data)) return [];
  const out: CompositorWindow[] = [];
  for (const w of data) {
    if (!isObject(w)) continue;
    const id = typeof w.id === 'number' && Number.isInteger(w.id) && w.id >= 0 ? w.id : undefined;
    if (id === undefined) continue;
    const pid = int(w, 'pid');
    out.push({
      id: String(id),
      ...(pid !== undefined ? { pid } : {}),
      appIds: [str(w, 'app_id')].filter((x): x is string => x !== undefined),
      titles: [str(w, 'title') ?? ''],
      focused: w.is_focused === true,
      urgent: w.is_urgent === true,
    });
  }
  return out;
}

const done = (kind: string, window: CompositorWindow, why: string): FocusResult => ({
  ok: true,
  precision: 'window',
  detail: `focused the ${kind} window (${why})`,
  resolved: { kind, id: window.id, precision: 'window', adapter: kind },
});

/** The sway adapter. */
export function createSwayAdapter(): SudocadeWindowAdapter {
  const swaymsg = (ctx: AdapterContext, args: readonly string[]) => ctx.runner.run(['swaymsg', ...args], { timeoutMs: TIMEOUT_MS, cleanEnv: true });
  const windows = async (ctx: AdapterContext) => {
    const r = await swaymsg(ctx, ['-t', 'get_tree', '-r']);
    return r.code === 0 ? parseSwayTree(r.stdout) : undefined;
  };
  const focusCon = async (ctx: AdapterContext, id: string): Promise<boolean> => /^\d+$/.test(id) && (await swaymsg(ctx, [`[con_id=${id}] focus`])).code === 0;

  return {
    id: 'sway',
    label: 'sway (swaymsg)',
    layer: 'compositor',
    order: 20,
    platforms: ['linux', 'freebsd'],
    promises: 'window',
    raises: true,
    async detect(ctx) {
      if (ctx.env.SWAYSOCK === undefined) return { available: false, reason: 'not running under sway' };
      return (await ctx.runner.which('swaymsg')) === undefined ? { available: false, reason: 'swaymsg is missing' } : { available: true };
    },
    async focusTarget(target: FocusTarget, ctx) {
      const list = await windows(ctx);
      if (list === undefined) return failed('swaymsg get_tree failed');
      const choice = chooseSessionWindow(list, target, 'sway');
      if (choice.window !== undefined) return (await focusCon(ctx, choice.window.id)) ? done('sway', choice.window, choice.why) : failed('swaymsg focus was refused');
      if (choice.tryUrgent && (await swaymsg(ctx, ['[urgent=latest] focus'])).code === 0) return { ok: true, precision: 'window', detail: 'focused the urgent window' };
      return failed(choice.why);
    },
    async focusSelf(self, ctx) {
      const list = await windows(ctx);
      const mine = list === undefined ? undefined : chooseSelfWindow(list, self);
      if (mine === undefined) return failed('no window titled "Sudocade"');
      return (await focusCon(ctx, mine.id)) ? done('sway', mine, 'the hub window') : failed('swaymsg focus was refused');
    },
  };
}

/** The niri adapter. */
export function createNiriAdapter(): SudocadeWindowAdapter {
  const niri = (ctx: AdapterContext, args: readonly string[]) => ctx.runner.run(['niri', 'msg', ...args], { timeoutMs: TIMEOUT_MS, cleanEnv: true });
  const windows = async (ctx: AdapterContext) => {
    const r = await niri(ctx, ['--json', 'windows']);
    return r.code === 0 ? parseNiriWindows(r.stdout) : undefined;
  };
  const focus = async (ctx: AdapterContext, id: string): Promise<boolean> => /^\d+$/.test(id) && (await niri(ctx, ['action', 'focus-window', '--id', id])).code === 0;

  return {
    id: 'niri',
    label: 'niri (niri msg)',
    layer: 'compositor',
    order: 30,
    platforms: ['linux', 'freebsd'],
    promises: 'window',
    raises: true,
    async detect(ctx) {
      if (ctx.env.NIRI_SOCKET === undefined) return { available: false, reason: 'not running under niri' };
      return (await ctx.runner.which('niri')) === undefined ? { available: false, reason: 'niri is missing' } : { available: true };
    },
    async focusTarget(target, ctx) {
      const list = await windows(ctx);
      if (list === undefined) return failed('niri msg windows failed');
      const choice = chooseSessionWindow(list, target, 'niri');
      if (choice.window !== undefined) return (await focus(ctx, choice.window.id)) ? done('niri', choice.window, choice.why) : failed('niri refused to focus');
      return failed(choice.why);
    },
    async focusSelf(self, ctx) {
      const list = await windows(ctx);
      const mine = list === undefined ? undefined : chooseSelfWindow(list, self);
      if (mine === undefined) return failed('no window titled "Sudocade"');
      return (await focus(ctx, mine.id)) ? done('niri', mine, 'the hub window') : failed('niri refused to focus');
    },
  };
}
