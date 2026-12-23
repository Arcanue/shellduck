/**
 * A table, hosted: seats, ready, the game and its options, start, pause and resume, rematch, leave,
 * and what happens when a guest's computer goes quiet.
 *
 * The host is the authority on the table. Guests ask (join, ready, pause, rematch, leave, abandon);
 * the host decides, and after every change sends each guest the whole table. A guest's message
 * that does not fit the table's state (ready for an old revision, a pause while nothing runs, a
 * game message of a match that is over) is dropped: such messages cross on the wire in normal use.
 *
 * Rules:
 * - The host sits in seat 0 and is always ready; Start works once every other seat is taken and
 *   ready and every player's build has the chosen game in the same version (`startBlock`).
 * - Changing the game or an option makes every guest not ready again (the table's revision goes up,
 *   and a ready is for one revision), so nobody starts something they did not agree to.
 * - A pause is a seat's hold on the match. The match is held while any seat holds it, so two
 *   players pausing at once simply means both have to resume. One pause holds at most
 *   `pauseLimitMs` (90 s); a seat that lets `pauseTimeoutsAllowed` (2) pauses run out gets no more
 *   in that match. What a pause used comes back only as time passes without one, so a row of pauses
 *   that each end just in time runs out like a single long one.
 * - A guest whose computer is silent is 'waiting' after 3 s, with the time left on every screen;
 *   after the reconnect time (30 s) its seat is freed and a running match ends without a winner. So
 *   it does when the connection breaks: that is nobody's doing, and the other end sees the same.
 * - A player who goes (leaves, closes Shellduck, closes the table) gives a running match up.
 * - The host's order counts. A guest's giving up, or its leaving, that comes after the move that
 *   decided the game changes nothing (`MatchChannel.settle`).
 * - What a player says with the quick chat goes past all of this (`Said` in table.ts). The host hears
 *   its guests and they hear the host; at a table of more than two it passes nothing on.
 */

import type { Clock } from '../../engine/contracts/loop.js';
import { cleanPeerName } from '../identity/names.js';
import type { RandomSource } from '../crypto/primitives.js';
import { DEFAULT_SESSION_TIMING, MAX_SEATS, type SessionTiming } from './limits.js';
import { Listeners } from './link.js';
import type { PeerClose, PeerSession, TableMessage } from './peer.js';
import { MatchChannel, endFor, endForGone, summaryOf, type MatchLink, type Said, type StartBlock, type TableGame, type TableNotice, type TableSeat, type TableState } from './table.js';
import { cleanOptions, isWireId, type JoinRefusal, type MatchEnd, type MatchStart, type PauseWhy, type TableSummary, type WireSeat, type WireTable } from './wire.js';

export interface HostTableOptions {
  readonly clock: Clock;
  /** Random bytes for the table id, match ids and seeds. */
  readonly random: RandomSource;
  /** The host's display name. */
  readonly name: string;
  /** The games this build can play over LAN. */
  readonly games: readonly TableGame[];
  /** Seats at the table, host included (2 … MAX_SEATS; default 2). */
  readonly seats?: number;
  readonly timing?: Partial<SessionTiming>;
}

