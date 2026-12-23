import { describe, expect, it } from 'vitest';

import { NETSIM_PROFILES } from '../sim/conditions.js';
import { createRaceSession, rankRace, type RaceEntry, type RaceOptions, type RaceResult, type RaceSession } from './race.js';
import type { TableGame } from './table.js';
import { simMatch, type SimMatch } from './testkit.js';

/** A same-seed race as a LAN game. */
const DASH: TableGame = { id: 'dash', simAbi: 'dash-1', seats: { min: 2, max: 3 } };

interface Table {
  readonly m: SimMatch;
  readonly seats: RaceSession[];
  readonly results: RaceResult[][];
}

function dash(options: Parameters<typeof simMatch>[0] = {}, raceOptions: RaceOptions = {}): Table {
  const m = simMatch({ hostGames: [DASH], guestGames: [DASH], ...options });
  const results: RaceResult[][] = [];
  const seats = m.links.map((link) => {
    const session = createRaceSession(link, raceOptions);
    const mine: RaceResult[] = [];
    session.onResult((r) => mine.push(r));
    results.push(mine);
    return session;
  });
  return { m, seats, results };
}

const entry = (seat: number, score: number, ticks: number, finished = true, permille = 1000): RaceEntry => ({ seat, score, permille, finished, ticks });

