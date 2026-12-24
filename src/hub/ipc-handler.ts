/**
 * The hub's answers to IPC requests (hub.md §10): `ducky open`, `/play`, `!ducky`, hooks and
 * `ducky status` talk to the running hub through these.
 *
 * - `focus` / `open`: raise the hub's own window (the window chain's `focusSelf`), tell the shell
 *   (`ipc.focus`: with a game in the slot it shows the play screen, so `/play` from any session
 *   returns to the same paused game), start the asked game, and mark the asking session seen. A live
 *   game is never resumed by IPC alone, not even when the request names the game already in the
 *   slot (`started: false`): the window may still be behind the agent's, so the user resumes it with
 *   one key once they see it.
 * - `pause`: the live game pauses ('session-jump' also opens the menu, as a sidebar jump does).
 * - `restart`: refused with 'busy' while a live game cannot be saved (nothing is promised: the hub
 *   does not restart later by itself, DEC-7); otherwise the live game is saved to Continue first and
 *   the reply says whether that save happened (`saved`), then the hub exits with
 *   HUB_RESTART_EXIT_CODE once the reply is flushed.
 * - `quit`: saves what can be saved and quits.
 */

import type { GameSlot, HubBus, JumpResult, SessionRegistry, SelfTarget, StatusReport } from './contracts/index.js';
import { HUB_PROTOCOL_VERSION, capSessionSummaries, toSessionSummary, type GameSlotSummary } from './contracts/index.js';
import { HubOpError, type HubRequestHandler } from './ipc/index.js';
import type { GameHost } from './game-host.js';
import { terminalDisplayName } from './windows/index.js';

/** What the handler needs. */
export interface IpcHandlerDeps {
  readonly version: string;
  readonly pid: number;
  readonly startedAt: number;
  readonly bus: HubBus;
  readonly games: Pick<GameHost, 'slot' | 'launch' | 'pauseForJump' | 'handle' | 'canSuspend' | 'shutdown'>;
  /** The hub's catalog: whether a game exists, and its title for the client's one line. */
  readonly catalog: { get(id: string): { readonly info?: { readonly title?: string } } | undefined };
  readonly sessions: Pick<SessionRegistry, 'list' | 'counts' | 'markSeen' | 'refresh' | 'get'>;
  /** Raises the hub's own window. */
  readonly focusSelf: () => Promise<JumpResult>;
  /** The terminal app the hub runs in ("ghostty"), for `status`; read on every request. */
  readonly terminal?: string | undefined;
  /**
   * The hub should end: 'restart' exits with HUB_RESTART_EXIT_CODE. Called from the op itself, before
   * its reply is written: the hub starts closing at once (new requests are answered
   * 'shutting-down'), and the server still delivers this reply before it closes the connection.
   */
  readonly requestExit: (reason: 'quit' | 'restart') => void;
  readonly log: (message: string) => void;
}

/** The slot as IPC shows it. */
export function slotSummary(slot: GameSlot): GameSlotSummary {
  return slot.status === 'idle' ? { status: 'idle' } : { status: slot.status, gameId: slot.gameId, runtime: slot.runtime };
}

/** The status report of a running hub. */
export function hubStatusReport(deps: Pick<IpcHandlerDeps, 'version' | 'pid' | 'startedAt' | 'games' | 'sessions' | 'terminal'>): StatusReport {
  // Sessions that ended less than 10 min ago are listed too (state gone, ranked last), exactly as
  // `ducky status` lists them when no hub runs (DEC-1); `counts()` leaves them out of the totals.
  const capped = capSessionSummaries(deps.sessions.list({ includeGone: true }).map(toSessionSummary));
  return {
    v: 1,
    hub: {
      running: true,
      pid: deps.pid,
      version: deps.version,
      protocol: HUB_PROTOCOL_VERSION,
      startedAt: deps.startedAt,
      game: slotSummary(deps.games.slot()),
      ...(deps.terminal !== undefined ? { terminal: deps.terminal } : {}),
    },
    sessions: { counts: deps.sessions.counts(), list: capped.list, ...(capped.truncated ? { truncated: true } : {}) },
  };
}

/** Creates the handler. */
export function createIpcHandler(deps: IpcHandlerDeps): HubRequestHandler {
  const seen = (from: string, session: string | undefined): void => {
    if (session === undefined) return;
    // The registry's key is `<agent>-<id>`; the asking agent is `from` (a shell may pass a full key).
    for (const key of [`${from}-${session}`, session, `claude-${session}`, `codex-${session}`]) {
      if (deps.sessions.get(key) !== undefined) {
        deps.sessions.markSeen(key);
        return;
      }
    }
  };

  const raise = async (from: string, session: string | undefined, game: string | undefined) => {
    const entry = game !== undefined ? deps.catalog.get(game) : undefined;
    if (game !== undefined && entry === undefined) throw new HubOpError('unknown-game', `There is no game "${game}". Run \`ducky list\` to see them.`);
    const gameTitle = entry?.info?.title;
    deps.bus.notify({ type: 'ipc.focus', from, ...(game !== undefined ? { gameId: game } : {}), ...(session !== undefined ? { session } : {}) });
    seen(from, session);
    let started: boolean | undefined;
    let replaced: string | undefined;
    const slot = deps.games.slot();
    if (game !== undefined && slot.status !== 'idle' && slot.gameId === game) {
      // Already in the slot: show it as it is (paused stays paused; `launch` would resume it).
      started = false;
    } else if (game !== undefined) {
      const out = await deps.games.launch(game);
      if (!out.ok && out.message !== undefined) throw new HubOpError('busy', out.message);
      started = out.started;
      replaced = out.replaced;
    }
    const focus = await deps.focusSelf();
    return {
      hubVersion: deps.version,
      precision: focus.precision,
      game: slotSummary(deps.games.slot()),
      ...(focus.directions !== undefined && (focus.precision === 'none' || focus.precision === 'app') ? { directions: focus.directions } : {}),
      ...(started !== undefined ? { started } : {}),
      ...(replaced !== undefined ? { replaced } : {}),
      ...(gameTitle !== undefined && gameTitle !== '' ? { gameTitle } : {}),
    };
  };

  return {
    focus: (req) => raise(req.from, req.session, req.game),
    open: (req) => raise(req.from, req.session, req.game),
    pause(req) {
      if (req.reason === 'session-jump') deps.games.pauseForJump();
      else deps.games.handle({ type: 'game.pause', reason: 'menu' });
      return { game: slotSummary(deps.games.slot()) };
    },
    status: () => hubStatusReport(deps),
    async sessionsChanged() {
      await deps.sessions.refresh('nudge');
    },
    async restart(req) {
      // DEC-7: no deferred restart exists, so the refusal promises none.
      if (!deps.games.canSuspend()) throw new HubOpError('busy', 'a game is running that cannot be saved right now');
      deps.log(`restart requested (${req.reason}${req.clientVersion !== undefined ? `, client ${req.clientVersion}` : ''})`);
      // Save before answering, so `saved` reports what happened (a failed write says false).
      const live = deps.games.slot().status !== 'idle';
      const { saved } = live ? await deps.games.shutdown() : { saved: false };
      if (saved) deps.log('saved the live game to Continue');
      deps.requestExit('restart');
      return { restarting: true, saved };
    },
    quit() {
      deps.requestExit('quit');
      return { quitting: true };
    },
  };
}

/** The self target's terminal name for `status`. */
export function terminalNameOf(self: SelfTarget): string | undefined {
  return terminalDisplayName(self.env);
}
