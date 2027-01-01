/**
 * App activation on macOS: `open -b <bundle id>` goes through LaunchServices, so it needs no Apple
 * Events and never prompts (research 07 §5.2). It raises the app, not a particular window, so the
 * result is 'app' precision, or 'window' when the terminal said it has exactly one window. It does
 * not stop the chain: the session layer may still ask the session to post its own notification.
 * It never launches anything: `lsappinfo find bundleid=…` must report the app running first.
 *
 * Several copies of one app may run (the hub opened with `open -n` is a copy of its own), and then
 * `open -b` brings any of them forward. So the copy that holds the session is looked up in the
 * process table and raised by its pid, and `lsappinfo front` has to confirm it.
 */

import type { AdapterContext, FocusResult, FocusTarget } from '../../contracts/index.js';
import { bundleIdFor, isSafeBundleId, terminalDisplayName } from '../identify.js';
import { appInstances, raiseProcess } from '../mac-open.js';
import { emulatorOf } from '../procinfo.js';
import { extrasOf, failed, type SudocadeWindowAdapter } from '../types.js';

/** Whether the app with `bundle` runs (LaunchServices query; undefined when it cannot be told). */
export async function appRunning(ctx: AdapterContext, bundle: string): Promise<boolean | undefined> {
  const n = await appInstances(ctx, bundle);
  return n === undefined ? undefined : n > 0;
}

/** The app-activation adapter. */
export function createMacAppAdapter(): SudocadeWindowAdapter {
  const activate = async (target: FocusTarget, ctx: AdapterContext, pid: number | undefined, self: boolean): Promise<FocusResult> => {
    const bundle = bundleIdFor(target.env);
    if (bundle === undefined || !isSafeBundleId(bundle)) return failed('no macOS app known for this terminal');
    const name = terminalDisplayName(target.env) ?? bundle;
    const copies = await appInstances(ctx, bundle);
    if (copies === undefined || copies === 0) return failed(copies === 0 ? `${name} is not running` : `cannot tell whether ${name} is running`);
    let raised = false;
    if (copies > 1) {
      const owner = target.emulatorPid ?? (pid !== undefined ? (await emulatorOf(ctx, pid))?.pid : undefined);
      raised = owner !== undefined && (await raiseProcess(ctx, owner));
    }
    if (!raised) {
      const r = await ctx.runner.run(['open', '-b', bundle], { timeoutMs: 3_000, cleanEnv: true });
      if (r.code !== 0 || r.timedOut) return failed(`open -b ${bundle} failed`);
    }
    const single = extrasOf(target).appWindows === 1 && (raised || copies === 1);
    return {
      ok: true,
      precision: single ? 'window' : 'app',
      detail: copies > 1 ? (raised ? `activated the copy of ${name} it runs in` : `activated one of ${copies} copies of ${name}`) : `activated ${name}`,
      stop: self || single,
      resolved: { kind: 'app', id: bundle, precision: single ? 'window' : 'app', adapter: 'mac-app', app: bundle },
    };
  };

  return {
    id: 'mac-app',
    label: 'macOS app activation (open -b)',
    layer: 'app',
    order: 10,
    platforms: ['darwin'],
    promises: 'app',
    raises: true,
    async detect(ctx) {
      return (await ctx.runner.which('open')) === undefined ? { available: false, reason: '`open` is missing' } : { available: true };
    },
    matches: (target) => bundleIdFor(target.env) !== undefined,
    focusTarget: (target, ctx) => activate(target, ctx, target.agentPid, false),
    focusSelf: (self, ctx) => activate(self, ctx, self.pid, true),
  };
}
