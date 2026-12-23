import { describe, expect, it } from 'vitest';

import { createHostTable, type HostTable } from './host.js';
import { joinTable, type GuestTable } from './guest.js';
import { DEFAULT_SESSION_TIMING } from './limits.js';
import type { MatchLink, TableGame, TableNotice } from './table.js';
import { NIM_GAME, seededRandom, simTable, type SimTable, type SimTableOptions } from './testkit.js';
import type { MatchEnd } from './wire.js';

interface Lobby {
  readonly t: SimTable;
  readonly host: HostTable;
  readonly guests: readonly GuestTable[];
  readonly hostNotices: TableNotice[];
  readonly guestNotices: TableNotice[][];
}

function lobby(options: SimTableOptions & { seats?: number; games?: undefined; hostGames?: readonly TableGame[]; guestGames?: readonly TableGame[] } = {}): Lobby {
  const t = simTable(options);
  const host = createHostTable({ clock: t.clock, random: seededRandom(7), name: 'Host Duck', games: options.hostGames ?? [NIM_GAME], ...(options.seats === undefined ? {} : { seats: options.seats }), ...(options.timing === undefined ? {} : { timing: options.timing }) });
  const hostNotices: TableNotice[] = [];
  host.onNotice((n) => hostNotices.push(n));
  const guestNotices: TableNotice[][] = [];
  const guests = t.guests.map((g) => {
    host.attach(g.hostSession);
    const guest = joinTable({ session: g.session, clock: t.clock, games: options.guestGames ?? [NIM_GAME], ...(options.timing === undefined ? {} : { timing: options.timing }) });
    const notices: TableNotice[] = [];
    guest.onNotice((n) => notices.push(n));
    guestNotices.push(notices);
    t.run(50);
    return guest;
  });
  return { t, host, guests, hostNotices, guestNotices };
}

/** A lobby with a match running; returns each end's link. */
function playing(options: Parameters<typeof lobby>[0] = {}): Lobby & { hostMatch: MatchLink; guestMatch: MatchLink } {
  const l = lobby(options);
  expect(l.host.chooseGame('nim')).toBe(true);
  l.t.run(50);
  for (const g of l.guests) g.setReady(true);
  l.t.run(50);
  expect(l.host.start()).toBeUndefined();
  l.t.run(50);
  return { ...l, hostMatch: l.host.match!, guestMatch: l.guests[0]!.match! };
}

const names = (table: { state: { seats: readonly { taken: boolean; name: string }[] } | undefined }): string[] => table.state!.seats.filter((s) => s.taken).map((s) => s.name);

