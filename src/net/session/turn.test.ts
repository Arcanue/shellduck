import { describe, expect, it } from 'vitest';

import { NETSIM_PROFILES } from '../sim/conditions.js';
import type { MatchLink } from './table.js';
import { NIM, simMatch, type NimState, type SimMatch } from './testkit.js';
import { createTurnSession, type TurnEvent, type TurnGame, type TurnOptions, type TurnSession } from './turn.js';

interface Table {
  readonly m: SimMatch;
  readonly turns: TurnSession<NimState>[];
  readonly events: TurnEvent[][];
}

function nim(options: Parameters<typeof simMatch>[0] = {}, turnOptions: TurnOptions = {}, games: readonly TurnGame<NimState>[] = []): Table {
  const m = simMatch(options);
  const events: TurnEvent[][] = [];
  const turns = m.links.map((link, seat) => {
    const session = createTurnSession(games[seat] ?? NIM, link, turnOptions);
    const seen: TurnEvent[] = [];
    session.onChange((e) => seen.push(e));
    events.push(seen);
    return session;
  });
  return { m, turns, events };
}

/** Plays the seat to move: takes `take(seat)` stones (as many as the pile still has). Returns false when the game is over. */
function step(table: Table, take: (seat: number, state: NimState) => number = () => 1): boolean {
  const mover = table.turns.find((t) => t.myTurn);
  if (mover === undefined) return false;
  const seat = mover.toMove!;
  const n = Math.min(take(seat, mover.state), mover.state.pile);
  const turn = mover.turn;
  expect(mover.play(Uint8Array.of(n))).toBe('sent');
  // Until every end has played the move.
  expect(table.m.runUntil(() => table.turns.every((t) => t.turn > turn || t.over) && table.turns.every((t) => t.inStep), 30_000)).toBe(true);
  return true;
}

const END = (m: SimMatch): MatchLink['ended'][] => m.links.map((l) => l.ended);

