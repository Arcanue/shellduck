/**
 * `sudocade open`: what `/play` (Claude), `!sudocade` (Codex) and a bare `sudocade` run (synthesis §3.1,
 * research 07 §6.1, DECISIONS.md O2 and D3).
 *
 *   1. Connect to the hub endpoint (150 ms). If a hub answers, send `focus` (or `open` with a game):
 *      the hub raises its own window and reports how precisely. If the hub runs an older package and
 *      no game is live, ask it to `restart` first (it comes back in the same window).
 *   2. No hub: take the launch claim (home.ts `LaunchClaim`). Losing it means another `sudocade open` is
 *      opening a window right now: wait for its socket instead of opening a second one, and try the
 *      claim again on every poll that finds no hub (the other one may have given up and released
 *      it, or died: then this client opens the window, within one poll).
 *   3. Open a window through the window adapters (`hub.terminal` setting → the invoking terminal → …,
 *      research 07 §6.2). The window runs `<home>/bin/sudocade-hub hub --window`.
 *   4. Poll the endpoint every 100 ms for up to 8 s, then send the request.
 *   5. Still nothing (or no adapter could open a window): run the hub in this terminal, the way
 *      `--here` does from the start, but only when this process has a terminal
 *      (`OpenContext.interactive`) that can show it (`OpenContext.hereRefused`: not TERM=dumb). `!sudocade`
 *      in Codex captures output without a TTY and the Claude mod runs `sudocade open` detached with no
 *      stdio, so for them the flow fails with one line instead. Over SSH (`OpenContext.remote`) no
 *      window can reach the user's screen: the hub runs here straight away (or fails without a
 *      terminal). The launch claim stays held while the hub starts here (the hub clears it once its
 *      endpoint is bound), so a second `sudocade open` in that gap waits for it instead of launching.
 *      A hub that finds another one already answering hands it the request and exits
 *      HUB_DUPLICATE_EXIT_CODE: that is reported as "open in another window", not "closed".
 *   6. Print at most one short line (or one JSON object with `--json`). Agent callers (`--from claude`
 *      or `codex`) get fixed wording only: what they print lands in the model's context, so it never
 *      quotes session titles, window titles or directions (zero-token rule: a few tokens of trace,
 *      never untrusted text).
 *
 * The flow is a pure state machine (`openTransition`) so every path is unit-tested; the ipc builder
 * writes the driver that performs its effects (connect, send, claim, open a window, sleep, run here)
 * and feeds their outcomes back as events.
 */

import { compareVersions, HUB_DUPLICATE_EXIT_CODE, IPC_TIMEOUTS, isOpenSource, type FocusReply, type IpcErrorCode, type OpenSource } from './ipc.js';
import { LAUNCH_CLAIM_GRACE_MS } from './home.js';
import { isSafeSessionId } from './sessions.js';
import { cleanUntrustedText } from './text.js';
import type { Precision } from './windows.js';

/** Options of `sudocade open` (and of a bare `sudocade`). */
export interface OpenArgs {
  /** Who is asking: `--from claude|codex|shell` (default: inferred from the environment). */
  readonly from: OpenSource;
  /** The asking agent session (`--session <id>`), so the hub can come back to it. */
  readonly session?: string;
  /** Start or resume this game (`--game <id>`, or a bare positional id). */
  readonly game?: string;
  /** Run the hub in this terminal instead of opening a window (`--here`). */
  readonly here: boolean;
  /** Print one JSON object (OpenResult) instead of a line (`--json`). */
  readonly json: boolean;
}

/** Timing of the flow. */
export const OPEN_TIMINGS = Object.freeze({
  connectMs: IPC_TIMEOUTS.connectMs,
  focusMs: IPC_TIMEOUTS.focusMs,
  pollMs: 100,
  /** How long a launched (or someone else's) window gets to bind the endpoint. */
  windowWaitMs: 8_000,
  /** The same on Windows: starting a terminal, cmd.exe and Node has taken 15 s on a busy machine. */
  winWindowWaitMs: 20_000,
  /** How long a restarting hub gets to come back. */
  restartWaitMs: 5_000,
  claimGraceMs: LAUNCH_CLAIM_GRACE_MS,
});

