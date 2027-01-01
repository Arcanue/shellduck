import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { LanSnapshot } from '../contracts/index.js';
import type { DiscoveryStatus, SudocadeJoiner, SudocadePeer } from '../../net/discovery/index.js';
import { NIM, type NimState } from '../../net/session/testkit.js';
import type { TurnGame } from '../../net/session/index.js';
import { LAN_PROTOCOL, isLocalIPv4, type LanDiscovery } from './service.js';
import { STONES } from './testing/stones.js';
import { lanWorld, pairedHubs, playingHubs, type LanWorld, type TestHub } from './testing/lan-world.js';

let world: LanWorld;
afterEach(async () => {
  await world?.dispose();
});

const snap = (hub: TestHub): LanSnapshot => hub.service.snapshot();
const table = (hub: TestHub): NonNullable<LanSnapshot['table']> => {
  const t = snap(hub).table;
  if (t === undefined) throw new Error(`${hub.name} has no table`);
  return t;
};

/** Plays the test game to its end: whoever can move takes `take` stones. Returns the number of moves. */
async function playOut(w: LanWorld, hubs: readonly TestHub[], take = 1): Promise<number> {
  let moves = 0;
  for (;;) {
    const mover = hubs.find((h) => snap(h).table?.phase === 'playing' && snap(h).table?.play?.actions.some((a) => a.enabled));
    if (mover === undefined) {
      if (hubs.every((h) => snap(h).table?.phase !== 'playing')) return moves;
      if (!(await w.until(() => hubs.some((h) => snap(h).table?.play?.actions.some((a) => a.enabled) === true) || hubs.every((h) => snap(h).table?.phase !== 'playing'), 5000))) throw new Error('playOut: stuck');
      continue;
    }
    const action = [...table(mover).play!.actions].reverse().find((a) => a.enabled && Number(a.id.slice(5)) <= take) ?? table(mover).play!.actions.find((a) => a.enabled)!;
    mover.service.act(action.id);
    moves++;
    await w.run(30);
  }
}

describe('LAN play off', () => {
  it('opens no socket at all, reads no identity and makes no file', async () => {
    world = lanWorld();
    const a = world.hub('Quiet', { lan: { enabled: false } });
    await a.service.open();
    await world.run(2000);
    expect(a.socketRequests).toEqual([]);
    expect(a.sockets).toEqual([]);
    expect(a.service.report()).toEqual({ state: 'off', sockets: 0, friends: 0, online: 0, discovery: 'off' });
    expect(existsSync(a.home)).toBe(false);
    expect(snap(a)).toMatchObject({ state: 'off', addresses: [], friends: [], nearby: [], pairing: { state: 'idle' } });
    expect(snap(a).fingerprint).toBeUndefined();
    // Nothing a section could call opens one either.
    a.service.offerCode();
    a.service.pairWith('10.0.0.9:47777', 'ABC-DEF');
    a.service.connect('10.0.0.9:47777');
    a.service.hostTable();
    a.service.refresh();
    await world.run(500);
    expect(a.socketRequests).toEqual([]);
    expect(snap(a).table).toBeUndefined();
  });

  it('opens one socket when turned on and closes it when turned off again', async () => {
    world = lanWorld();
    const a = world.hub('Switch', { lan: { enabled: false, explained: false } });
    await a.service.open();
    a.service.setEnabled(true);
    await a.service.settled();
    expect(a.socketRequests).toEqual([{ host: '0.0.0.0', port: 47777 }]);
    expect(a.service.report()).toMatchObject({ state: 'on', sockets: 1, port: 47777 });
    expect(snap(a)).toMatchObject({ state: 'on', port: 47777, addresses: ['10.0.0.1:47777'], explained: true });
    expect(snap(a).fingerprint).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(readdirSync(join(a.home, 'identity')).length).toBe(1);
    a.service.setEnabled(false);
    await a.service.settled();
    expect(a.sockets.length).toBe(1);
    expect(a.sockets[0]!.closed).toBe(true);
    expect(a.service.report()).toMatchObject({ state: 'off', sockets: 0 });
    expect(snap(a).state).toBe('off');
  });

  it('says what happened when the port is taken, and uses another one', async () => {
    world = lanWorld();
    const a = world.hub('Busy', { portInUse: true });
    await a.service.open();
    expect(a.socketRequests.map((r) => r.port)).toEqual([47777, 0]);
    const s = snap(a);
    expect(s.state).toBe('on');
    expect(s.port).not.toBe(47777);
    expect(s.problem).toMatch(/Port 47777 is in use by another program, so this time Sudocade listens on \d+/);
  });
});

