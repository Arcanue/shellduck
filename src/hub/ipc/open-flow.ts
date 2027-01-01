/**
 * The driver of `sudocade open`: it performs the effects of the pure state machine in
 * contracts/open.ts (`openTransition`) and feeds their outcomes back, until `finish`.
 *
 * Effects and how they are performed:
 * - connect: `connectHubAt` (directory check + timed connect, falling back to the endpoint
 *   `run/hub.json` names); the connection is kept for the request;
 * - request / restart: `requestAuthorized` (token read fresh from `run/hub.json`, retried while a
 *   hub that just bound has not written it yet); before a restart, `deps.prepareRestart` rewrites the
 *   launcher so the hub comes back as this version;
 * - claim: the launch claim (`deps.claim`). After winning it, the endpoint is probed once more: a
 *   hub that bound in between (another launcher's window, a restart) means "do not open a second
 *   window", reported as `claim-lost` so the flow waits for that hub instead;
 * - release-claim: `deps.release` (only if this process holds the claim);
 * - open-window: `deps.openWindow` (the window adapters, injected);
 * - sleep, run-here: `deps.sleep`, `deps.runHere`. A claim this client holds stays held while the
 *   hub runs here: the hub clears it once its endpoint is bound (server.ts), so another `sudocade open`
 *   in between waits for this hub instead of launching a second one.
 * Whatever happens, the claim is released (if still this process's) and the connection closed
 * before the result returns.
 */

import type { SudocadePaths } from '../contracts/home.js';
import { IPC_TIMEOUTS, type FocusReply } from '../contracts/ipc.js';
import { initialOpenState, openTransition, type OpenArgs, type OpenContext, type OpenEffect, type OpenEvent, type OpenResult, type OpenState } from '../contracts/open.js';
import { cleanUntrustedText } from '../contracts/text.js';
import type { ClaimOutcome, DirOwner } from '../home/index.js';
import { connectHubAt, requestAuthorized, type HubCall, type HubConnection } from './client.js';

/** The outcome of opening a window. */
export type WindowOpened = { readonly ok: true; readonly adapter: string } | { readonly ok: false; readonly reason: string };

/** What the driver needs (the command wires the real ones; tests pass fakes for the effects). */
export interface OpenFlowDeps {
  readonly paths: Pick<SudocadePaths, 'endpoint' | 'hubInfo'>;
  readonly owner: DirOwner;
  /** This client's package version. */
  readonly version: string;
  /** stdin and stdout are TTYs (contracts/open.ts OpenContext.interactive). */
  readonly interactive: boolean;
  /** Running over SSH (`isRemoteSession`). */
  readonly remote: boolean;
  /**
   * The line to print instead of running the hub here, when this terminal is a TTY that cannot show
   * it (TERM=dumb; contracts/open.ts `fullTerminalProblem`).
   */
  readonly hereRefused?: string;
  /** How long a new window gets to bind the endpoint (contracts/open.ts OpenContext.windowWaitMs). */
  readonly windowWaitMs?: number;
  /** Epoch ms. */
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Takes the launch claim. */
  claim(): Promise<ClaimOutcome>;
  /** Gives it back. */
  release(): Promise<void>;
  /** Opens a hub window through the window adapters. */
  openWindow(): Promise<WindowOpened>;
  /** Runs the hub in this terminal; resolves to its exit status. */
  runHere(): Promise<number>;
  /**
   * Right before an older hub is asked to restart: rewrite the launcher for this sudocade, so the hub
   * that comes back is this version (its failures are ignored: the restart then brings the old one).
   */
  prepareRestart?(): Promise<void>;
  /** How long to retry a missing token (default 1 s). */
  readonly tokenWaitMs?: number;
  readonly log?: (message: string) => void;
}