/** The outcome of `parseOpenArgs`. */
export type OpenArgsParse = { readonly ok: true; readonly args: OpenArgs } | { readonly ok: false; readonly message: string };

/** Usage line for errors. */
export const OPEN_USAGE = 'Usage: sudocade open [game] [--game <id>] [--from claude|codex|shell] [--session <id>] [--here] [--json]';

const GAME_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/**
 * Infers who is asking from the environment: Codex sets CODEX_THREAD_ID for `!` commands (research
 * 06 §3.2); Claude Code sets CLAUDECODE=1 for commands it runs (the session id, when present, is in
 * CLAUDE_CODE_SESSION_ID). Anything else is a plain shell.
 */
export function inferOpenSource(env: Readonly<Record<string, string | undefined>>): { readonly from: OpenSource; readonly session?: string } {
  const codex = env.CODEX_THREAD_ID;
  if (codex !== undefined && codex !== '') return isSafeSessionId(codex) ? { from: 'codex', session: codex } : { from: 'codex' };
  if (env.CLAUDECODE === '1') {
    const id = env.CLAUDE_CODE_SESSION_ID;
    return id !== undefined && isSafeSessionId(id) ? { from: 'claude', session: id } : { from: 'claude' };
  }
  return { from: 'shell' };
}

/** Parses `sudocade open` arguments; explicit flags override what the environment says. */
export function parseOpenArgs(argv: readonly string[], env: Readonly<Record<string, string | undefined>> = {}): OpenArgsParse {
  const inferred = inferOpenSource(env);
  let from: OpenSource = inferred.from;
  let session = inferred.session;
  let sessionGiven = false;
  let game: string | undefined;
  let here = false;
  let json = false;
  const value = (i: number, flag: string): string | { error: string } => {
    const v = argv[i + 1];
    return v === undefined || v.startsWith('--') ? { error: `${flag} needs a value. ${OPEN_USAGE}` } : v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const [flag, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    const take = (): string | { error: string } => (inline !== undefined ? inline : value(i++, flag));
    switch (flag) {
      case '--here':
        here = true;
        break;
      case '--json':
        json = true;
        break;
      case '--from': {
        const v = take();
        if (typeof v !== 'string') return { ok: false, message: v.error };
        if (!isOpenSource(v)) return { ok: false, message: `--from must be claude, codex or shell. ${OPEN_USAGE}` };
        // An inferred session belongs to the inferred agent; an explicit --session always stays.
        if (v !== from && !sessionGiven) session = undefined;
        from = v;
        break;
      }
      case '--session': {
        const v = take();
        if (typeof v !== 'string') return { ok: false, message: v.error };
        sessionGiven = true;
        // Claude passes an empty id when it has none; treat that as "no session".
        if (v === '') {
          session = undefined;
          break;
        }
        if (!isSafeSessionId(v)) return { ok: false, message: `"${v.slice(0, 40)}" is not a session id. ${OPEN_USAGE}` };
        session = v;
        break;
      }
      case '--game': {
        const v = take();
        if (typeof v !== 'string') return { ok: false, message: v.error };
        if (v !== '') game = v;
        break;
      }
      default:
        if (a.startsWith('-')) return { ok: false, message: `Unknown option ${a} for open. ${OPEN_USAGE}` };
        if (game !== undefined) return { ok: false, message: `Unexpected argument "${a}". ${OPEN_USAGE}` };
        game = a;
    }
  }
  if (game !== undefined && (!GAME_ID.test(game) || game.length > 32)) return { ok: false, message: `"${game.slice(0, 40)}" is not a game id. ${OPEN_USAGE}` };
  return {
    ok: true,
    args: { from, here, json, ...(session !== undefined ? { session } : {}), ...(game !== undefined ? { game } : {}) },
  };
}

// ─── The state machine ───────────────────────────────────────────────────────────────────────────

/** How the open ended. */
export type OpenOutcome =
  /** A running hub raised its window. */
  | 'focused'
  /** A new hub window opened and answered. */
  | 'launched'
  /** The hub ran (and has now exited) in this terminal. */
  | 'ran-here'
  | 'failed';

/** What `sudocade open --json` prints, and what the driver returns. */
export interface OpenResult {
  readonly outcome: OpenOutcome;
  /** The process exit code (the inline hub's own code after 'ran-here'). */
  readonly exitCode: number;
  /** One line for the user. */
  readonly message: string;
  readonly precision?: Precision;
  readonly hubVersion?: string;
  /** The hub is older than this client and could not restart now (a game is live). */
  readonly hubOutdated?: boolean;
  /** Directions from the hub when it could not raise its window precisely. */
  readonly directions?: string;
  /** The steps taken, for `--json` and debugging ('connect', 'claim', 'window:ghostty-mac', …). */
  readonly steps: readonly string[];
}

/**
 * Why a connect failed: no endpoint (ENOENT), a stale one (ECONNREFUSED: a socket left by a killed
 * hub; clients never remove it, the next hub does under its bind lock), no answer in time (a hung
 * hub), or not ours (EACCES, or a socket directory owned by someone else or replaced by a symlink).
 */
export type ConnectFailure = 'absent' | 'refused' | 'timeout' | 'denied';

/** What the wait phase waits for (see OpenState 'wait'). */
export type WaitReason = 'launched' | 'other-launcher' | 'restart' | 'closing';

/** Where the flow is. */
export type OpenState =
  | { readonly phase: 'connect'; readonly steps: readonly string[] }
  | {
      readonly phase: 'request';
      readonly steps: readonly string[];
      readonly launched: boolean;
      readonly noRestart: boolean;
      /** Sent while waiting for a closing hub: another 'shutting-down' waits on until this deadline, not a fresh one. */
      readonly closingDeadline?: number;
    }
  | { readonly phase: 'restart'; readonly steps: readonly string[]; readonly launched: boolean }
  | {
      readonly phase: 'claim';
      readonly steps: readonly string[];
      /** A retry while waiting for another launcher: losing again waits on until this deadline. */
      readonly deadline?: number;
    }
  | { readonly phase: 'window'; readonly steps: readonly string[] }
  | {
      readonly phase: 'wait';
      readonly steps: readonly string[];
      /**
       * What is awaited: the window this client opened, another client's window, a restarting
       * hub, or a closing hub (once it is gone, this client launches a new one).
       */
      readonly reason: WaitReason;
      readonly deadline: number;
      /** A connect is in flight (the next event is its outcome) rather than a sleep. */
      readonly connecting: boolean;
    }
  | { readonly phase: 'here'; readonly steps: readonly string[] }
  | { readonly phase: 'done'; readonly result: OpenResult };

/** An outcome the driver reports back. Each effect produces exactly one (see OpenEffect). */
export type OpenEvent =
  | { readonly type: 'start' }
  | { readonly type: 'connected' }
  | { readonly type: 'connect-failed'; readonly reason: ConnectFailure }
  | { readonly type: 'reply'; readonly reply: FocusReply }
  | { readonly type: 'reply-error'; readonly code: IpcErrorCode | 'timeout' | 'closed'; readonly message: string }
  | { readonly type: 'restarting' }
  | { readonly type: 'claim-won' }
  | { readonly type: 'claim-lost' }
  | { readonly type: 'window-opened'; readonly adapter: string }
  | { readonly type: 'window-failed'; readonly reason: string }
  | { readonly type: 'slept' }
  | { readonly type: 'here-exited'; readonly code: number };

/**
 * What the driver does next. A transition returns zero or more `release-claim` effects (no outcome)
 * followed by exactly one effect whose outcome is the next event, or by `finish`:
 * - connect → 'connected' | 'connect-failed'
 * - request → 'reply' | 'reply-error' (sends `open` when args.game is set, else `focus`)
 * - restart → 'restarting' (ok) | 'reply-error'
 * - claim → 'claim-won' | 'claim-lost'
 * - open-window → 'window-opened' | 'window-failed' (runs the adapters' openWindow in order)
 * - sleep → 'slept'
 * - run-here → 'here-exited' (runs `sudocade hub` inline, then reports its exit code)
 */
export type OpenEffect =
  | { readonly do: 'connect'; readonly timeoutMs: number }
  | { readonly do: 'request'; readonly op: 'focus' | 'open'; readonly timeoutMs: number }
  | { readonly do: 'restart'; readonly timeoutMs: number }
  | { readonly do: 'claim' }
  | { readonly do: 'release-claim' }
  | { readonly do: 'open-window' }
  | { readonly do: 'sleep'; readonly ms: number }
  | { readonly do: 'run-here' }
  | { readonly do: 'finish'; readonly result: OpenResult };

/** Inputs every transition sees. */
export interface OpenContext {
  readonly args: OpenArgs;
  /** This client's package version. */
  readonly clientVersion: string;
  /** Epoch ms now. */
  readonly now: number;
  /**
   * stdin and stdout are both TTYs, so the hub can run here. False for Codex `!sudocade` (output
   * captured), the Claude mod (detached, no stdio) and pipes: then the flow never runs the hub inline.
   */
  readonly interactive: boolean;
  /** The client runs over SSH (`isRemoteSession`): skip opening a window and run here. */
  readonly remote?: boolean;
  /**
   * Set when this terminal is a TTY that still cannot show the hub (TERM=dumb: an Emacs shell, an
   * IDE console): the one line printed instead of running the hub here (`fullTerminalProblem`).
   */
  readonly hereRefused?: string;
  /** How long a new window gets to bind the endpoint (default `OPEN_TIMINGS.windowWaitMs`). */
  readonly windowWaitMs?: number;
}

/**
 * Why a terminal that is a TTY still cannot show the hub (the engine's terminal layer stays passive
 * there: no probe, no modes, engine/term `passiveReason`): TERM=dumb (an Emacs shell, an IDE
 * console) or CI.
 */
export type TerminalRefusal = 'dumb' | 'ci';

/**
 * The one line `sudocade hub` and `sudocade open --here` print instead of starting the hub on a terminal
 * that cannot show it (DEC-22), or undefined when it can.
 */
export function fullTerminalProblem(reason: TerminalRefusal | undefined): string | undefined {
  if (reason === 'dumb') return 'Sudocade needs a full terminal (TERM=dumb). Try `sudocade list` or `sudocade status`.';
  if (reason === 'ci') return 'Sudocade needs an interactive terminal (CI is set). Try `sudocade list` or `sudocade status`.';
  return undefined;
}

/** True when `env` says this process runs over SSH with no local display to open a window on. */
export function isRemoteSession(env: Readonly<Record<string, string | undefined>>, platform: string): boolean {
  const set = (k: string): boolean => (env[k] ?? '') !== '';
  if (!set('SSH_CONNECTION') && !set('SSH_TTY') && !set('SSH_CLIENT')) return false;
  // Linux and other Unixes over SSH with X forwarding or a Wayland socket can still open a window.
  if (platform !== 'darwin' && platform !== 'win32') return !set('DISPLAY') && !set('WAYLAND_DISPLAY');
  return true;
}

/** The line printed when the hub could neither open a window nor run here. */
export const OPEN_NO_TERMINAL_MESSAGE = 'Sudocade: could not open a hub window. Run `sudocade` in a terminal, or check `sudocade doctor`.';

/** The line printed for `sudocade open --here` without a terminal to run the hub in. */
export const OPEN_HERE_NEEDS_TTY_MESSAGE = 'sudocade open --here needs a terminal (stdin and stdout must be a TTY).';

/** The line printed when the hub socket is not ours (owned by another user, or a symlink). */
export const OPEN_DENIED_MESSAGE = 'Sudocade: the hub socket belongs to someone else (permission denied). Run `sudocade doctor`.';

/** The note added when the hub is older than this client and a live game keeps it from restarting. */
export const OPEN_OUTDATED_NOTE = ' (The hub is older than this sudocade; it updates the next time you open Sudocade with no game running.)';

/** One step's output. */
export interface OpenStep {
  readonly state: OpenState;
  readonly effects: readonly OpenEffect[];
}

/** The state before 'start'. */
export function initialOpenState(): OpenState {
  return { phase: 'connect', steps: [] };
}

const done = (result: OpenResult): OpenStep => ({ state: { phase: 'done', result }, effects: [{ do: 'finish', result }] });

function finish(steps: readonly string[], outcome: OpenOutcome, exitCode: number, message: string, extra: Partial<OpenResult> = {}): OpenStep {
  return done({ outcome, exitCode, message, steps, ...extra });
}

function request(steps: readonly string[], ctx: OpenContext, launched: boolean, noRestart: boolean, closingDeadline?: number): OpenStep {
  const op = ctx.args.game !== undefined ? 'open' : 'focus';
  return {
    state: { phase: 'request', steps: [...steps, op], launched, noRestart, ...(closingDeadline !== undefined ? { closingDeadline } : {}) },
    effects: [{ do: 'request', op, timeoutMs: OPEN_TIMINGS.focusMs }],
  };
}

/**
 * Runs the hub here, or fails with one line when this process cannot show it. `holdsClaim`: this
 * client holds the launch claim. A failure gives it back at once; a run here keeps it until the hub
 * has bound its endpoint (the hub clears it then; the driver releases it when the run ends either
 * way), so a second `sudocade open` in that gap waits for this hub instead of launching another.
 */
function runHere(steps: readonly string[], why: string, holdsClaim: boolean, ctx: OpenContext): OpenStep {
  const refused = !ctx.interactive ? (ctx.args.here ? OPEN_HERE_NEEDS_TTY_MESSAGE : OPEN_NO_TERMINAL_MESSAGE) : ctx.hereRefused;
  if (refused !== undefined) {
    const result: OpenResult = { outcome: 'failed', exitCode: 1, message: refused, steps: [...steps, `no-terminal:${why}`] };
    const finishEffect: OpenEffect = { do: 'finish', result };
    return { state: { phase: 'done', result }, effects: holdsClaim ? [{ do: 'release-claim' }, finishEffect] : [finishEffect] };
  }
  return { state: { phase: 'here', steps: [...steps, `here:${why}`] }, effects: [{ do: 'run-here' }] };
}

function wait(steps: readonly string[], reason: WaitReason, ctx: Pick<OpenContext, 'now' | 'windowWaitMs'>, deadline?: number): OpenStep {
  const { now } = ctx;
  const ms = reason === 'restart' || reason === 'closing' ? OPEN_TIMINGS.restartWaitMs : (ctx.windowWaitMs ?? OPEN_TIMINGS.windowWaitMs);
  // Waiting on (the same deadline): no new step, so polling a hub that takes a while to close stays one line.
  const next = deadline !== undefined ? steps : [...steps, `wait:${reason}`];
  return { state: { phase: 'wait', steps: next, reason, deadline: deadline ?? now + ms, connecting: false }, effects: [{ do: 'sleep', ms: OPEN_TIMINGS.pollMs }] };
}

/**
 * The one line for a hub that answered. With a game: whether it is starting, or already there (and
 * paused, or running), by its title. Without: where the hub is. Agent callers get fixed wording
 * plus a game title from the hub's own catalog; directions (they quote window titles) only reach a
 * person at a shell.
 */
function replyMessage(reply: FocusReply, launched: boolean, args: OpenArgs): string {
  if (args.game !== undefined) {
    const title = cleanUntrustedText(reply.gameTitle ?? '', 40) || args.game;
    if (reply.started !== false) return `Sudocade: ${title} is starting in the hub window.`;
    const status = reply.game.gameId === args.game ? reply.game.status : undefined;
    return status === 'paused' ? `Sudocade: ${title} is paused in the hub window.` : status === 'running' ? `Sudocade: ${title} is running in the hub window.` : `Sudocade: ${title} is in the hub window.`;
  }
  if (launched) return 'Sudocade opened in a new window.';
  const poor = reply.precision === 'none' || reply.precision === 'app';
  const directions = poor && args.from === 'shell' && reply.directions !== undefined ? cleanUntrustedText(reply.directions, 160) : '';
  return directions !== '' ? `Sudocade is open in another window: ${directions}` : 'Sudocade is open in another window.';
}

/** The line for an error answer (`busy` says what the hub is busy with; nothing else is quoted). */
function errorMessage(code: IpcErrorCode | 'timeout' | 'closed', message: string): string {
  if (code === 'busy') {
    const why = cleanUntrustedText(message, 160).replace(/[.\s]+$/, '');
    return why !== '' ? `Sudocade is busy: ${why}.` : 'Sudocade is busy.';
  }
  if (code === 'timeout') return 'Sudocade: the hub did not answer in time. Close its window, or run `sudocade doctor`.';
  if (code === 'closed') return 'Sudocade: the hub closed the connection before it answered. Run `sudocade` again.';
  return `Sudocade: the hub refused the request (${code}: ${cleanUntrustedText(message, 120)}).`;
}

/**
 * Advances the flow by one event. Pure: the same state, event and context always give the same
 * step, so tests drive every path with scripted events.
 */
export function openTransition(state: OpenState, event: OpenEvent, ctx: OpenContext): OpenStep {
  const { args } = ctx;
  switch (state.phase) {
    case 'done':
      return { state, effects: [] };

    case 'connect':
      if (event.type === 'start') return { state: { phase: 'connect', steps: ['connect'] }, effects: [{ do: 'connect', timeoutMs: OPEN_TIMINGS.connectMs }] };
      if (event.type === 'connected') return request(state.steps, ctx, false, false);
      if (event.type === 'connect-failed') {
        if (event.reason === 'denied') return finish(state.steps, 'failed', 1, OPEN_DENIED_MESSAGE);
        // Something holds the endpoint but does not answer: a second hub could not bind it either.
        if (event.reason === 'timeout') return finish(state.steps, 'failed', 1, 'Sudocade: the hub is not answering. Close its window, or run `sudocade doctor`.');
        if (args.here) return runHere(state.steps, 'asked', false, ctx);
        if (ctx.remote === true) return runHere(state.steps, 'remote', false, ctx);
        return { state: { phase: 'claim', steps: [...state.steps, 'claim'] }, effects: [{ do: 'claim' }] };
      }
      return unexpected(state, event);

    case 'request':
      if (event.type === 'reply') {
        const reply = event.reply;
        const older = compareVersions(ctx.clientVersion, reply.hubVersion) > 0;
        if (older && !state.noRestart && reply.game.status === 'idle') {
          return { state: { phase: 'restart', steps: [...state.steps, 'restart'], launched: state.launched }, effects: [{ do: 'restart', timeoutMs: OPEN_TIMINGS.focusMs }] };
        }
        const base = {
          precision: reply.precision,
          hubVersion: reply.hubVersion,
          ...(older ? { hubOutdated: true } : {}),
          ...(reply.directions !== undefined ? { directions: reply.directions } : {}),
        };
        const note = older ? OPEN_OUTDATED_NOTE : '';
        return finish(state.steps, state.launched ? 'launched' : 'focused', 0, replyMessage(reply, state.launched, args) + note, base);
      }
      if (event.type === 'reply-error') {
        if (event.code === 'unknown-game') return finish(state.steps, 'failed', 1, `Sudocade: there is no game "${args.game ?? ''}". Run \`sudocade list\`.`);
        if (event.code === 'version-mismatch' && !state.noRestart) {
          return { state: { phase: 'restart', steps: [...state.steps, 'restart'], launched: state.launched }, effects: [{ do: 'restart', timeoutMs: OPEN_TIMINGS.focusMs }] };
        }
        if (event.code === 'shutting-down') return wait(state.steps, 'closing', ctx, state.closingDeadline);
        // The connection dropped before the answer: a hub that is closing ends its idle connections.
        // Wait for it to go and start a new one, as for 'shutting-down' (never for a hub this client
        // just launched: that one crashed, and launching again could loop).
        if (event.code === 'closed' && !state.launched) return wait(state.steps, 'closing', ctx, state.closingDeadline);
        return finish(state.steps, 'failed', 1, errorMessage(event.code, event.message));
      }
      return unexpected(state, event);

    case 'restart':
      if (event.type === 'restarting') return wait(state.steps, 'restart', ctx);
      if (event.type === 'reply-error') {
        // A game is live or the hub refused: focus it as it is and say the update waits.
        if (event.code === 'busy') return request(state.steps, ctx, state.launched, true);
        return finish(state.steps, 'failed', 1, `Sudocade: the hub could not restart (${event.code}: ${event.message}).`);
      }
      return unexpected(state, event);

    case 'claim':
      if (event.type === 'claim-won') return { state: { phase: 'window', steps: [...state.steps, 'window'] }, effects: [{ do: 'open-window' }] };
      // A retry keeps the first wait's deadline (and adds no step: polling stays one line).
      if (event.type === 'claim-lost') return wait(state.steps, 'other-launcher', ctx, state.deadline);
      return unexpected(state, event);

    case 'window':
      if (event.type === 'window-opened') return wait([...state.steps, `window:${event.adapter}`], 'launched', ctx);
      if (event.type === 'window-failed') return runHere([...state.steps, `window-failed:${event.reason}`], 'no-window', true, ctx);
      return unexpected(state, event);

    case 'wait':
      if (event.type === 'slept') {
        if (ctx.now >= state.deadline) {
          if (state.reason === 'restart') return finish(state.steps, 'failed', 1, 'Sudocade: the hub did not come back after restarting. Run `sudocade` again.');
          if (state.reason === 'closing') return finish(state.steps, 'failed', 1, 'Sudocade: the hub is still closing. Run `sudocade` again in a moment.');
          return runHere([...state.steps, 'timeout'], 'timeout', state.reason === 'launched', ctx);
        }
        return { state: { ...state, connecting: true }, effects: [{ do: 'connect', timeoutMs: OPEN_TIMINGS.connectMs }] };
      }
      if (event.type === 'connected') {
        const effects: OpenEffect[] = state.reason === 'launched' ? [{ do: 'release-claim' }] : [];
        const next = request(state.steps, ctx, state.reason === 'launched', state.reason === 'restart' || state.reason === 'closing', state.reason === 'closing' ? state.deadline : undefined);
        return { state: next.state, effects: [...effects, ...next.effects] };
      }
      if (event.type === 'connect-failed') {
        if (event.reason === 'denied') return finish(state.steps, 'failed', 1, OPEN_DENIED_MESSAGE);
        // The closing hub is gone: launch a fresh one.
        if (state.reason === 'closing' && event.reason !== 'timeout') return { state: { phase: 'claim', steps: [...state.steps, 'claim'] }, effects: [{ do: 'claim' }] };
        // Still no hub from the other launcher: try the claim again. It wins once that launcher has
        // given up (released it) or died, so this client launches within one poll instead of sitting
        // out the whole wait; while the claim is still held, the wait goes on to the same deadline.
        if (state.reason === 'other-launcher' && event.reason !== 'timeout') return { state: { phase: 'claim', steps: state.steps, deadline: state.deadline }, effects: [{ do: 'claim' }] };
        return { state: { ...state, connecting: false }, effects: [{ do: 'sleep', ms: OPEN_TIMINGS.pollMs }] };
      }
      return unexpected(state, event);

    case 'here':
      if (event.type === 'here-exited') {
        // The hub found another one answering (started between this client's connect and its bind)
        // and handed it the request: the hub is open, just not here.
        if (event.code === HUB_DUPLICATE_EXIT_CODE) return finish([...state.steps, 'duplicate'], 'focused', 0, 'Sudocade is open in another window.');
        return finish(state.steps, event.code === 0 ? 'ran-here' : 'failed', event.code, event.code === 0 ? 'Sudocade closed.' : `Sudocade exited with code ${event.code}.`);
      }
      return unexpected(state, event);
  }
}

function unexpected(state: Exclude<OpenState, { phase: 'done' }>, event: OpenEvent): OpenStep {
  return finish(state.steps, 'failed', 1, `Sudocade: internal error (event ${event.type} in phase ${state.phase}).`);
}
