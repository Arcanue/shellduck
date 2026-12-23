/**
 * What a table and a match look like from one seat, and the link a game model plays over.
 *
 * `TableState` is the same shape on the host and on a guest (the guest's is rebuilt from what the
 * host sends); `you` and `role` are the only fields that differ between the ends.
 *
 * `MatchLink` is the seam between the lobby and a game model. The lobby starts a match, hands each
 * end a `MatchLink`, and from then on carries the model's messages without reading them. The three
 * models in this folder (turn.ts, commit.ts, race.ts) are written against it, and so is the
 * real-time one that is not: see `RealtimeMatchSeam` in models.ts.
 */

import type { Clock } from '../../engine/contracts/loop.js';
import { Listeners } from './link.js';
import type { AbandonReason, EndReason, Liveness, MatchEnd, MatchStart, TablePhase, TableSummary } from './wire.js';

/** One choice a table offers for a game (identifiers only: labels are looked up locally). */
export interface TableOption {
  readonly key: string;
  readonly values: readonly string[];
  readonly default: string;
}

/** A game a table can play. */
export interface TableGame {
  readonly id: string;
  /** Both ends must have the same, or the host does not start. */
  readonly simAbi: string;
  readonly seats: { readonly min: number; readonly max: number };
  readonly options?: readonly TableOption[];
  /**
   * What a player's computer falling silent for the whole reconnect time means for the match:
   * 'no-contest' (default: nobody wins) or 'forfeit' (the others win).
   */
  readonly timeoutIs?: 'no-contest' | 'forfeit';
}

/** One seat, seen from this end. */
export interface TableSeat {
  readonly index: number;
  readonly taken: boolean;
  /** The seat's display name (clean); '' for a free seat. */
  readonly name: string;
  readonly ready: boolean;
  /** This seat holds the match. */
  readonly paused: boolean;
  /** It holds it because its player went to look at an agent session. */
  readonly away: boolean;
  readonly host: boolean;
  /** This end's own seat. */
  readonly you: boolean;
  readonly rematch: boolean;
  readonly liveness: Liveness;
  /** While the seat's computer is silent: how long the table still waits for it, ms. */
  readonly graceLeftMs: number | undefined;
  /** While the seat holds the match: how long its pause still lasts, ms. */
  readonly pauseLeftMs: number | undefined;
  /** Pauses the seat may still let run out. */
  readonly pausesLeft: number;
}

/** A table, seen from this end. A new object after every change. */
export interface TableState {
  readonly id: string;
  readonly revision: number;
  readonly role: 'host' | 'guest';
  readonly phase: TablePhase;
  readonly gameId: string | undefined;
  readonly options: Readonly<Record<string, string>>;
  readonly seats: readonly TableSeat[];
  /** This end's seat. */
  readonly you: number;
  /** The running or last match; 0 when there was none. */
  readonly matchId: number;
  /** A match runs and somebody holds it (a pause, or a computer that went silent). */
  readonly held: boolean;
  /** This player gave up and the host has not said yet how the match ended (a guest only; the match is held meanwhile). */
  readonly givingUp: boolean;
  readonly lastEnd: MatchEnd | undefined;
}

/** Why the host cannot start right now. */
export type StartBlock =
  /** No game is chosen. */
  | 'no-game'
  /** Fewer players than the game needs, or more than it takes. */
  | 'players'
  /** Somebody is not ready. */
  | 'not-ready'
  /** Somebody's build does not have the game, or has another version of it. */
  | 'missing-game'
  /** A match is running. */
  | 'playing';

/** Something that happened at the table, for a line on the screen. Names are clean. */
export type TableNotice =
  | { readonly kind: 'joined' | 'left' | 'quit' | 'timed-out' | 'lost' | 'back'; readonly seat: number; readonly name: string }
  | { readonly kind: 'pause-over'; readonly seat: number; readonly name: string }
  | { readonly kind: 'pause-refused' }
  | { readonly kind: 'match-ended'; readonly end: MatchEnd };

/**
 * Something a player said with the quick chat. It is about the table's running match, held or not, or
 * its last one, whose end the other player may still be looking at; words about an earlier one come
 * too late and are dropped. It is the table's to carry, not the match's: no game model hears of it, so
 * it cannot touch a move, a clock, a commitment or how a match ends.
 */
export interface Said {
  readonly matchId: number;
  readonly seat: number;
  /** A place in the quick chat's list, not checked: this layer does not know the list. */
  readonly what: number;
}

