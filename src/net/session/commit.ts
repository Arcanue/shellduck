/**
 * Game model B: everybody chooses at once, and nobody can see or change a choice early
 * (synthesis §3.10 "commit-reveal, SHA-256 over round, choice and nonce"; report 05 §4.4).
 *
 * A round, for every seat:
 *
 * ```text
 *  1. choose      pick a choice, draw 16 random bytes (the nonce)
 *  2. COMMIT      send SHA-256("ducky/commit/v1" | match | round | seat | nonce | choice)
 *  3. REVEAL      once the commitment of EVERY seat is here: send nonce and choice
 *  4. check       each end hashes every reveal and compares it with that seat's commitment
 * ```
 *
 * A commitment says nothing about the choice (the nonce hides it) and fixes it (no other choice
 * hashes to it), so a modified build can neither peek before choosing nor switch after seeing. The
 * match id, round and seat are inside the hash, so a commitment cannot be replayed in another round
 * or passed off as another seat's. A reveal that does not match its commitment is cheating: the
 * match is aborted ('misbehaved'), at both ends.
 *
 * The host relays: a guest's commitment and reveal go to the host, which passes them on, so the
 * same code plays two seats or more. The host cannot use that to its advantage: it has to send its
 * own commitment before any guest reveals.
 *
 * Stalling is the one thing a cheat has left, so the host keeps two clocks: `commitLimitMs` for the
 * commitments of a round and `revealLimitMs` for the reveals. A seat that lets one run out has no
 * choice in that round (`RoundResult.choices[seat]` is undefined and the seat is in `forfeits`);
 * what that means is the game's business. Both clocks stand still while the match is held and go on
 * with what they had left (stage.ts). A guest keeps them too, for its screen.
 *
 * Rounds are numbered 1, 2, 3 … Each end opens the next one with `begin()`; what arrives for a round
 * this end has not opened yet waits. A game opens the next round as soon as the last one is resolved,
 * with the time its result takes to play out on top: a round that waited for a screen would have no
 * clock while nobody looks at that screen.
 */

import { sha256, type RandomSource } from '../crypto/primitives.js';
import { ByteReader, ByteWriter, bytesEqual } from '../transport/bytes.js';
import { Listeners } from './link.js';
import { createStageClock } from './stage.js';
import type { MatchLink } from './table.js';

export interface CommitOptions {
  /** Random bytes for the nonces: the system's generator in the hub, a seeded one in tests. */
  readonly random: RandomSource;
  /** The longest choice, bytes (default 32, at most 255). */
  readonly maxChoiceBytes?: number;
  /** How long the seats have to commit once the host opened the round (default 60 s). */
  readonly commitLimitMs?: number;
  /** How long they then have to reveal (default 10 s). */
  readonly revealLimitMs?: number;
}

/** How a round came out. */
export interface RoundResult {
  readonly round: number;
  /** The choice of each seat; undefined for a seat that forfeited the round. */
  readonly choices: readonly (Uint8Array | undefined)[];
  /** Seats that did not commit or did not reveal in time. */
  readonly forfeits: readonly number[];
}

export type ChooseResult = 'committed' | 'not-open' | 'already' | 'too-large' | 'held' | 'over';

export interface CommitStats {
  readonly rounds: number;
  /** Reveals checked against a commitment. */
  readonly verified: number;
  readonly forfeits: number;
}

export interface CommitSession {
  /** The round this end has open (0 before the first `begin`). */
  readonly round: number;
  /** 'idle' before a round; 'choosing' until this end chose; 'waiting' until every reveal is in; 'resolved'. */
  readonly phase: 'idle' | 'choosing' | 'waiting' | 'resolved';
  /** Per seat: whether its commitment for the open round has arrived (the "has chosen" lamp). */
  readonly committed: readonly boolean[];
  /** The last round's result. */
  readonly last: RoundResult | undefined;
  /** Time left for what the open round waits for (commitments, then reveals), ms. */
  leftMs(): number | undefined;
  /** The time this player still had when it chose, or has now, ms (`MatchWitness.leftMs`). */
  myLeftMs(): number | undefined;
  readonly stats: CommitStats;
  /** Opens the next round at this end and returns its number. `extraMs`: time on top for this one's commitments. */
  begin(extraMs?: number): number;
  /** The local player's choice for the open round. */
  choose(choice: Uint8Array): ChooseResult;
  onRound(listener: (result: RoundResult) => void): () => void;
  onChange(listener: () => void): () => void;
  dispose(): void;
}

const MSG = { commit: 1, reveal: 2, forfeit: 3 } as const;
const DOMAIN = new TextEncoder().encode('ducky/commit/v1');
const NONCE_BYTES = 16;
const DIGEST_BYTES = 32;

