/** The ducks and the quick chat between two computers: who is sent them, when they count, and what they can never do. */

import { describe, expect, it } from 'vitest';

import type { DuckFace } from '../../engine/contracts/talk.js';
import { manualClock } from '../../engine/loop/clock.js';
import { CHAT_SINCE, DEFAULT_SESSION_LIMITS, DEFAULT_SESSION_TIMING, DUCK_EVERY_MS, SESSION_VERSION } from './limits.js';
import { CHANNEL_RELIABLE, CHANNEL_STATE, linkOf } from './link.js';
import { createPeerSession } from './peer.js';
import type { MatchLink, Said } from './table.js';
import { NIM, simMatch, simTable, type SimLobbyOptions, type SimMatch } from './testkit.js';
import { createTurnSession } from './turn.js';
import { decodeMessage, encodeMessage, type SessionMessage } from './wire.js';

const OLD = { version: CHAT_SINCE - 1 };
const DUCK = 15;
const SAY = 16;

/** A match, with what each end hears. */
function talking(options: SimLobbyOptions = {}): SimMatch & { readonly heard: { readonly host: Said[]; readonly guest: Said[] }; readonly id: number } {
  const m = simMatch(options);
  const heard = { host: [] as Said[], guest: [] as Said[] };
  m.hostTable.onSaid((s) => heard.host.push(s));
  m.guestTables[0]!.onSaid((s) => heard.guest.push(s));
  return { ...m, heard, id: m.links[0]!.matchId };
}

/** The first byte of every reliable message `connection` receives from now on. */
function typesAt(connection: { onMessage(listener: (channel: number, data: Uint8Array) => void): () => void }): number[] {
  const types: number[] = [];
  connection.onMessage((channel, data) => void (channel === CHANNEL_RELIABLE && types.push(data[0]!)));
  return types;
}

/** One end of a session on a link the test holds: `sent` is what leaves it, `give` what arrives. */
function oneEnd(duck: () => DuckFace) {
  const clock = manualClock(0);
  const sent: Uint8Array[] = [];
  let give: (channel: number, data: Uint8Array) => void = () => undefined;
  let health: (h: 'ok' | 'unstable') => void = () => undefined;
  const session = createPeerSession({
    clock,
    self: { name: 'Pip', app: '1', games: [] },
    duck,
    link: { open: true, send: (_channel, data) => (sent.push(data), true), close: () => undefined, onMessage: (l) => ((give = l), () => undefined), onClose: () => () => undefined, onHealth: (l) => ((health = l), () => undefined), flush: () => undefined },
  });
  return {
    clock,
    session,
    sent,
    health: (h: 'ok' | 'unstable') => health(h),
    give: (message: SessionMessage) => give(CHANNEL_RELIABLE, encodeMessage(message)),
    ducks: () => sent.map((bytes) => decodeMessage(bytes)).flatMap((m) => (m?.type === 'duck' ? [m.duck] : [])),
  };
}
const HELLO: SessionMessage = { type: 'hello', version: SESSION_VERSION, minVersion: 1, app: '1', name: 'Bo', games: [], table: undefined };

describe('the ducks', () => {
  it('are shown to each other once, and again when one changes', () => {
    let look: DuckFace = { stage: 'duckling', breed: 'mallard' };
    const { clock, session, sent, give, ducks } = oneEnd(() => look);
    // Nothing before the peer has said which version it speaks.
    session.showDuck();
    expect(sent.map((b) => b[0])).toEqual([1]);
    give(HELLO);
    session.showDuck();
    expect(ducks()).toEqual([look]);
    clock.advance(DUCK_EVERY_MS);
    look = { stage: 'fledgling', breed: 'mallard', wear: { head: 'crown' } };
    session.showDuck();
    session.showDuck();
    expect(ducks().slice(1)).toEqual([look]);

    const seen: DuckFace[] = [];
    session.onDuck((d) => seen.push(d));
    const theirs: DuckFace = { stage: 'grown', breed: 'cayuga', wear: { neck: 'scarf' } };
    give({ type: 'duck', duck: theirs });
    expect(session.remoteDuck).toEqual(theirs);
    expect(seen).toEqual([theirs]);
    // The picture stays when the link goes.
    session.close();
    expect(session.remoteDuck).toEqual(theirs);
  });

  it('of a player who tries on every hat are told now and then, and the last look always arrives', () => {
    let hat = 0;
    const { clock, session, give, health, ducks } = oneEnd(() => ({ stage: 'grown', wear: { head: `hat-${hat}` } }));
    give(HELLO);
    const try100 = (): void => {
      for (let i = 0; i < 100; i++) {
        hat++;
        session.showDuck();
        clock.advance(100);
      }
    };
    try100();
    clock.advance(DUCK_EVERY_MS);
    expect(ducks().length).toBeLessThanOrEqual(1 + 10_000 / DUCK_EVERY_MS + 1);
    expect(ducks().at(-1)).toEqual({ stage: 'grown', wear: { head: 'hat-100' } });
    // While the peer is silent it is told nothing, and the newest look when it is back.
    health('unstable');
    clock.advance(DEFAULT_SESSION_TIMING.waitNoticeMs);
    const before = ducks().length;
    try100();
    expect(ducks().length).toBe(before);
    health('ok');
    expect(ducks().slice(before)).toEqual([{ stage: 'grown', wear: { head: 'hat-200' } }]);
    // Nothing is left to do once the session is over.
    hat++;
    session.showDuck();
    session.close();
    clock.advance(DUCK_EVERY_MS);
    expect(ducks().length).toBe(before + 1);
  });
});

