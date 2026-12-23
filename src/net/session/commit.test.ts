import { describe, expect, it } from 'vitest';

import { NETSIM_PROFILES } from '../sim/conditions.js';
import { commitment, createCommitSession, type CommitOptions, type CommitSession, type RoundResult } from './commit.js';
import type { TableGame } from './table.js';
import { seededRandom, simMatch, type SimMatch } from './testkit.js';

/** Rock-paper-scissors as a LAN game: one byte, 0 rock, 1 paper, 2 scissors. */
const RPS: TableGame = { id: 'rps', simAbi: 'rps-1', seats: { min: 2, max: 3 } };

interface Table {
  readonly m: SimMatch;
  readonly seats: CommitSession[];
  readonly results: RoundResult[][];
  /** The kinds of model message each seat received, in order (1 commit, 2 reveal, 3 forfeit). */
  readonly heard: number[][];
}

function rps(options: Parameters<typeof simMatch>[0] = {}, commitOptions: Partial<CommitOptions> = {}): Table {
  const m = simMatch({ hostGames: [RPS], guestGames: [RPS], ...options });
  const results: RoundResult[][] = [];
  const heard: number[][] = [];
  const seats = m.links.map((link, seat) => {
    const kinds: number[] = [];
    link.onMessage((_from, payload) => kinds.push(payload[0]!));
    heard.push(kinds);
    const session = createCommitSession(link, { random: seededRandom(100 + seat), ...commitOptions });
    const mine: RoundResult[] = [];
    session.onRound((r) => mine.push(r));
    results.push(mine);
    return session;
  });
  return { m, seats, results, heard };
}

const choices = (r: RoundResult | undefined): (number | undefined)[] => (r?.choices ?? []).map((c) => c?.[0]);