describe('pairing with a code', () => {
  it('makes two hubs friends who see each other online', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await Promise.all([a.service.open(), b.service.open()]);
    expect(snap(a).friends).toEqual([]);
    a.service.offerCode();
    const offered = snap(a).pairing;
    expect(offered.state).toBe('offering');
    expect(offered.code).toMatch(/^[0-9A-Z]{3}-[0-9A-Z]{3}$/);
    expect(offered.expiresInMs).toBeGreaterThan(60_000);

    b.service.pairWith(a.address(), offered.code!.toLowerCase());
    expect(await world.until(() => snap(a).friends.some((f) => f.online) && snap(b).friends.some((f) => f.online))).toBe(true);
    // Each side says so once its own friends file is written (real file I/O: it can come after "online" on a busy machine).
    await world.until(() => snap(a).pairing.text !== undefined && snap(b).pairing.text !== undefined);

    expect(snap(b).pairing).toMatchObject({ state: 'idle', text: 'You and Ada are now friends.', tone: 'success' });
    expect(snap(a).pairing).toMatchObject({ state: 'idle', text: 'You and Bo are now friends.', tone: 'success' });
    expect(snap(a).pairing.code).toBeUndefined(); // a code works once
    expect(snap(a).friends).toMatchObject([{ name: 'Bo', online: true, fingerprint: snap(b).fingerprint }]);
    expect(snap(b).friends).toMatchObject([{ name: 'Ada', online: true, fingerprint: snap(a).fingerprint }]);
    expect(snap(a).fingerprint).not.toBe(snap(b).fingerprint);
    // One link between them, and both wrote the friend down.
    expect(a.service.report()).toMatchObject({ friends: 1, online: 1 });
    await world.run(200);
    for (const hub of [a, b]) {
      const file = JSON.parse(readFileSync(join(hub.home, 'friends.json'), 'utf8')) as { friends: { name: string }[] };
      expect(file.friends.length).toBe(1);
    }
  });

  it('keeps a hostile name out of the screen and out of the file system', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const evil = world.hub('Evil', { lan: { name: '../../../etc/\u001b[2J\u001b[31mowned\nline two\u202e' + 'x'.repeat(200) } });
    await pairedHubs(world, a, evil);
    const friend = snap(a).friends[0]!;
    // eslint-disable-next-line no-control-regex
    expect(friend.name).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/);
    expect([...friend.name].length).toBeLessThanOrEqual(24);
    expect(friend.online).toBe(true);
    await world.run(300);
    // The friends file is written off the main turn: wait for it rather than for a fixed time.
    await world.until(() => existsSync(`${a.home}/friends.json`), 5000);
    // The name is a field in friends.json; it never became a path.
    expect(readdirSync(a.home).filter((n) => !n.startsWith('.')).sort()).toEqual(['friends.json', 'identity']);
    expect(readdirSync(join(a.home, '..')).sort()).toEqual([...new Set([a.home, evil.home].map((h) => basename(h)))].sort());
    // And at a table: the seat shows the same cleaned name.
    a.service.hostTable();
    await world.until(() => snap(evil).friends[0]?.table?.open === true);
    evil.service.joinFriend(snap(evil).friends[0]!.key);
    await world.until(() => table(a).seats.filter((s) => s.taken).length === 2);
    // eslint-disable-next-line no-control-regex
    for (const seat of table(a).seats) expect(seat.name).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/);
    expect(snap(a).notice?.text).toMatch(/joined the table\.$/);
    // eslint-disable-next-line no-control-regex
    expect(snap(a).notice!.text).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });

  it('refuses a wrong code with a sentence, and nobody becomes a friend', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await Promise.all([a.service.open(), b.service.open()]);
    a.service.offerCode();
    const code = snap(a).pairing.code!;
    const wrong = `${code[0] === 'A' ? 'B' : 'A'}${code.slice(1)}`;
    b.service.pairWith(a.address(), wrong);
    expect(snap(b).pairing.state === 'joining' || snap(b).pairing.state === 'idle').toBe(true);
    expect(await world.until(() => snap(b).pairing.state === 'idle' && snap(b).pairing.tone === 'error')).toBe(true);
    expect(snap(b).pairing.text!.length).toBeGreaterThan(20);
    expect(snap(a).friends).toEqual([]);
    expect(snap(b).friends).toEqual([]);
    // Things that are not a code or an address are caught before anything is sent.
    b.service.pairWith(a.address(), '!!');
    await world.run(50);
    expect(snap(b).pairing.tone).toBe('error');
    b.service.pairWith('not an address', code);
    await world.run(50);
    expect(snap(b).pairing.text).toMatch(/address/i);
  });

  it('dials only local networks: a public IP, IPv6 on an IPv4 socket and a DNS name are refused before anything is sent or looked up', async () => {
    world = lanWorld();
    const b = world.hub('Bo');
    await b.service.open();
    const sent: string[] = [];
    world.network.tap((d) => sent.push(`${d.to.host}:${d.to.port}`));
    const cases: [string, RegExp][] = [
      ['8.8.8.8:47777', /8\.8\.8\.8 is not on your own network/],
      ['[fe80::1]:47777', /IPv6 addresses are not supported yet/],
      ['example.com:47777', /"example\.com" is not a name on this network/],
      ['sudocade-pc.local:47777', /"sudocade-pc\.local" could not be found on this network/],
    ];
    for (const [address, words] of cases) {
      b.service.pairWith(address, 'ABC-DEF');
      await world.run(50);
      expect(snap(b).pairing.text, address).toMatch(words);
    }
    expect(sent).toEqual([]);
    expect(isLocalIPv4('192.168.1.20')).toBe(true);
    expect(isLocalIPv4('172.31.0.1')).toBe(true);
    expect(isLocalIPv4('172.32.0.1')).toBe(false);
    expect(isLocalIPv4('10.0.0.300')).toBe(false);
  });

  it('says so when nothing answers at the address', async () => {
    world = lanWorld();
    const b = world.hub('Bo');
    await b.service.open();
    b.service.pairWith('10.0.0.77:47777', 'ABC-DEF');
    expect(await world.until(() => snap(b).pairing.tone === 'error', 30_000)).toBe(true);
    expect(snap(b).pairing.text).toMatch(/Nothing answered at 10\.0\.0\.77:47777|no answer|did not answer/i);
  });

  it('lets a friend be renamed and removed; a removed friend cannot connect again without a new code', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await pairedHubs(world, a, b);
    const key = snap(a).friends[0]!.key;
    a.service.renameFriend(key, 'Bo from work');
    await world.until(() => snap(a).friends[0]!.name === 'Bo from work');
    expect(snap(a).friends[0]).toMatchObject({ name: 'Bo from work', online: true });

    a.service.removeFriend(key);
    expect(await world.until(() => snap(a).friends.length === 0 && snap(b).friends[0]?.online === false)).toBe(true);
    expect(snap(a).notice?.text).toBe('Bo from work is no longer a friend. They need a new pairing code to connect again.');
    expect(snap(b).notice?.text).toBe('Ada removed you from their friends.');
    // Bo still has Ada pinned and tries again: refused, in words.
    b.service.connect(a.address());
    expect(await world.until(() => /does not have you in its friends list/.test(snap(b).notice?.text ?? ''))).toBe(true);
    expect(snap(b).friends[0]!.online).toBe(false);
    expect(a.service.report().online).toBe(0);
  });

  it('keeps one link when both dial each other at the same moment', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await pairedHubs(world, a, b);
    // Both restart LAN play and connect by address at once.
    a.service.setEnabled(false);
    b.service.setEnabled(false);
    await Promise.all([a.service.settled(), b.service.settled()]);
    await world.run(100);
    a.service.setEnabled(true);
    b.service.setEnabled(true);
    await Promise.all([a.service.settled(), b.service.settled()]);
    expect([a.logs, b.logs]).toEqual([[], []]);
    expect([snap(a).state, snap(b).state]).toEqual(['on', 'on']);
    a.service.connect(b.address());
    b.service.connect(a.address());
    expect(await world.until(() => snap(a).friends[0]!.online && snap(b).friends[0]!.online)).toBe(true);
    await world.run(1000);
    expect(snap(a).friends[0]!.online).toBe(true);
    expect(snap(b).friends[0]!.online).toBe(true);
    expect(a.service.report().online).toBe(1);
    expect(b.service.report().online).toBe(1);
    // Nobody was told about the link that gave way.
    expect(snap(a).notice?.tone).not.toBe('error');
    expect(snap(b).notice?.tone).not.toBe('error');
  });

  it('refuses a friend whose build speaks another network version, with a sentence for the one who dialled', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await pairedHubs(world, a, b);
    // Bo "updates": the same home and friends, a newer network version.
    await b.service.close();
    await world.until(() => snap(a).friends[0]!.online === false);
    const b2 = world.hub('Bo', { build: { protocol: LAN_PROTOCOL + 1, minProtocol: LAN_PROTOCOL + 1 } });
    // (A fresh home here, so it pairs again: pairing itself carries no build check.)
    await b2.service.open();
    a.service.offerCode();
    b2.service.pairWith(a.address(), snap(a).pairing.code!);
    await world.until(() => snap(b2).friends.length === 1);
    // Pairing carries no build check; the friend session that follows does.
    await world.run(1500);
    expect(snap(b2).friends[0]!.online).toBe(false);
    b2.service.connect(a.address());
    expect(await world.until(() => /cannot talk to (this one|each other)/.test(snap(b2).notice?.text ?? ''))).toBe(true);
    expect(snap(b2).notice?.tone).toBe('error');
    // Ada's side is untouched: a friend who is simply not online.
    expect(snap(a).state).toBe('on');
    expect(snap(a).friends.every((f) => !f.online)).toBe(true);
  });
});