describe('model A: turns with a state hash every move', () => {
  it('plays a game to its end with the hash checked on every turn', () => {
    const table = nim({ tableOptions: { pile: 'large' } });
    const { m, turns, events } = table;
    const first = turns[0]!.toMove!;
    expect(turns[1]!.toMove).toBe(first);
    let moves = 0;
    while (step(table, (seat, s) => ((s.pile + seat) % 3) + 1)) moves++;
    m.run(200);
    expect(moves).toBeGreaterThanOrEqual(7);
    // Both ends hold the same finished game.
    expect(turns[0]!.over).toBe(true);
    expect(NIM.snapshot(turns[1]!.state)).toEqual(NIM.snapshot(turns[0]!.state));
    expect(turns[0]!.turn).toBe(moves);
    expect(turns[1]!.turn).toBe(moves);
    // The same moves in the same order on both screens.
    expect(events[1]).toEqual(events[0]);
    expect(events[0]!.every((e) => e.kind === 'move')).toBe(true);
    // One hash compared per turn in each direction, none different.
    expect(turns[0]!.stats).toEqual({ moves, hashChecks: moves, mismatches: 0, resyncs: 0, rejected: 0 });
    expect(turns[1]!.stats).toEqual({ moves, hashChecks: moves, mismatches: 0, resyncs: 0, rejected: 0 });
    // The match ended with the winner the rules name, on both ends.
    const winner = NIM.winner(turns[0]!.state);
    expect(typeof winner).toBe('number');
    const end = { matchId: m.links[0]!.matchId, reason: 'finished', winner, seat: undefined };
    expect(END(m)).toEqual([end, end]);
    expect(m.hostTable.state).toMatchObject({ phase: 'finished', lastEnd: end });
    expect(m.guestTables[0]!.state).toMatchObject({ phase: 'finished', lastEnd: end });
    expect(turns[0]!.play(Uint8Array.of(1))).toBe('over');
  });

  it('plays the same over a bad link: a fifth of the packets lost, repeats, overtaking and stalls', () => {
    const table = nim({ conditions: NETSIM_PROFILES['hostile']!, seed: 11, tableOptions: { pile: 'large' } });
    let moves = 0;
    while (step(table, (seat) => seat + 1)) moves++;
    expect(table.m.runUntil(() => table.m.links.every((l) => l.ended !== undefined), 30_000)).toBe(true);
    expect(table.turns[1]!.stats).toEqual({ moves, hashChecks: moves, mismatches: 0, resyncs: 0, rejected: 0 });
    expect(NIM.snapshot(table.turns[1]!.state)).toEqual(NIM.snapshot(table.turns[0]!.state));
    expect(END(table.m)[0]).toMatchObject({ reason: 'finished' });
    expect(END(table.m)[1]).toEqual(END(table.m)[0]);
  });

  it('plays three seats, the host passing every move on', () => {
    const table = nim({ guests: 2, tableOptions: { pile: 'large' } });
    const order: number[] = [];
    table.turns[2]!.onChange((e) => e.kind === 'move' && order.push(e.seat));
    let moves = 0;
    while (step(table, () => 2)) moves++;
    table.m.run(200);
    expect(order.length).toBe(moves);
    expect(new Set(order).size).toBe(3);
    for (const t of table.turns) expect(NIM.snapshot(t.state)).toEqual(NIM.snapshot(table.turns[0]!.state));
    expect(table.turns[0]!.stats.hashChecks).toBe(moves * 2);
    const ends = END(table.m);
    expect(ends[0]).toMatchObject({ reason: 'finished', winner: NIM.winner(table.turns[0]!.state) });
    expect(ends[1]).toEqual(ends[0]);
    expect(ends[2]).toEqual(ends[0]);
  });

  it('says why a move cannot be played, before anything is sent', () => {
    const table = nim();
    const { turns, m } = table;
    const mover = turns.find((t) => t.myTurn)!;
    const other = turns.find((t) => !t.myTurn)!;
    expect(other.play(Uint8Array.of(1))).toBe('not-your-turn');
    expect(mover.play(Uint8Array.of(4))).toBe('illegal');
    expect(mover.play(new Uint8Array(0))).toBe('illegal');
    expect(mover.play(new Uint8Array(200))).toBe('illegal');
    m.hostTable.pause(true);
    m.run(100);
    expect(mover.play(Uint8Array.of(1))).toBe('held');
    m.hostTable.pause(false);
    m.run(100);
    expect(mover.play(Uint8Array.of(1))).toBe('sent');
  });

  it('detects a forced mismatch, sends the state across, and the game goes on in step', () => {
    const table = nim({ tableOptions: { pile: 'large' } });
    const { m, turns, events } = table;
    step(table);
    step(table);
    // The guest's copy goes wrong (a cosmic ray, a bug, a modified build): two stones vanish.
    turns[1]!.state.pile -= 2;
    const before = turns[0]!.stats;
    const mover = turns.find((t) => t.myTurn)!;
    expect(mover.play(Uint8Array.of(1))).toBe('sent');
    expect(m.runUntil(() => events[1]!.some((e) => e.kind === 'resynced'), 5000)).toBe(true);
    m.run(100);
    // Detected on the very next turn, at both ends.
    expect(events[1]!.map((e) => e.kind).slice(-2)).toEqual(['out-of-step', 'resynced']);
    expect(turns[1]!.stats).toMatchObject({ mismatches: 1, resyncs: 1 });
    expect(turns[0]!.stats).toMatchObject({ mismatches: before.mismatches + 1, resyncs: before.resyncs + 1 });
    // Handled: the guest holds the host's state again.
    expect(turns[1]!.inStep).toBe(true);
    expect(NIM.snapshot(turns[1]!.state)).toEqual(NIM.snapshot(turns[0]!.state));
    expect(turns[1]!.turn).toBe(turns[0]!.turn);
    expect(m.links[0]!.ended).toBeUndefined();
    // And the game runs to its end, with every later hash agreeing.
    while (step(table)) continue;
    m.run(200);
    expect(END(m)[0]).toMatchObject({ reason: 'finished', winner: NIM.winner(turns[0]!.state) });
    expect(END(m)[1]).toEqual(END(m)[0]);
    expect(turns[0]!.stats.mismatches).toBe(1);
  });

  it('stops the guest from moving while it waits for the host\'s state', () => {
    // 50 ms each way, so the wait can be seen.
    const table = nim({ tableOptions: { pile: 'large' }, conditions: { latencyMs: 50 } });
    const { m, turns } = table;
    // Make it the host's move, then break the guest's copy.
    if (turns[1]!.myTurn) step(table);
    turns[1]!.state.pile -= 1;
    expect(turns[0]!.play(Uint8Array.of(1))).toBe('sent');
    expect(m.runUntil(() => !turns[1]!.inStep, 3000)).toBe(true);
    expect(turns[1]!.myTurn).toBe(false);
    expect(turns[1]!.play(Uint8Array.of(1))).toBe('out-of-step');
    expect(m.runUntil(() => turns[1]!.inStep, 3000)).toBe(true);
    expect(turns[1]!.myTurn).toBe(true);
    expect(NIM.snapshot(turns[1]!.state)).toEqual(NIM.snapshot(turns[0]!.state));
  });

  it('ends the match as a desync on both ends when the state cannot be brought back in step', () => {
    // The guest's build hashes differently: the same bytes never agree.
    const other: TurnGame<NimState> = { ...NIM, hash: (s) => (NIM.hash(s) ^ 0x5a5a5a5a) >>> 0 };
    const table = nim({}, {}, [NIM, other]);
    const { m, turns } = table;
    const mover = turns.find((t) => t.myTurn)!;
    mover.play(Uint8Array.of(1));
    expect(m.runUntil(() => m.links.every((l) => l.ended !== undefined), 5000)).toBe(true);
    const end = { matchId: m.links[0]!.matchId, reason: 'desync', winner: undefined, seat: 1 };
    expect(END(m)).toEqual([end, end]);
    m.run(200);
    expect(m.hostTable.state).toMatchObject({ phase: 'finished', lastEnd: end });
    expect(m.guestTables[0]!.state).toMatchObject({ phase: 'finished', lastEnd: end });
    // The table is still there: they can pick another game.
    expect(m.hostTable.closed).toBe(false);
    expect(m.guestTables[0]!.status).toBe('seated');
  });

  it('ends the match as a desync when a guest needs the state again and again', () => {
    const table = nim({ tableOptions: { pile: 'large' } }, { maxResyncs: 2 });
    const { m, turns } = table;
    for (let i = 0; i < 3; i++) {
      expect(m.links[0]!.ended).toBeUndefined();
      turns[1]!.state.pile -= 1;
      const mover = turns.find((t) => t.myTurn)!;
      mover.play(Uint8Array.of(1));
      m.run(300);
    }
    expect(END(m)[0]).toMatchObject({ reason: 'desync', seat: 1, winner: undefined });
    expect(END(m)[1]).toEqual(END(m)[0]);
    expect(turns[0]!.stats).toMatchObject({ mismatches: 3, resyncs: 2 });
  });

  it('ends as a desync when a snapshot from the host is not a state', () => {
    const broken: TurnGame<NimState> = { ...NIM, snapshot: () => Uint8Array.of(1, 2, 3) };
    const table = nim({ tableOptions: { pile: 'large' } }, {}, [broken, NIM]);
    const { m, turns } = table;
    turns[1]!.state.pile -= 1;
    turns.find((t) => t.myTurn)!.play(Uint8Array.of(1));
    expect(m.runUntil(() => m.links.every((l) => l.ended !== undefined), 5000)).toBe(true);
    expect(END(m)[1]).toMatchObject({ reason: 'desync' });
    expect(END(m)[0]).toMatchObject({ reason: 'desync' });
  });

  it('refuses a move the rules do not allow, from a guest that skips its own check', () => {
    const table = nim();
    const { m, turns, events } = table;
    if (!turns[1]!.myTurn) step(table);
    const link = m.links[1]!;
    // MOVE on the wire: type 1, the turn (32 bits, low byte first), the move.
    const moveBytes = (turn: number, take: number): Uint8Array => Uint8Array.of(1, turn & 255, (turn >>> 8) & 255, (turn >>> 16) & 255, (turn >>> 24) & 255, take);
    const pile = turns[0]!.state.pile;
    link.send(moveBytes(turns[1]!.turn, 9)); // nine stones at once
    m.run(100);
    expect(turns[0]!.state.pile).toBe(pile);
    expect(events[1]!.at(-1)).toEqual({ kind: 'rejected', turn: turns[1]!.turn });
    expect(turns[0]!.stats.rejected).toBe(1);
    expect(link.ended).toBeUndefined();
    // The honest move still works afterwards.
    expect(turns[1]!.play(Uint8Array.of(1))).toBe('sent');
    m.run(100);
    expect(turns[0]!.state.pile).toBe(pile - 1);
    // A move when it is not the guest's turn is refused too.
    link.send(moveBytes(turns[0]!.turn, 1));
    m.run(100);
    expect(turns[0]!.state.pile).toBe(pile - 1);
    expect(turns[0]!.stats.rejected).toBe(2);
  });

  it('ends the match when a guest keeps sending wrong moves', () => {
    const table = nim({}, { maxRejects: 3 });
    const { m, turns } = table;
    if (!turns[1]!.myTurn) step(table);
    for (let i = 0; i < 4; i++) m.links[1]!.send(Uint8Array.of(1, turns[0]!.turn, 0, 0, 0, 200));
    m.run(200);
    const end = { matchId: m.links[0]!.matchId, reason: 'misbehaved', winner: undefined, seat: 1 };
    expect(END(m)).toEqual([end, end]);
  });

  it('counts moves for a stale or future turn, and ends the match when a guest spams them', () => {
    const table = nim({}, { maxRejects: 2 });
    const { m, turns } = table;
    if (!turns[1]!.myTurn) step(table);
    expect(turns[1]!.play(Uint8Array.of(1))).toBe('sent');
    m.run(100);
    const pile = turns[0]!.state.pile;
    const at = (turn: number): Uint8Array => Uint8Array.of(1, turn & 255, 0, 0, 0, 1);
    // One stale move (turn 0, already played) is a crossing: refused and counted, the match goes on.
    m.links[1]!.send(at(0));
    m.run(100);
    expect(turns[0]!.stats.rejected).toBe(1);
    expect(turns[0]!.state.pile).toBe(pile);
    expect(m.links[1]!.ended).toBeUndefined();
    // A move for a turn that has not come is held against the guest like any bad move.
    m.links[1]!.send(at(turns[0]!.turn + 5));
    m.run(100);
    expect(turns[0]!.stats.rejected).toBe(2);
    // Spamming stale moves ends it.
    for (let i = 0; i < 6; i++) m.links[1]!.send(at(0));
    m.run(200);
    expect(END(m)[0]).toMatchObject({ reason: 'misbehaved', seat: 1 });
    expect(turns[0]!.state.pile).toBe(pile);
  });

  it('ends the match when the host sends something that is not of the game', () => {
    const table = nim();
    const { m } = table;
    m.links[0]!.send(Uint8Array.of(77, 1, 2, 3));
    m.run(200);
    const end = { matchId: m.links[0]!.matchId, reason: 'misbehaved', winner: undefined, seat: 0 };
    expect(END(m)).toEqual([end, end]);
  });

  it('gives the game to the other player when a seat lets its time run out, and stops the clock while held', () => {
    const table = nim({}, { turnLimitMs: 30_000 });
    const { m, turns } = table;
    const toMove = turns[0]!.toMove!;
    expect(turns[0]!.turnLeftMs()).toBe(30_000);
    m.run(10_000);
    expect(turns[0]!.turnLeftMs()).toBe(20_000);
    // A pause stops the clock; resuming goes on with what was left.
    m.guestTables[0]!.pause(true);
    m.run(40_000);
    expect(m.links[0]!.ended).toBeUndefined();
    const left = turns[0]!.turnLeftMs()!;
    expect(left).toBeGreaterThan(19_500);
    m.guestTables[0]!.pause(false);
    m.run(200);
    for (const t of turns) expect(Math.abs(t.turnLeftMs()! - left)).toBeLessThan(400);
    m.run(left - 1000);
    expect(m.links[0]!.ended).toBeUndefined();
    m.run(1500);
    const end = { matchId: m.links[0]!.matchId, reason: 'turn-timeout', winner: 1 - toMove, seat: toMove };
    expect(END(m)).toEqual([end, end]);
  });

  it('a player who pauses every time the clock runs down still loses by time', () => {
    const { m, turns } = nim({}, { turnLimitMs: 30_000 });
    let played = 0;
    while (m.links[0]!.ended === undefined && played < 200_000) {
      const left = turns[0]!.turnLeftMs()!;
      const stretch = Math.max(100, left - 500);
      m.run(stretch);
      played += stretch;
      if (m.links[0]!.ended !== undefined) break;
      m.guestTables[0]!.pause(true);
      m.run(300);
      m.guestTables[0]!.pause(false);
      m.run(100);
      played += 100;
    }
    expect(END(m)[0]).toMatchObject({ reason: 'turn-timeout' });
    // The turn, and the few seconds the resumes may add to one.
    expect(played).toBeLessThan(45_000);
  });

  it('a guest that gives up while the winning move is on its way lost to that move, in both books', () => {
    const table = nim();
    const { m, turns } = table;
    while (turns[0]!.state.pile > 3 || !turns[0]!.myTurn) step(table, () => 1);
    expect(turns[0]!.play(Uint8Array.of(turns[0]!.state.pile))).toBe('sent');
    m.guestTables[0]!.forfeit();
    m.run(200);
    const end = { matchId: m.links[0]!.matchId, reason: 'finished', winner: 0, seat: undefined };
    expect(END(m)).toEqual([end, end]);
  });

  it('a host that says it won, or that the time is up, is not believed while the game says otherwise', () => {
    for (const lie of [
      { reason: 'finished', winner: 0, seat: undefined },
      { reason: 'turn-timeout', winner: 0, seat: 1 },
    ] as const) {
      const table = nim({}, { turnLimitMs: 60_000 });
      const { m, turns } = table;
      if (!turns[1]!.myTurn) step(table);
      m.run(1000);
      const matchId = m.links[1]!.matchId;
      m.guests[0]!.hostSession.send({ type: 'end', end: { matchId, ...lie } });
      m.run(100);
      expect(m.links[1]!.ended).toEqual({ matchId, reason: 'misbehaved', winner: undefined, seat: 0 });
    }
  });

  it('a move that was sent in time is not out of time, however long the host says nothing', () => {
    const table = nim({}, { turnLimitMs: 30_000 });
    const { m, turns } = table;
    if (!turns[1]!.myTurn) step(table);
    // The host's build stops answering.
    turns[0]!.dispose();
    expect(turns[1]!.play(Uint8Array.of(1))).toBe('sent');
    m.run(29_500);
    m.guests[0]!.hostSession.send({ type: 'end', end: { matchId: m.links[1]!.matchId, reason: 'turn-timeout', winner: 0, seat: 1 } });
    m.run(100);
    expect(m.links[1]!.ended).toMatchObject({ reason: 'misbehaved', winner: undefined });
  });

  it('does not let a guest hold a finished game open by never confirming the last move', () => {
    const table = nim({}, { confirmLimitMs: 2000 });
    const { m, turns } = table;
    // Play to one move before the end on honest ends.
    while (turns[0]!.state.pile > 3) step(table, () => 3);
    while (turns[0]!.state.pile > 1) step(table, () => 1);
    if (!turns[0]!.myTurn) {
      // The guest is to move: the host cannot win this one by its own move; let the guest take the last stone honestly.
      step(table);
      m.run(100);
      expect(END(m)[0]).toMatchObject({ reason: 'finished', winner: 1 });
      return;
    }
    // The guest goes deaf to the game (a build that stops answering) but stays connected.
    turns[1]!.dispose();
    expect(turns[0]!.play(Uint8Array.of(1))).toBe('sent');
    m.run(1900);
    expect(m.links[0]!.ended).toBeUndefined();
    m.run(300);
    expect(END(m)[0]).toMatchObject({ reason: 'finished', winner: 0 });
    expect(END(m)[1]).toEqual(END(m)[0]);
  });
});
