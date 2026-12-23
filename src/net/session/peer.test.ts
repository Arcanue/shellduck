import { describe, expect, it } from 'vitest';

import { manualClock } from '../../engine/loop/clock.js';
import { CloseCode, DEFAULT_SESSION_LIMITS, DEFAULT_SESSION_TIMING, createRateGate } from './limits.js';
import { CHANNEL_RELIABLE, CHANNEL_STATE, type PeerLink } from './link.js';
import { agreeSessionVersion, createPeerSession } from './peer.js';
import { simTable } from './testkit.js';
import { decodeMessage, encodeMessage, type TableSummary } from './wire.js';

describe('a peer session', () => {
  it('greets: each end learns the name, the app version and the games of the other', () => {
    const t = simTable({ selves: [{ name: 'Host Duck', app: '0.3.0' }, { name: 'Pip', app: '0.3.1', games: [{ id: 'nim', simAbi: 'nim-1' }, { id: 'tic-tac-toe', simAbi: 'ttt-2' }] }] });
    const { session, hostSession } = t.guests[0]!;
    expect(session.state).toBe('ready');
    expect(hostSession.state).toBe('ready');
    expect(session.peer).toEqual({ name: 'Host Duck', app: '0.3.0', games: [{ id: 'nim', simAbi: 'nim-1' }], version: 2 });
    expect(hostSession.peer?.name).toBe('Pip');
    expect(hostSession.peer?.games.map((g) => g.id)).toEqual(['nim', 'tic-tac-toe']);
    expect(session.liveness).toBe('ok');
  });

  it('agrees on the newest lobby version both ends speak', () => {
    expect(agreeSessionVersion({ version: 3, minVersion: 1 }, { version: 2, minVersion: 2 })).toBe(2);
    expect(agreeSessionVersion({ version: 1, minVersion: 1 }, { version: 3, minVersion: 2 })).toBeUndefined();
    const t = simTable({ selves: [{ version: 3, minVersion: 1 }, { version: 2, minVersion: 1 }] });
    expect(t.guests[0]!.session.peer?.version).toBe(2);
    expect(t.guests[0]!.hostSession.peer?.version).toBe(2);
  });

  it('ends on both sides with the same clear reason when the versions do not meet', () => {
    const t = simTable({ selves: [{ version: 1, minVersion: 1, name: 'Old Duck' }, { version: 3, minVersion: 2, name: 'New Duck' }] });
    const { session, hostSession, guestConnection, hostConnection } = t.guests[0]!;
    t.run(200);
    expect(session.state).toBe('closed');
    expect(hostSession.state).toBe('closed');
    expect(session.closed?.reason).toBe('version');
    expect(hostSession.closed?.reason).toBe('version');
    for (const closed of [session.closed, hostSession.closed]) expect(closed?.text).toMatch(/different version of Ducky Games\. Update both computers/);
    expect(guestConnection.state).toBe('closed');
    expect(hostConnection.state).toBe('closed');
    // Nothing of a table works on a closed session.
    expect(session.send({ type: 'join' })).toBe(false);
  });

  it('tells friends about a table: in the hello and when it changes', () => {
    const open: TableSummary = { open: true, phase: 'lobby', seatsTaken: 1, seatsTotal: 2, gameId: 'nim' };
    const t = simTable({ hostTable: () => open });
    const { session, hostSession } = t.guests[0]!;
    expect(session.remoteTable).toEqual(open);
    const seen: (TableSummary | undefined)[] = [];
    session.onPresence((table) => seen.push(table));
    hostSession.announce({ ...open, seatsTaken: 2, open: false });
    hostSession.announce(undefined);
    t.run(100);
    expect(seen).toEqual([{ ...open, seatsTaken: 2, open: false }, undefined]);
    expect(session.remoteTable).toBeUndefined();
  });

  it('closes a peer that never says hello, with "protocol"', () => {
    const clock = manualClock(0);
    const sent: Uint8Array[] = [];
    let closedWith: number | undefined;
    const link: PeerLink = {
      get open() {
        return closedWith === undefined;
      },
      send: (_channel, data) => (sent.push(data), true),
      close: (code) => void (closedWith = code),
      onMessage: () => () => undefined,
      onClose: () => () => undefined,
      onHealth: () => () => undefined,
      flush: () => undefined,
    };
    const session = createPeerSession({ link, clock, self: { name: 'Pip', app: '1', games: [] }, timing: { helloTimeoutMs: 400 } });
    // Its own hello went out at once.
    expect(decodeMessage(sent[0]!)).toMatchObject({ type: 'hello', name: 'Pip' });
    expect(session.send({ type: 'join' })).toBe(false); // nothing but the hello before the peer's hello
    clock.advance(399);
    expect(session.state).toBe('greeting');
    clock.advance(1);
    expect(session.closed).toMatchObject({ reason: 'protocol', by: 'local' });
    expect(closedWith).toBe(CloseCode.protocol);
  });

  it('refuses bytes that are no lobby message and closes the link', () => {
    const t = simTable();
    const { guestConnection, hostSession, session } = t.guests[0]!;
    guestConnection.send(CHANNEL_RELIABLE, Uint8Array.of(0xff, 1, 2, 3));
    t.run(100);
    expect(hostSession.closed).toMatchObject({ reason: 'protocol', by: 'local' });
    expect(session.closed).toMatchObject({ reason: 'protocol', by: 'remote' });
    expect(hostSession.stats.malformed).toBe(1);
  });

  it('refuses a second hello', () => {
    const t = simTable();
    const { guestConnection, hostSession } = t.guests[0]!;
    guestConnection.send(CHANNEL_RELIABLE, encodeMessage({ type: 'hello', version: 1, minVersion: 1, app: '1', name: 'Again', games: [], table: undefined }));
    t.run(100);
    expect(hostSession.closed?.reason).toBe('protocol');
    expect(hostSession.peer?.name).toBe('Guest 1');
  });

  it('closes a peer that floods the reliable channel, and only drops on the unreliable one', () => {
    const t = simTable();
    const { session, hostSession, guestConnection } = t.guests[0]!;
    // The unreliable channel first: far more than the allowance, the session stays.
    for (let i = 0; i < 400; i++) guestConnection.send(CHANNEL_STATE, encodeMessage({ type: 'game', matchId: 1, payload: Uint8Array.of(i & 0xff) }));
    t.run(300);
    expect(hostSession.state).toBe('ready');
    expect(hostSession.stats.stateDropped).toBeGreaterThan(0);
    expect(hostSession.stats.received).toBeLessThanOrEqual(1 + DEFAULT_SESSION_LIMITS.stateBurst + 40);
    // Now the reliable one.
    for (let i = 0; i < DEFAULT_SESSION_LIMITS.messageBurst + 60; i++) session.send({ type: 'rematch', want: i % 2 === 0 });
    t.run(300);
    expect(hostSession.closed).toMatchObject({ reason: 'flood', by: 'local' });
    expect(session.closed).toMatchObject({ reason: 'flood', by: 'remote' });
    expect(session.closed?.text).toMatch(/too many messages/);
  });

  it('refills the allowance with time', () => {
    const gate = createRateGate(10, 20);
    let taken = 0;
    for (let i = 0; i < 50; i++) if (gate.take(0)) taken++;
    expect(taken).toBe(20);
    expect(gate.refused).toBe(30);
    expect(gate.take(100)).toBe(true); // one more after 100 ms at 10 a second
    expect(gate.take(100)).toBe(false);
    for (let i = 0; i < 30; i++) gate.take(10_000);
    expect(gate.take(10_000)).toBe(false); // the allowance never grows past the burst
  });

  it('notices a silent peer, says how long it waits, and takes it back when it returns', () => {
    const t = simTable();
    const { session, hostSession } = t.guests[0]!;
    const seen: string[] = [];
    hostSession.onLiveness((l) => seen.push(l));
    t.cut();
    t.run(1000);
    expect(hostSession.liveness).toBe('unstable');
    t.run(2500);
    expect(hostSession.liveness).toBe('waiting');
    expect(session.liveness).toBe('waiting');
    const left = hostSession.graceLeftMs()!;
    expect(left).toBeGreaterThan(DEFAULT_SESSION_TIMING.reconnectGraceMs - 4000);
    expect(left).toBeLessThan(DEFAULT_SESSION_TIMING.reconnectGraceMs - 3000);
    // A message sent while the link is down arrives once it is back.
    const got: string[] = [];
    hostSession.onMessage((m) => got.push(m.type));
    expect(session.send({ type: 'join' })).toBe(true);
    t.run(10_000);
    expect(hostSession.state).toBe('ready');
    t.mend();
    expect(t.runUntil(() => hostSession.liveness === 'ok' && session.liveness === 'ok', 5000)).toBe(true);
    expect(hostSession.graceLeftMs()).toBeUndefined();
    t.runUntil(() => got.length > 0, 5000);
    expect(got).toEqual(['join']);
    expect(seen).toEqual(['unstable', 'waiting', 'ok']);
  });

  it('gives a peer up after the reconnect time, on both sides, with a clear sentence', () => {
    const t = simTable();
    const { session, hostSession, guestConnection, hostConnection } = t.guests[0]!;
    t.cut();
    t.run(DEFAULT_SESSION_TIMING.reconnectGraceMs - 1000);
    expect(hostSession.state).toBe('ready');
    expect(session.state).toBe('ready');
    t.run(2000);
    expect(hostSession.closed).toMatchObject({ reason: 'timeout', by: 'local' });
    expect(session.closed).toMatchObject({ reason: 'timeout', by: 'local' });
    expect(hostSession.closed?.text).toBe('Guest 1 did not come back in time.');
    expect(session.closed?.text).toBe('Host Duck did not come back in time.');
    expect(guestConnection.state).toBe('closed');
    expect(hostConnection.state).toBe('closed');
  });

  it('reads the reason a peer gave when it hung up', () => {
    for (const reason of ['quit', 'unfriended', 'duplicate', 'done'] as const) {
      const t = simTable({ seed: 3 });
      const { session, hostSession } = t.guests[0]!;
      hostSession.close(reason);
      t.run(200);
      expect(hostSession.closed).toMatchObject({ reason, by: 'local' });
      expect(session.closed).toMatchObject({ reason, by: 'remote' });
      expect(session.closed?.text.length).toBeGreaterThan(10);
    }
    // A transport close with a code the lobby does not know is a plain disconnect.
    const t = simTable();
    t.guests[0]!.hostConnection.close(999);
    t.run(200);
    expect(t.guests[0]!.session.closed).toMatchObject({ reason: 'done', by: 'remote' });
    expect(CloseCode.quit).not.toBe(CloseCode.done);
  });

  it('keeps a hostile name out: what the peer is called is clean text', () => {
    const t = simTable({ selves: [{}, { name: '\u001b[31m\u001b]0;x\u0007\u202eDROP\u0000\n\ttable' }] });
    const name = t.guests[0]!.hostSession.peer!.name;
    // eslint-disable-next-line no-control-regex
    expect(name).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/);
    expect(name).toContain('DROP');
  });
});
