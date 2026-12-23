/**
 * Game model C: everybody plays the same game from the same seed, alone, and the results are
 * compared (synthesis §3.10 "same seed, progress stream"; report 05 §4.4).
 *
 * The lobby's START carries the seed, so both computers build the same board. While the players
 * play, each end streams how it is doing (`PROGRESS`: a score and how far along, per mille) on the
 * unreliable channel: a lost update is replaced by the next one and a late one is never shown.
 * When a player is done its end sends `FINISH` (score and time in game ticks) on the reliable
 * channel. Once every seat finished, or the race's time limit ran out, the host sends `RESULT`
 * with every seat's numbers; every end ranks them with the same rule (`rankRace`) and a guest
 * checks that the host's list has its own numbers as it sent them (`RaceResult.disputed` when not).
 *
 * Nothing here has to be in step, so a slow or lossy link only makes the other player's bar move
 * late. A peer can lie about its own score (there is no referee for a game played alone); it cannot
 * change anybody else's, send more than the link allows, or make a number out of range count.
 */

import { ByteReader, ByteWriter } from '../transport/bytes.js';
import { Listeners } from './link.js';
import type { MatchLink } from './table.js';

export interface RaceOptions {
  /** The shortest time between two progress updates sent, ms (default 100: ten a second). */
  readonly progressEveryMs?: number;
  /** How long the race may take, ms, on the host's clock and not counting holds. Default: no limit. */
  readonly limitMs?: number;
  /** End the match with the result (default true). A game with several heats passes false and ends it itself. */
  readonly finishMatch?: boolean;
}

/** How one seat is doing, or did. */
export interface RaceEntry {
  readonly seat: number;
  readonly score: number;
  /** 0 … 1000: how far along. */
  readonly permille: number;
  readonly finished: boolean;
  /** Game ticks the seat needed; 0 until it finished. */
  readonly ticks: number;
}

export interface RaceResult {
  readonly entries: readonly RaceEntry[];
  /** Seats, best first. */
  readonly order: readonly number[];
  readonly winner: number | 'draw';
  /** This end's own numbers are not what the host's list says. */
  readonly disputed: boolean;
}

export interface RaceSession {
  /** Every seat's latest numbers, by seat. */
  readonly standings: readonly RaceEntry[];
  readonly result: RaceResult | undefined;
  /** The local player's progress. Sent at most every `progressEveryMs`; the latest value wins. */
  report(score: number, permille: number): void;
  /** The local player is done. */
  finish(score: number, ticks: number): void;
  /** With a limit, on the host: how long the race still has, ms. */
  timeLeftMs(): number | undefined;
  onChange(listener: () => void): () => void;
  onResult(listener: (result: RaceResult) => void): () => void;
  dispose(): void;
}

const MSG = { progress: 1, finish: 2, result: 3 } as const;
const SCORE_MAX = 0x7fff_ffff;

/** The largest score and tick count the wire carries; anything else is clamped before it is sent. */
const clampScore = (n: number): number => (Number.isFinite(n) ? Math.max(-SCORE_MAX, Math.min(SCORE_MAX, Math.trunc(n))) : 0);
const clampTicks = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.min(0xffff_ffff, Math.trunc(n))) : 0);
const clampPermille = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.min(1000, Math.round(n))) : 0);

/**
 * The order of a race: finished before unfinished, then the higher score, then fewer ticks, then
 * the lower seat (so the order is total). The winner is a draw when the best two are level on
 * everything but the seat.
 */
export function rankRace(entries: readonly RaceEntry[]): { readonly order: readonly number[]; readonly winner: number | 'draw' } {
  const level = (a: RaceEntry, b: RaceEntry): number => Number(b.finished) - Number(a.finished) || b.score - a.score || (a.finished ? a.ticks - b.ticks : 0);
  const sorted = [...entries].sort((a, b) => level(a, b) || a.seat - b.seat);
  const [first, second] = sorted;
  const winner = first === undefined ? 'draw' : second !== undefined && level(first, second) === 0 ? 'draw' : first.seat;
  return { order: sorted.map((e) => e.seat), winner };
}

