/**
 * A table, joined: this end's copy of what the host says, and the few things a guest may ask for
 * (ready, pause, rematch, give up, leave).
 *
 * A guest believes the host about the table and checks everything else itself:
 *
 * - **A start.** The game must be one this build has, in the same version, and the match one this
 *   player agreed to: ready for the table as it is, or a rematch asked for. Any other start is refused.
 * - **An end.** The host decides how a match ends, because it sees both players' messages in one
 *   order. But a won game must be over in this end's own copy too, a time-out must fit this end's
 *   own clock, and this player gave up only if it did (`judged`). An end that does not hold is a
 *   match without a winner here, whatever the host books.
 * - A message that does not fit (a start while a match runs, an end for another match) is dropped.
 *
 * A guest that gives up says so and waits for the host's word, which may be that the game was
 * decided first; without an answer in `giveUpWaitMs` it books its own loss.
 *
 * When the host's computer goes quiet the guest shows the same countdown the host would, and when
 * the time is up, or the host closes, quits or is disconnected, the table closes here with the
 * reason in words and a running match ends for this player: won when the host went, without a
 * winner when the connection did.
 */

import type { Clock } from '../../engine/contracts/loop.js';
import { DEFAULT_SESSION_TIMING, type SessionTiming } from './limits.js';
import { Listeners } from './link.js';
import type { PeerClose, PeerSession, TableMessage } from './peer.js';
import { MatchChannel, endFor, endForGone, type MatchLink, type Said, type TableGame, type TableNotice, type TableSeat, type TableState } from './table.js';
import type { JoinRefusal, MatchEnd, MatchStart, PauseWhy, WireTable } from './wire.js';

/** Why a guest's table closed. */
export type GuestCloseReason =
  /** The host said no (`refusal` says why). */
  | 'refused'
  /** The host did not answer the join. */
  | 'no-answer'
  /** This player left. */
  | 'left'
  /** The host closed the table. */
  | 'table-closed'
  /** The host's hub closed, or its player turned LAN play off. */
  | 'host-quit'
  /** The host's computer was silent for the whole reconnect time. */
  | 'host-timeout'
  /** The connection to the host ended some other way. */
  | 'host-lost'
  /** The host started a game this build does not have, or has in another version. */
  | 'cannot-play';

export interface GuestClose {
  readonly reason: GuestCloseReason;
  readonly refusal?: JoinRefusal;
  /** One plain sentence for the player. */
  readonly text: string;
}

export interface GuestTableOptions {
  /** The session with the host. It must be 'ready'. */
  readonly session: PeerSession;
  readonly clock: Clock;
  /** The games this build can play over LAN. */
  readonly games: readonly TableGame[];
  readonly timing?: Partial<SessionTiming>;
}

export interface GuestTable {
  readonly status: 'joining' | 'seated' | 'closed';
  /** The table as the host last sent it; undefined until the first one arrives. A fresh object on every read. */
  readonly state: TableState | undefined;
  readonly closed: GuestClose | undefined;
  readonly match: MatchLink | undefined;
  setReady(ready: boolean): void;
  /** This player holds the match, or lets go. False when it changed nothing. */
  pause(paused: boolean, why?: PauseWhy): boolean;
  rematch(want: boolean): void;
  /** This player gives the running match up: over once the host has said how it ended, or has not for `giveUpWaitMs`. */
  forfeit(): void;
  /** This player says something about match `matchId`. False when that is not the last one, or the host was not there to hear it. */
  say(matchId: number, what: number): boolean;
  /** This player leaves the table. */
  leave(): void;
  onChange(listener: () => void): () => void;
  onMatch(listener: (match: MatchLink) => void): () => void;
  onNotice(listener: (notice: TableNotice) => void): () => void;
  onSaid(listener: (said: Said) => void): () => void;
}