describe('an older build', () => {
  for (const [who, selves] of [['guest', [{}, OLD]], ['host', [OLD, {}]]] as const) {
    it(`as the ${who} plays as before, and is never sent what it would hang up on`, () => {
      const m = talking({ selves });
      const { guestConnection, hostConnection, session, hostSession } = m.guests[0]!;
      const types = [typesAt(guestConnection), typesAt(hostConnection)];
      expect([session.peer?.version, hostSession.peer?.version, session.chats, hostSession.chats]).toEqual([1, 1, false, false]);
      expect(m.hostTable.say(m.id, 2)).toBe(false);
      expect(m.guestTables[0]!.say(m.id, 2)).toBe(false);
      session.showDuck();
      hostSession.showDuck();
      const play = m.links.map((link) => createTurnSession(NIM, link));
      for (let i = 0; i < 9; i++) {
        play.find((p) => p.myTurn)!.play(Uint8Array.of(1));
        m.run(50);
      }
      expect(m.links.map((l) => l.ended?.reason)).toEqual(['finished', 'finished']);
      for (const list of types) {
        expect(list.length).toBeGreaterThan(3);
        expect(list).not.toContain(DUCK);
        expect(list).not.toContain(SAY);
      }
    });
  }

  it('is held to its own version: a quick say from it is a breach like any unknown message', () => {
    for (const bytes of [encodeMessage({ type: 'say', matchId: 1, what: 0 }), encodeMessage({ type: 'duck', duck: { stage: 'grown' } })]) {
      const t = simTable({ selves: [{}, OLD] });
      t.guests[0]!.guestConnection.send(CHANNEL_RELIABLE, bytes);
      t.run(100);
      expect(t.guests[0]!.hostSession.closed).toMatchObject({ reason: 'protocol', by: 'local' });
    }
  });
});

describe('the quick chat', () => {
  it('goes both ways during a match, and while either player still looks at its end', () => {
    const m = talking();
    const [host, guest] = [m.hostTable, m.guestTables[0]!];
    expect(host.say(m.id, 0)).toBe(true);
    expect(guest.say(m.id, 9)).toBe(true);
    m.run(50);
    expect(m.heard).toEqual({ host: [{ matchId: m.id, seat: 1, what: 9 }], guest: [{ matchId: m.id, seat: 0, what: 0 }] });
    m.links[0]!.finish(0);
    // Said in the same moment as the end, before the other computer has heard of it.
    guest.say(m.id, 3);
    m.run(50);
    expect(guest.match).toBeUndefined();
    host.say(m.id, 2);
    m.run(50);
    // The host is on to the next game while the guest reads the end.
    host.toLobby();
    m.run(50);
    guest.say(m.id, 2);
    m.run(50);
    expect(m.heard.guest.map((s) => s.what)).toEqual([0, 2]);
    expect(m.heard.host.map((s) => s.what)).toEqual([9, 3, 2]);
  });

  it('is about one match: nothing before the first, and words about an earlier one come too late', () => {
    const m = talking();
    const [host, guest] = [m.hostTable, m.guestTables[0]!];
    expect([host.say(0, 1), guest.say(0, 1), host.say(m.id + 1, 1), guest.say(m.id + 1, 1)]).toEqual([false, false, false, false]);
    m.links[0]!.finish('draw');
    m.run(50);
    guest.rematch(true);
    m.run(50);
    // The guest says "Good game!" while the host starts the next round.
    guest.say(m.id, 2);
    host.rematch(true);
    expect(host.match!.matchId).not.toBe(m.id);
    m.run(50);
    expect(guest.match!.matchId).toBe(host.match!.matchId);
    expect(m.heard.host).toEqual([]);
    expect(guest.say(m.id, 2)).toBe(false);
    expect(guest.say(guest.match!.matchId, 0)).toBe(true);
    m.run(50);
    expect(m.heard.host).toEqual([{ matchId: host.match!.matchId, seat: 1, what: 0 }]);
    guest.leave();
    expect(guest.say(host.state.matchId, 0)).toBe(false);
  });

  it('works while somebody has paused, and leaves the pause alone', () => {
    const m = talking();
    const [host, guest] = [m.hostTable, m.guestTables[0]!];
    guest.pause(true);
    m.run(50);
    expect(m.links.map((l) => l.held)).toEqual([true, true]);
    const left = host.state.seats[1]!.pauseLeftMs!;
    host.say(m.id, 5);
    guest.say(m.id, 4);
    m.run(1000);
    expect([m.heard.host.length, m.heard.guest.length]).toEqual([1, 1]);
    expect(m.links.map((l) => l.held)).toEqual([true, true]);
    expect(host.state.seats[1]!.pauseLeftMs).toBe(left - 1000);
  });

  it('is not kept for a computer that does not answer, and goes on when it is back', () => {
    const m = talking();
    m.cut();
    m.run(DEFAULT_SESSION_TIMING.waitNoticeMs + 1000);
    for (let i = 0; i < 5; i++) expect(m.hostTable.say(m.id, 5)).toBe(false);
    m.mend();
    m.run(5000);
    expect(m.heard.guest).toEqual([]);
    expect(m.hostTable.say(m.id, 0)).toBe(true);
    m.run(100);
    expect(m.heard.guest.map((s) => s.what)).toEqual([0]);
  });

  it('never reaches the game, its clocks or its end', () => {
    const m = talking();
    const toGames: MatchLink[] = [];
    for (const link of m.links) {
      link.onMessage(() => toGames.push(link));
      link.onHeld(() => toGames.push(link));
      link.onEnd(() => toGames.push(link));
    }
    let changes = 0;
    m.hostTable.onChange(() => changes++);
    m.guestTables[0]!.onChange(() => changes++);
    const before = JSON.stringify([m.hostTable.state, m.guestTables[0]!.state]);
    for (let what = 0; what < 5; what++) {
      m.hostTable.say(m.id, what);
      m.guestTables[0]!.say(m.id, what);
    }
    m.run(200);
    expect(m.heard.host.length + m.heard.guest.length).toBe(10);
    expect([toGames.length, changes]).toEqual([0, 0]);
    expect(JSON.stringify([m.hostTable.state, m.guestTables[0]!.state])).toBe(before);
  });
});

