/**
 * Game model A: turns, with the host as referee and a state hash checked after every move
 * (synthesis §3.10 "turn lockstep, host validates"; report 05 §4.5).
 *
 * Both ends hold the whole game and play the same pure rules (`TurnGame`). A move happens in three
 * steps:
 *
 * ```text
 *  mover ── MOVE turn, move ─────────▶ host     the host checks seat, turn number and legality
 *  host  ── ACCEPT turn, seat, hash, move ─▶ every guest   (or REJECT turn, why, to the mover)
 *  guest ── HASH turn, hash ─────────▶ host     each guest plays the move and says what it got
 * ```
 *
 * The hash travels both ways on every turn: the host's in ACCEPT, the guest's in HASH. When they
 * differ, the host sends its state (`SYNC turn, hash, snapshot`), the guest takes it, checks that
 * the snapshot it restored hashes to what the host said, and answers `SYNCED`. A guest that needs
 * more than `maxResyncs` of those in one match, or whose restored state still disagrees, plays
 * other rules: the match is aborted as a 'desync' at both ends. A guest never plays a move its own
 * rules call illegal; it asks for the host's state instead.
 *
 * Everything a peer sends is checked: turn numbers, seats, lengths, legality, and how often it may
 * be wrong (`maxRejects`). The game's `restore` is the only code that reads a peer's bytes as a
 * state: it must range-check and throw on anything malformed.
 *
 * The match ends when the game does and every guest has confirmed the last move (so the final
 * position is checked like every other), or when a seat lets `turnLimitMs` pass without moving.
 * The clock of a turn stands still while the match is held and goes on with what it had left
 * (stage.ts).
 */

import { ByteReader, ByteWriter } from '../transport/bytes.js';
import { Listeners } from './link.js';
import { createStageClock } from './stage.js';
import type { MatchLink } from './table.js';

/** The rules of a turn-based game. Pure and deterministic: the same on both computers. */
export interface TurnGame<S> {
  /** A fresh game. */
  init(setup: { readonly seed: number; readonly seats: number; readonly round: number; readonly options: Readonly<Record<string, string>> }): S;
  /** The seat to move, or undefined when the game is over. */
  turn(state: S): number | undefined;
  /** Whether `seat` may play `move` now. Must not change the state and must not throw, whatever the bytes. */
  legal(state: S, seat: number, move: Uint8Array): boolean;
  /** Plays a legal move. */
  apply(state: S, seat: number, move: Uint8Array): void;
  /** 32 bits that differ when two states do. */
  hash(state: S): number;
  /** The whole state as bytes (at most 64 KiB), the same for equal states on every machine. */
  snapshot(state: S): Uint8Array;
  /** The state in `bytes`. The bytes come from the other computer: throws on anything that is not a state. */
  restore(bytes: Uint8Array): S;
  /** Once the game is over: the winning seat or 'draw'. */
  winner(state: S): number | 'draw' | undefined;
}

export interface TurnOptions {
  /** The longest move, bytes (default 64, at most 1024). */
  readonly maxMoveBytes?: number;
  /** State transfers one guest may need in a match before it is a desync (default 2). */
  readonly maxResyncs?: number;
  /** Wrong moves one guest may send in a match before it is misbehaving (default 8). */
  readonly maxRejects?: number;
  /**
   * How long a seat has for a move, ms. Default: no limit. Only the host's clock counts (it ends the
   * match with 'turn-timeout'); a guest keeps the same clock from the moves it sees, for its screen.
   */
  readonly turnLimitMs?: number;
  /**
   * How long the host waits for the guests' answer to the last move before it ends the match with
   * the result anyway, ms (default 10 000). A guest cannot hold a lost game open by saying nothing.
   */
  readonly confirmLimitMs?: number;
}

export type PlayResult =
  /** The move is on its way (host: it is played). */
  | 'sent'
  | 'not-your-turn'
  | 'illegal'
  /** The match is paused or waiting for a computer. */
  | 'held'
  | 'over'
  /** A move of this player is still with the host. */
  | 'pending'
  /** This end is waiting for the host's state. */
  | 'out-of-step';

