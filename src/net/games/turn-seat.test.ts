import { describe, expect, it } from 'vitest';

import type { GameEvent, GameResultEvent } from '../../engine/contracts/index.js';
import { ticTacToe } from '../../games/tic-tac-toe/engine.js';
import { TTT_NET, TTT_NET_SIM_ABI } from '../../games/tic-tac-toe/module-net.js';
import type { TttGame, TttInput } from '../../games/tic-tac-toe/module-state.js';
import { NETSIM_PROFILES, type LinkConditions } from '../sim/conditions.js';
import type { TableGame } from '../session/index.js';
import { simMatch, type SimMatch } from '../session/testkit.js';
import { createTurnSeat, netSimAbi, seatsOfLink, turnRulesOf, type TurnSeat } from './turn-seat.js';

const TTT_TABLE: TableGame = Object.freeze({ id: 'tic-tac-toe', simAbi: TTT_NET_SIM_ABI, seats: Object.freeze({ min: 2, max: 2 }) });

interface Match {
  readonly m: SimMatch;
  readonly seats: TurnSeat<TttGame, TttInput>[];
  readonly events: { event: GameEvent; seat: number }[][];
}

function match(options: { seed?: number; conditions?: LinkConditions } = {}): Match {
  const m = simMatch({ hostGames: [TTT_TABLE], guestGames: [TTT_TABLE], ...options });
  const events: { event: GameEvent; seat: number }[][] = [];
  const seats = m.links.map((link) => {
    const seat = createTurnSeat(ticTacToe, TTT_NET, link);
    const seen: { event: GameEvent; seat: number }[] = [];
    seat.onEvent((event, by) => seen.push({ event, seat: by }));
    events.push(seen);
    return seat;
  });
  return { m, seats, events };
}

/** The seat to move places on `cell`; runs until both ends played it. */
function place(t: Match, cell: number, maxMs = 30_000): void {
  const mover = t.seats.find((s) => s.myTurn);
  expect(mover, 'somebody is to move').toBeDefined();
  const turn = mover!.turn;
  expect(mover!.propose({ kind: 'place', cell })).toBe('sent');
  expect(t.m.runUntil(() => t.seats.every((s) => s.turn > turn && s.activity !== 'catching-up'), maxMs)).toBe(true);
}

const results = (t: Match, i: number): GameResultEvent[] => t.events[i]!.map((e) => e.event).filter((e): e is GameResultEvent => e.type === 'result');

