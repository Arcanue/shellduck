/**
 * Warp on macOS. Warp puts a link to each session's own pane in its shell (`WARP_FOCUS_URL`,
 * `warp://session/<id>`); opening it focuses that pane and its window, with no Apple Event and so no
 * permission prompt. Opening the hub uses Warp's documented way to start a command in a new window: a
 * tab config file (docs.warp.dev/terminal/windows/tab-configs) opened by its link
 * (docs.warp.dev/terminal/more-features/uri-scheme). Neither can ask for a window size.
 */

import { terminalEnvArg, type AdapterContext, type FocusResult, type FocusTarget, type OpenWindowSpec } from '../../contracts/index.js';
import { bundleIdFor, identifyTerminal, TERMINALS } from '../identify.js';
import { envPrefixedArgv } from '../launch.js';
import { appInstances } from '../mac-open.js';
import { failed, type DuckyWindowAdapter } from '../types.js';
import { terminalAppCommand } from './terminal-app.js';

/** The tab config the hub window is opened from (`~/.warp/tab_configs/ducky-games.toml`). */
export const WARP_TAB_CONFIG = 'ducky-games';

/** Warp's channels keep apart: each has its own link scheme and folder under the home directory. */
const CHANNELS: Readonly<Record<string, { readonly scheme: string; readonly folder: string }>> = Object.freeze({
  'dev.warp.Warp-Stable': { scheme: 'warp', folder: '.warp' },
  'dev.warp.Warp-Preview': { scheme: 'warppreview', folder: '.warp-preview' },
});

/** A TOML basic string (toml.io: control characters, quotes and backslashes escaped). */
export function tomlString(text: string): string {
  const escaped = text.replace(/[\u0000-\u001f\u007f"\\]/g, (c) => (c === '"' || c === '\\' ? `\\${c}` : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
  return `"${escaped}"`;
}

/** The tab config that runs the hub, or undefined when a value could be read as a `{{param}}`. */
export function warpTabConfig(spec: OpenWindowSpec): string | undefined {
  const command = terminalAppCommand(spec.cwd, envPrefixedArgv(spec));
  if (command.includes('{{') || spec.cwd.includes('{{')) return undefined;
  return [
    '# Written by Ducky Games each time it opens its window in Warp. Safe to delete.',
    `name = ${tomlString(spec.title)}`,
    `title = ${tomlString(spec.title)}`,
    '',
    '[[panes]]',
    'id = "ducky"',
    'type = "terminal"',
    `directory = ${tomlString(spec.cwd)}`,
    `commands = [${tomlString(command)}]`,
    '',
  ].join('\n');
}

/**
 * $1 folder, $2 file, $3 content. Leaves an unchanged file alone; after a change it waits a moment,
 * because Warp learns of tab configs from a file watcher.
 */
export const WARP_WRITE_SCRIPT = `mkdir -p "$1" || exit 1
[ -f "$1/$2" ] && [ "$(cat "$1/$2"; echo .)" = "$3." ] && exit 0
umask 077
printf '%s' "$3" > "$1/.$2.tmp" && mv -f "$1/.$2.tmp" "$1/$2" && sleep 1`;

/** The Warp adapter. */
export function createWarpAdapter(): DuckyWindowAdapter {
  const focus = async (target: Pick<FocusTarget, 'env'>, ctx: AdapterContext): Promise<FocusResult> => {
    const url = terminalEnvArg(target.env, 'WARP_FOCUS_URL');
    if (url === undefined) return failed('this Warp session did not say which pane it is in');
    const bundle = bundleIdFor(target.env) ?? TERMINALS.warp.bundleId!;
    const running = await appInstances(ctx, bundle);
    if (running === undefined || running === 0) return failed(running === 0 ? 'Warp is not running' : 'cannot tell whether Warp is running');
    const r = await ctx.runner.run(['open', '-b', bundle, url], { timeoutMs: 3_000, cleanEnv: true });
    if (r.code !== 0 || r.timedOut) return failed('Warp did not take the link to the session');
    const id = url.slice(url.lastIndexOf('/') + 1);
    return { ok: true, precision: 'exact', detail: 'focused the Warp pane', resolved: { kind: 'warp', id, precision: 'exact', adapter: 'warp', app: bundle } };
  };

  return {
    id: 'warp',
    label: 'Warp (links)',
    layer: 'terminal',
    order: 60,
    platforms: ['darwin'],
    promises: 'exact',
    raises: true,
    async detect(ctx) {
      return (await ctx.runner.which('open')) === undefined ? { available: false, reason: '`open` is missing' } : { available: true };
    },
    matches: (target) => identifyTerminal(target.env) === 'warp',
    focusTarget: (target, ctx) => focus(target, ctx),
    focusSelf: (self, ctx) => focus(self, ctx),
    async openWindow(spec, ctx) {
      const bundle = bundleIdFor(spec.invoking) ?? TERMINALS.warp.bundleId!;
      const channel = CHANNELS[bundle];
      const home = ctx.env.HOME;
      const config = warpTabConfig(spec);
      if (channel === undefined || home === undefined || !home.startsWith('/') || config === undefined) return { ok: false, detail: 'Warp: no tab config can be written for this window' };
      const wrote = await ctx.runner.run(['/bin/sh', '-c', WARP_WRITE_SCRIPT, 'sh', `${home}/${channel.folder}/tab_configs`, `${WARP_TAB_CONFIG}.toml`, config], { timeoutMs: 4_000, cleanEnv: true });
      if (wrote.code !== 0 || wrote.timedOut) return { ok: false, detail: 'Warp: could not write the tab config' };
      const r = await ctx.runner.run(['open', '-b', bundle, `${channel.scheme}://tab_config/${WARP_TAB_CONFIG}?new_window=true`], { timeoutMs: 3_000, cleanEnv: true });
      return r.code === 0 && !r.timedOut ? { ok: true, detail: 'new Warp window (tab config)' } : { ok: false, detail: 'Warp did not take the link' };
    },
  };
}
