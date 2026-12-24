/**
 * kitty through its remote control socket (research 07 §3.1, §3.3). Only with an explicit
 * `--to $KITTY_LISTEN_ON`: `kitten @` without `--to` talks over the controlling tty, which would
 * write escape codes into an agent's screen (research 07 §1 rule 5). kitty's remote control is off by
 * default; without it the jump falls to the compositor or app layer and a hint says how to enable
 * it. Focusing calls `focus-window --match id:N`, which switches OS windows too; on Wayland the
 * compositor may only mark it urgent, so the compositor layer finishes the raise there.
 */

import { HUB_APP_ID, terminalEnvArg, type AdapterContext, type FocusResult, type FocusTarget, type PermissionHint } from '../../contracts/index.js';
import { identifyTerminal } from '../identify.js';
import { argvEnvPairs, envPrefixedArgv, findProgram, spawnWindow } from '../launch.js';
import { LINUX_WINDOW_CELLS } from '../linux-open.js';
import { hubWindowSize, macDefaultUsable, openMacApp } from '../mac-open.js';
import { failed, type ChainTarget, type DuckyWindowAdapter } from '../types.js';

const MAC_KITTEN = '/Applications/kitty.app/Contents/MacOS/kitten';
const MAC_KITTY = '/Applications/kitty.app/Contents/MacOS/kitty';

/** `KITTY_LISTEN_ON` when it is a socket address kitten may be pointed at. */
export function kittySocket(env: FocusTarget['env']): string | undefined {
  const v = terminalEnvArg(env, 'KITTY_LISTEN_ON');
  return v !== undefined && /^(?:unix|tcp):\S+$/.test(v) ? v : undefined;
}

/** How to turn on what the adapter needs. */
export const KITTY_REMOTE_HINT: PermissionHint = Object.freeze({
  app: 'kitty',
  message: 'kitty remote control is off, so Shellduck can only bring kitty forward, not the exact window.',
  fix: 'Add "allow_remote_control socket-only" and "listen_on unix:/tmp/kitty" to kitty.conf, then restart kitty.',
});