/** Runs `sudocade open` to its end. Never throws. */
export async function runOpenFlow(args: OpenArgs, deps: OpenFlowDeps): Promise<OpenResult> {
  let state: OpenState = initialOpenState();
  let event: OpenEvent = { type: 'start' };
  let conn: HubConnection | undefined;
  let claimed = false;
  const log = deps.log ?? (() => undefined);

  const context = (): OpenContext => ({
    args,
    clientVersion: deps.version,
    now: deps.now(),
    interactive: deps.interactive,
    ...(deps.remote ? { remote: true } : {}),
    ...(deps.hereRefused !== undefined ? { hereRefused: deps.hereRefused } : {}),
    ...(deps.windowWaitMs !== undefined ? { windowWaitMs: deps.windowWaitMs } : {}),
  });

  const release = async (): Promise<void> => {
    if (!claimed) return;
    claimed = false;
    await deps.release().catch(() => undefined);
  };

  const dropConnection = (): void => {
    conn?.close();
    conn = undefined;
  };

  const connect = (timeoutMs: number) => connectHubAt(deps.paths, deps.owner, timeoutMs);

  const authorized = { paths: deps.paths, connect: () => connect(IPC_TIMEOUTS.connectMs), ...(deps.tokenWaitMs !== undefined ? { tokenWaitMs: deps.tokenWaitMs } : {}) };

  const replyEvent = (call: HubCall<'focus'> | HubCall<'open'>): OpenEvent => {
    if (call.kind === 'ok') return { type: 'reply', reply: call.result as FocusReply };
    if (call.kind === 'unreachable') return { type: 'reply-error', code: 'closed', message: 'the hub went away' };
    return { type: 'reply-error', code: call.code, message: cleanUntrustedText(call.message, 160) };
  };

  const perform = async (effect: Exclude<OpenEffect, { do: 'finish' } | { do: 'release-claim' }>): Promise<OpenEvent> => {
    switch (effect.do) {
      case 'connect': {
        dropConnection();
        const r = await connect(effect.timeoutMs);
        if (!r.ok) return { type: 'connect-failed', reason: r.reason };
        conn = r.connection;
        return { type: 'connected' };
      }
      case 'request': {
        const session = args.session !== undefined ? { session: args.session } : {};
        const opts = { ...authorized, timeoutMs: effect.timeoutMs, ...(conn !== undefined ? { connection: conn } : {}) };
        if (effect.op === 'open' && args.game !== undefined) {
          const r = await requestAuthorized('open', { game: args.game, from: args.from, ...session }, opts);
          conn = r.connection;
          return replyEvent(r.call);
        }
        const r = await requestAuthorized('focus', { from: args.from, ...session }, opts);
        conn = r.connection;
        return replyEvent(r.call);
      }
      case 'restart': {
        try {
          await deps.prepareRestart?.();
        } catch (error) {
          log(`open: could not refresh the launcher before the restart (${error instanceof Error ? error.message : String(error)})`);
        }
        const r = await requestAuthorized('restart', { reason: 'upgrade', clientVersion: deps.version }, { ...authorized, timeoutMs: effect.timeoutMs, ...(conn !== undefined ? { connection: conn } : {}) });
        r.connection?.close();
        conn = undefined;
        if (r.call.kind === 'ok') return { type: 'restarting' };
        if (r.call.kind === 'unreachable') return { type: 'reply-error', code: 'closed', message: 'the hub went away' };
        return { type: 'reply-error', code: r.call.code, message: cleanUntrustedText(r.call.message, 160) };
      }
      case 'claim': {
        const outcome = await deps.claim();
        if (!outcome.won && outcome.reason === 'held') return { type: 'claim-lost' };
        if (outcome.won) claimed = true;
        // Could not take a claim at all (an unwritable run/): go on without one; the hub's own
        // bind still keeps a second hub out.
        else log(`open: launch claim failed (${outcome.detail}); continuing without it`);
        const probe = await connect(IPC_TIMEOUTS.connectMs);
        if (probe.ok) {
          probe.connection.close();
          await release();
          return { type: 'claim-lost' };
        }
        return { type: 'claim-won' };
      }
      case 'open-window': {
        try {
          const r = await deps.openWindow();
          return r.ok ? { type: 'window-opened', adapter: cleanUntrustedText(r.adapter, 64) || 'unknown' } : { type: 'window-failed', reason: cleanUntrustedText(r.reason, 80) || 'failed' };
        } catch (error) {
          return { type: 'window-failed', reason: error instanceof Error ? cleanUntrustedText(error.name, 40) : 'error' };
        }
      }
      case 'sleep':
        await deps.sleep(effect.ms);
        return { type: 'slept' };
      case 'run-here': {
        dropConnection();
        try {
          return { type: 'here-exited', code: await deps.runHere() };
        } catch {
          return { type: 'here-exited', code: 1 };
        }
      }
    }
  };

  try {
    for (let guard = 0; guard < 100_000; guard++) {
      const step = openTransition(state, event, context());
      state = step.state;
      let next: OpenEvent | undefined;
      for (const effect of step.effects) {
        if (effect.do === 'finish') return effect.result;
        if (effect.do === 'release-claim') {
          await release();
          continue;
        }
        next = await perform(effect);
      }
      if (next === undefined) break;
      event = next;
    }
    return { outcome: 'failed', exitCode: 1, message: 'Sudocade: internal error (the open flow stopped).', steps: 'steps' in state ? state.steps : [] };
  } finally {
    dropConnection();
    await release();
  }
}