describe('a table over LAN', () => {
  it('hosts, joins, readies and plays the test game to its end with a hash check every turn', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await pairedHubs(world, a, b);

    a.service.hostTable();
    expect(table(a)).toMatchObject({ role: 'host', phase: 'lobby', game: { id: 'nim', title: 'Test Nim' }, startBlock: 'Waiting for a friend to join.' });
    expect(await world.until(() => snap(b).friends[0]!.table?.open === true)).toBe(true);
    expect(snap(b).friends[0]!.table).toEqual({ open: true, seatsTaken: 1, seatsTotal: 2, playing: false, game: 'Test Nim' });

    b.service.joinFriend(snap(b).friends[0]!.key);
    expect(await world.until(() => snap(b).table?.status === 'seated')).toBe(true);
    expect(table(b)).toMatchObject({ role: 'guest', hostName: 'Ada', phase: 'lobby' });
    expect(table(a).seats.map((s) => [s.name, s.ready, s.you])).toEqual([['Ada', true, true], ['Bo', false, false]]);
    expect(table(a).startBlock).toBe('Waiting for Bo to be ready.');
    expect(snap(a).notice).toMatchObject({ text: 'Bo joined the table.', tone: 'success' });

    a.service.setOption('pile', 'large');
    await world.run(50);
    expect(table(b).game!.options).toEqual([{ key: 'pile', label: 'Pile', value: 'large', values: [{ value: 'small', label: '9' }, { value: 'large', label: '21' }] }]);
    b.service.setReady(true);
    expect(await world.until(() => table(a).startBlock === undefined)).toBe(true);
    a.service.start();
    expect(await world.until(() => table(a).play !== undefined && table(b).play !== undefined)).toBe(true);
    expect(table(a).phase).toBe('playing');
    expect(table(b).phase).toBe('playing');
    expect(snap(b).friends[0]!.table).toMatchObject({ open: false, playing: true });

    const moves = await playOut(world, [a, b], 2);
    await world.run(200);
    expect(moves).toBeGreaterThanOrEqual(11);
    // Both ends held the whole game and compared a hash after every single move.
    const [ta, tb] = [a.turns[0]!, b.turns[0]!];
    expect(ta.over && tb.over).toBe(true);
    expect(ta.stats).toEqual({ moves, hashChecks: moves, mismatches: 0, resyncs: 0, rejected: 0 });
    expect(tb.stats).toEqual({ moves, hashChecks: moves, mismatches: 0, resyncs: 0, rejected: 0 });
    expect(NIM.snapshot(tb.state)).toEqual(NIM.snapshot(ta.state));
    // And both screens say who won.
    const winner = NIM.winner(ta.state);
    expect(table(a)).toMatchObject({ phase: 'finished', result: winner === 0 ? 'You won.' : 'Bo won.' });
    expect(table(b)).toMatchObject({ phase: 'finished', result: winner === 1 ? 'You won.' : 'Ada won.' });

    // A rematch needs both.
    a.service.rematch(true);
    b.service.rematch(true);
    expect(await world.until(() => table(a).phase === 'playing' && table(b).phase === 'playing')).toBe(true);
    expect(a.turns.length).toBe(2);
  });

  it('detects a forced mismatch on the next turn, repairs it, and the game still ends the same on both ends', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await playingHubs(world, a, b);
    // Two moves in, the guest's copy of the game goes wrong.
    for (let i = 0; i < 2; i++) {
      const mover = [a, b].find((h) => table(h).play!.actions.some((x) => x.enabled))!;
      mover.service.act('take-1');
      await world.run(50);
    }
    b.turns[0]!.state.pile += 1;
    const mover = [a, b].find((h) => table(h).play!.actions.some((x) => x.enabled))!;
    mover.service.act('take-1');
    expect(await world.until(() => b.turns[0]!.stats.resyncs === 1)).toBe(true);
    expect(a.turns[0]!.stats).toMatchObject({ mismatches: 1, resyncs: 1 });
    expect(b.turns[0]!.stats).toMatchObject({ mismatches: 1, resyncs: 1 });
    expect(NIM.snapshot(b.turns[0]!.state)).toEqual(NIM.snapshot(a.turns[0]!.state));
    expect(table(a).phase).toBe('playing');
    await playOut(world, [a, b]);
    await world.run(200);
    expect(table(a).phase).toBe('finished');
    expect(table(b).phase).toBe('finished');
    expect(a.turns[0]!.stats.mismatches).toBe(1);
    expect(table(a).result).toMatch(/won\.$/);
    expect(table(b).result).toMatch(/won\.$/);
  });

  it('stops the match on both screens, in words, when the two builds cannot agree', async () => {
    world = lanWorld();
    const other: TurnGame<NimState> = { ...NIM, hash: (s) => (NIM.hash(s) ^ 0x1234) >>> 0 };
    const a = world.hub('Ada');
    const b = world.hub('Bo', { rules: other });
    await playingHubs(world, a, b);
    const mover = [a, b].find((h) => table(h).play!.actions.some((x) => x.enabled))!;
    mover.service.act('take-1');
    expect(await world.until(() => table(a).phase === 'finished' && table(b).phase === 'finished')).toBe(true);
    const text = 'The two computers disagreed about the game and could not fix it, so the match was stopped. Nobody wins.';
    expect(table(a).result).toBe(text);
    expect(table(b).result).toBe(text);
    // The table itself is fine: they are still seated and can go back to choosing.
    expect(table(a).seats.filter((s) => s.taken).length).toBe(2);
    a.service.toLobby();
    await world.run(100);
    expect(table(b).phase).toBe('lobby');
  });

  it('holds the match while the link is down and goes on when it is back inside the time', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await playingHubs(world, a, b);
    world.cut(a, b);
    await world.run(4000);
    expect(table(a)).toMatchObject({ phase: 'playing', held: true });
    expect(table(b)).toMatchObject({ phase: 'playing', held: true });
    expect(table(a).heldText).toMatch(/^Waiting for Bo's computer \(0:2\d\)\. The match goes on when it is back\.$/);
    expect(table(b).heldText).toMatch(/^Waiting for Ada's computer \(0:2\d\)/);
    expect(table(a).play!.actions.every((x) => !x.enabled)).toBe(true);
    expect(snap(a).friends[0]).toMatchObject({ online: true, waiting: true });
    await world.run(10_000);
    world.mend(a, b);
    expect(await world.until(() => !table(a).held && !table(b).held, 5000)).toBe(true);
    expect(snap(a).notice).toMatchObject({ text: 'Bo is back.', tone: 'success' });
    expect(snap(b).notice).toMatchObject({ text: 'Ada is back.', tone: 'success' });
    const moves = await playOut(world, [a, b], 3);
    expect(moves).toBeGreaterThan(2);
    await world.run(200);
    expect(table(a).phase).toBe('finished');
    expect(table(b).phase).toBe('finished');
  });

  it('ends cleanly for the one who stayed when the other does not come back', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await playingHubs(world, a, b);
    world.cut(a, b);
    await world.run(32_000);
    // The host keeps its table, with the seat free again and the reason on screen.
    expect(table(a)).toMatchObject({ phase: 'finished', held: false, result: 'The connection was lost, so the match is over. It does not count.' });
    expect(table(a).seats.filter((s) => s.taken).map((s) => s.name)).toEqual(['Ada']);
    expect(snap(a).friends[0]).toMatchObject({ online: false });
    // The guest's table is gone, with the reason on screen.
    expect(snap(b).table).toBeUndefined();
    expect(snap(b).notice).toMatchObject({ text: 'Ada did not come back in time, so the table is gone.' });
    expect(snap(b).friends[0]).toMatchObject({ online: false });
    expect(a.service.report().online).toBe(0);
  });

  it('ends the match when a player quits Sudocade or turns LAN play off', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await playingHubs(world, a, b);
    b.service.setEnabled(false);
    await b.service.settled();
    expect(await world.until(() => table(a).phase === 'finished')).toBe(true);
    expect(table(a).result).toBe('Bo left, so the match is over. You win.');
    expect(snap(a).friends[0]!.online).toBe(false);
    expect(snap(b)).toMatchObject({ state: 'off' });
    expect(snap(b).table).toBeUndefined();

    // And the other way round: the host goes.
    const w2 = lanWorld({ seed: 2 });
    const c = w2.hub('Cy');
    const d = w2.hub('Di');
    await playingHubs(w2, c, d);
    const closing = c.service.close();
    await w2.run(200);
    await closing;
    expect(snap(d).table).toBeUndefined();
    // First "Cy closed the table.", then the reason behind it, which is what stays on screen.
    expect(snap(d).notice?.text).toBe('Cy closed Sudocade or turned Friends off.');
    expect(snap(d).friends[0]!.online).toBe(false);
    await w2.dispose();
  });

  it('pauses for both when both pause, and a session jump pauses as "away"', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await playingHubs(world, a, b);
    a.service.pause(true);
    b.service.noteJump();
    await world.run(100);
    expect(table(a).held).toBe(true);
    expect(table(a).heldText).toMatch(/^Paused by you and Bo \(1:\d\d left\)\. /);
    expect(table(b).heldText).toMatch(/^Paused by Ada and you/);
    // The jump is named on both screens.
    expect(table(a).heldText).toMatch(/\. Bo stepped away \(an agent session or another game\)\.$/);
    expect(table(b).heldText).toMatch(/\. You are looking at an agent session\.$/);
    expect(table(a).seats.map((s) => [s.paused, s.away])).toEqual([[true, false], [true, true]]);
    expect(table(a).play!.actions.every((x) => !x.enabled)).toBe(true);
    a.service.pause(false);
    await world.run(100);
    expect(table(a).held).toBe(true);
    expect(table(b).heldText).toMatch(/^Paused by you/);
    b.service.pause(false);
    await world.run(100);
    expect(table(a).held).toBe(false);
    expect(table(b).held).toBe(false);
    // Nothing to pause when no match runs.
    a.service.forfeit();
    await world.run(100);
    expect(table(a).result).toBe('You gave up. Bo wins.');
    expect(table(b).result).toBe('Ada gave up. You win.');
    b.service.noteJump();
    await world.run(100);
    expect(table(b).held).toBe(false);
  });

  it('starting a local game during a match holds it as "away" and says so on both screens (one game at a time)', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await playingHubs(world, a, b);
    b.service.noteLocalGame('Block Drop');
    await world.run(100);
    expect(table(a).held).toBe(true);
    expect(table(b).held).toBe(true);
    expect(table(a).seats.find((x) => !x.you)).toMatchObject({ paused: true, away: true });
    expect(table(a).heldText).toMatch(/Bo stepped away \(an agent session or another game\)\.$/);
    expect(table(b).heldText).toMatch(/You are playing another game\.$/);
    expect(snap(b).notice).toMatchObject({ text: 'Your match with a friend is paused while you play Block Drop. Resume it in Friends.', tone: 'info' });
    expect(table(a).play!.actions.every((x) => !x.enabled)).toBe(true);
    // The pause runs out, the match goes on, and the friend is not left waiting for ever (the clock of the turn ends it; see the Tic-Tac-Toe test).
    await world.run(95_000);
    expect(table(a).held).toBe(false);
    // Nothing happens without a running match.
    a.service.forfeit();
    await world.run(100);
    b.service.noteLocalGame('Block Drop');
    expect(table(b).held).toBe(false);
  });

  it('tells a friend who asks for a seat that there is no table', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await pairedHubs(world, a, b);
    b.service.joinFriend(snap(b).friends[0]!.key);
    expect(await world.until(() => snap(b).table === undefined && snap(b).notice !== undefined)).toBe(true);
    expect(snap(b).notice).toMatchObject({ text: 'Ada has no table open right now.', tone: 'error' });
  });

  it('joins by address: connects to the friend there and takes a seat at its table', async () => {
    world = lanWorld();
    const a = world.hub('Ada');
    const b = world.hub('Bo');
    await pairedHubs(world, a, b);
    // Both restart; nobody is connected, Ada hosts.
    a.service.setEnabled(false);
    b.service.setEnabled(false);
    await Promise.all([a.service.settled(), b.service.settled()]);
    a.service.setEnabled(true);
    b.service.setEnabled(true);
    await Promise.all([a.service.settled(), b.service.settled()]);
    a.service.hostTable();
    expect(snap(b).friends[0]!.online).toBe(false);
    b.service.joinAt(a.address());
    expect(await world.until(() => snap(b).table?.status === 'seated')).toBe(true);
    expect(table(b)).toMatchObject({ role: 'guest', hostName: 'Ada' });
    expect(table(a).seats.map((s) => s.name)).toEqual(['Ada', 'Bo']);
    // Already connected: the same command just sits down again after leaving.
    b.service.leaveTable();
    await world.until(() => table(a).seats.filter((s) => s.taken).length === 1);
    b.service.joinAt(a.address());
    expect(await world.until(() => snap(b).table?.status === 'seated')).toBe(true);
    // Nothing there, or not an address: said in words, no table.
    b.service.leaveTable();
    b.service.joinAt('not an address');
    await world.run(50);
    expect(snap(b).notice).toMatchObject({ tone: 'error' });
    expect(snap(b).table).toBeUndefined();
  });

  it('plays Pond Stones, the built-in LAN game, to its end', async () => {
    world = lanWorld();
    const a = world.hub('Ada', { games: [STONES] });
    const b = world.hub('Bo', { games: [STONES] });
    await playingHubs(world, a, b);
    expect(table(a).game).toMatchObject({ id: 'pond-stones', title: 'Pond Stones' });
    expect(table(a).play!.board[1]).toBe('21 of 21 stones left');
    const moves = await playOut(world, [a, b], 3);
    await world.run(200);
    expect(moves).toBe(7);
    expect(table(a).phase).toBe('finished');
    expect(table(a).play!.board[1]).toBe('0 of 21 stones left');
    // One screen says "You won.", the other names the winner.
    expect(table(a).result === 'You won.' ? table(b).result : table(a).result).toBe(table(a).result === 'You won.' ? 'Ada won.' : 'Bo won.');
    expect([table(a).result, table(b).result]).toContain('You won.');
    expect(table(a).play!.status).toMatch(/took the last stone/);
  });
});