describe('a table: seats, ready, game and options', () => {
  it('seats a friend who joins, and both ends show the same table', () => {
    const { host, guests, hostNotices } = lobby();
    const guest = guests[0]!;
    expect(guest.status).toBe('seated');
    expect(names(host)).toEqual(['Host Duck', 'Guest 1']);
    expect(names(guest)).toEqual(['Host Duck', 'Guest 1']);
    expect(host.state.role).toBe('host');
    expect(guest.state).toMatchObject({ role: 'guest', you: 1, phase: 'lobby', id: host.state.id, revision: host.state.revision });
    expect(guest.state!.seats.map((s) => [s.host, s.you, s.ready])).toEqual([[true, false, true], [false, true, false]]);
    expect(hostNotices).toEqual([{ kind: 'joined', seat: 1, name: 'Guest 1' }]);
    expect(host.summary()).toEqual({ open: false, phase: 'lobby', seatsTaken: 2, seatsTotal: 2, gameId: undefined });
  });

  it('refuses a friend when the table is full, and says so in words', () => {
    const { guests, host } = lobby({ guests: 2 });
    expect(guests[0]!.status).toBe('seated');
    expect(guests[1]!.status).toBe('closed');
    expect(guests[1]!.closed).toEqual({ reason: 'refused', refusal: 'full', text: "Host Duck's table is full." });
    expect(names(host)).toEqual(['Host Duck', 'Guest 1']);
  });

  it('tells a friend who joins nobody that there was no answer', () => {
    const t = simTable();
    const guest = joinTable({ session: t.guests[0]!.session, clock: t.clock, games: [NIM_GAME] });
    t.run(DEFAULT_SESSION_TIMING.joinTimeoutMs - 100);
    expect(guest.status).toBe('joining');
    t.run(200);
    expect(guest.closed).toMatchObject({ reason: 'no-answer', text: "Host Duck's computer did not answer. Try again." });
  });

  it('starts only when a game is chosen, every seat is taken and everybody is ready', () => {
    const { t, host, guests } = lobby();
    const guest = guests[0]!;
    expect(host.start()).toBe('no-game');
    expect(host.chooseGame('chess-not-here')).toBe(false);
    expect(host.chooseGame('nim')).toBe(true);
    t.run(50);
    expect(guest.state).toMatchObject({ gameId: 'nim', options: { pile: 'small' } });
    expect(host.startBlock()).toBe('not-ready');
    guest.setReady(true);
    t.run(50);
    expect(host.state.seats[1]!.ready).toBe(true);
    expect(host.startBlock()).toBeUndefined();
    // Changing an option is a new deal: the guest has to say ready again.
    expect(host.setOption('pile', 'huge')).toBe(false);
    expect(host.setOption('nope', 'large')).toBe(false);
    expect(host.setOption('pile', 'large')).toBe(true);
    t.run(50);
    expect(guest.state).toMatchObject({ options: { pile: 'large' } });
    expect(guest.state!.seats[1]!.ready).toBe(false);
    expect(host.start()).toBe('not-ready');
    guest.setReady(true);
    t.run(50);
    expect(host.start()).toBeUndefined();
    t.run(50);
    expect(host.state.phase).toBe('playing');
    expect(guest.state!.phase).toBe('playing');
  });

  it('drops a ready that was meant for an older table', () => {
    const { t, host, guests } = lobby();
    host.chooseGame('nim');
    // The guest's ready is for the revision it has seen; the host changes the table before it arrives.
    t.run(50);
    guests[0]!.setReady(true);
    host.setOption('pile', 'large');
    t.run(100);
    expect(host.state.seats[1]!.ready).toBe(false);
    expect(host.startBlock()).toBe('not-ready');
  });

  it('does not start a game a guest does not have in the same version', () => {
    const other: TableGame = { ...NIM_GAME, simAbi: 'nim-2' };
    const { t, host, guests } = lobby({ selves: [{}, { games: [{ id: 'nim', simAbi: 'nim-2' }] }], guestGames: [other] });
    host.chooseGame('nim');
    t.run(50);
    guests[0]!.setReady(true);
    t.run(50);
    expect(host.startBlock()).toBe('missing-game');
    expect(host.start()).toBe('missing-game');
    expect(host.state.phase).toBe('lobby');
  });

  it('needs enough players for the game', () => {
    const duo: TableGame = { id: 'trio', simAbi: 't-1', seats: { min: 3, max: 3 } };
    const { t, host, guests } = lobby({ seats: 3, hostGames: [duo], guestGames: [duo], selves: [{ games: [{ id: 'trio', simAbi: 't-1' }] }, { games: [{ id: 'trio', simAbi: 't-1' }] }] });
    host.chooseGame('trio');
    t.run(50);
    guests[0]!.setReady(true);
    t.run(50);
    expect(host.startBlock()).toBe('players');
  });

  it('frees the seat when a guest leaves, and the guest reads why its table is gone', () => {
    const { t, host, guests, hostNotices } = lobby();
    guests[0]!.leave();
    t.run(100);
    expect(guests[0]!.closed).toEqual({ reason: 'left', text: "You left Host Duck's table." });
    expect(names(host)).toEqual(['Host Duck']);
    expect(hostNotices.at(-1)).toEqual({ kind: 'left', seat: 1, name: 'Guest 1' });
    expect(host.summary()).toMatchObject({ open: true, seatsTaken: 1 });
  });

  it('closes for every guest when the host closes the table', () => {
    const { t, host, guests } = lobby({ guests: 2, seats: 3 });
    const summaries: unknown[] = [];
    host.onSummary((s) => summaries.push(s));
    host.close();
    t.run(100);
    for (const guest of guests) expect(guest.closed).toEqual({ reason: 'table-closed', text: 'Host Duck closed the table.' });
    expect(host.closed).toBe(true);
    expect(host.summary()).toBeUndefined();
    expect(summaries).toEqual([undefined]);
  });

  it('shows who else joined and left to a guest already seated', () => {
    const { t, guests, guestNotices } = lobby({ guests: 2, seats: 3 });
    expect(guestNotices[0]).toEqual([{ kind: 'joined', seat: 2, name: 'Guest 2' }]);
    guests[1]!.leave();
    t.run(100);
    expect(guestNotices[0]!.at(-1)).toEqual({ kind: 'left', seat: 2, name: 'Guest 2' });
    expect(names(guests[0]!)).toEqual(['Host Duck', 'Guest 1']);
  });
});