describe('model B: blind commit and reveal', () => {
  it('reveals nothing until everybody has committed, then both ends hold the same round', () => {
    const { m, seats, results, heard } = rps();
    const [host, guest] = seats as [CommitSession, CommitSession];
    expect(host.phase).toBe('idle');
    expect(host.choose(Uint8Array.of(1))).toBe('not-open');
    expect(host.begin()).toBe(1);
    expect(guest.begin()).toBe(1);
    expect(host.phase).toBe('choosing');

    expect(host.choose(Uint8Array.of(0))).toBe('committed');
    expect(host.choose(Uint8Array.of(2))).toBe('already');
    m.run(200);
    // The guest knows that the host chose, and nothing else: all it heard is a commitment.
    expect(guest.committed).toEqual([true, false]);
    expect(heard[1]).toEqual([1]);
    expect(guest.last).toBeUndefined();
    expect(host.phase).toBe('waiting');
    expect(guest.phase).toBe('choosing');

    expect(guest.choose(Uint8Array.of(1))).toBe('committed');
    m.run(200);
    expect(heard[1]).toEqual([1, 2]);
    expect(heard[0]).toEqual([1, 2]);
    expect(choices(host.last)).toEqual([0, 1]);
    expect(results[1]).toEqual(results[0]);
    expect(results[0]).toEqual([{ round: 1, choices: [Uint8Array.of(0), Uint8Array.of(1)], forfeits: [] }]);
    expect(host.phase).toBe('resolved');
    expect(host.stats).toEqual({ rounds: 1, verified: 1, forfeits: 0 });
    expect(guest.stats).toEqual({ rounds: 1, verified: 1, forfeits: 0 });
  });

  it('plays many rounds over a bad link (a fifth of the packets lost, stalls, repeats) with the same results on both ends', () => {
    const { m, seats, results } = rps({ conditions: NETSIM_PROFILES['hostile']!, seed: 23 });
    const [host, guest] = seats as [CommitSession, CommitSession];
    const played: [number, number][] = [];
    for (let round = 1; round <= 12; round++) {
      const a = (round * 7) % 3;
      const b = (round * 5 + 1) % 3;
      played.push([a, b]);
      // Sometimes the host is first, sometimes the guest, sometimes one opens the round late.
      if (round % 3 === 0) {
        expect(host.begin()).toBe(round);
        expect(host.choose(Uint8Array.of(a))).toBe('committed');
        m.run(400);
        expect(guest.begin()).toBe(round);
        expect(guest.choose(Uint8Array.of(b))).toBe('committed');
      } else {
        guest.begin();
        host.begin();
        expect(guest.choose(Uint8Array.of(b))).toBe('committed');
        if (round % 2 === 0) m.run(150);
        expect(host.choose(Uint8Array.of(a))).toBe('committed');
      }
      expect(m.runUntil(() => host.phase === 'resolved' && guest.phase === 'resolved', 30_000)).toBe(true);
    }
    expect(results[0]!.map((r) => choices(r))).toEqual(played);
    expect(results[1]).toEqual(results[0]);
    expect(host.stats).toEqual({ rounds: 12, verified: 12, forfeits: 0 });
    expect(m.links.every((l) => l.ended === undefined)).toBe(true);
  });

  it('plays three seats: the host passes commitments and reveals on', () => {
    const { m, seats, results } = rps({ guests: 2, conditions: NETSIM_PROFILES['awdl']!, seed: 4 });
    for (const s of seats) s.begin();
    seats[2]!.choose(Uint8Array.of(2));
    m.run(300);
    expect(seats[1]!.committed).toEqual([false, false, true]);
    seats[0]!.choose(Uint8Array.of(0));
    seats[1]!.choose(Uint8Array.of(1));
    expect(m.runUntil(() => seats.every((s) => s.phase === 'resolved'), 10_000)).toBe(true);
    for (const r of results) expect(r.map((x) => choices(x))).toEqual([[0, 1, 2]]);
    for (const s of seats) expect(s.stats.verified).toBe(2);
  });

  it('binds a commitment to the match, the round, the seat, the nonce and the choice', () => {
    const nonce = seededRandom(1)(16);
    const base = commitment(7, 1, 0, nonce, Uint8Array.of(1));
    expect(base.length).toBe(32);
    expect(commitment(7, 1, 0, nonce, Uint8Array.of(1))).toEqual(base);
    for (const other of [commitment(8, 1, 0, nonce, Uint8Array.of(1)), commitment(7, 2, 0, nonce, Uint8Array.of(1)), commitment(7, 1, 1, nonce, Uint8Array.of(1)), commitment(7, 1, 0, seededRandom(2)(16), Uint8Array.of(1)), commitment(7, 1, 0, nonce, Uint8Array.of(2)), commitment(7, 1, 0, nonce, Uint8Array.of(1, 0))]) expect(other).not.toEqual(base);
  });

  it('never commits the same way twice: the nonce hides an often-used choice', () => {
    const { m, seats, heard } = rps();
    const [host, guest] = seats as [CommitSession, CommitSession];
    const commits: string[] = [];
    m.links[1]!.onMessage((_f, payload) => payload[0] === 1 && commits.push([...payload.subarray(6)].join(',')));
    for (let round = 1; round <= 4; round++) {
      host.begin();
      guest.begin();
      host.choose(Uint8Array.of(0)); // always rock
      guest.choose(Uint8Array.of(1));
      m.run(200);
    }
    expect(commits.length).toBe(4);
    expect(new Set(commits).size).toBe(4);
    expect(heard[1]!.filter((k) => k === 2).length).toBe(4);
  });

  it('ends the match when a reveal does not match its commitment (a switched choice)', () => {
    const { m, seats } = rps();
    const host = seats[0]!;
    seats[1]!.dispose(); // the guest's honest model is replaced by a cheat's raw messages
    const link = m.links[1]!;
    const nonce = seededRandom(9)(16);
    host.begin();
    // Commit to rock …
    link.send(Uint8Array.of(1, 1, 0, 0, 0, 1, ...commitment(link.matchId, 1, 1, nonce, Uint8Array.of(0))));
    host.choose(Uint8Array.of(2)); // the host plays scissors
    m.run(200);
    expect(host.committed).toEqual([true, true]);
    // … and once every commitment is in, "reveal" paper with the same nonce: not what was committed.
    link.send(Uint8Array.of(2, 1, 0, 0, 0, 1, ...nonce, 1));
    m.run(200);
    const end = { matchId: link.matchId, reason: 'misbehaved', winner: undefined, seat: 1 };
    expect(m.links.map((l) => l.ended)).toEqual([end, end]);
    expect(host.last).toBeUndefined();
    expect(m.hostTable.state).toMatchObject({ phase: 'finished', lastEnd: end });
  });

  it('ends the match when somebody reveals before every commitment is in, or commits twice', () => {
    const early = rps();
    early.seats[1]!.dispose();
    early.seats[0]!.begin();
    const nonce = seededRandom(9)(16);
    const link = early.m.links[1]!;
    link.send(Uint8Array.of(1, 1, 0, 0, 0, 1, ...commitment(link.matchId, 1, 1, nonce, Uint8Array.of(0))));
    link.send(Uint8Array.of(2, 1, 0, 0, 0, 1, ...nonce, 0)); // the host has not committed yet
    early.m.run(200);
    expect(early.m.links[0]!.ended).toMatchObject({ reason: 'misbehaved', seat: 1 });

    const twice = rps();
    twice.seats[1]!.dispose();
    twice.seats[0]!.begin();
    const l2 = twice.m.links[1]!;
    const commit = Uint8Array.of(1, 1, 0, 0, 0, 1, ...commitment(l2.matchId, 1, 1, nonce, Uint8Array.of(0)));
    l2.send(commit);
    l2.send(commit);
    twice.m.run(200);
    expect(twice.m.links[0]!.ended).toMatchObject({ reason: 'misbehaved', seat: 1 });

    // Speaking for another seat is not a guest's to do.
    const forged = rps();
    forged.seats[1]!.dispose();
    forged.seats[0]!.begin();
    const l3 = forged.m.links[1]!;
    l3.send(Uint8Array.of(1, 1, 0, 0, 0, 0, ...commitment(l3.matchId, 1, 0, nonce, Uint8Array.of(0))));
    forged.m.run(200);
    expect(forged.m.links[0]!.ended).toMatchObject({ reason: 'misbehaved', seat: 1 });
  });

  it('counts a seat out of the round when it does not commit in time, on both ends', () => {
    const { m, seats, results } = rps({}, { commitLimitMs: 3000, revealLimitMs: 1000 });
    const [host, guest] = seats as [CommitSession, CommitSession];
    host.begin();
    guest.begin();
    host.choose(Uint8Array.of(2));
    m.run(2900);
    expect(host.phase).toBe('waiting');
    m.run(300);
    const result = { round: 1, choices: [Uint8Array.of(2), undefined], forfeits: [1] };
    expect(results[0]).toEqual([result]);
    expect(results[1]).toEqual([result]);
    expect(guest.phase).toBe('resolved');
    expect(guest.choose(Uint8Array.of(1))).toBe('not-open');
    expect(host.stats.forfeits).toBe(1);
    // The next round is a fresh one.
    expect(host.begin()).toBe(2);
    expect(guest.begin()).toBe(2);
    host.choose(Uint8Array.of(0));
    guest.choose(Uint8Array.of(0));
    m.run(200);
    expect(choices(guest.last)).toEqual([0, 0]);
    expect(m.links[0]!.ended).toBeUndefined();
  });

  it('counts a seat out when it commits and then never reveals (the stall after seeing it would lose)', () => {
    const { m, seats, results } = rps({}, { commitLimitMs: 3000, revealLimitMs: 1000 });
    const host = seats[0]!;
    seats[1]!.dispose();
    const link = m.links[1]!;
    host.begin();
    link.send(Uint8Array.of(1, 1, 0, 0, 0, 1, ...commitment(link.matchId, 1, 1, seededRandom(9)(16), Uint8Array.of(0))));
    host.choose(Uint8Array.of(1));
    m.run(900);
    expect(host.phase).toBe('waiting');
    m.run(300);
    expect(results[0]).toEqual([{ round: 1, choices: [Uint8Array.of(1), undefined], forfeits: [1] }]);
  });

  it('counts the host out too when it is the one who does not choose', () => {
    const { m, seats, results } = rps({}, { commitLimitMs: 2000 });
    const [host, guest] = seats as [CommitSession, CommitSession];
    host.begin();
    guest.begin();
    guest.choose(Uint8Array.of(1));
    m.run(2300);
    const result = { round: 1, choices: [undefined, Uint8Array.of(1)], forfeits: [0] };
    expect(results[0]).toEqual([result]);
    expect(results[1]).toEqual([result]);
  });

  it('does not run the clock while the match is held', () => {
    const { m, seats } = rps({}, { commitLimitMs: 2000 });
    const [host, guest] = seats as [CommitSession, CommitSession];
    host.begin();
    guest.begin();
    host.choose(Uint8Array.of(0));
    m.guestTables[0]!.pause(true);
    m.run(10_000);
    expect(host.phase).toBe('waiting');
    expect(guest.choose(Uint8Array.of(1))).toBe('held');
    m.guestTables[0]!.pause(false);
    m.run(1500);
    expect(guest.choose(Uint8Array.of(1))).toBe('committed');
    m.run(200);
    expect(choices(host.last)).toEqual([0, 1]);
  });

  it('refuses a choice that is too long or empty', () => {
    const { seats } = rps({}, { maxChoiceBytes: 4 });
    seats[0]!.begin();
    expect(seats[0]!.choose(new Uint8Array(5))).toBe('too-large');
    expect(seats[0]!.choose(new Uint8Array(0))).toBe('too-large');
    expect(seats[0]!.choose(new Uint8Array(4))).toBe('committed');
  });
});