describe('discovery', () => {
  function fakeDiscovery(): LanDiscovery & {
    found(peers: SudocadePeer[]): void;
    announced: { port: number; displayName: string }[];
    closed: boolean;
    setStatus(s: DiscoveryStatus): void;
    joiner(j: SudocadeJoiner): void;
    joins: { to: string; port: number }[];
    withdrawn: number;
    /** Where a join intent goes (the host's discovery hears it as a joiner). */
    onJoinIntent: ((to: string, port: number) => void) | undefined;
  } {
    let peers: SudocadePeer[] = [];
    let status: DiscoveryStatus = { state: 'active' };
    const peerHandlers = new Set<(p: readonly SudocadePeer[]) => void>();
    const statusHandlers = new Set<(s: DiscoveryStatus) => void>();
    const joinerHandlers = new Set<(j: SudocadeJoiner) => void>();
    const self = {
      announced: [] as { port: number; displayName: string }[],
      closed: false,
      joins: [] as { to: string; port: number }[],
      withdrawn: 0,
      onJoinIntent: undefined as ((to: string, port: number) => void) | undefined,
      announceJoin(to: string, port: number) {
        self.joins.push({ to, port });
        self.onJoinIntent?.(to, port);
      },
      withdrawJoin() {
        self.withdrawn++;
      },
      get status() {
        return status;
      },
      onStatus: (h: (s: DiscoveryStatus) => void) => (statusHandlers.add(h), () => void statusHandlers.delete(h)),
      announce: (o: { port: number; displayName: string }) => void self.announced.push({ ...o }),
      update: (o: { displayName?: string }) => void self.announced.push({ port: self.announced.at(-1)?.port ?? 0, displayName: o.displayName ?? '' }),
      browse: () => undefined,
      refresh: () => undefined,
      peers: () => peers,
      onPeers: (h: (p: readonly SudocadePeer[]) => void) => (peerHandlers.add(h), () => void peerHandlers.delete(h)),
      onJoiner: (h: (j: SudocadeJoiner) => void) => (joinerHandlers.add(h), () => void joinerHandlers.delete(h)),
      close: () => void (self.closed = true),
      found(next: SudocadePeer[]) {
        peers = next;
        for (const h of peerHandlers) h(peers);
      },
      setStatus(s: DiscoveryStatus) {
        status = s;
        for (const h of statusHandlers) h(s);
      },
      joiner(j: SudocadeJoiner) {
        for (const h of joinerHandlers) h(j);
      },
    };
    return self;
  }
  const peerOf = (hub: TestHub, id: string, over: Partial<SudocadePeer> = {}): SudocadePeer => ({ instance: id, id, displayName: hub.name, protocol: LAN_PROTOCOL, port: 47777, host: `${id}.local`, addresses: [hub.host], ...over });

  it('announces only a name and a port, lists who is nearby, and connects friends by itself', async () => {
    world = lanWorld();
    const da = fakeDiscovery();
    const a = world.hub('Ada', { discovery: da });
    const b = world.hub('Bo');
    await pairedHubs(world, a, b);
    expect(da.announced).toEqual([{ port: 47777, displayName: 'Ada' }]);
    // Both restart; this time nobody types an address.
    a.service.setEnabled(false);
    b.service.setEnabled(false);
    await Promise.all([a.service.settled(), b.service.settled()]);
    expect(da.closed).toBe(true);
    a.service.setEnabled(true);
    b.service.setEnabled(true);
    await Promise.all([a.service.settled(), b.service.settled()]);
    expect(snap(a).discovery).toEqual({ state: 'searching' });
    expect(snap(a).nobodyHelp).toEqual([]);
    await world.run(11_000);
    expect(snap(a).nobodyHelp.length).toBeGreaterThan(2);
    da.found([peerOf(b, 'duck-b'), peerOf(b, 'other', { displayName: '\u001b[31mEvil\u0007 Duck', protocol: 9, addresses: ['10.0.0.50'] })]);
    expect(await world.until(() => snap(a).friends[0]!.online)).toBe(true);
    const nearby = snap(a).nearby;
    expect(nearby.map((n) => [n.id, n.address, n.compatible])).toEqual([['duck-b', '10.0.0.2:47777', true], ['other', '10.0.0.50:47777', false]]);
    expect(nearby[0]!.friend).toBe(snap(a).friends[0]!.key);
    expect(nearby[1]!.friend).toBeUndefined();
    // eslint-disable-next-line no-control-regex
    expect(nearby[1]!.name).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(snap(a).discovery).toEqual({ state: 'active' });
    expect(snap(b).friends[0]!.online).toBe(true);
    // A name change is announced.
    expect(a.service.setName('Ada L.')).toBeUndefined();
    await a.service.settled();
    expect(da.announced.at(-1)).toEqual({ port: 47777, displayName: 'Ada L.' });
    expect(snap(a).name).toBe('Ada L.');
  });

  it('a first pairing reaches a host behind a firewall that drops unasked-for packets: the joiner announces its join, the host knocks back', async () => {
    for (const announce of [true, false]) {
      world = lanWorld();
      const da = fakeDiscovery();
      const db = fakeDiscovery();
      const a = world.hub('Ada', { discovery: da });
      const b = world.hub('Bo', { discovery: db });
      await Promise.all([a.service.open(), b.service.open()]);
      // Ada's firewall (ufw's default "deny incoming"): nothing from Bo gets in until Ada has sent to Bo.
      const ada = { host: a.host, port: 47777 };
      const bo = { host: b.host, port: 47777 };
      world.network.setLink(bo, ada, { loss: 1 });
      world.network.tap((d) => {
        if (d.from.host === a.host && d.to.host === b.host) world.network.setLink(bo, ada, undefined);
      });
      // Bo's discovery hears Ada; a join intent from Bo reaches Ada's discovery as a joiner.
      db.found([peerOf(a, 'duck-a')]);
      if (announce) db.onJoinIntent = (to, port) => da.joiner({ id: 'join-bo', to, protocol: LAN_PROTOCOL, port, addresses: [b.host] });
      a.service.offerCode();
      b.service.pairWith(a.address(), snap(a).pairing.code!);
      const paired = await world.until(() => snap(a).friends.some((f) => f.online) && snap(b).friends.some((f) => f.online), 30_000);
      expect(db.joins[0]).toEqual({ to: 'duck-a', port: 47777 });
      if (announce) {
        expect(paired).toBe(true);
        // The intent is taken back once the dial is over.
        expect(db.withdrawn).toBeGreaterThanOrEqual(1);
      } else {
        // Nobody knocks: the hello never gets through, and the joiner is told what to allow.
        expect(paired).toBe(false);
        expect(snap(b).pairing.text).toMatch(/Nothing answered at 10\.0\.0\.1:47777.*sudo ufw allow 47777\/udp/);
      }
      await world.dispose();
    }
  });

  it('dials nobody while there are no friends, and says what is wrong when discovery is blocked', async () => {
    world = lanWorld();
    const da = fakeDiscovery();
    const a = world.hub('Ada', { discovery: da });
    const b = world.hub('Bo');
    await Promise.all([a.service.open(), b.service.open()]);
    da.found([peerOf(b, 'duck-b')]);
    await world.run(2000);
    expect(snap(a).nearby.length).toBe(1);
    expect(snap(a).friends).toEqual([]);
    expect(a.logs).toEqual([]);
    da.setStatus({ state: 'blocked', problem: 'blocked', detail: 'EHOSTUNREACH' });
    expect(snap(a).discovery.state).toBe('trouble');
    expect(snap(a).discovery.text).toMatch(/blocked/);
  });
});