export interface HostTable {
  /** The table now. A fresh object on every read (the times in it are as of the read). */
  readonly state: TableState;
  readonly closed: boolean;
  /** The running match. */
  readonly match: MatchLink | undefined;
  /** What friends are told about the table; undefined once it is closed. */
  summary(): TableSummary | undefined;
  /** Why Start would do nothing right now, or undefined when it would start. */
  startBlock(): StartBlock | undefined;
  /** Lets a friend's session ask for a seat. Returns a function that takes the session away again. */
  attach(session: PeerSession): () => void;
  /** Chooses the game (undefined: none). False when the table cannot play it. */
  chooseGame(id: string | undefined): boolean;
  /** Sets one option of the chosen game. False for an option or value the game does not have. */
  setOption(key: string, value: string): boolean;
  /** Starts the match. Returns why not, or undefined when it started. */
  start(): StartBlock | undefined;
  /** The host holds the match, or lets go. False when it changed nothing. */
  pause(paused: boolean, why?: PauseWhy): boolean;
  /** After a match: the host wants another round (it starts once every seat does). */
  rematch(want: boolean): void;
  /** After a match: back to choosing a game. */
  toLobby(): void;
  /** The host gives the running match up. */
  forfeit(): void;
  /** The host says something about match `matchId`. False when that is not the last one, or nobody was there to hear it. */
  say(matchId: number, what: number): boolean;
  /** The friend's session at seat `index` (undefined for the host's own seat or a free one). */
  sessionAt(index: number): PeerSession | undefined;
  /** Closes the table: the host gives a running match up, every guest is told. */
  close(): void;
  onChange(listener: () => void): () => void;
  onMatch(listener: (match: MatchLink) => void): () => void;
  onNotice(listener: (notice: TableNotice) => void): () => void;
  onSaid(listener: (said: Said) => void): () => void;
  /** The summary friends see changed (undefined: the table closed). */
  onSummary(listener: (summary: TableSummary | undefined) => void): () => void;
}

interface Seat {
  taken: boolean;
  name: string;
  ready: boolean;
  rematch: boolean;
  paused: boolean;
  away: boolean;
  pauseEndsAt: number | undefined;
  cancelPause: (() => void) | undefined;
  pauseTimeouts: number;
  /** What the seat's last pause left of `pauseLimitMs`, and when it ended; undefined before the first one. */
  pauseSpare: { readonly ms: number; readonly at: number } | undefined;
  session: PeerSession | undefined;
  /** The liveness last shown, to say "is back" once. */
  wasWaiting: boolean;
}

const freeSeat = (): Seat => ({ taken: false, name: '', ready: false, rematch: false, paused: false, away: false, pauseEndsAt: undefined, cancelPause: undefined, pauseTimeouts: 0, pauseSpare: undefined, session: undefined, wasWaiting: false });

function u32(random: RandomSource): number {
  const b = random(4);
  return ((b[0]! | (b[1]! << 8) | (b[2]! << 16) | (b[3]! << 24)) >>> 0);
}