describe('a match on a table', () => {
  it('starts with the same seed, names and match on both ends, and carries the game both ways', () => {
    const { t, hostMatch, guestMatch } = playing();
    expect(guestMatch).toMatchObject({ matchId: hostMatch.matchId, seed: hostMatch.seed, round: 0, gameId: 'nim', simAbi: 'nim-1', names: ['Host Duck', 'Guest 1'], options: { pile: 'small' } });
    expect([hostMatch.localSeat, hostMatch.isHost, guestMatch.localSeat, guestMatch.isHost]).toEqual([0, true, 1, false]);
    const atHost: string[] = [];
    const atGuest: string[] = [];
    hostMatch.onMessage((from, payload, channel) => atHost.push(`${from}:${[...payload]}:${channel}`));
    guestMatch.onMessage((from, payload, channel) => atGuest.push(`${from}:${[...payload]}:${channel}`));
    expect(hostMatch.send(Uint8Array.of(1, 2))).toBe(true);
    expect(guestMatch.send(Uint8Array.of(3))).toBe(true);
    expect(guestMatch.sendState(Uint8Array.of(9))).toBe(true);
    t.run(100);
    expect(atGuest).toEqual(['0:1,2:reliable']);
    expect(atHost.sort()).toEqual(['1:3:reliable', '1:9:state']);
  });

  it('ends for everybody when the host says the game is over, and offers a rematch', () => {
    const { t, host, guests, hostMatch, guestMatch, hostNotices, guestNotices } = playing();
    const guest = guests[0]!;
    const ends: MatchEnd[] = [];
    guestMatch.onEnd((e) => ends.push(e));
    guestMatch.finish(1); // a guest cannot end a match: ignored
    t.run(50);
    expect(host.state.phase).toBe('playing');
    hostMatch.finish(1);
    t.run(50);
    const end = { matchId: hostMatch.matchId, reason: 'finished', winner: 1, seat: undefined };
    expect(ends).toEqual([end]);
    expect(hostMatch.ended).toEqual(end);
    expect(host.state).toMatchObject({ phase: 'finished', lastEnd: end });
    expect(guest.state).toMatchObject({ phase: 'finished', lastEnd: end });
    expect(host.match).toBeUndefined();
    expect(guest.match).toBeUndefined();
    expect(hostNotices.at(-1)).toEqual({ kind: 'match-ended', end });
    expect(guestNotices[0]!.at(-1)).toEqual({ kind: 'match-ended', end });
    // Nothing is sent on a match that is over.
    expect(hostMatch.send(Uint8Array.of(1))).toBe(false);

    // Rematch: only once both want it.
    host.rematch(true);
    t.run(50);
    expect(guest.state!.seats[0]!.rematch).toBe(true);
    expect(host.state.phase).toBe('finished');
    guest.rematch(true);
    t.run(50);
    expect(host.state.phase).toBe('playing');
    expect(guest.match).toMatchObject({ round: 1, matchId: host.match!.matchId });
    expect(guest.match!.matchId).not.toBe(end.matchId);
    expect(guest.state).toMatchObject({ phase: 'playing', lastEnd: undefined });
  });

  it('goes back to choosing a game when the host wants to', () => {
    const { t, host, guests, hostMatch } = playing();
    hostMatch.finish('draw');
    t.run(50);
    host.toLobby();
    t.run(50);
    expect(host.state).toMatchObject({ phase: 'lobby', lastEnd: undefined });
    expect(guests[0]!.state).toMatchObject({ phase: 'lobby', lastEnd: undefined });
    expect(guests[0]!.state!.seats[1]!.ready).toBe(false);
  });

  it('gives the match to the other player when one gives up', () => {
    const a = playing();
    a.guests[0]!.forfeit();
    // The host's word counts: until it is here the match stands still and says why.
    expect(a.guests[0]!.state).toMatchObject({ phase: 'playing', held: true, givingUp: true });
    expect(a.guestMatch.held).toBe(true);
    a.t.run(50);
    expect(a.host.state).toMatchObject({ phase: 'finished', lastEnd: { reason: 'forfeit', winner: 0, seat: 1 } });
    expect(a.guests[0]!.state).toMatchObject({ phase: 'finished', givingUp: false, held: false });
    expect(a.guests[0]!.state!.lastEnd).toEqual(a.host.state.lastEnd);

    const b = playing();
    b.host.forfeit();
    b.t.run(50);
    expect(b.host.state.lastEnd).toMatchObject({ reason: 'forfeit', winner: 1, seat: 0 });
    expect(b.guests[0]!.state!.lastEnd).toEqual(b.host.state.lastEnd);
  });

  it('a guest that gives up and hears nothing books its own loss after a moment', () => {
    const { t, guests, guestMatch } = playing();
    t.cut();
    guests[0]!.forfeit();
    t.run(DEFAULT_SESSION_TIMING.giveUpWaitMs - 100);
    expect(guestMatch.ended).toBeUndefined();
    t.run(200);
    expect(guestMatch.ended).toEqual({ matchId: guestMatch.matchId, reason: 'forfeit', winner: 0, seat: 1 });
  });

  it('when both give up at once the host was first, on both computers', () => {
    const { t, host, guests, hostMatch, guestMatch } = playing();
    guests[0]!.forfeit();
    host.forfeit();
    t.run(100);
    expect(hostMatch.ended).toEqual({ matchId: hostMatch.matchId, reason: 'forfeit', winner: 1, seat: 0 });
    expect(guestMatch.ended).toEqual(hostMatch.ended);
  });

  it('going after the move that decided the game changes nothing, for the guest and for the host', () => {
    const go: Record<string, (l: ReturnType<typeof playing>) => void> = {
      'the guest gives up': (l) => l.guests[0]!.forfeit(),
      'the guest leaves': (l) => l.guests[0]!.leave(),
      'the guest closes Shellduck': (l) => l.t.guests[0]!.session.close('quit'),
      'the host gives up': (l) => l.host.forfeit(),
      'the host closes the table': (l) => l.host.close(),
    };
    for (const [who, now] of Object.entries(go)) {
      const l = playing();
      // Both copies of the game are over; the host has not said so yet.
      for (const link of [l.hostMatch, l.guestMatch]) link.witness({ winner: () => 1 });
      now(l);
      l.t.run(100);
      const end = { matchId: l.hostMatch.matchId, reason: 'finished', winner: 1, seat: undefined };
      expect([l.hostMatch.ended, l.guestMatch.ended], who).toEqual([end, end]);
    }
  });

  it('holds while anybody pauses: when both pause, both have to resume', () => {
    const { t, host, guests, hostMatch, guestMatch } = playing();
    const guest = guests[0]!;
    const holds: boolean[] = [];
    guestMatch.onHeld((h) => holds.push(h));
    expect(host.pause(true)).toBe(true);
    expect(guest.pause(true, 'away')).toBe(true);
    t.run(50);
    expect(hostMatch.held).toBe(true);
    expect(guestMatch.held).toBe(true);
    expect(host.state.seats.map((s) => [s.paused, s.away])).toEqual([[true, false], [true, true]]);
    expect(guest.state!.seats.map((s) => [s.paused, s.away])).toEqual([[true, false], [true, true]]);
    expect(guest.state!.seats[1]!.pauseLeftMs).toBeGreaterThan(DEFAULT_SESSION_TIMING.pauseLimitMs - 200);
    // One resumes: still held by the other.
    expect(host.pause(false)).toBe(true);
    t.run(50);
    expect(hostMatch.held).toBe(true);
    expect(guestMatch.held).toBe(true);
    expect(guest.pause(false)).toBe(true);
    t.run(50);
    expect(hostMatch.held).toBe(false);
    expect(guestMatch.held).toBe(false);
    expect(holds).toEqual([true, false]);
    expect(host.pause(false)).toBe(false);
  });

  it('ends a pause after its time, and a player who lets two run out gets no third', () => {
    const { t, host, guests, hostMatch, hostNotices, guestNotices } = playing({ timing: { pauseLimitMs: 2000 } });
    const guest = guests[0]!;
    for (let i = 0; i < 2; i++) {
      expect(guest.pause(true)).toBe(true);
      t.run(1900);
      expect(hostMatch.held).toBe(true);
      t.run(200);
      expect(hostMatch.held).toBe(false);
      expect(hostNotices.at(-1)).toEqual({ kind: 'pause-over', seat: 1, name: 'Guest 1' });
      expect(guest.state!.seats[1]!.paused).toBe(false);
    }
    expect(guest.state!.seats[1]!.pausesLeft).toBe(0);
    expect(guest.pause(true)).toBe(false);
    expect(guestNotices[0]!.at(-1)).toEqual({ kind: 'pause-refused' });
    expect(hostMatch.held).toBe(false);
    // The other player still has theirs, and a pause resumed in time costs nothing.
    expect(host.pause(true)).toBe(true);
    t.run(500);
    expect(host.pause(false)).toBe(true);
    expect(host.state.seats[0]!.pausesLeft).toBe(2);
  });

  it('a row of pauses that each end just in time runs out like one', () => {
    const { t, guests, hostMatch, hostNotices } = playing({ timing: { pauseLimitMs: 2000 } });
    const guest = guests[0]!;
    let heldMs = 0;
    for (let i = 0; i < 40 && guest.state!.seats[1]!.pausesLeft > 0; i++) {
      expect(guest.pause(true)).toBe(true);
      for (let ms = 0; ms < 1900; ms += 10) {
        t.run(10);
        if (hostMatch.held) heldMs += 10;
      }
      guest.pause(false);
      t.run(100);
    }
    expect(hostNotices.filter((n) => n.kind === 'pause-over')).toHaveLength(2);
    expect(guest.state!.seats[1]!.pausesLeft).toBe(0);
    // Two whole pauses, and what the short stretches between them gave back.
    expect(heldMs).toBeLessThan(5000);
  });

  it('a pause a while after another one is a whole one again', () => {
    const { t, host } = playing({ timing: { pauseLimitMs: 2000 } });
    host.pause(true);
    t.run(1500);
    host.pause(false);
    t.run(500);
    host.pause(true);
    expect(host.state.seats[0]!.pauseLeftMs).toBe(1000);
    host.pause(false);
    t.run(3000);
    host.pause(true);
    expect(host.state.seats[0]!.pauseLeftMs).toBe(2000);
  });

  it('refuses a newcomer while a match runs', () => {
    const { t, host, guests } = playing({ guests: 1, seats: 3 });
    expect(guests[0]!.state!.phase).toBe('playing');
    const late = simTable({ seed: 2 });
    host.attach(late.guests[0]!.hostSession);
    // The table is the host's; this second network only lends a session to knock with.
    const knock = joinTable({ session: late.guests[0]!.session, clock: late.clock, games: [NIM_GAME] });
    late.guests[0]!.hostSession.onMessage(() => undefined);
    late.run(100);
    t.run(100);
    expect(knock.status).toBe('closed');
    expect(knock.closed).toMatchObject({ reason: 'refused', refusal: 'playing' });
    expect(knock.closed!.text).toBe('Host Duck is in the middle of a match. Try again when it is over.');
  });

  it('moves players up over a free seat when a match begins', () => {
    const { t, host, guests } = lobby({ guests: 2, seats: 3 });
    guests[0]!.leave();
    t.run(50);
    host.chooseGame('nim');
    t.run(50);
    guests[1]!.setReady(true);
    t.run(50);
    expect(host.start()).toBeUndefined();
    t.run(50);
    expect(guests[1]!.match).toMatchObject({ localSeat: 1, names: ['Host Duck', 'Guest 2'] });
    expect(guests[1]!.state).toMatchObject({ you: 1, phase: 'playing' });
  });
});