export type TurnEvent =
  | { readonly kind: 'move'; readonly turn: number; readonly seat: number; readonly move: Uint8Array }
  /** The host refused this player's move (the state is unchanged). */
  | { readonly kind: 'rejected'; readonly turn: number }
  /** This end took the host's state. */
  | { readonly kind: 'resynced'; readonly turn: number }
  /** This end's state disagreed with the host's and waits for it. */
  | { readonly kind: 'out-of-step'; readonly turn: number };

export interface TurnStats {
  readonly moves: number;
  /** Hashes compared (host: guests' answers; guest: the host's). */
  readonly hashChecks: number;
  readonly mismatches: number;
  readonly resyncs: number;
  readonly rejected: number;
}

export interface TurnSession<S> {
  /** The game now. Read it, never change it. */
  readonly state: S;
  /** Moves played so far. */
  readonly turn: number;
  readonly toMove: number | undefined;
  readonly myTurn: boolean;
  readonly over: boolean;
  /** False while a guest waits for the host's state. */
  readonly inStep: boolean;
  readonly stats: TurnStats;
  /** Plays the local player's move. */
  play(move: Uint8Array): PlayResult;
  /** With a turn limit: how long the seat to move still has, ms (the host's clock decides; a guest's is its own reading). */
  turnLeftMs(): number | undefined;
  onChange(listener: (event: TurnEvent) => void): () => void;
  /** Stops listening to the match (the match itself goes on or ends by the table). */
  dispose(): void;
}

const MSG = { move: 1, accept: 2, reject: 3, hash: 4, sync: 5, synced: 6 } as const;
const MAX_SNAPSHOT = 64 * 1024;
/** Host: how many turns back a guest's hash can still be checked. */
const HASH_MEMORY = 64;

function bytesOf(build: (w: ByteWriter) => void, size: number): Uint8Array {
  const w = new ByteWriter(new Uint8Array(size));
  build(w);
  return w.toBytes();
}