describe('model C: the same seed, raced, results exchanged', () => {
  it('gives both ends the same seed to build the same board from', () => {
    const { m } = dash();
    expect(m.links[1]!.seed).toBe(m.links[0]!.seed);
    expect(m.links[0]!.seed).toBeGreaterThan(0);
  });

  it('shows the other player\'s progress and ends with the same result on both ends', () => {
    const { m, seats, results } = dash();
    const [host, guest] = seats as [RaceSession, RaceSession];
    host.report(120, 250);
    guest.report(90, 200);
    m.run(200);
    expect(guest.standings[0]).toEqual({ seat: 0, score: 120, permille: 250, finished: false, ticks: 0 });
    expect(host.standings[1]).toEqual({ seat: 1, score: 90, permille: 200, finished: false, ticks: 0 });
    guest.finish(480, 1310);
    m.run(200);
    expect(host.standings[1]).toEqual(entry(1, 480, 1310));
    expect(host.result).toBeUndefined();
    guest.report(999, 10); // finished is finished
    expect(guest.standings[1]).toEqual(entry(1, 480, 1310));
    host.finish(450, 1200);
    m.run(200);
    const result = { entries: [entry(0, 450, 1200), entry(1, 480, 1310)], order: [1, 0], winner: 1, disputed: false };
    expect(results[0]).toEqual([result]);
    expect(results[1]).toEqual([result]);
    const end = { matchId: m.links[0]!.matchId, reason: 'finished', winner: 1, seat: undefined };
    expect(m.links.map((l) => l.ended)).toEqual([end, end]);
    expect(m.guestTables[0]!.state).toMatchObject({ phase: 'finished', lastEnd: end });
  });

  it('survives a bad link (a fifth of the packets lost, stalls, overtaking): progress never goes backwards and the result is exact', () => {
    const { m, seats, results } = dash({ conditions: NETSIM_PROFILES['hostile']!, seed: 31 });
    const [host, guest] = seats as [RaceSession, RaceSession];
    const seenAtHost: number[] = [];
    const seenAtGuest: number[] = [];
    host.onChange(() => seenAtHost.push(host.standings[1]!.permille));
    guest.onChange(() => seenAtGuest.push(guest.standings[0]!.permille));
    // Six seconds of racing: each end reports 30 times a second and sends at most 10.
    for (let tick = 1; tick <= 180; tick++) {
      host.report(tick * 3, Math.min(999, tick * 5));
      guest.report(tick * 2, Math.min(999, tick * 4));
      m.run(33);
    }
    const sorted = (xs: number[]): number[] => [...xs].sort((a, b) => a - b);
    expect(seenAtHost).toEqual(sorted(seenAtHost));
    expect(seenAtGuest).toEqual(sorted(seenAtGuest));
    // Some updates were lost, most arrived.
    const distinctAtHost = new Set(seenAtHost).size;
    expect(distinctAtHost).toBeGreaterThan(20);
    expect(distinctAtHost).toBeLessThanOrEqual(61);
    host.finish(540, 180);
    guest.finish(360, 180);
    expect(m.runUntil(() => results[0]!.length === 1 && results[1]!.length === 1, 30_000)).toBe(true);
    expect(results[1]).toEqual(results[0]);
    expect(results[0]![0]).toEqual({ entries: [entry(0, 540, 180), entry(1, 360, 180)], order: [0, 1], winner: 0, disputed: false });
    expect(m.runUntil(() => m.links.every((l) => l.ended !== undefined), 30_000)).toBe(true);
    expect(m.links[1]!.ended).toEqual(m.links[0]!.ended);
    expect(m.links[0]!.ended).toMatchObject({ reason: 'finished', winner: 0 });
  });

  it('sends at most ten progress updates a second, and always the latest', () => {
    const { m, seats } = dash();
    const [host, guest] = seats as [RaceSession, RaceSession];
    let updates = 0;
    m.links[1]!.onMessage((_f, payload, channel) => void (channel === 'state' && payload[0] === 1 && updates++));
    for (let i = 1; i <= 1000; i++) {
      host.report(i, i);
      m.run(1);
    }
    m.run(200);
    expect(updates).toBeGreaterThanOrEqual(9);
    expect(updates).toBeLessThanOrEqual(11);
    expect(guest.standings[0]).toMatchObject({ score: 1000, permille: 1000 });
  });

  it('races three seats: every end sees every other, through the host', () => {
    const { m, seats, results } = dash({ guests: 2, conditions: NETSIM_PROFILES['awdl']!, seed: 6 });
    seats[1]!.report(10, 100);
    seats[2]!.report(20, 200);
    seats[0]!.report(30, 300);
    m.run(500);
    for (const s of seats) expect(s.standings.map((e) => e.score)).toEqual([30, 10, 20]);
    seats[2]!.finish(70, 300);
    seats[0]!.finish(70, 250);
    seats[1]!.finish(50, 100);
    expect(m.runUntil(() => results.every((r) => r.length === 1), 10_000)).toBe(true);
    for (const r of results) expect(r[0]).toMatchObject({ order: [0, 2, 1], winner: 0, disputed: false });
  });

  it('ranks: finished first, then score, then time; level means a draw', () => {
    expect(rankRace([entry(0, 10, 50), entry(1, 20, 90)])).toEqual({ order: [1, 0], winner: 1 });
    expect(rankRace([entry(0, 20, 95), entry(1, 20, 90)])).toEqual({ order: [1, 0], winner: 1 });
    expect(rankRace([entry(0, 20, 90), entry(1, 20, 90)])).toEqual({ order: [0, 1], winner: 'draw' });
    expect(rankRace([entry(0, 500, 0, false, 900), entry(1, 20, 90)])).toEqual({ order: [1, 0], winner: 1 });
    expect(rankRace([entry(0, 5, 0, false, 100), entry(1, 5, 0, false, 900)])).toEqual({ order: [0, 1], winner: 'draw' });
    expect(rankRace([entry(2, 7, 9), entry(0, 7, 9), entry(1, 9, 9)])).toEqual({ order: [1, 0, 2], winner: 1 });
    expect(rankRace([])).toEqual({ order: [], winner: 'draw' });
  });

  it('ends the race at the time limit: who has not finished is ranked behind who has', () => {
    const { m, seats, results } = dash({}, { limitMs: 5000 });
    const [host, guest] = seats as [RaceSession, RaceSession];
    expect(host.timeLeftMs()).toBe(5000);
    expect(guest.timeLeftMs()).toBeUndefined(); // the host keeps the clock
    guest.finish(40, 100);
    host.report(900, 990);
    m.run(2000);
    // A pause does not eat race time.
    m.hostTable.pause(true);
    m.run(30_000);
    expect(host.result).toBeUndefined();
    expect(host.timeLeftMs()).toBeGreaterThan(2900);
    m.hostTable.pause(false);
    m.run(2800);
    expect(host.result).toBeUndefined();
    m.run(400);
    const result = { entries: [entry(0, 900, 0, false, 990), entry(1, 40, 100)], order: [1, 0], winner: 1, disputed: false };
    expect(results[0]).toEqual([result]);
    expect(results[1]).toEqual([result]);
    expect(m.links[0]!.ended).toMatchObject({ reason: 'finished', winner: 1 });
  });

  it('notices when the host\'s list does not have this end\'s numbers as it sent them', () => {
    const { m, seats, results } = dash();
    seats[0]!.dispose(); // the host's honest model is replaced by raw messages
    const guest = seats[1]!;
    guest.finish(480, 1310);
    m.run(100);
    // RESULT: 2 seats; seat 0 finished with 900 in 10 ticks; seat 1 "finished with 100".
    const u32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
    m.links[0]!.send(Uint8Array.of(3, 2, 0, 1, ...u32(900), 0xe8, 3, ...u32(10), 1, 1, ...u32(100), 0xe8, 3, ...u32(1310)));
    m.run(100);
    expect(results[1]!.length).toBe(1);
    expect(results[1]![0]).toMatchObject({ winner: 0, disputed: true });
  });

  it('ends the match when a guest speaks for another seat or sends numbers out of range', () => {
    const forged = dash();
    forged.seats[1]!.dispose();
    // PROGRESS for seat 0, sent by seat 1.
    forged.m.links[1]!.sendState(Uint8Array.of(1, 0, 1, 0, 0, 0, 9, 0, 0, 0, 10, 0));
    forged.m.run(100);
    const end = { matchId: forged.m.links[0]!.matchId, reason: 'misbehaved', winner: undefined, seat: 1 };
    expect(forged.m.links.map((l) => l.ended)).toEqual([end, end]);

    const range = dash();
    range.seats[1]!.dispose();
    // PROGRESS for seat 1 at 6 % … of 65535 per mille.
    range.m.links[1]!.sendState(Uint8Array.of(1, 1, 1, 0, 0, 0, 9, 0, 0, 0, 0xff, 0xff));
    range.m.run(100);
    expect(range.m.links[0]!.ended).toMatchObject({ reason: 'misbehaved', seat: 1 });

    const twice = dash();
    twice.seats[1]!.dispose();
    const finish = Uint8Array.of(2, 1, 5, 0, 0, 0, 7, 0, 0, 0);
    twice.m.links[1]!.send(finish);
    twice.m.links[1]!.send(finish);
    twice.m.run(100);
    expect(twice.m.links[0]!.ended).toMatchObject({ reason: 'misbehaved', seat: 1 });
  });

  it('clamps what a game reports to what the wire carries', () => {
    const { m, seats } = dash();
    const [host, guest] = seats as [RaceSession, RaceSession];
    host.report(Number.NaN, 5000);
    guest.report(-12.9, -3);
    m.run(100);
    expect(guest.standings[0]).toMatchObject({ score: 0, permille: 1000 });
    expect(host.standings[1]).toMatchObject({ score: -12, permille: 0 });
    host.finish(1e12, -5);
    m.run(100);
    expect(guest.standings[0]).toEqual(entry(0, 0x7fff_ffff, 0));
  });

  it('can leave the match open for a game with several heats', () => {
    const { m, seats } = dash({}, { finishMatch: false });
    seats[0]!.finish(1, 1);
    seats[1]!.finish(2, 1);
    m.run(100);
    expect(seats[0]!.result).toMatchObject({ winner: 1 });
    expect(seats[1]!.result).toMatchObject({ winner: 1 });
    expect(m.links[0]!.ended).toBeUndefined();
  });
});