/** The kitty adapter. */
export function createKittyAdapter(): DuckyWindowAdapter {
  const kitten = (ctx: AdapterContext) => findProgram(ctx, ['kitten', ...(ctx.platform === 'darwin' ? [MAC_KITTEN] : [])]);

  const focus = async (target: FocusTarget, ctx: AdapterContext): Promise<FocusResult> => {
    const socket = kittySocket(target.env);
    const windowId = terminalEnvArg(target.env, 'KITTY_WINDOW_ID');
    if (socket === undefined) return failed('kitty remote control is not enabled for this window', KITTY_REMOTE_HINT);
    if (windowId === undefined) return failed('no kitty window id');
    const program = await kitten(ctx);
    if (program === undefined) return failed('kitten is not on PATH');
    const r = await ctx.runner.run([program, '@', '--to', socket, 'focus-window', '--match', `id:${windowId}`], { timeoutMs: 3_000, cleanEnv: true });
    if (r.code !== 0 || r.timedOut) {
      const text = `${r.stderr} ${r.stdout}`.toLowerCase();
      if (/remote control|not allowed|permission/.test(text)) return failed('kitty refused remote control', KITTY_REMOTE_HINT);
      if (/no matching/.test(text)) return failed(`kitty window ${windowId} is gone`);
      return failed(r.timedOut ? 'kitty did not answer' : 'kitten @ focus-window failed');
    }
    const kittyPid = terminalEnvArg(target.env, 'KITTY_PID');
    const wayland = ctx.platform !== 'darwin' && ctx.env.WAYLAND_DISPLAY !== undefined;
    const next: ChainTarget = { ...target, urgent: true, ...(target.emulatorPid === undefined && kittyPid !== undefined ? { emulatorPid: Number(kittyPid) } : {}) };
    return {
      ok: true,
      precision: 'exact',
      detail: `focused kitty window ${windowId}`,
      stop: !wayland,
      ...(wayland ? { next } : {}),
      resolved: { kind: 'kitty', id: windowId, precision: 'exact', adapter: 'kitty' },
    };
  };

  return {
    id: 'kitty',
    label: 'kitty (remote control)',
    layer: 'terminal',
    order: 40,
    platforms: ['darwin', 'linux', 'freebsd', 'openbsd', 'netbsd'],
    promises: 'exact',
    defaultOpen: { order: 45, usable: async (ctx) => (ctx.platform === 'darwin' ? macDefaultUsable(ctx, 'kitty', ['kitty', MAC_KITTY]) : (await ctx.runner.which('kitty')) !== undefined) },
    async detect(ctx) {
      if ((await kitten(ctx)) === undefined) return { available: false, reason: 'kitty is not installed' };
      return kittySocket(ctx.env) === undefined && identifyTerminal(ctx.env) === 'kitty' ? { available: true, reason: 'remote control is off in this kitty' } : { available: true };
    },
    matches: (target) => identifyTerminal(target.env) === 'kitty',
    focusTarget: (target, ctx) => focus(target, ctx),
    focusSelf: (self, ctx) => focus(self, ctx),
    async openWindow(spec, ctx) {
      const socket = kittySocket(spec.invoking);
      const program = await kitten(ctx);
      if (socket !== undefined && program !== undefined) {
        const env = argvEnvPairs(spec).flatMap((pair) => ['--env', pair]);
        const r = await ctx.runner.run(
          [program, '@', '--to', socket, 'launch', '--type=os-window', '--os-window-title', spec.title, '--os-window-class', spec.appId || HUB_APP_ID, '--cwd', spec.cwd, ...env, ...spec.argv],
          { timeoutMs: 5_000, cleanEnv: true },
        );
        if (r.code === 0 && !r.timedOut) {
          // `launch` prints the new window's id; it takes no size, so the window is resized after.
          const id = /^\d{1,9}$/.exec(r.stdout.trim())?.[0];
          if (ctx.platform === 'darwin' && id !== undefined) {
            const { columns, rows } = await hubWindowSize(ctx);
            await ctx.runner.run([program, '@', '--to', socket, 'resize-os-window', '--match', `id:${id}`, '--unit', 'cells', '--width', String(columns), '--height', String(rows)], { timeoutMs: 3_000, cleanEnv: true });
          }
          return { ok: true, detail: 'new kitty OS window (remote control)' };
        }
      }
      const kitty = await findProgram(ctx, ['kitty', ...(ctx.platform === 'darwin' ? [MAC_KITTY] : [])]);
      if (ctx.platform === 'darwin') {
        const { columns, rows } = await hubWindowSize(ctx);
        // Sizes in cells: sw.kovidgoyal.net/kitty/conf/#opt-kitty.remember_window_size
        // This process is the hub's own: it goes with its window instead of staying in the Dock without one.
        const size = ['-o', 'macos_quit_when_last_window_closed=yes', '-o', 'remember_window_size=no', '-o', `initial_window_width=${columns}c`, '-o', `initial_window_height=${rows}c`];
        return openMacApp(ctx, 'kitty', ['--title', spec.title, '--directory', spec.cwd, ...size, ...envPrefixedArgv(spec)], spec, kitty);
      }
      if (kitty === undefined) return { ok: false, detail: 'kitty is not installed' };
      const cells = ctx.platform === 'win32' ? [] : ['-o', 'remember_window_size=no', '-o', `initial_window_width=${LINUX_WINDOW_CELLS.columns}c`, '-o', `initial_window_height=${LINUX_WINDOW_CELLS.rows}c`];
      return spawnWindow(ctx, [kitty, '--title', spec.title, '--class', spec.appId || HUB_APP_ID, '--directory', spec.cwd, ...cells, ...spec.argv], spec, 'new kitty process');
    },
  };
}