describe('a table when a computer goes quiet, comes back, or leaves', () => {
  it('holds the match while a guest is silent and goes on when it is back inside the time', () => {
    const { t, host, guests, hostMatch, guestMatch, hostNotices, guestNotices } = playing();
    const guest = guests[0]!;
    const got: number[] = [];
    hostMatch.onMessage((_from, payload) => got.push(payload[0]!));
    t.cut();
    t.run(DEFAULT_SESSION_TIMING.waitNoticeMs + 600);
    // Both ends say the same: waiting, with the time left.
    expect(hostMatch.held).toBe(true);
    expect(guestMatch.held).toBe(true);
    expect(host.state.seats[1]).toMatchObject({ liveness: 'waiting' });
    expect(guest.state!.seats[0]).toMatchObject({ liveness: 'waiting' });
    expect(host.state.seats[1]!.graceLeftMs).toBeGreaterThan(20_000);
    expect(guest.state!.seats[0]!.graceLeftMs).toBeGreaterThan(20_000);
    expect(host.state.held).toBe(true);
    expect(guest.state!.held).toBe(true);
    // What is sent meanwhile is not lost.
    guestMatch.send(Uint8Array.of(42));
    t.run(10_000);
    expect(host.state.phase).toBe('playing');
    t.mend();
    expect(t.runUntil(() => !hostMatch.held && !guestMatch.held, 5000)).toBe(true);
    // The transport sends it again within its longest retransmit time (1 s).
    expect(t.runUntil(() => got.length > 0, 1500)).toBe(true);
    expect(got).toEqual([42]);
    expect(hostNotices.at(-1)).toEqual({ kind: 'back', seat: 1, name: 'Guest 1' });
    expect(guestNotices[0]!.at(-1)).toEqual({ kind: 'back', seat: 0, name: 'Host Duck' });
    expect(host.state).toMatchObject({ phase: 'playing', held: false });
    expect(guest.state).toMatchObject({ phase: 'playing', held: false });
    expect(host.state.seats[1]!.graceLeftMs).toBeUndefined();
  });

  it('ends the match for the one who stayed when the other does not come back', () => {
    const { t, host, guests, hostMatch, guestMatch, hostNotices } = playing();
    const guest = guests[0]!;
    t.cut();
    t.run(DEFAULT_SESSION_TIMING.reconnectGraceMs + 1500);
    // The host: the seat is free again, the match is over, nobody is blamed for a dead network.
    expect(hostMatch.ended).toEqual({ matchId: hostMatch.matchId, reason: 'peer-timeout', winner: undefined, seat: 1 });
    expect(host.state).toMatchObject({ phase: 'finished', held: false });
    expect(names(host)).toEqual(['Host Duck']);
    expect(hostNotices.filter((n) => n.kind !== 'match-ended').at(-1)).toEqual({ kind: 'timed-out', seat: 1, name: 'Guest 1' });
    expect(host.summary()).toMatchObject({ open: true, seatsTaken: 1 });
    // The guest: its table is gone, with the reason.
    expect(guestMatch.ended).toEqual({ matchId: hostMatch.matchId, reason: 'peer-timeout', winner: undefined, seat: 0 });
    expect(guest.closed).toEqual({ reason: 'host-timeout', text: 'Host Duck did not come back in time, so the table is gone.' });
    expect(guest.match).toBeUndefined();
  });

  it('counts a timeout as a loss for games that say so', () => {
    const strict: TableGame = { ...NIM_GAME, timeoutIs: 'forfeit' };
    const { t, hostMatch, guestMatch } = playing({ hostGames: [strict], guestGames: [strict] });
    t.cut();
    t.run(DEFAULT_SESSION_TIMING.reconnectGraceMs + 1500);
    expect(hostMatch.ended).toMatchObject({ reason: 'peer-timeout', winner: 0, seat: 1 });
    expect(guestMatch.ended).toMatchObject({ reason: 'peer-timeout', winner: 1, seat: 0 });
  });

  it('ends the match at once when a guest quits, and the host keeps its table', () => {
    const { t, host, hostMatch, hostNotices } = playing();
    t.guests[0]!.session.close('quit');
    t.run(200);
    expect(hostMatch.ended).toEqual({ matchId: hostMatch.matchId, reason: 'peer-left', winner: 0, seat: 1 });
    expect(hostNotices.filter((n) => n.kind !== 'match-ended').at(-1)).toEqual({ kind: 'quit', seat: 1, name: 'Guest 1' });
    expect(host.state.phase).toBe('finished');
    expect(host.closed).toBe(false);
    expect(names(host)).toEqual(['Host Duck']);
  });

  it('ends the match and the table for a guest whose host quits', () => {
    const { t, guests, guestMatch } = playing();
    t.guests[0]!.hostSession.close('quit');
    t.run(200);
    expect(guestMatch.ended).toEqual({ matchId: guestMatch.matchId, reason: 'peer-left', winner: 1, seat: 0 });
    expect(guests[0]!.closed).toEqual({ reason: 'host-quit', text: 'Host Duck closed Shellduck or turned Friends off, so the table is gone.' });
  });

  it('ends the match when a guest leaves the table in the middle', () => {
    const { t, host, guests, hostMatch, guestMatch } = playing();
    guests[0]!.leave();
    expect(guestMatch.ended).toMatchObject({ reason: 'peer-left', seat: 1, winner: 0 });
    t.run(100);
    expect(hostMatch.ended).toEqual({ matchId: hostMatch.matchId, reason: 'peer-left', winner: 0, seat: 1 });
    expect(names(host)).toEqual(['Host Duck']);
  });

  it('a host that closes the table in the middle gives the match up', () => {
    const { t, host, guests, guestMatch, hostMatch } = playing();
    host.close();
    t.run(100);
    expect(hostMatch.ended).toEqual({ matchId: hostMatch.matchId, reason: 'peer-left', winner: 1, seat: 0 });
    expect(guestMatch.ended).toEqual(hostMatch.ended);
    expect(guests[0]!.closed?.reason).toBe('table-closed');
  });

  it('a player who closes the session itself loses, whichever end it is: closing Shellduck, removing the friend', () => {
    for (const reason of ['quit', 'unfriended'] as const)
      for (const who of [0, 1]) {
        const { t, hostMatch, guestMatch } = playing();
        (who === 0 ? t.guests[0]!.hostSession : t.guests[0]!.session).close(reason);
        t.run(100);
        const end = { matchId: hostMatch.matchId, reason: 'peer-left', winner: 1 - who, seat: who };
        expect([hostMatch.ended, guestMatch.ended], `${reason} by seat ${who}`).toEqual([end, end]);
      }
  });

  it('a connection that breaks is nobody\'s doing: no winner, whichever end noticed first', () => {
    for (const who of [0, 1]) {
      const { t, host, guests, hostMatch, guestMatch, hostNotices } = playing();
      // One end's transport gives the link up (its computer slept); the other end only sees it close.
      (who === 0 ? t.guests[0]!.hostConnection : t.guests[0]!.guestConnection).close(0);
      t.run(100);
      expect(hostMatch.ended).toEqual({ matchId: hostMatch.matchId, reason: 'peer-timeout', winner: undefined, seat: 1 });
      expect(guestMatch.ended).toEqual({ matchId: hostMatch.matchId, reason: 'peer-timeout', winner: undefined, seat: 0 });
      expect(hostNotices.filter((n) => n.kind !== 'match-ended').at(-1)).toEqual({ kind: 'lost', seat: 1, name: 'Guest 1' });
      expect(names(host)).toEqual(['Host Duck']);
      expect(guests[0]!.closed?.reason).toBe('host-lost');
    }
  });

  it('frees the seat of a guest who is silent in the lobby for the whole time', () => {
    const { t, host, guests, hostNotices } = lobby();
    t.cut();
    t.run(DEFAULT_SESSION_TIMING.reconnectGraceMs + 1500);
    expect(names(host)).toEqual(['Host Duck']);
    expect(hostNotices.at(-1)).toEqual({ kind: 'timed-out', seat: 1, name: 'Guest 1' });
    expect(host.state.phase).toBe('lobby');
    expect(guests[0]!.closed?.reason).toBe('host-timeout');
  });
});