const REFUSAL_TEXT: Readonly<Record<JoinRefusal, string>> = {
  'no-table': ' has no table open right now.',
  full: "'s table is full.",
  playing: ' is in the middle of a match. Try again when it is over.',
  'missing-game': "'s table plays a game this computer does not have.",
};

/** One plain sentence for each way a guest's table closes. `host` is the host's clean name. */
export function describeGuestClose(reason: GuestCloseReason, host: string, refusal?: JoinRefusal): string {
  switch (reason) {
    case 'refused':
      return `${host}${REFUSAL_TEXT[refusal ?? 'full']}`;
    case 'no-answer':
      return `${host}'s computer did not answer. Try again.`;
    case 'left':
      return `You left ${host}'s table.`;
    case 'table-closed':
      return `${host} closed the table.`;
    case 'host-quit':
      return `${host} closed Ducky Games or turned Friends off, so the table is gone.`;
    case 'host-timeout':
      return `${host} did not come back in time, so the table is gone.`;
    case 'host-lost':
      return `The connection to ${host} was lost, so the table is gone.`;
    case 'cannot-play':
      return `${host} started a game this computer does not have in the same version. Update both computers to the same Ducky Games.`;
  }
}

/** Asks the host of `session` for a seat. */
export function joinTable(options: GuestTableOptions): GuestTable {
  const { session, clock } = options;
  const timing: SessionTiming = { ...DEFAULT_SESSION_TIMING, ...options.timing };
  const games = new Map(options.games.map((g) => [g.id, g]));
  /** In a match the host is always seat 0. */
  const HOST = 0;
  const hostName = (): string => session.peer?.name ?? 'The host';

  let status: GuestTable['status'] = 'joining';
  let closed: GuestClose | undefined;
  let wire: WireTable | undefined;
  /** When `wire` arrived, to count its remaining times down. */
  let wireAt = 0;
  let match: MatchChannel | undefined;
  let lastEnd: MatchEnd | undefined;
  /** The running or last match played here; 0 before the first. */
  let lastMatch = 0;
  /** This end asked for a pause (or to resume) and the host's table has not shown it yet. */
  let pauseAsked: boolean | undefined;
  let hostWasWaiting = false;
  /**
   * What this player agreed to: to play the table as it was at `revision` (ready), or the match
   * `after` once more (rematch). `taken`: it took that back, and the host's table does not show it
   * yet, so a start may still cross it.
   */
  let agreed: { readonly kind: 'ready'; readonly revision: number; taken: boolean } | { readonly kind: 'rematch'; readonly after: number; taken: boolean } | undefined;
  /** This player gave up; cancels the wait for the host's answer. */
  let givingUp: (() => void) | undefined;
  /** How long this end has held the running match on its own, because it did not hear the host, ms (`since`: it does now). */
  let deafMs = 0;
  let deafSince: number | undefined;

  const changes = new Listeners<void>();
  const matches = new Listeners<MatchLink>();
  const notices = new Listeners<TableNotice>();
  const words = new Listeners<Said>();
  const stops: (() => void)[] = [];
  let cancelJoin: (() => void) | undefined;

  const playing = (): boolean => match !== undefined;
  /** `about` is the match that runs here, or the last one: this end may be back at the table while the other still looks at its end. */
  const canTalkOf = (about: number): boolean => status === 'seated' && about !== 0 && about === lastMatch;

  const view = (): TableState | undefined => {
    if (wire === undefined) return undefined;
    const t = wire;
    const elapsed = clock.now() - wireAt;
    const left = (value: number): number | undefined => (value > 0 ? Math.max(0, value - elapsed) : undefined);
    const seats: TableSeat[] = t.seats.map((s, index) => {
      const you = index === t.you;
      const paused = you && pauseAsked !== undefined ? pauseAsked : s.paused;
      return {
        index,
        taken: s.taken,
        name: s.name,
        ready: s.ready,
        paused,
        away: paused && s.away,
        host: s.host,
        you,
        rematch: s.rematch,
        // The host's own liveness is what this end hears of it; the other seats' is what the host hears.
        liveness: s.host ? session.liveness : s.liveness,
        graceLeftMs: s.host ? session.graceLeftMs() : s.liveness === 'ok' ? undefined : left(s.graceLeftMs),
        // Not known until the host's table shows the pause: it may be less than a whole one.
        pauseLeftMs: paused ? left(s.pauseLeftMs) : undefined,
        pausesLeft: s.pausesLeft,
      };
    });
    const phase = playing() ? 'playing' : t.phase === 'playing' ? (lastEnd !== undefined ? 'finished' : 'lobby') : t.phase;
    return {
      id: t.id,
      revision: t.revision,
      role: 'guest',
      phase,
      gameId: t.gameId,
      options: { ...t.options },
      seats,
      you: t.you,
      matchId: match?.matchId ?? t.matchId,
      held: playing() && (givingUp !== undefined || seats.some((s) => s.taken && (s.paused || s.liveness === 'waiting')) || session.liveness === 'waiting'),
      givingUp: givingUp !== undefined,
      // What this end booked, not what the host's table says: an end that did not hold stays one.
      lastEnd: phase === 'finished' ? (lastEnd ?? t.lastEnd) : undefined,
    };
  };

  const publish = (): void => {
    match?.setHeld(view()?.held ?? false);
    changes.emit();
  };

  const endMatch = (end: MatchEnd): void => {
    if (match === undefined) return;
    const ending = match;
    match = undefined;
    lastEnd = end;
    pauseAsked = undefined;
    givingUp?.();
    givingUp = undefined;
    try {
      ending.close(end);
    } finally {
      notices.emit({ kind: 'match-ended', end });
    }
  };

  /** `went`: the seat of the player who ended it by going; undefined when nobody did. */
  const close = (reason: GuestCloseReason, went?: number, refusal?: JoinRefusal): void => {
    if (status === 'closed') return;
    if (match !== undefined) {
      const { matchId, localSeat, names, gameId } = match;
      // A player who gave up and then loses the host lost all the same.
      const end = givingUp !== undefined && went === undefined ? endFor(matchId, 'forfeit', localSeat, names.length, undefined) : endForGone(matchId, went !== undefined, went ?? HOST, names.length, games.get(gameId));
      endMatch(match.settle(end));
    }
    status = 'closed';
    closed = { reason, ...(refusal !== undefined ? { refusal } : {}), text: describeGuestClose(reason, hostName(), refusal) };
    cancelJoin?.();
    for (const stop of stops.splice(0)) stop();
    try {
      changes.emit();
    } finally {
      changes.clear();
      matches.clear();
      notices.clear();
      words.clear();
    }
  };

  const onTable = (next: WireTable): void => {
    // One table per join: another table's state is not this one's.
    if (wire !== undefined && next.id !== wire.id) return;
    const before = wire;
    wire = next;
    wireAt = clock.now();
    cancelJoin?.();
    cancelJoin = undefined;
    status = 'seated';
    if (pauseAsked !== undefined && next.seats[next.you]!.paused === pauseAsked) pauseAsked = undefined;
    else if (pauseAsked === true && next.seats[next.you]!.pausesLeft === 0) {
      pauseAsked = undefined;
      notices.emit({ kind: 'pause-refused' });
    }
    if (next.phase !== 'finished') lastEnd = next.phase === 'lobby' ? undefined : lastEnd;
    if (agreed !== undefined) {
      const mine = next.seats[next.you]!;
      const stands = agreed.kind === 'ready' ? next.phase === 'lobby' && next.revision === agreed.revision : next.phase === 'finished' && next.matchId === agreed.after;
      if (!stands || (agreed.taken && !(agreed.kind === 'ready' ? mine.ready : mine.rematch))) agreed = undefined;
    }
    if (before !== undefined) {
      next.seats.forEach((s, index) => {
        const was = before.seats[index];
        if (was === undefined || index === next.you) return;
        if (s.taken && !was.taken) notices.emit({ kind: 'joined', seat: index, name: s.name });
        else if (!s.taken && was.taken) notices.emit({ kind: 'left', seat: index, name: was.name });
      });
    }
    publish();
  };

  /** This player said yes to exactly this: the table's game, with the options it shows. */
  const agreedTo = (start: MatchStart): boolean => {
    if (agreed === undefined || wire === undefined || start.gameId !== wire.gameId) return false;
    const [asked, shown] = [start.options, wire.options];
    return Object.keys(asked).length === Object.keys(shown).length && Object.entries(asked).every(([key, value]) => shown[key] === value);
  };

  /**
   * `end` as this end books it. The host's word stands wherever this end cannot know better: what
   * it does know is its own copy of the game, its own clock and whether its player gave up.
   */
  const judged = (current: MatchChannel, end: MatchEnd): MatchEnd => {
    const { localSeat: me, names, own } = current;
    const holds = ((): boolean => {
      if (end.reason === 'finished') return own === undefined || own.winner() === end.winner;
      if (end.winner !== endFor(end.matchId, end.reason, end.seat, names.length, games.get(current.gameId)).winner) return false;
      if (end.winner === undefined || end.seat !== me) return true;
      if (end.reason === 'forfeit') return givingUp !== undefined;
      if (end.reason !== 'turn-timeout') return false;
      if (own === undefined) return true;
      const left = own.leftMs?.();
      // What this end held alone the host may have counted.
      const deaf = deafMs + (deafSince === undefined ? 0 : clock.now() - deafSince);
      return left !== undefined && left <= timing.timeoutSlackMs + deaf;
    })();
    return holds ? end : { matchId: end.matchId, reason: 'misbehaved', winner: undefined, seat: HOST };
  };

  const onStart = (start: MatchStart): void => {
    // The seat in the match is the start's: players move up over free seats when a match begins.
    if (wire === undefined || match !== undefined) return;
    const game = games.get(start.gameId);
    if (game === undefined || game.simAbi !== start.simAbi || start.names.length < Math.max(2, game.seats.min) || start.names.length > game.seats.max) {
      session.send({ type: 'leave', reason: 'cannot-play' });
      close('cannot-play');
      return;
    }
    if (!agreedTo(start)) {
      session.send({ type: 'abandon', matchId: start.matchId, reason: 'desync' });
      return;
    }
    agreed = undefined;
    lastEnd = undefined;
    pauseAsked = undefined;
    deafMs = 0;
    deafSince = undefined;
    const matchId = start.matchId;
    lastMatch = matchId;
    const current = new MatchChannel(start, false, clock, {
      send: (_to, payload, channel) => (channel === 'state' ? session.sendState(matchId, payload) : session.send({ type: 'game', matchId, payload })),
      // The host says when a game is over, and when a seat ran out of time.
      finish: () => undefined,
      timeout: () => undefined,
      abort(reason, seat) {
        session.send({ type: 'abandon', matchId, reason });
        endMatch({ matchId, reason, winner: undefined, seat: seat ?? (reason === 'misbehaved' ? 0 : start.you) });
        publish();
      },
      forfeit() {
        if (givingUp !== undefined) return;
        givingUp = clock.at(clock.now() + timing.giveUpWaitMs, () => {
          endMatch(endFor(matchId, 'forfeit', start.you, start.names.length, game));
          publish();
        });
        // A session that breaks on this one closes the table, and with it the match.
        if (session.send({ type: 'abandon', matchId, reason: 'forfeit' })) publish();
      },
    });
    match = current;
    publish();
    matches.emit(current);
  };

  const onMessage = (message: TableMessage, channel: 'reliable' | 'state'): void => {
    if (status === 'closed') return;
    switch (message.type) {
      case 'refused':
        if (status === 'joining') close('refused', undefined, message.reason);
        return;
      case 'table':
        return onTable(message.table);
      case 'start':
        return onStart(message.match);
      case 'end':
        if (match !== undefined && message.end.matchId === match.matchId && (message.end.seat === undefined || message.end.seat < match.names.length) && (typeof message.end.winner !== 'number' || message.end.winner < match.names.length)) {
          endMatch(judged(match, message.end));
          publish();
        }
        return;
      case 'leave':
        if (message.reason === 'table-closed') close('table-closed', HOST);
        return;
      case 'game':
        if (match !== undefined && message.matchId === match.matchId) match.deliver(0, message.payload, channel);
        return;
      case 'say':
        if (canTalkOf(message.matchId)) words.emit({ matchId: message.matchId, seat: HOST, what: message.what });
        return;
      default:
        // join, ready, pause, rematch, abandon: only a guest sends these. This end is the guest.
        return;
    }
  };

  const onSessionClose = (info: PeerClose): void => {
    // Going is a choice (closing Ducky, removing the friend); every other way a session ends is not.
    const chosen = info.reason === 'quit' || info.reason === 'unfriended';
    const went = chosen ? (info.by === 'local' ? (match?.localSeat ?? wire?.you) : HOST) : undefined;
    close(info.reason === 'quit' ? 'host-quit' : info.reason === 'timeout' ? 'host-timeout' : 'host-lost', went);
  };

  const onLiveness = (): void => {
    const name = hostName();
    if (hostWasWaiting && session.liveness === 'ok') notices.emit({ kind: 'back', seat: wire?.seats.findIndex((s) => s.host) ?? 0, name });
    if (session.liveness === 'waiting') {
      hostWasWaiting = true;
      deafSince ??= clock.now();
    } else if (session.liveness === 'ok') {
      hostWasWaiting = false;
      if (deafSince !== undefined) deafMs += clock.now() - deafSince;
      deafSince = undefined;
    }
    publish();
  };

  stops.push(session.onMessage(onMessage), session.onClose(onSessionClose), session.onLiveness(onLiveness));
  if (session.state !== 'ready' || !session.send({ type: 'join' })) close('host-lost');
  else
    cancelJoin = clock.at(clock.now() + timing.joinTimeoutMs, () => {
      if (status !== 'joining') return;
      session.send({ type: 'leave', reason: 'left' });
      close('no-answer');
    });

  return {
    get status() {
      return status;
    },
    get state() {
      return view();
    },
    get closed() {
      return closed;
    },
    get match() {
      return match;
    },
    setReady(ready) {
      if (status !== 'seated' || wire === undefined || wire.phase !== 'lobby' || playing()) return;
      if (ready) agreed = { kind: 'ready', revision: wire.revision, taken: false };
      else if (agreed !== undefined) agreed.taken = true;
      session.send({ type: 'ready', ready, revision: wire.revision });
    },
    pause(paused, why = 'player') {
      const state = view();
      if (state === undefined || match === undefined) return false;
      const mine = state.seats[state.you]!;
      if (mine.paused === paused) return false;
      if (paused && mine.pausesLeft === 0) {
        notices.emit({ kind: 'pause-refused' });
        return false;
      }
      if (!session.send({ type: 'pause', paused, why })) return false;
      pauseAsked = paused;
      publish();
      return true;
    },
    rematch(want) {
      const state = view();
      if (status !== 'seated' || playing() || state?.phase !== 'finished') return;
      if (want) agreed = { kind: 'rematch', after: state.matchId, taken: false };
      else if (agreed !== undefined) agreed.taken = true;
      session.send({ type: 'rematch', want });
    },
    forfeit() {
      match?.forfeit();
    },
    say: (about, what) => canTalkOf(about) && session.send({ type: 'say', matchId: about, what }),
    leave() {
      if (status === 'closed') return;
      session.send({ type: 'leave', reason: 'left' });
      close('left', match?.localSeat);
    },
    onChange: (listener) => changes.add(listener),
    onMatch: (listener) => matches.add(listener),
    onNotice: (listener) => notices.add(listener),
    onSaid: (listener) => words.add(listener),
  };
}