/** The summary a host announces to its friends. */
export function summaryOf(state: TableState): TableSummary {
  const seatsTaken = state.seats.filter((s) => s.taken).length;
  return { open: state.phase !== 'playing' && seatsTaken < state.seats.length, phase: state.phase, seatsTaken, seatsTotal: state.seats.length, gameId: state.gameId };
}

/** The winner when `seat` ends a match by giving up or leaving: the other seat of two, otherwise nobody. */
export function winnerWithout(seat: number | undefined, seats: number): number | undefined {
  return seat !== undefined && seats === 2 ? 1 - seat : undefined;
}

/** The end of a match for a reason that is about one seat. */
export function endFor(matchId: number, reason: EndReason, seat: number | undefined, seats: number, game: Pick<TableGame, 'timeoutIs'> | undefined): MatchEnd {
  const forfeits = reason === 'forfeit' || reason === 'peer-left' || reason === 'turn-timeout' || (reason === 'peer-timeout' && game?.timeoutIs === 'forfeit');
  return { matchId, reason, winner: forfeits ? winnerWithout(seat, seats) : undefined, seat };
}

/**
 * The end of a match because of the seat whose link closed. Only a player who went (left the table,
 * closed Shellduck, removed the friend) gives the match up. A computer that fell silent, or a connection
 * that broke, is nobody's doing: it ends like the reconnect time running out, and in the same way at
 * both ends, whichever of the two noticed first.
 */
export function endForGone(matchId: number, went: boolean, seat: number, seats: number, game: Pick<TableGame, 'timeoutIs'> | undefined): MatchEnd {
  return endFor(matchId, went ? 'peer-left' : 'peer-timeout', seat, seats, game);
}

/** What a game model knows from its own copy of the game, asked when the match ends for another reason or another computer says how it ended. */
export interface MatchWitness {
  /** The winner once the confirmed game is over at this end; undefined before that. */
  winner(): number | 'draw' | undefined;
  /**
   * The time this player still had, by this end's own clock, for the last thing the match waited for
   * from it, ms (as it was when the player did it). Undefined when it owed nothing, or without a limit.
   */
  leftMs?(): number | undefined;
}

/** What a match is: the same on every end but for `localSeat` and `isHost`. */
export interface MatchInfo {
  readonly matchId: number;
  /** 0 for the table's first match, then 1, 2, … */
  readonly round: number;
  /** 32 bits both ends seed their game with. */
  readonly seed: number;
  readonly gameId: string;
  readonly simAbi: string;
  readonly options: Readonly<Record<string, string>>;
  /** Display names by seat (clean). The host is seat 0. */
  readonly names: readonly string[];
  readonly localSeat: number;
  readonly isHost: boolean;
}

/** A running match, as a game model sees it. */
export interface MatchLink extends MatchInfo {
  readonly clock: Clock;
  /** The match is held: somebody paused, or a computer went silent. Models start no clock while it is. */
  readonly held: boolean;
  /** Set once the match is over. Nothing is sent or delivered afterwards. */
  readonly ended: MatchEnd | undefined;
  /**
   * Sends one model message on the reliable channel. The host names a guest's seat, or leaves `to`
   * out for every guest; a guest always sends to the host. False when it could not be sent.
   */
  send(payload: Uint8Array, to?: number): boolean;
  /** The same on the unreliable channel (at most 1000 bytes): it may be lost and never arrives late. */
  sendState(payload: Uint8Array, to?: number): boolean;
  /** Messages of this match. `from` is the sender's seat (a guest only ever hears seat 0, the host). */
  onMessage(listener: (from: number, payload: Uint8Array, channel: 'reliable' | 'state') => void): () => void;
  onHeld(listener: (held: boolean) => void): () => void;
  onEnd(listener: (end: MatchEnd) => void): () => void;
  /** The game reached its end. The host's call ends the match for everyone; a guest's is ignored (the host says so). */
  finish(winner: number | 'draw'): void;
  /**
   * This end cannot go on: its copy of the game fell out of step for good ('desync'), or the other
   * end broke the model's rules ('misbehaved', `seat` being the one that did). Ends the match for everyone.
   */
  abort(reason: 'desync' | 'misbehaved', seat?: number): void;
  /** A seat did not move in time (host only). */
  timeout(seat: number): void;
  /**
   * The local player gives up. The host's word counts for both: a guest's match ends when the host
   * has answered (a winning move that was on its way came first), or shortly after without an answer.
   */
  forfeit(): void;
  /** The game model says here what its own copy of the game knows. The last one counts. */
  witness(witness: MatchWitness): void;
}