/** Plays `game` over `link`: as the referee when this end hosts, as a player otherwise. */
export function createTurnSession<S>(game: TurnGame<S>, link: MatchLink, options: TurnOptions = {}): TurnSession<S> {
  const maxMove = Math.max(1, Math.min(1024, options.maxMoveBytes ?? 64));
  const maxResyncs = options.maxResyncs ?? 2;
  const maxRejects = options.maxRejects ?? 8;
  const seats = link.names.length;
  const { clock } = link;

  let state = game.init({ seed: link.seed, seats, round: link.round, options: link.options });
  let turn = 0;
  let inStep = true;
  let pending = false;
  let disposed = false;
  const counts = { moves: 0, hashChecks: 0, mismatches: 0, resyncs: 0, rejected: 0 };
  const events = new Listeners<TurnEvent>();

  // Host only.
  const hashes = new Map<number, number>([[0, game.hash(state) >>> 0]]);
  /** Per guest seat: the last turn it confirmed, how often it was resynced, how often it was wrong. */
  const guests = new Map<number, { confirmed: number; resyncs: number; rejects: number; stale: number }>();
  if (link.isHost) for (let seat = 0; seat < seats; seat++) if (seat !== link.localSeat) guests.set(seat, { confirmed: 0, resyncs: 0, rejects: 0, stale: 0 });
  let cancelConfirm: (() => void) | undefined;
  let finished = false;
  /** Guest: what this player's clock showed when it sent the move the host has not answered yet. */
  let movedWithMs: number | undefined;

  const over = (): boolean => game.turn(state) === undefined;

  const turnClock = createStageClock(link, () => {
    // A guest only shows the time and checks the host's word with it; the host's clock decides.
    const seat = game.turn(state);
    if (link.isHost && seat !== undefined) link.timeout(seat);
  });
  /** The clock of the turn that begins now. */
  const armTurnClock = (): void => {
    if (options.turnLimitMs === undefined || over() || disposed) turnClock.stop();
    else turnClock.start(options.turnLimitMs);
  };

  const finishNow = (): void => {
    if (finished) return;
    finished = true;
    cancelConfirm?.();
    cancelConfirm = undefined;
    link.finish(game.winner(state) ?? 'draw');
  };

  /** Host: the game is over and every guest confirmed the last move (or had its time to). */
  const maybeFinish = (): void => {
    if (!link.isHost || finished || !over()) return;
    for (const g of guests.values()) {
      if (g.confirmed >= turn) continue;
      cancelConfirm ??= clock.at(clock.now() + (options.confirmLimitMs ?? 10_000), finishNow);
      return;
    }
    finishNow();
  };

  /** Host: plays a checked move and tells every guest. */
  const accept = (seat: number, move: Uint8Array): void => {
    game.apply(state, seat, move);
    turn++;
    counts.moves++;
    const hash = game.hash(state) >>> 0;
    hashes.set(turn, hash);
    hashes.delete(turn - HASH_MEMORY);
    link.send(bytesOf((w) => w.u8(MSG.accept).u32(turn).u8(seat).u32(hash).put(move), 10 + move.length));
    armTurnClock();
    events.emit({ kind: 'move', turn, seat, move });
    maybeFinish();
  };

  const sendSync = (to: number): void => {
    const snapshot = game.snapshot(state);
    if (snapshot.length > MAX_SNAPSHOT) {
      link.abort('desync', to);
      return;
    }
    counts.resyncs++;
    link.send(bytesOf((w) => w.u8(MSG.sync).u32(turn).u32(hashes.get(turn)!).put(snapshot), 9 + snapshot.length), to);
  };

  const hostMessage = (from: number, r: ByteReader, type: number): void => {
    const guest = guests.get(from);
    if (guest === undefined) return;
    const wrong = (at: number, code: number): void => {
      guest.rejects++;
      counts.rejected++;
      if (guest.rejects > maxRejects) link.abort('misbehaved', from);
      else link.send(bytesOf((w) => w.u8(MSG.reject).u32(at).u8(code), 6), from);
    };
    if (type === MSG.move) {
      const at = r.u32();
      const move = r.take(r.remaining).slice();
      if (r.failed || move.length < 1 || move.length > maxMove) return wrong(at, 3);
      // A turn that has not come yet cannot have crossed anything: held against the guest like any bad move.
      if (at > turn) return wrong(at, 1);
      // A move for a turn that has passed may have crossed an accept on the wire: refused and counted,
      // and held against the guest only past a generous allowance (a hostile peer cannot spam these).
      if (at < turn) {
        counts.rejected++;
        guest.stale++;
        if (guest.stale > maxRejects * 2) link.abort('misbehaved', from);
        else link.send(bytesOf((w) => w.u8(MSG.reject).u32(at).u8(1), 6), from);
        return;
      }
      if (game.turn(state) !== from) return wrong(at, 2);
      let legal = false;
      try {
        legal = game.legal(state, from, move);
      } catch {
        legal = false;
      }
      if (!legal) return wrong(at, 3);
      accept(from, move);
      return;
    }
    if (type === MSG.hash || type === MSG.synced) {
      const at = r.u32();
      const theirs = r.u32();
      if (r.failed || r.remaining !== 0) return wrong(turn, 4);
      const mine = hashes.get(at);
      // A turn the host no longer remembers, or one it has not played: nothing to compare with.
      if (mine === undefined || at > turn) return;
      counts.hashChecks++;
      if (mine === theirs) {
        guest.confirmed = Math.max(guest.confirmed, at);
        maybeFinish();
        return;
      }
      counts.mismatches++;
      guest.resyncs++;
      // A restored state that still disagrees, or one resync too many: these two play different rules.
      if (type === MSG.synced || guest.resyncs > maxResyncs) link.abort('desync', from);
      else sendSync(from);
      return;
    }
    wrong(turn, 4);
  };

  const guestMessage = (r: ByteReader, type: number): void => {
    const broken = (): void => link.abort('misbehaved', 0);
    if (type === MSG.accept) {
      const at = r.u32();
      const seat = r.u8();
      const theirs = r.u32();
      const move = r.take(r.remaining).slice();
      if (r.failed || move.length < 1 || move.length > maxMove || seat >= seats || at !== turn + 1) return broken();
      turn = at;
      if (seat === link.localSeat) {
        pending = false;
        movedWithMs = undefined;
      }
      // Waiting for the host's state: the sync that is on its way includes this move.
      if (!inStep) return;
      let legal = false;
      try {
        legal = game.turn(state) === seat && game.legal(state, seat, move);
      } catch {
        legal = false;
      }
      if (legal) {
        game.apply(state, seat, move);
        counts.moves++;
      }
      const mine = game.hash(state) >>> 0;
      counts.hashChecks++;
      link.send(bytesOf((w) => w.u8(MSG.hash).u32(at).u32(mine), 9));
      if (legal && mine === theirs) {
        armTurnClock();
        events.emit({ kind: 'move', turn: at, seat, move });
        return;
      }
      counts.mismatches++;
      inStep = false;
      events.emit({ kind: 'out-of-step', turn: at });
      return;
    }
    if (type === MSG.reject) {
      const at = r.u32();
      r.u8();
      if (r.failed || r.remaining !== 0) return broken();
      pending = false;
      movedWithMs = undefined;
      counts.rejected++;
      events.emit({ kind: 'rejected', turn: at });
      return;
    }
    if (type === MSG.sync) {
      const at = r.u32();
      const theirs = r.u32();
      const snapshot = r.take(r.remaining);
      if (r.failed || snapshot.length > MAX_SNAPSHOT || at < turn) return broken();
      let restored: S;
      try {
        restored = game.restore(snapshot.slice());
      } catch {
        link.abort('desync');
        return;
      }
      const mine = game.hash(restored) >>> 0;
      link.send(bytesOf((w) => w.u8(MSG.synced).u32(at).u32(mine), 9));
      if (mine !== theirs) {
        // The host ends the match when it reads the answer; this end stops playing now.
        link.abort('desync');
        return;
      }
      state = restored;
      turn = at;
      inStep = true;
      pending = false;
      movedWithMs = undefined;
      armTurnClock();
      counts.resyncs++;
      events.emit({ kind: 'resynced', turn: at });
      return;
    }
    broken();
  };

  const stops = [
    link.onMessage((from, payload, channel) => {
      if (disposed || channel !== 'reliable') return;
      const r = new ByteReader(payload);
      const type = r.u8();
      if (link.isHost) hostMessage(from, r, type);
      else if (from === 0) guestMessage(r, type);
    }),
    link.onEnd(() => {
      cancelConfirm?.();
      cancelConfirm = undefined;
    }),
  ];
  link.witness({
    winner: () => (inStep && over() ? (game.winner(state) ?? 'draw') : undefined),
    leftMs: () => (game.turn(state) !== link.localSeat ? undefined : (movedWithMs ?? turnClock.leftMs())),
  });
  armTurnClock();

  return {
    get state() {
      return state;
    },
    get turn() {
      return turn;
    },
    get toMove() {
      return game.turn(state);
    },
    get myTurn() {
      return inStep && game.turn(state) === link.localSeat;
    },
    get over() {
      return over();
    },
    get inStep() {
      return inStep;
    },
    get stats() {
      return { ...counts };
    },
    play(move) {
      if (link.ended !== undefined || over()) return 'over';
      if (link.held) return 'held';
      if (!inStep) return 'out-of-step';
      if (game.turn(state) !== link.localSeat) return 'not-your-turn';
      if (pending) return 'pending';
      if (move.length < 1 || move.length > maxMove || !game.legal(state, link.localSeat, move)) return 'illegal';
      if (link.isHost) {
        accept(link.localSeat, move.slice());
        return 'sent';
      }
      if (!link.send(bytesOf((w) => w.u8(MSG.move).u32(turn).put(move), 5 + move.length))) return 'held';
      pending = true;
      movedWithMs = turnClock.leftMs();
      return 'sent';
    },
    turnLeftMs: () => turnClock.leftMs(),
    onChange: (listener) => events.add(listener),
    dispose() {
      disposed = true;
      turnClock.dispose();
      cancelConfirm?.();
      for (const stop of stops) stop();
      events.clear();
    },
  };
}
