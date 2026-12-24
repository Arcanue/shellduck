/**
 * tmux as the first rung (research 07 §6.3 step 0): select the session's window and pane, switch an
 * attached client to it when none shows it, then hand the rest of the chain the client's tty and
 * terminal (`FocusResult.next`), so the terminal layer raises the window that displays the pane.
 *
 * Inside tmux, the pane's own terminal variables were inherited from whatever started the tmux
 * server; `next` replaces them with what tmux reports about its client (`client_termtype`, the
 * XTVERSION reply, on tmux ≥ 3.3; else `client_termname`), and the emulator found above the client.
 * The pane id comes from the record, so it goes through `terminalEnvArg` (`%<digits>` only), and the
 * socket path from `$TMUX` must be absolute and harmless before it is passed with `-S`.
 */

import { isSafeArgValue, isSafeTtyPath, terminalEnvArg, type AdapterContext, type FocusResult, type FocusTarget } from '../../contracts/index.js';
import { envForTerminal, identifyTmuxClient, type TerminalId } from '../identify.js';
import { ancestorsOf, findEmulator, processTable } from '../procinfo.js';
import { failed, type ChainTarget, type DuckyWindowAdapter } from '../types.js';

const TMUX_TIMEOUT_MS = 2_000;
const FIELD_SEP = '\u001f';

/** The server socket from `$TMUX` (`/tmp/tmux-501/default,1234,0`), when safe to pass. */
export function tmuxSocket(tmuxEnv: string | undefined): string | undefined {
  if (tmuxEnv === undefined) return undefined;
  const path = tmuxEnv.split(',')[0] ?? '';
  return path.startsWith('/') && isSafeArgValue(path, 1024) ? path : undefined;
}

/** One attached tmux client. */
export interface TmuxClient {
  readonly tty: string;
  readonly pid: number;
  readonly sessionId: string;
  readonly activity: number;
  readonly termname: string;
  readonly termtype: string;
}

/** `list-clients -F` format (unit separator between fields). */
export const TMUX_CLIENT_FORMAT = ['#{client_tty}', '#{client_pid}', '#{session_id}', '#{client_activity}', '#{client_termname}', '#{client_termtype}'].join(FIELD_SEP);

/** Parses `list-clients` output in TMUX_CLIENT_FORMAT. */
export function parseTmuxClients(stdout: string): TmuxClient[] {
  const out: TmuxClient[] = [];
  for (const line of stdout.split('\n')) {
    const [tty, pid, sessionId, activity, termname, termtype] = line.split(FIELD_SEP);
    if (tty === undefined || !isSafeTtyPath(tty) || !/^\d+$/.test(pid ?? '') || !/^\$\d+$/.test(sessionId ?? '')) continue;
    out.push({ tty, pid: Number(pid), sessionId: sessionId!, activity: Number(activity) || 0, termname: termname ?? '', termtype: termtype ?? '' });
  }
  return out;
}

/** The tmux adapter. */
export function createTmuxAdapter(): DuckyWindowAdapter {
  const tmux = (ctx: AdapterContext, socket: string, args: readonly string[]) =>
    ctx.runner.run(['tmux', '-S', socket, ...args], { timeoutMs: TMUX_TIMEOUT_MS, cleanEnv: true });

  const select = async (target: FocusTarget, ctx: AdapterContext): Promise<FocusResult> => {
    const pane = terminalEnvArg(target.env, 'TMUX_PANE');
    const socket = tmuxSocket(target.env.TMUX);
    if (pane === undefined || socket === undefined) return failed('no usable tmux pane or socket');

    const info = await tmux(ctx, socket, ['display-message', '-p', '-t', pane, '#{session_id}']);
    const sessionId = info.code === 0 ? info.stdout.trim() : '';
    if (!/^\$\d+$/.test(sessionId)) return failed(info.code === 0 ? 'tmux did not name the pane\'s session' : `tmux pane ${pane} is gone`);

    const clientsOut = await tmux(ctx, socket, ['list-clients', '-F', TMUX_CLIENT_FORMAT]);
    const clients = clientsOut.code === 0 ? parseTmuxClients(clientsOut.stdout) : [];
    if (clients.length === 0) return failed('no tmux client is attached');
    const byActivity = [...clients].sort((a, b) => b.activity - a.activity);
    const showing = byActivity.find((c) => c.sessionId === sessionId);
    const client = showing ?? byActivity[0]!;

    const args = ['select-window', '-t', pane, ';', 'select-pane', '-t', pane];
    if (showing === undefined) args.push(';', 'switch-client', '-c', client.tty, '-t', pane);
    const r = await tmux(ctx, socket, args);
    if (r.code !== 0) return failed(`tmux could not select ${pane}`);

    const terminal: TerminalId | undefined = identifyTmuxClient(client.termname, client.termtype);
    const table = await processTable(ctx);
    const emulator = table === undefined ? undefined : findEmulator(table, client.pid, ctx.platform);
    const named = terminal ?? emulator?.terminal;
    // Keep the display variables; drop the stale window ids inherited through the tmux server.
    const env = {
      ...(target.env.DISPLAY !== undefined ? { DISPLAY: target.env.DISPLAY } : {}),
      ...(target.env.WAYLAND_DISPLAY !== undefined ? { WAYLAND_DISPLAY: target.env.WAYLAND_DISPLAY } : {}),
      ...(target.env.HYPRLAND_INSTANCE_SIGNATURE !== undefined ? { HYPRLAND_INSTANCE_SIGNATURE: target.env.HYPRLAND_INSTANCE_SIGNATURE } : {}),
      ...(client.termname !== '' ? { TERM: client.termname } : {}),
      ...(named !== undefined ? envForTerminal(named, terminal === undefined || terminal === emulator?.terminal ? emulator?.bundleId : undefined) : {}),
    };
    const next: { -readonly [K in keyof ChainTarget]: ChainTarget[K] } = { ...(target as ChainTarget), tty: client.tty, env };
    delete next.emulatorPid;
    delete next.target;
    delete next.ancestorPids;
    if (emulator !== undefined) next.emulatorPid = emulator.pid;
    else if (table !== undefined && ctx.platform !== 'darwin') next.ancestorPids = ancestorsOf(table, client.pid);
    return {
      ok: true,
      precision: 'exact',
      stop: false,
      detail: `selected tmux pane ${pane}${showing === undefined ? ` and switched client ${client.tty}` : ''}`,
      next,
      resolved: { kind: 'tmux', id: pane, precision: 'exact', adapter: 'tmux' },
    };
  };

  return {
    id: 'tmux',
    label: 'tmux',
    layer: 'multiplexer',
    order: 10,
    platforms: ['darwin', 'linux', 'freebsd', 'openbsd', 'netbsd'],
    promises: 'exact',
    async detect(ctx) {
      const path = await ctx.runner.which('tmux');
      return path === undefined ? { available: false, reason: 'tmux is not installed' } : { available: true };
    },
    matches: (target) => terminalEnvArg(target.env, 'TMUX_PANE') !== undefined && tmuxSocket(target.env.TMUX) !== undefined,
    focusTarget: (target, ctx) => select(target, ctx),
    focusSelf: (self, ctx) => select(self, ctx),
  };
}