describe('names', () => {
  it('gives a hub without a name a neutral one from its fingerprint, never the user or computer name', async () => {
    world = lanWorld();
    const a = world.hub('Anon', { lan: { name: '' } });
    await a.service.open();
    const s = snap(a);
    expect(s.name).toBe(`Duck ${s.fingerprint!.slice(0, 4)}`);
    expect(a.service.setName('  Pip  ')).toBeUndefined();
    await a.service.settled();
    expect(snap(a).name).toBe('Pip');
    expect(a.service.setName('x'.repeat(60))).toBeUndefined();
    expect([...snap(a).name].length).toBeLessThanOrEqual(24);
  });
});

describe('the log', () => {
  it('masks key-shaped hex in every line, also glued to text (hub.log redaction alone masks only a 64-digit word)', async () => {
    world = lanWorld();
    const key = 'ab'.repeat(32);
    const a = world.hub('Ada', { lan: { enabled: true }, games: [{ id: 'boom', title: 'Boom', simAbi: 'b-1', seats: { min: 2, max: 2 }, play: () => { throw new Error(`x${key}${key}`); } }] });
    await a.service.open();
    const b = world.hub('Bo', { games: [{ id: 'boom', title: 'Boom', simAbi: 'b-1', seats: { min: 2, max: 2 }, play: () => { throw new Error('no'); } }] });
    await pairedHubs(world, a, b);
    a.service.hostTable();
    await world.until(() => snap(b).friends[0]?.table?.open === true);
    b.service.joinFriend(snap(b).friends[0]!.key);
    await world.until(() => snap(b).table?.status === 'seated');
    b.service.setReady(true);
    await world.until(() => snap(a).table?.startBlock === undefined);
    a.service.start();
    await world.run(500);
    const line = a.logs.find((l) => l.includes('did not start'));
    expect(line).toBe('lan: boom did not start: x[token]');
    expect(a.logs.join('\n')).not.toContain(key);
    await a.service.close();
    expect(a.logs.at(-1)).toMatch(/^lan: closed \(\d goodbyes? sent, UDP port closed\)$/);
  });
});