describe('a friend who leans on the key', () => {
  it('neither ends nor slows the match: what is too much is dropped unread', () => {
    const m = talking();
    const { guestConnection, hostSession } = m.guests[0]!;
    const play = m.links.map((link) => createTurnSession(NIM, link));
    const say = encodeMessage({ type: 'say', matchId: m.id, what: 7 });
    const duck = encodeMessage({ type: 'duck', duck: { stage: 'legend', breed: 'pekin' } });
    const from = m.clock.now();
    for (let i = 0; i < 9; i++) {
      // Far past what closes a link for any other message.
      for (let k = 0; k < 150; k++) guestConnection.send(CHANNEL_RELIABLE, k % 10 === 0 ? duck : say);
      const turn = play.findIndex((p) => p.myTurn);
      play[turn]!.play(Uint8Array.of(1));
      expect(m.runUntil(() => play.every((p) => p.over) || play[1 - turn]!.myTurn, 1000), `move ${i + 1}`).toBe(true);
    }
    expect(m.links.map((l) => l.ended?.reason)).toEqual(['finished', 'finished']);
    m.run(500);
    expect(hostSession.state).toBe('ready');
    const { chatBurst, chatPerSec } = DEFAULT_SESSION_LIMITS;
    expect(m.heard.host.length).toBeLessThanOrEqual(chatBurst + Math.ceil(((m.clock.now() - from) / 1000) * chatPerSec));
    expect(hostSession.stats.chatDropped).toBeGreaterThan(1000);
    // And it is heard again a moment later.
    const before = m.heard.host.length;
    m.run(3000);
    guestConnection.send(CHANNEL_RELIABLE, say);
    m.run(100);
    expect(m.heard.host.length).toBe(before + 1);
  });

  it('gets no way around the rules for everything else', () => {
    // Longer than either message is, or not one of the lists: refused like any broken message.
    for (const bytes of [new Uint8Array(3000).fill(SAY), Uint8Array.of(SAY, 1, 2), Uint8Array.of(DUCK, 99, 0)]) {
      const t = simTable();
      t.guests[0]!.guestConnection.send(CHANNEL_RELIABLE, bytes);
      t.run(100);
      expect(t.guests[0]!.hostSession.closed).toMatchObject({ reason: 'protocol', by: 'local' });
    }
    // On the unreliable channel it is a stray datagram.
    const m = talking();
    m.guests[0]!.guestConnection.send(CHANNEL_STATE, encodeMessage({ type: 'say', matchId: m.id, what: 1 }));
    m.run(100);
    expect(m.heard.host).toEqual([]);
    expect(m.guests[0]!.hostSession.state).toBe('ready');
    // Before the hello there is no chat yet.
    const t = simTable();
    const early = createPeerSession({ clock: t.clock, link: linkOf(t.guests[0]!.hostConnection), self: { name: 'Pip', app: '1', games: [] } });
    t.guests[0]!.guestConnection.send(CHANNEL_RELIABLE, encodeMessage({ type: 'say', matchId: 1, what: 1 }));
    t.run(100);
    expect(early.closed?.reason).toBe('protocol');
  });
});