/** The commitment to `choice`. */
export function commitment(matchId: number, round: number, seat: number, nonce: Uint8Array, choice: Uint8Array): Uint8Array {
  const head = new ByteWriter(new Uint8Array(11));
  head.u32(matchId).u32(round).u8(seat).u16(choice.length);
  return sha256(DOMAIN, head.written(), nonce, choice);
}

interface RoundState {
  readonly commits: (Uint8Array | undefined)[];
  readonly reveals: (Uint8Array | undefined)[];
  readonly gone: boolean[];
  /** What this player's clock showed when it chose, or was counted out. */
  myLeftMs: number | undefined;
  mine: { readonly choice: Uint8Array; readonly nonce: Uint8Array } | undefined;
  revealed: boolean;
  resolved: boolean;
}

/** Plays rounds of blind simultaneous choices over `link`. */
export function createCommitSession(link: MatchLink, options: CommitOptions): CommitSession {
  const seats = link.names.length;
  const me = link.localSeat;
  const maxChoice = Math.max(1, Math.min(255, options.maxChoiceBytes ?? 32));
  const commitLimit = options.commitLimitMs ?? 60_000;
  const revealLimit = options.revealLimitMs ?? 10_000;

  let round = 0;
  let current: RoundState | undefined;
  let last: RoundResult | undefined;
  let disposed = false;
  /** What arrived for the round after the open one: replayed by `begin`. At most three messages a seat. */
  let early: { from: number; payload: Uint8Array }[] = [];
  const counts = { rounds: 0, verified: 0, forfeits: 0 };
  const rounds = new Listeners<RoundResult>();
  const changes = new Listeners<void>();

  const fresh = (): RoundState => ({ myLeftMs: undefined, commits: new Array<Uint8Array | undefined>(seats).fill(undefined), reveals: new Array<Uint8Array | undefined>(seats).fill(undefined), gone: new Array<boolean>(seats).fill(false), mine: undefined, revealed: false, resolved: false });
  const allCommitted = (r: RoundState): boolean => r.commits.every((c, seat) => c !== undefined || r.gone[seat]);
  const allRevealed = (r: RoundState): boolean => r.reveals.every((c, seat) => c !== undefined || r.gone[seat]);

  const send = (payload: Uint8Array, to?: number): void => void link.send(payload, to);
  const commitBytes = (seat: number, digest: Uint8Array): Uint8Array => new ByteWriter(new Uint8Array(6 + DIGEST_BYTES)).u8(MSG.commit).u32(round).u8(seat).put(digest).toBytes();
  const revealBytes = (seat: number, nonce: Uint8Array, choice: Uint8Array): Uint8Array => new ByteWriter(new Uint8Array(6 + NONCE_BYTES + choice.length)).u8(MSG.reveal).u32(round).u8(seat).put(nonce).put(choice).toBytes();
  const forfeitBytes = (seat: number): Uint8Array => new ByteWriter(new Uint8Array(6)).u8(MSG.forfeit).u32(round).u8(seat).toBytes();

  const stage = createStageClock(link, () => {
    const r = current;
    if (!link.isHost || r === undefined || r.resolved) return;
    const revealing = allCommitted(r);
    for (let seat = 0; seat < seats; seat++) {
      const missing = revealing ? r.reveals[seat] === undefined : r.commits[seat] === undefined;
      if (missing && !r.gone[seat]) drop(seat);
    }
    progress();
    // The commitments are settled now: the reveals get their own time.
    if (!revealing && !r.resolved) stage.start(revealLimit);
  });

  /** Host: `seat` is out of this round; every guest is told. */
  const drop = (seat: number): void => {
    const r = current!;
    r.gone[seat] = true;
    counts.forfeits++;
    send(forfeitBytes(seat));
  };

  /** Moves the round on as far as what is known allows. */
  const progress = (): void => {
    const r = current;
    if (r === undefined || r.resolved) return;
    if (allCommitted(r) && r.mine !== undefined && !r.revealed && !r.gone[me]) {
      r.revealed = true;
      r.reveals[me] = r.mine.choice;
      send(revealBytes(me, r.mine.nonce, r.mine.choice));
    }
    if (allCommitted(r) && allRevealed(r)) {
      r.resolved = true;
      stage.stop();
      counts.rounds++;
      last = { round, choices: r.reveals.map((c, seat) => (r.gone[seat] ? undefined : c)), forfeits: r.gone.flatMap((gone, seat) => (gone ? [seat] : [])) };
      changes.emit();
      rounds.emit(last);
      return;
    }
    changes.emit();
  };

  const handle = (from: number, payload: Uint8Array): void => {
    const cheat = (seat: number): void => link.abort('misbehaved', link.isHost ? seat : 0);
    const r0 = new ByteReader(payload);
    const type = r0.u8();
    const at = r0.u32();
    const seat = r0.u8();
    if (r0.failed || seat >= seats) return cheat(from);
    // Only the host may speak for another seat (it relays); a guest speaks for itself.
    if (link.isHost ? seat !== from : from !== 0) return cheat(from);
    if (link.isHost ? type === MSG.forfeit : seat === me && type !== MSG.forfeit) return cheat(from);
    if (at < round || (at === round && current?.resolved === true)) return; // a round that is over
    if (at === round + 1 && (current === undefined || current.resolved)) {
      // Not opened here yet. Bounded: three kinds of message a seat.
      if (early.length < seats * 3) early.push({ from, payload });
      return;
    }
    const r = current;
    if (at !== round || r === undefined) return cheat(from);
    if (type === MSG.commit) {
      const digest = r0.take(DIGEST_BYTES);
      if (r.gone[seat]) return; // too late: the host already counted this seat out
      if (r0.failed || r0.remaining !== 0 || r.commits[seat] !== undefined) return cheat(from);
      r.commits[seat] = digest.slice();
      if (link.isHost) for (let to = 0; to < seats; to++) if (to !== me && to !== seat) send(commitBytes(seat, r.commits[seat]!), to);
      if (allCommitted(r)) stage.start(revealLimit);
      return progress();
    }
    if (type === MSG.reveal) {
      const nonce = r0.take(NONCE_BYTES);
      const choice = r0.take(r0.remaining);
      const commit = r.commits[seat];
      if (r.gone[seat]) return; // too late: the host already counted this seat out
      if (r0.failed || choice.length < 1 || choice.length > maxChoice || commit === undefined || r.reveals[seat] !== undefined) return cheat(from);
      // Nobody reveals before every commitment is in, so a reveal that comes earlier is not honest.
      if (!allCommitted(r)) return cheat(from);
      counts.verified++;
      if (!bytesEqual(commitment(link.matchId, round, seat, nonce, choice), commit)) return cheat(from);
      r.reveals[seat] = choice.slice();
      if (link.isHost) for (let to = 0; to < seats; to++) if (to !== me && to !== seat) send(revealBytes(seat, nonce.slice(), r.reveals[seat]!), to);
      return progress();
    }
    if (type === MSG.forfeit) {
      if (r0.remaining !== 0) return cheat(from);
      if (!r.gone[seat]) {
        if (seat === me) r.myLeftMs ??= stage.leftMs();
        r.gone[seat] = true;
        counts.forfeits++;
      }
      return progress();
    }
    cheat(from);
  };

  const stops = [
    link.onMessage((from, payload, channel) => {
      if (!disposed && channel === 'reliable') handle(from, payload);
    }),
  ];

  return {
    get round() {
      return round;
    },
    get phase() {
      if (current === undefined) return 'idle';
      if (current.resolved) return 'resolved';
      return current.mine === undefined && !current.gone[me] ? 'choosing' : 'waiting';
    },
    get committed() {
      return current === undefined ? new Array<boolean>(seats).fill(false) : current.commits.map((c) => c !== undefined);
    },
    get last() {
      return last;
    },
    get stats() {
      return { ...counts };
    },
    leftMs: () => stage.leftMs(),
    myLeftMs: () => (current === undefined ? undefined : (current.myLeftMs ?? stage.leftMs())),
    begin(extraMs = 0) {
      if (link.ended !== undefined || disposed || (current !== undefined && !current.resolved)) return round;
      round++;
      current = fresh();
      stage.start(commitLimit + extraMs);
      const waiting = early;
      early = [];
      changes.emit();
      for (const m of waiting) if (link.ended === undefined) handle(m.from, m.payload);
      return round;
    },
    choose(choice) {
      if (link.ended !== undefined) return 'over';
      const r = current;
      if (r === undefined || r.resolved || r.gone[me]) return 'not-open';
      if (r.mine !== undefined) return 'already';
      if (choice.length < 1 || choice.length > maxChoice) return 'too-large';
      if (link.held) return 'held';
      const nonce = options.random(NONCE_BYTES).slice(0, NONCE_BYTES);
      r.mine = { choice: choice.slice(), nonce };
      r.myLeftMs = stage.leftMs();
      r.commits[me] = commitment(link.matchId, round, me, nonce, r.mine.choice);
      send(commitBytes(me, r.commits[me]!));
      if (allCommitted(r)) stage.start(revealLimit);
      progress();
      return 'committed';
    },
    onRound: (listener) => rounds.add(listener),
    onChange: (listener) => changes.add(listener),
    dispose() {
      disposed = true;
      stage.dispose();
      for (const stop of stops) stop();
      rounds.clear();
      changes.clear();
    },
  };
}