/** Opens a table with the host in seat 0. */
export function createHostTable(options: HostTableOptions): HostTable {
  const { clock, random } = options;
  const timing: SessionTiming = { ...DEFAULT_SESSION_TIMING, ...options.timing };
  const seatCount = Math.max(2, Math.min(MAX_SEATS, Math.floor(options.seats ?? 2)));
  const games = new Map(options.games.filter((g) => isWireId(g.id)).map((g) => [g.id, g]));
  const id = [...random(8)].map((b) => b.toString(16).padStart(2, '0')).join('');

  let seats: Seat[] = Array.from({ length: seatCount }, freeSeat);
  seats[0] = { ...freeSeat(), taken: true, ready: true, name: cleanPeerName(options.name) };
  let revision = 1;
  let phase: TableState['phase'] = 'lobby';
  let gameId: string | undefined;
  let tableOptions: Record<string, string> = {};
  // Odd, so never 0; a random start keeps a late message of an earlier table from matching.
  let nextMatchId = (u32(random) | 1) >>> 0;
  let round = 0;
  let match: MatchChannel | undefined;
  let matchId = 0;
  /** Players of the running or last match (its seats 0 … n-1). */
  let matchPlayers = 0;
  let lastEnd: MatchEnd | undefined;
  let closed = false;
  let lastSummary = '';

  const changes = new Listeners<void>();
  const matches = new Listeners<MatchLink>();
  const notices = new Listeners<TableNotice>();
  const words = new Listeners<Said>();
  const summaries = new Listeners<TableSummary | undefined>();
  const attached = new Map<PeerSession, () => void>();

  const game = (): TableGame | undefined => (gameId === undefined ? undefined : games.get(gameId));
  const seatOf = (session: PeerSession): number => seats.findIndex((s) => s.session === session);
  const taken = (): number => seats.filter((s) => s.taken).length;
  const pausesLeft = (s: Seat): number => Math.max(0, timing.pauseTimeoutsAllowed - s.pauseTimeouts);
  const livenessOf = (s: Seat): TableSeat['liveness'] => s.session?.liveness ?? 'ok';

  const held = (): boolean => phase === 'playing' && seats.some((s) => s.taken && (s.paused || livenessOf(s) === 'waiting'));

  const view = (you: number): TableState => {
    const now = clock.now();
    return {
      id,
      revision,
      role: 'host',
      phase,
      gameId,
      options: { ...tableOptions },
      seats: seats.map((s, index) => ({
        index,
        taken: s.taken,
        name: s.name,
        ready: s.ready,
        paused: s.paused,
        away: s.paused && s.away,
        host: index === 0,
        you: index === you,
        rematch: s.rematch,
        liveness: livenessOf(s),
        graceLeftMs: s.session?.graceLeftMs(),
        pauseLeftMs: s.paused && s.pauseEndsAt !== undefined ? Math.max(0, s.pauseEndsAt - now) : undefined,
        pausesLeft: pausesLeft(s),
      })),
      you,
      matchId,
      held: held(),
      givingUp: false,
      lastEnd,
    };
  };

  const wireFor = (you: number): WireTable => {
    const state = view(you);
    const wireSeats: WireSeat[] = state.seats.map((s) => ({ taken: s.taken, ready: s.ready, paused: s.paused, away: s.away, host: s.host, rematch: s.rematch, liveness: s.liveness, graceLeftMs: s.graceLeftMs ?? 0, pauseLeftMs: s.pauseLeftMs ?? 0, pausesLeft: s.pausesLeft, name: s.name }));
    return { id, revision, phase, gameId, options: state.options, seats: wireSeats, you, matchId, lastEnd };
  };

  const summary = (): TableSummary | undefined => (closed ? undefined : summaryOf(view(0)));

  /** Tells everyone: listeners here, every guest, and the friends' presence when it changed. */
  const publish = (): void => {
    match?.setHeld(held());
    if (!closed) seats.forEach((s, index) => void (s.session !== undefined && s.session.send({ type: 'table', table: wireFor(index) })));
    const now = summary();
    const key = JSON.stringify(now ?? null);
    changes.emit();
    if (key !== lastSummary) {
      lastSummary = key;
      summaries.emit(now);
    }
  };

  const clearPause = (s: Seat): void => {
    s.cancelPause?.();
    s.cancelPause = undefined;
    s.paused = false;
    s.away = false;
    s.pauseEndsAt = undefined;
  };

  const endMatch = (asked: MatchEnd): void => {
    if (phase !== 'playing' || match === undefined) return;
    const ending = match;
    const end = ending.settle(asked);
    match = undefined;
    phase = 'finished';
    lastEnd = end;
    for (const s of seats) {
      clearPause(s);
      s.rematch = false;
      if (s !== seats[0]) s.ready = false;
    }
    for (const s of seats) s.session?.send({ type: 'end', end });
    try {
      ending.close(end);
    } finally {
      notices.emit({ kind: 'match-ended', end });
      publish();
    }
  };

  /** Frees a seat. `went`: the seat whose player ended it (the host's when it cut the friend off); undefined when nobody did. */
  const release = (index: number, how: 'left' | 'quit' | 'timed-out' | 'lost', went: number | undefined): void => {
    const s = seats[index];
    if (s === undefined || index === 0 || !s.taken) return;
    const name = s.name;
    clearPause(s);
    seats[index] = freeSeat();
    notices.emit({ kind: how, seat: index, name });
    if (phase === 'playing') endMatch(endForGone(matchId, went !== undefined, went ?? index, matchPlayers, game()));
    else publish();
  };

  const startBlock = (): StartBlock | undefined => {
    if (phase === 'playing') return 'playing';
    const g = game();
    if (g === undefined) return 'no-game';
    const players = taken();
    if (players < Math.max(2, g.seats.min) || players > g.seats.max) return 'players';
    for (const s of seats) {
      if (!s.taken || s.session === undefined) continue;
      const theirs = s.session.peer?.games.find((x) => x.id === g.id);
      if (theirs === undefined || theirs.simAbi !== g.simAbi) return 'missing-game';
    }
    if (seats.some((s) => s.taken && !s.ready)) return 'not-ready';
    return undefined;
  };

  const begin = (): void => {
    const g = game()!;
    // Players sit in seats 0 … n-1 for the match: free seats move to the end.
    seats = [...seats.filter((s) => s.taken), ...seats.filter((s) => !s.taken)];
    const players = taken();
    matchPlayers = players;
    matchId = nextMatchId;
    nextMatchId = nextMatchId >= 0xffff_fffd ? 1 : nextMatchId + 2;
    const base = { matchId, round, seed: u32(random), gameId: g.id, simAbi: g.simAbi, options: { ...tableOptions }, names: seats.slice(0, players).map((s) => s.name) };
    round++;
    phase = 'playing';
    lastEnd = undefined;
    for (const s of seats) {
      clearPause(s);
      s.pauseTimeouts = 0;
      s.pauseSpare = undefined;
      s.rematch = false;
    }
    const current = new MatchChannel({ ...base, you: 0 }, true, clock, {
      send(to, payload, channel) {
        let ok = true;
        seats.forEach((s, index) => {
          if (s.session === undefined || index >= players || (to !== undefined && to !== index)) return;
          const sent = channel === 'state' ? s.session.sendState(matchId, payload) : s.session.send({ type: 'game', matchId, payload });
          ok = ok && sent;
        });
        return ok;
      },
      finish: (winner) => endMatch({ matchId: base.matchId, reason: 'finished', winner: winner === 'draw' || (Number.isInteger(winner) && winner >= 0 && winner < players) ? winner : undefined, seat: undefined }),
      abort: (reason, seat) => endMatch({ matchId: base.matchId, reason, winner: undefined, seat }),
      timeout: (seat) => endMatch(endFor(base.matchId, 'turn-timeout', seat, players, g)),
      forfeit: () => endMatch(endFor(base.matchId, 'forfeit', 0, players, g)),
    });
    match = current;
    seats.forEach((s, index) => void (index > 0 && s.session?.send({ type: 'start', match: { ...base, you: index } satisfies MatchStart })));
    publish();
    matches.emit(current);
  };

  /** `about` is the match that runs, or the last one: this end may be back at the table while the other still looks at its end. */
  const canTalkOf = (about: number): boolean => !closed && about !== 0 && about === matchId;

  const setPause = (index: number, paused: boolean, why: PauseWhy): boolean => {
    const s = seats[index];
    if (s === undefined || !s.taken || phase !== 'playing' || s.paused === paused) return false;
    const now = clock.now();
    if (!paused) {
      s.pauseSpare = { ms: Math.max(0, (s.pauseEndsAt ?? now) - now), at: now };
      clearPause(s);
      publish();
      return true;
    }
    if (pausesLeft(s) === 0) return false;
    s.paused = true;
    s.away = why === 'away';
    s.pauseEndsAt = now + (s.pauseSpare === undefined ? timing.pauseLimitMs : Math.min(timing.pauseLimitMs, s.pauseSpare.ms + now - s.pauseSpare.at));
    s.cancelPause = clock.at(s.pauseEndsAt, () => {
      if (!s.paused) return;
      clearPause(s);
      s.pauseTimeouts++;
      s.pauseSpare = undefined;
      notices.emit({ kind: 'pause-over', seat: seats.indexOf(s), name: s.name });
      publish();
    });
    publish();
    return true;
  };

  const maybeRematch = (): void => {
    if (phase !== 'finished' || !seats.every((s) => !s.taken || s.rematch)) return;
    for (const s of seats) if (s.taken) s.ready = true;
    if (startBlock() === undefined) begin();
    else {
      for (const s of seats) if (s.taken && s !== seats[0]) s.ready = false;
      publish();
    }
  };

  const join = (session: PeerSession): void => {
    const refuse = (reason: JoinRefusal): void => void session.send({ type: 'refused', reason });
    const index = seatOf(session);
    if (index >= 0) {
      session.send({ type: 'table', table: wireFor(index) });
      return;
    }
    if (closed) return refuse('no-table');
    if (phase === 'playing') return refuse('playing');
    const free = seats.findIndex((s) => !s.taken);
    if (free < 0) return refuse('full');
    const name = cleanPeerName(session.peer?.name ?? '');
    seats[free] = { ...freeSeat(), taken: true, name, session };
    // A new player has not seen the last result: the table is choosing again.
    if (phase === 'finished') {
      phase = 'lobby';
      lastEnd = undefined;
      for (const s of seats) s.rematch = false;
    }
    notices.emit({ kind: 'joined', seat: free, name });
    publish();
  };

  const onMessage = (session: PeerSession, message: TableMessage, channel: 'reliable' | 'state'): void => {
    if (closed) return;
    if (message.type === 'join') return join(session);
    const index = seatOf(session);
    if (index < 0) return;
    const s = seats[index]!;
    switch (message.type) {
      case 'ready':
        if (phase !== 'lobby' || message.revision !== revision || s.ready === message.ready) return;
        s.ready = message.ready;
        publish();
        return;
      case 'pause':
        // A refused pause still gets the table back, so the guest's screen shows what holds.
        if (!setPause(index, message.paused, message.why)) session.send({ type: 'table', table: wireFor(index) });
        return;
      case 'rematch':
        if (phase !== 'finished' || s.rematch === message.want) return;
        s.rematch = message.want;
        publish();
        maybeRematch();
        return;
      case 'leave':
        // A computer that cannot play what was started did not give up.
        if (message.reason === 'cannot-play') endMatch({ matchId, reason: 'desync', winner: undefined, seat: index });
        s.session = undefined;
        release(index, 'left', index);
        return;
      case 'game':
        if (phase === 'playing' && message.matchId === matchId) match?.deliver(index, message.payload, channel);
        return;
      case 'abandon':
        if (phase !== 'playing' || message.matchId !== matchId) return;
        endMatch(message.reason === 'forfeit' ? endFor(matchId, 'forfeit', index, matchPlayers, game()) : { matchId, reason: message.reason, winner: undefined, seat: message.reason === 'misbehaved' ? 0 : index });
        return;
      case 'say':
        if (canTalkOf(message.matchId)) words.emit({ matchId, seat: index, what: message.what });
        return;
      default:
        // refused, table, start, end: only a host sends these. This end is the host.
        return;
    }
  };

  const onSessionClose = (session: PeerSession, close: PeerClose): void => {
    attached.get(session)?.();
    const index = seatOf(session);
    if (index < 0) return;
    seats[index]!.session = undefined;
    // Going is a choice; every other way a session ends is not (a computer that slept, a connection that broke).
    const chosen = close.reason === 'quit' || close.reason === 'unfriended';
    const went = chosen ? (close.by === 'local' ? 0 : index) : undefined;
    release(index, close.reason === 'timeout' ? 'timed-out' : close.reason === 'quit' ? 'quit' : chosen ? 'left' : 'lost', went);
  };

  const onLiveness = (session: PeerSession): void => {
    const index = seatOf(session);
    if (index < 0) return;
    const s = seats[index]!;
    const waiting = session.liveness === 'waiting';
    if (s.wasWaiting && session.liveness === 'ok') notices.emit({ kind: 'back', seat: index, name: s.name });
    if (waiting) s.wasWaiting = true;
    else if (session.liveness === 'ok') s.wasWaiting = false;
    publish();
  };

  lastSummary = JSON.stringify(summary() ?? null);

  return {
    get state() {
      return view(0);
    },
    get closed() {
      return closed;
    },
    get match() {
      return match;
    },
    summary,
    startBlock,
    attach(session) {
      const existing = attached.get(session);
      if (existing !== undefined) return existing;
      const stops = [session.onMessage((m, channel) => onMessage(session, m, channel)), session.onClose((c) => onSessionClose(session, c)), session.onLiveness(() => onLiveness(session))];
      const detach = (): void => {
        if (!attached.delete(session)) return;
        for (const stop of stops) stop();
      };
      attached.set(session, detach);
      return () => {
        const index = seatOf(session);
        detach();
        if (index > 0) {
          seats[index]!.session = undefined;
          release(index, 'left', 0);
        }
      };
    },
    chooseGame(next) {
      if (closed || phase === 'playing') return false;
      if (next !== undefined) {
        const g = games.get(next);
        if (g === undefined || g.seats.min > seatCount || g.seats.max < 2) return false;
      }
      if (next === gameId && phase === 'lobby') return true;
      gameId = next;
      tableOptions = cleanOptions(Object.fromEntries((game()?.options ?? []).map((o) => [o.key, o.default])));
      revision++;
      phase = 'lobby';
      lastEnd = undefined;
      for (const s of seats) {
        s.rematch = false;
        if (s !== seats[0]) s.ready = false;
      }
      publish();
      return true;
    },
    setOption(key, value) {
      if (closed || phase !== 'lobby') return false;
      const spec = game()?.options?.find((o) => o.key === key);
      if (spec === undefined || !spec.values.includes(value) || !isWireId(key) || !isWireId(value)) return false;
      if (tableOptions[key] === value) return true;
      tableOptions = { ...tableOptions, [key]: value };
      revision++;
      for (const s of seats) if (s !== seats[0]) s.ready = false;
      publish();
      return true;
    },
    start() {
      if (closed) return 'no-game';
      if (phase === 'finished') {
        // Start after a match is a new match with the same players, once they are ready again.
        phase = 'lobby';
        lastEnd = undefined;
      }
      const block = startBlock();
      if (block !== undefined) {
        publish();
        return block;
      }
      begin();
      return undefined;
    },
    pause(paused, why = 'player') {
      const ok = setPause(0, paused, why);
      if (!ok && paused && phase === 'playing' && !seats[0]!.paused) notices.emit({ kind: 'pause-refused' });
      return ok;
    },
    rematch(want) {
      if (closed || phase !== 'finished' || seats[0]!.rematch === want) return;
      seats[0]!.rematch = want;
      publish();
      maybeRematch();
    },
    toLobby() {
      if (closed || phase !== 'finished') return;
      phase = 'lobby';
      lastEnd = undefined;
      for (const s of seats) s.rematch = false;
      publish();
    },
    forfeit() {
      match?.forfeit();
    },
    say(about, what) {
      if (!canTalkOf(about)) return false;
      let heard = false;
      for (const s of seats) if (s.session?.send({ type: 'say', matchId, what }) === true) heard = true;
      return heard;
    },
    sessionAt(index) {
      return index > 0 ? seats[index]?.session : undefined;
    },
    close() {
      if (closed) return;
      // Whoever closes the table under a running match gives it up.
      if (phase === 'playing') endMatch(endForGone(matchId, true, 0, matchPlayers, game()));
      closed = true;
      for (const s of seats) {
        clearPause(s);
        s.session?.send({ type: 'leave', reason: 'table-closed' });
        s.session = undefined;
      }
      for (const detach of [...attached.values()]) detach();
      try {
        publish();
      } finally {
        changes.clear();
        matches.clear();
        notices.clear();
        words.clear();
        summaries.clear();
      }
    },
    onChange: (listener) => changes.add(listener),
    onMatch: (listener) => matches.add(listener),
    onNotice: (listener) => notices.add(listener),
    onSaid: (listener) => words.add(listener),
    onSummary: (listener) => summaries.add(listener),
  };
}
