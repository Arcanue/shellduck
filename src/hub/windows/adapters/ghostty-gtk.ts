/**
 * Ghostty on Linux (GTK; research 07 §3.2):
 * - focus: D-Bus `org.gtk.Actions.Activate present-surface [<uint64 ID>]` with ID =
 *   `GHOSTTY_SURFACE_ID` (hex in the env, sent as a decimal u64). It selects the split and presents
 *   the window, but on Wayland a D-Bus call carries no activation token, so Hyprland and sway usually
 *   only mark the window urgent: the step is in-window (`stop: false`, `urgent`) and the compositor
 *   layer finishes it. On X11 the present is the raise.
 * - open: `ghostty +new-window --title=… --working-directory=… -e <argv>` into the running instance;
 *   else a new process `ghostty --class=dev.ducky.hub --title=… -e <argv>` (its own app id, which
 *   compositors match directly).
 */

import { HUB_APP_ID, terminalEnvArg, type AdapterContext, type FocusResult, type FocusTarget } from '../../contracts/index.js';
import { identifyTerminal } from '../identify.js';
import { envPrefixedArgv, spawnWindow } from '../launch.js';
import { LINUX_WINDOW_CELLS } from '../linux-open.js';
import { failed, type ChainTarget, type DuckyWindowAdapter } from '../types.js';

const BUS = 'com.mitchellh.ghostty';
const OBJECT = '/com/mitchellh/ghostty';

/** `0x656b5f52024bf310` → `7307932117394796304` (a u64 in decimal), or undefined. */
export function surfaceIdDecimal(hex: string | undefined): string | undefined {
  if (hex === undefined || !/^0x[0-9a-fA-F]{1,16}$/.test(hex)) return undefined;
  return BigInt(hex).toString(10);
}

/** The Ghostty GTK adapter. */
export function createGhosttyGtkAdapter(): DuckyWindowAdapter {
  const present = async (target: FocusTarget, ctx: AdapterContext): Promise<FocusResult> => {
    const id = surfaceIdDecimal(terminalEnvArg(target.env, 'GHOSTTY_SURFACE_ID'));
    if (id === undefined) return failed('no Ghostty surface id (needs Ghostty 1.4)');
    const r = await ctx.runner.run(
      ['gdbus', 'call', '--session', '--dest', BUS, '--object-path', OBJECT, '--method', 'org.gtk.Actions.Activate', 'present-surface', `[<uint64 ${id}>]`, '{}'],
      { timeoutMs: 2_000, cleanEnv: true },
    );
    if (r.code !== 0) return failed(r.error === 'not-found' ? 'gdbus is missing' : 'Ghostty did not answer on D-Bus');
    const wayland = ctx.env.WAYLAND_DISPLAY !== undefined;
    const next: ChainTarget = { ...target, urgent: true };
    return {
      ok: true,
      precision: 'exact',
      detail: 'Ghostty presented the surface',
      stop: !wayland,
      ...(wayland ? { next } : {}),
      resolved: { kind: 'ghostty-gtk', id, precision: 'exact', adapter: 'ghostty-gtk' },
    };
  };

  return {
    id: 'ghostty-gtk',
    label: 'Ghostty (D-Bus)',
    layer: 'terminal',
    order: 10,
    platforms: ['linux', 'freebsd'],
    promises: 'exact',
    defaultOpen: { order: 40, usable: async (ctx) => (await ctx.runner.which('ghostty')) !== undefined },
    async detect(ctx) {
      if ((await ctx.runner.which('gdbus')) === undefined) return { available: false, reason: 'gdbus is missing' };
      return (await ctx.runner.which('ghostty')) === undefined ? { available: true, reason: 'ghostty is not on PATH' } : { available: true };
    },
    matches: (target) => identifyTerminal(target.env) === 'ghostty',
    focusTarget: (target, ctx) => present(target, ctx),
    focusSelf: (self, ctx) => present(self, ctx),
    async openWindow(spec, ctx) {
      const ghostty = await ctx.runner.which('ghostty');
      if (ghostty === undefined) return { ok: false, detail: 'ghostty is not on PATH' };
      const viaDbus = await ctx.runner.run([ghostty, '+new-window', `--title=${spec.title}`, `--working-directory=${spec.cwd}`, '-e', ...envPrefixedArgv(spec)], {
        timeoutMs: 5_000,
        cleanEnv: true,
      });
      if (viaDbus.code === 0 && !viaDbus.timedOut) return { ok: true, detail: 'new window in the running Ghostty' };
      return spawnWindow(ctx, [ghostty, `--class=${spec.appId || HUB_APP_ID}`, `--title=${spec.title}`, `--working-directory=${spec.cwd}`, `--window-width=${LINUX_WINDOW_CELLS.columns}`, `--window-height=${LINUX_WINDOW_CELLS.rows}`, '-e', ...spec.argv], spec, 'new Ghostty process');
    },
  };
}