describe('a table and a peer that does not play fair', () => {
  it('ignores what only a host may send, when a guest sends it', () => {
    const { t, host, hostMatch } = playing();
    const session = t.guests[0]!.session;
    session.send({ type: 'end', end: { matchId: hostMatch.matchId, reason: 'finished', winner: 1, seat: undefined } });
    session.send({ type: 'start', match: { matchId: 99, round: 0, seed: 1, gameId: 'nim', simAbi: 'nim-1', options: {}, names: ['a', 'b'], you: 1 } });
    session.send({ type: 'refused', reason: 'full' });
    session.send({ type: 'leave', reason: 'table-closed' });
    t.run(100);
    // 'leave' is a leave whatever reason it names; the rest changed nothing.
    expect(hostMatch.ended).toMatchObject({ reason: 'peer-left', winner: 0 });
    expect(host.closed).toBe(false);
  });

  it('drops game messages of another match', () => {
    const { t, hostMatch } = playing();
    const got: number[] = [];
    hostMatch.onMessage((_f, p) => got.push(p[0]!));
    t.guests[0]!.session.send({ type: 'game', matchId: hostMatch.matchId + 2, payload: Uint8Array.of(1) });
    t.guests[0]!.session.send({ type: 'abandon', matchId: hostMatch.matchId + 2, reason: 'forfeit' });
    t.guests[0]!.session.send({ type: 'game', matchId: hostMatch.matchId, payload: Uint8Array.of(2) });
    t.run(100);
    expect(got).toEqual([2]);
    expect(hostMatch.ended).toBeUndefined();
  });

  it('leaves a host that starts a game this build does not have', () => {
    const t = simTable();
    const { session, hostSession } = t.guests[0]!;
    const guest = joinTable({ session, clock: t.clock, games: [NIM_GAME] });
    const seat = { taken: true, ready: true, paused: false, away: false, host: false, rematch: false, liveness: 'ok', graceLeftMs: 0, pauseLeftMs: 0, pausesLeft: 2, name: 'x' } as const;
    hostSession.send({ type: 'table', table: { id: '00112233aabbccdd', revision: 1, phase: 'lobby', gameId: 'nim', options: {}, seats: [{ ...seat, host: true }, seat], you: 1, matchId: 0, lastEnd: undefined } });
    const said: string[] = [];
    hostSession.onMessage((m) => said.push(m.type === 'leave' ? `leave:${m.reason}` : m.type));
    hostSession.send({ type: 'start', match: { matchId: 3, round: 0, seed: 1, gameId: 'mystery', simAbi: 'm-1', options: {}, names: ['a', 'b'], you: 1 } });
    t.run(100);
    expect(guest.closed).toMatchObject({ reason: 'cannot-play' });
    expect(guest.closed!.text).toMatch(/does not have in the same version/);
    expect(guest.match).toBeUndefined();
    expect(said).toEqual(['join', 'leave:cannot-play']);
  });

  it('a guest plays only what it said yes to', () => {
    const start = (l: Lobby, over: object = {}): void => {
      l.t.guests[0]!.hostSession.send({ type: 'start', match: { matchId: 99, round: 0, seed: 1, gameId: 'nim', simAbi: 'nim-1', options: { pile: 'small' }, names: ['Host Duck', 'Guest 1'], you: 1, ...over } });
      l.t.run(100);
    };
    const l = lobby();
    const guest = l.guests[0]!;
    const said: string[] = [];
    l.t.guests[0]!.hostSession.onMessage((m) => void (m.type === 'abandon' && said.push(`${m.matchId}:${m.reason}`)));
    l.host.chooseGame('nim');
    l.t.run(50);
    // Not ready.
    start(l);
    expect(guest.match).toBeUndefined();
    expect(said).toEqual(['99:desync']);
    // Ready, and taken back: the host's table shows it.
    guest.setReady(true);
    l.t.run(50);
    guest.setReady(false);
    l.t.run(50);
    start(l);
    expect(guest.match).toBeUndefined();
    // Ready for a small pile, not for a large one.
    guest.setReady(true);
    l.t.run(50);
    start(l, { options: { pile: 'large' } });
    expect(guest.match).toBeUndefined();
    // Ready for the table before the host changed it.
    l.host.setOption('pile', 'large');
    l.t.run(50);
    start(l, { options: { pile: 'large' } });
    expect(guest.match).toBeUndefined();
    guest.setReady(true);
    l.t.run(50);
    start(l, { options: { pile: 'large' } });
    expect(guest.match).toMatchObject({ matchId: 99 });
  });

  it('a guest that took its ready back too late still plays: the start was on its way', () => {
    const { t, host, guests } = lobby();
    host.chooseGame('nim');
    t.run(50);
    guests[0]!.setReady(true);
    t.run(50);
    expect(host.start()).toBeUndefined();
    guests[0]!.setReady(false);
    t.run(50);
    expect(guests[0]!.match?.matchId).toBe(host.match!.matchId);
  });

  it('another round starts only when this player asked for one', () => {
    const { t, host, guests, hostMatch } = playing();
    const again = (): void => {
      t.guests[0]!.hostSession.send({ type: 'start', match: { matchId: hostMatch.matchId + 2, round: 1, seed: 1, gameId: 'nim', simAbi: 'nim-1', options: { pile: 'small' }, names: ['Host Duck', 'Guest 1'], you: 1 } });
      t.run(50);
    };
    host.forfeit();
    t.run(50);
    again();
    expect(guests[0]!.match).toBeUndefined();
    guests[0]!.rematch(true);
    t.run(50);
    guests[0]!.rematch(false);
    t.run(50);
    again();
    expect(guests[0]!.match).toBeUndefined();
    guests[0]!.rematch(true);
    t.run(50);
    again();
    expect(guests[0]!.match?.matchId).toBe(hostMatch.matchId + 2);
  });

  it('an end this guest knows to be wrong is a match without a winner', () => {
    const bad = { reason: 'misbehaved', winner: undefined, seat: 0 };
    for (const [what, sent, own, booked] of [
      ['won, says the host, in a game that goes on here', { reason: 'finished', winner: 0, seat: undefined }, { winner: () => undefined }, bad],
      ['the other one won here', { reason: 'finished', winner: 0, seat: undefined }, { winner: () => 1 }, bad],
      ['the same here', { reason: 'finished', winner: 0, seat: undefined }, { winner: () => 0 }, { reason: 'finished', winner: 0 }],
      ['gave up, says the host', { reason: 'forfeit', winner: 0, seat: 1 }, undefined, bad],
      ['left, says the host', { reason: 'peer-left', winner: 0, seat: 1 }, undefined, bad],
      ['the host gave up, and won', { reason: 'forfeit', winner: 0, seat: 0 }, undefined, bad],
      ['the host gave up', { reason: 'forfeit', winner: 1, seat: 0 }, undefined, { reason: 'forfeit', winner: 1 }],
      ['out of step, and the host won', { reason: 'desync', winner: 0, seat: 1 }, undefined, bad],
      ['out of time with a minute left', { reason: 'turn-timeout', winner: 0, seat: 1 }, { winner: () => undefined, leftMs: () => 60_000 }, bad],
      ['out of time when it is not this player\'s turn', { reason: 'turn-timeout', winner: 0, seat: 1 }, { winner: () => undefined, leftMs: () => undefined }, bad],
      ['out of time, a moment early', { reason: 'turn-timeout', winner: 0, seat: 1 }, { winner: () => undefined, leftMs: () => 2000 }, { reason: 'turn-timeout', winner: 0 }],
    ] as const) {
      const { t, guests, guestMatch } = playing();
      if (own !== undefined) guestMatch.witness(own);
      t.guests[0]!.hostSession.send({ type: 'end', end: { matchId: guestMatch.matchId, ...sent } });
      t.run(50);
      expect(guestMatch.ended, what).toMatchObject(booked);
      // The table shows what was booked, whatever the host's own table says next.
      expect(guests[0]!.state!.lastEnd, what).toMatchObject(booked);
    }
  });

  it('time this guest held alone counts for the host: it could not hear that the clock ran on', () => {
    const { t, guestMatch } = playing();
    guestMatch.witness({ winner: () => undefined, leftMs: () => 20_000 });
    t.cut();
    t.run(20_000);
    t.mend();
    t.run(5000);
    t.guests[0]!.hostSession.send({ type: 'end', end: { matchId: guestMatch.matchId, reason: 'turn-timeout', winner: 0, seat: 1 } });
    t.run(50);
    expect(guestMatch.ended).toMatchObject({ reason: 'turn-timeout', winner: 0 });
  });

  it('shows a hostile name as clean text on the other screen', () => {
    const { host, guests } = lobby({ selves: [{}, { name: '\u001b[2J\u001b[H\u0007Evil\u202e\r\nDuck' }] });
    const shown = host.state.seats[1]!.name;
    // eslint-disable-next-line no-control-regex
    expect(shown).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/);
    expect(shown).toContain('Evil');
    expect(guests[0]!.state!.seats[1]!.name).toBe(shown);
  });
});