describe('the network seat on the game contract (Tic-Tac-Toe, model A)', () => {
  it('derives the token and the peer-relative seats from the match', () => {
    expect(netSimAbi(ticTacToe, TTT_NET)).toBe(TTT_NET_SIM_ABI);
    const t = match();
    expect(seatsOfLink(t.m.links[0]!).map((s) => s.kind)).toEqual(['local', 'remote']);
    expect(seatsOfLink(t.m.links[1]!).map((s) => s.kind)).toEqual(['remote', 'local']);
    // Nothing in a LAN match is a bot or a provider: no seat can reach a model.
    for (const seat of t.seats) expect(seat.seats.every((s) => s.kind === 'local' || s.kind === 'remote')).toBe(true);
  });

  it('plays a whole game to a win with the game own rules, the hash checked every turn', () => {
    const t = match();
    const [host, guest] = t.seats as [TurnSeat<TttGame, TttInput>, TurnSeat<TttGame, TttInput>];
    // Round 0: seat 0 (the host, X) starts.
    expect(host.myTurn).toBe(true);
    expect(guest.activity).toBe('peer-thinking');
    for (const cell of [0, 3, 1, 4, 2]) place(t, cell);
    t.m.run(300);
    for (const seat of t.seats) {
      expect(seat.activity).toBe('over');
      expect(seat.state.phase).toBe('over');
      expect(seat.state.winner).toBe(0);
      expect(TTT_NET.snapshot(seat.state)).toEqual(TTT_NET.snapshot(host.state));
    }
    expect(t.m.links[0]!.ended).toMatchObject({ reason: 'finished', winner: 0 });
    expect(t.m.links[1]!.ended).toMatchObject({ reason: 'finished', winner: 0 });
    // The game's own result event, the same neutral one on both screens: read with localSeat it is a win for the host, a loss for the guest.
    expect(results(t, 0)).toEqual([{ type: 'result', outcome: 'win', winner: 0, stats: { round: 1, moves: 5 } }]);
    expect(results(t, 1)).toEqual(results(t, 0));
    expect(ticTacToe.events!.xpFor!(results(t, 0)[0]!, host.localSeat)).toBe(12);
    expect(ticTacToe.events!.xpFor!(results(t, 1)[0]!, guest.localSeat)).toBe(2);
    // The same cues in the same order on both screens.
    expect(t.events[1]!.map((e) => e.event)).toEqual(t.events[0]!.map((e) => e.event));
    expect(host.stats).toMatchObject({ moves: 5, mismatches: 0, resyncs: 0, rejected: 0 });
    expect(guest.stats.hashChecks).toBe(5);
  });

  it('plays a draw, and a rematch (round 1) lets the other seat start', () => {
    const t = match({ seed: 3 });
    for (const cell of [0, 1, 2, 4, 3, 5, 7, 6, 8]) place(t, cell);
    t.m.run(300);
    expect(t.seats.map((s) => TTT_NET.winner(s.state))).toEqual(['draw', 'draw']);
    expect(results(t, 0)[0]).toMatchObject({ outcome: 'draw' });
    expect(t.m.links[0]!.ended).toMatchObject({ reason: 'finished', winner: 'draw' });
    // Rematch: both want one, the host starts round 1.
    t.m.hostTable.rematch(true);
    t.m.guestTables[0]!.rematch(true);
    expect(t.m.runUntil(() => t.m.hostTable.match?.round === 1 && t.m.guestTables[0]!.match?.round === 1, 20_000)).toBe(true);
    const host = createTurnSeat(ticTacToe, TTT_NET, t.m.hostTable.match!);
    const guest = createTurnSeat(ticTacToe, TTT_NET, t.m.guestTables[0]!.match!);
    expect(host.myTurn).toBe(false);
    expect(guest.myTurn).toBe(true);
    expect(guest.propose({ kind: 'place', cell: 4 })).toBe('sent');
    expect(t.m.runUntil(() => host.turn === 1 && guest.turn === 1, 20_000)).toBe(true);
    // Seat 1 plays O wherever it moves first.
    expect(host.state.board[4]).toBe(1);
  });

  it('sends no cursor step, and turns Enter at the cursor of the picture into a cell', () => {
    const t = match();
    const [host, guest] = t.seats as [TurnSeat<TttGame, TttInput>, TurnSeat<TttGame, TttInput>];
    const before = TTT_NET.snapshot(host.state);
    expect(host.propose({ kind: 'move', dir: 'right' })).toBe('ignored');
    expect(TTT_NET.snapshot(host.state)).toEqual(before);
    const view = structuredClone(host.state);
    view.cursor[0] = 5;
    expect(host.propose({ kind: 'confirm' }, view)).toBe('sent');
    expect(t.m.runUntil(() => guest.turn === 1, 20_000)).toBe(true);
    expect(guest.state.board[5]).toBe(0);
    // 'next' is not a move over LAN (a rematch is the table's): dropped.
    expect(guest.propose({ kind: 'next' })).toBe('ignored');
  });

  it('refuses locally what is out of turn or taken, without sending it', () => {
    const t = match();
    const [host, guest] = t.seats as [TurnSeat<TttGame, TttInput>, TurnSeat<TttGame, TttInput>];
    expect(guest.propose({ kind: 'place', cell: 0 })).toBe('not-your-turn');
    place(t, 4);
    expect(guest.propose({ kind: 'place', cell: 4 })).toBe('illegal');
    expect(host.stats.rejected).toBe(0);
  });

  it('refuses and counts an illegal or out-of-turn move a forged peer sends, never applying it', () => {
    const t = match();
    const [host] = t.seats as [TurnSeat<TttGame, TttInput>, TurnSeat<TttGame, TttInput>];
    const guestLink = t.m.links[1]!;
    const forge = (turn: number, cell: number): void => {
      const bytes = new Uint8Array(6);
      bytes[0] = 1; // MOVE
      new DataView(bytes.buffer).setUint32(1, turn, true);
      bytes[5] = cell;
      expect(guestLink.send(bytes)).toBe(true);
    };
    // Out of turn: the host is to move.
    forge(0, 4);
    t.m.run(500);
    expect(host.stats.rejected).toBe(1);
    expect(host.state.board.every((c) => c === -1)).toBe(true);
    place(t, 4);
    // Taken cell, then a cell that does not exist.
    forge(1, 4);
    forge(1, 200);
    t.m.run(500);
    expect(host.stats.rejected).toBe(3);
    expect(host.state.board.filter((c) => c !== -1)).toHaveLength(1);
    expect(t.m.links[0]!.ended).toBeUndefined();
  });

  it('ends the match cleanly as a desync when the peer forges its state hash', () => {
    const t = match();
    const guestLink = t.m.links[1]!;
    place(t, 4);
    // A guest that answers every turn with a made-up hash, and a made-up state after the host's sync.
    for (let i = 0; i < 4; i++) {
      const bytes = new Uint8Array(9);
      bytes[0] = i < 3 ? 4 : 6; // HASH, then SYNCED
      new DataView(bytes.buffer).setUint32(1, 1, true);
      new DataView(bytes.buffer).setUint32(5, 0xdeadbeef, true);
      guestLink.send(bytes);
      t.m.run(200);
    }
    expect(t.m.runUntil(() => t.m.links.every((l) => l.ended !== undefined), 20_000)).toBe(true);
    expect(t.m.links[0]!.ended).toMatchObject({ reason: 'desync' });
    expect(t.m.links[1]!.ended).toMatchObject({ reason: 'desync' });
    expect(t.seats.map((s) => s.activity)).toEqual(['ended', 'ended']);
    // No result event for an aborted match: the duck gets nothing from it.
    expect(results(t, 0)).toEqual([]);
  });

  it('refuses a snapshot that is not a reachable position', () => {
    const good = TTT_NET.snapshot(turnRulesOf(ticTacToe, TTT_NET).init({ seed: 9, seats: 2, round: 0, options: {} }));
    expect(TTT_NET.restore(good).board).toEqual([-1, -1, -1, -1, -1, -1, -1, -1, -1]);
    const bad = (edit: (b: Uint8Array) => void): (() => unknown) => () => {
      const b = good.slice();
      edit(b);
      return TTT_NET.restore(b);
    };
    expect(bad((b) => (b[4] = 3))).toThrow();
    expect(bad((b) => (b[4] = b[5] = b[6] = 1))).toThrow(); // two X more than O
    expect(bad((b) => (b[13] = 1))).toThrow(); // O to move on an empty board
    expect(bad((b) => (b[18] = 1))).toThrow(); // "over" with no line and free cells
    expect(bad((b) => (b[19] = 0))).toThrow(); // a winner while in play
    expect(() => TTT_NET.restore(good.subarray(0, 25))).toThrow();
    expect(TTT_NET.input(Uint8Array.of(9))).toBeUndefined();
    expect(TTT_NET.input(Uint8Array.of(1, 2))).toBeUndefined();
  });

  it('plays the same match under NetSim: 150 ms latency, 10% loss and spikes', () => {
    const conditions: LinkConditions = { ...NETSIM_PROFILES['awdl'], latencyMs: 150, jitterMs: 20, loss: 0.1 };
    const t = match({ seed: 5, conditions });
    for (const cell of [0, 3, 1, 4, 2]) place(t, cell, 60_000);
    t.m.runUntil(() => t.m.links.every((l) => l.ended !== undefined), 60_000);
    expect(t.m.links.map((l) => l.ended?.reason)).toEqual(['finished', 'finished']);
    expect(t.seats.every((s) => s.state.winner === 0)).toBe(true);
    expect(t.seats[0]!.stats.mismatches).toBe(0);
  });
});