/** What a `MatchChannel` needs from the table that owns it. */
export interface MatchCarrier {
  send(to: number | undefined, payload: Uint8Array, channel: 'reliable' | 'state'): boolean;
  /** The host ends the match; a guest asks the host to (`AbandonReason`) or does nothing (finish). */
  finish(winner: number | 'draw'): void;
  abort(reason: Exclude<AbandonReason, 'forfeit'>, seat: number | undefined): void;
  timeout(seat: number): void;
  forfeit(): void;
}

/** The `MatchLink` both kinds of table hand out. The table feeds it; the model listens. */
export class MatchChannel implements MatchLink {
  readonly matchId: number;
  readonly round: number;
  readonly seed: number;
  readonly gameId: string;
  readonly simAbi: string;
  readonly options: Readonly<Record<string, string>>;
  readonly names: readonly string[];
  readonly localSeat: number;
  readonly isHost: boolean;
  readonly clock: Clock;
  private readonly carrier: MatchCarrier;
  private isHeld = false;
  private end: MatchEnd | undefined;
  /** What the game model knows; undefined for a match without one (tests of the lobby). */
  own: MatchWitness | undefined;
  private readonly messages = new Listeners<{ from: number; payload: Uint8Array; channel: 'reliable' | 'state' }>();
  private readonly holds = new Listeners<boolean>();
  private readonly ends = new Listeners<MatchEnd>();

  constructor(start: MatchStart, isHost: boolean, clock: Clock, carrier: MatchCarrier) {
    this.matchId = start.matchId;
    this.round = start.round;
    this.seed = start.seed;
    this.gameId = start.gameId;
    this.simAbi = start.simAbi;
    this.options = Object.freeze({ ...start.options });
    this.names = Object.freeze([...start.names]);
    this.localSeat = start.you;
    this.isHost = isHost;
    this.clock = clock;
    this.carrier = carrier;
  }

  get held(): boolean {
    return this.isHeld;
  }

  get ended(): MatchEnd | undefined {
    return this.end;
  }

  send(payload: Uint8Array, to?: number): boolean {
    return this.end === undefined && this.carrier.send(to, payload, 'reliable');
  }

  sendState(payload: Uint8Array, to?: number): boolean {
    return this.end === undefined && this.carrier.send(to, payload, 'state');
  }

  onMessage(listener: (from: number, payload: Uint8Array, channel: 'reliable' | 'state') => void): () => void {
    return this.messages.add((m) => listener(m.from, m.payload, m.channel));
  }

  onHeld(listener: (held: boolean) => void): () => void {
    return this.holds.add(listener);
  }

  onEnd(listener: (end: MatchEnd) => void): () => void {
    return this.ends.add(listener);
  }

  finish(winner: number | 'draw'): void {
    if (this.end === undefined) this.carrier.finish(winner);
  }

  abort(reason: 'desync' | 'misbehaved', seat?: number): void {
    if (this.end === undefined) this.carrier.abort(reason, seat);
  }

  timeout(seat: number): void {
    if (this.end === undefined) this.carrier.timeout(seat);
  }

  forfeit(): void {
    if (this.end === undefined) this.carrier.forfeit();
  }

  witness(witness: MatchWitness): void {
    this.own = witness;
  }

  // ─── the table's side ────────────────────────────────────────────────────────────────────────

  /** A model message arrived. */
  deliver(from: number, payload: Uint8Array, channel: 'reliable' | 'state'): void {
    if (this.end === undefined) this.messages.emit({ from, payload, channel });
  }

  setHeld(held: boolean): void {
    if (this.end !== undefined || this.isHeld === held) return;
    this.isHeld = held;
    this.holds.emit(held);
  }

  /**
   * `end` as it stands once the game itself is asked: a player who gives up, leaves or is lost after
   * the move that decided the game came too late to change it.
   */
  settle(end: MatchEnd): MatchEnd {
    if (end.reason === 'finished' || end.reason === 'desync' || end.reason === 'misbehaved') return end;
    const winner = this.own?.winner();
    return winner === undefined ? end : { matchId: end.matchId, reason: 'finished', winner, seat: undefined };
  }

  /** The match is over. */
  close(end: MatchEnd): void {
    if (this.end !== undefined) return;
    this.end = end;
    this.isHeld = false;
    try {
      this.ends.emit(end);
    } finally {
      this.messages.clear();
      this.holds.clear();
      this.ends.clear();
    }
  }
}