/** Runs a same-seed race over `link`. */
export function createRaceSession(link: MatchLink, options: RaceOptions = {}): RaceSession {
  const seats = link.names.length;
  const me = link.localSeat;
  const every = Math.max(25, options.progressEveryMs ?? 100);
  const { clock } = link;

  const standings: RaceEntry[] = Array.from({ length: seats }, (_, seat) => ({ seat, score: 0, permille: 0, finished: false, ticks: 0 }));
  /** The newest progress number seen per seat: older ones are dropped. */
  const seen = new Array<number>(seats).fill(0);
  let sequence = 0;
  let lastSentAt: number | undefined;
  let cancelSend: (() => void) | undefined;
  let mineSent: { score: number; ticks: number } | undefined;
  let result: RaceResult | undefined;
  let disposed = false;
  let cancelLimit: (() => void) | undefined;
  /** Host: race time used up before the current stretch, and when that stretch began. */
  let usedMs = 0;
  let runningSince: number | undefined;

  const changes = new Listeners<void>();
  const results = new Listeners<RaceResult>();

  const progressBytes = (seat: number, seq: number): Uint8Array => {
    const e = standings[seat]!;
    return new ByteWriter(new Uint8Array(12)).u8(MSG.progress).u8(seat).u32(seq).u32(e.score).u16(e.permille).toBytes();
  };
  const finishBytes = (seat: number): Uint8Array => {
    const e = standings[seat]!;
    return new ByteWriter(new Uint8Array(10)).u8(MSG.finish).u8(seat).u32(e.score).u32(e.ticks).toBytes();
  };

  const conclude = (entries: readonly RaceEntry[], disputed: boolean): void => {
    if (result !== undefined) return;
    cancelLimit?.();
    cancelSend?.();
    cancelLimit = cancelSend = undefined;
    const ranked = rankRace(entries);
    result = { entries, order: ranked.order, winner: ranked.winner, disputed };
    changes.emit();
    results.emit(result);
    if (link.isHost && options.finishMatch !== false) link.finish(ranked.winner);
  };

  /** Host: everybody is done, or the time is up. */
  const hostResult = (): void => {
    if (!link.isHost || result !== undefined) return;
    const entries = standings.map((e) => ({ ...e }));
    const w = new ByteWriter(new Uint8Array(2 + seats * 12));
    w.u8(MSG.result).u8(seats);
    for (const e of entries) w.u8(e.seat).u8(e.finished ? 1 : 0).u32(e.score).u16(e.permille).u32(e.ticks);
    link.send(w.toBytes());
    conclude(entries, false);
  };

  const armLimit = (): void => {
    cancelLimit?.();
    cancelLimit = undefined;
    if (!link.isHost || options.limitMs === undefined || result !== undefined || disposed || link.ended !== undefined) return;
    if (link.held) {
      if (runningSince !== undefined) usedMs += clock.now() - runningSince;
      runningSince = undefined;
      return;
    }
    runningSince ??= clock.now();
    cancelLimit = clock.at(runningSince + (options.limitMs - usedMs), hostResult);
  };

  const read32 = (r: ByteReader): number => r.u32() | 0;

  const handle = (from: number, payload: Uint8Array, channel: 'reliable' | 'state'): void => {
    if (result !== undefined) return;
    const r = new ByteReader(payload);
    const type = r.u8();
    const bad = (): void => link.abort('misbehaved', link.isHost ? from : 0);
    if (type === MSG.result) {
      if (link.isHost || channel !== 'reliable') return bad();
      const count = r.u8();
      if (count !== seats) return bad();
      const entries: RaceEntry[] = [];
      for (let i = 0; i < count; i++) {
        const seat = r.u8();
        const finished = r.u8();
        const score = read32(r);
        const permille = r.u16();
        const ticks = r.u32();
        if (r.failed || seat !== i || finished > 1 || permille > 1000) return bad();
        entries.push({ seat, score, permille, finished: finished === 1, ticks });
      }
      if (r.remaining !== 0) return bad();
      const mine = entries[me]!;
      const disputed = mineSent === undefined ? mine.finished : !mine.finished || mine.score !== mineSent.score || mine.ticks !== mineSent.ticks;
      entries.forEach((e, seat) => void (standings[seat] = e));
      conclude(entries, disputed);
      return;
    }
    const seat = r.u8();
    // A guest speaks for itself; the host passes on what the others said. Nobody speaks for this end.
    if (r.failed || seat >= seats || seat === me || (link.isHost ? seat !== from : from !== 0)) return bad();
    if (type === MSG.progress) {
      const seq = r.u32();
      const score = read32(r);
      const permille = r.u16();
      if (r.failed || r.remaining !== 0 || permille > 1000) return bad();
      if (seq <= seen[seat]! || standings[seat]!.finished) return;
      seen[seat] = seq;
      standings[seat] = { seat, score, permille, finished: false, ticks: 0 };
      if (link.isHost) for (let to = 0; to < seats; to++) if (to !== me && to !== seat) link.sendState(progressBytes(seat, seq), to);
      changes.emit();
      return;
    }
    if (type === MSG.finish) {
      const score = read32(r);
      const ticks = r.u32();
      if (r.failed || r.remaining !== 0 || channel !== 'reliable') return bad();
      if (standings[seat]!.finished) return bad();
      standings[seat] = { seat, score, permille: 1000, finished: true, ticks };
      if (link.isHost) {
        for (let to = 0; to < seats; to++) if (to !== me && to !== seat) link.send(finishBytes(seat), to);
        if (standings.every((e) => e.finished)) return hostResult();
      }
      changes.emit();
      return;
    }
    bad();
  };

  const stops = [
    link.onMessage((from, payload, channel) => {
      if (!disposed) handle(from, payload, channel);
    }),
    link.onHeld(() => armLimit()),
    link.onEnd(() => {
      cancelLimit?.();
      cancelSend?.();
      cancelLimit = cancelSend = undefined;
    }),
  ];
  // The host's result decides a race: nothing here can say more about it than that.
  link.witness({ winner: () => result?.winner });
  armLimit();

  const sendProgress = (): void => {
    cancelSend = undefined;
    if (disposed || result !== undefined || link.ended !== undefined || standings[me]!.finished) return;
    lastSentAt = clock.now();
    link.sendState(progressBytes(me, ++sequence));
  };

  return {
    get standings() {
      return standings.map((e) => ({ ...e }));
    },
    get result() {
      return result;
    },
    report(score, permille) {
      if (disposed || result !== undefined || link.ended !== undefined || standings[me]!.finished) return;
      standings[me] = { seat: me, score: clampScore(score), permille: clampPermille(permille), finished: false, ticks: 0 };
      changes.emit();
      if (cancelSend !== undefined) return;
      const now = clock.now();
      if (lastSentAt === undefined || now - lastSentAt >= every) sendProgress();
      else cancelSend = clock.at(lastSentAt + every, sendProgress);
    },
    finish(score, ticks) {
      if (disposed || result !== undefined || link.ended !== undefined || standings[me]!.finished) return;
      cancelSend?.();
      cancelSend = undefined;
      standings[me] = { seat: me, score: clampScore(score), permille: 1000, finished: true, ticks: clampTicks(ticks) };
      mineSent = { score: standings[me]!.score, ticks: standings[me]!.ticks };
      link.send(finishBytes(me));
      changes.emit();
      if (link.isHost && standings.every((e) => e.finished)) hostResult();
    },
    timeLeftMs: () => (!link.isHost || options.limitMs === undefined || result !== undefined ? undefined : Math.max(0, options.limitMs - usedMs - (runningSince === undefined ? 0 : clock.now() - runningSince))),
    onChange: (listener) => changes.add(listener),
    onResult: (listener) => results.add(listener),
    dispose() {
      disposed = true;
      cancelLimit?.();
      cancelSend?.();
      for (const stop of stops) stop();
      changes.clear();
      results.clear();
    },
  };
}
