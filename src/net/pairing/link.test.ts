/**
 * The security layer through a real transport endpoint on the simulated network: two installs pair
 * with a code, add each other to their friends lists, open a friend session, and exchange messages
 * that nobody on the wire can read, change or replay.
 *
 * This is the one test of src/net/{crypto,identity,pairing} that imports another unit
 * (src/net/transport and its test kit): it proves the drivers in ../crypto/link.ts and ./link.ts
 * fit the seam the transport defines.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sudocadePaths } from '../../hub/contracts/home.js';
import { toHex } from '../crypto/bytes.js';
import { createHandshakeResponder, type HandshakeResponder } from '../crypto/handshake.js';
import { LINK_FAIL_BYTE, REFUSAL_BYTE, refusalFromLinkCode, sessionInitiatorDriver, sessionResponderDriver, type FriendLink, type LinkDriver, type LinkProtector } from '../crypto/link.js';
import { simAbiDigest, type BuildInfo } from '../crypto/protocol.js';
import { seededRandom } from '../crypto/testing.js';
import { openFriendsStore, type FriendsStore } from '../identity/friends.js';
import { loadOrCreateIdentity, type Identity } from '../identity/identity.js';
import { CHANNEL_CONTROL, PREFIX_BYTES } from '../transport/config.js';
import type { Connection } from '../transport/connection.js';
import type { HandshakeDriver, PacketProtector } from '../transport/handshake.js';
import { simPair, type SimPair } from '../transport/testkit.js';
import { PacketType, RejectReason, decodePrefix } from '../transport/wire.js';
import { createPairingHost, type PairingHost } from './host.js';
import { createPairingJoiner } from './joiner.js';
import { PAIRING_FAIL_BYTE, pairingHostDriver, pairingJoinerDriver, responderDriver, type PairedLink } from './link.js';

// The restated seam types and the transport's own are the same shape, in both directions.
const _driverFits: HandshakeDriver = null as unknown as LinkDriver;
const _driverFitsBack: LinkDriver = null as unknown as HandshakeDriver;
const _protectorFits: PacketProtector = null as unknown as LinkProtector;
const _protectorFitsBack: LinkProtector = null as unknown as PacketProtector;
void [_driverFits, _driverFitsBack, _protectorFits, _protectorFitsBack];

const BUILD: BuildInfo = { protocol: 1, app: '0.3.0', simAbi: simAbiDigest([{ id: 'tic-tac-toe', simAbi: 'tic-tac-toe/1' }]) };
const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const asText = (b: Uint8Array): string => new TextDecoder().decode(b);

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** One install: an identity and a friends list in its own temporary Sudocade home. */
interface Install {
  readonly identity: Identity;
  readonly friends: FriendsStore;
  readonly name: string;
}

async function install(name: string): Promise<Install> {
  const dir = await mkdtemp(join(tmpdir(), 'sudocade-link-'));
  dirs.push(dir);
  const paths = sudocadePaths({ env: { SUDOCADE_HOME: dir }, platform: process.platform, homedir: dir });
  const loaded = await loadOrCreateIdentity({ paths, random: seededRandom(`install ${name}`) });
  if (!loaded.ok) throw new Error(loaded.message);
  const opened = await openFriendsStore({ paths, self: loaded.identity.publicKey });
  if (!opened.ok) throw new Error(opened.message);
  return { identity: loaded.identity, friends: opened.store, name };
}

/** The listening side of a pair: answers friend sessions and pairings. */
function serve(pair: SimPair, hostInstall: Install, build: BuildInfo = BUILD): { readonly responder: HandshakeResponder; readonly pairing: PairingHost } {
  const responder = createHandshakeResponder({ identity: hostInstall.identity, build, isFriend: hostInstall.friends.isFriend, random: seededRandom('responder') });
  const pairing = createPairingHost({ identity: hostInstall.identity, name: hostInstall.name, random: seededRandom('pairing host') });
  pair.host.listen({
    handshake: () => responderDriver({ session: () => sessionResponderDriver(responder, { now: () => pair.clock.now() }), pairing: () => pairingHostDriver(pairing, () => pair.clock.now()) }),
  });
  return { responder, pairing };
}

/** Dials with `handshake` and runs until the attempt is settled. Returns both ends' connections. */
function dial(pair: SimPair, handshake: HandshakeDriver, maxMs = 15_000): { readonly guest: Connection; readonly host: Connection | undefined } {
  let accepted: Connection | undefined;
  const stop = pair.host.onConnection((c) => {
    accepted ??= c;
  });
  const guest = pair.guest.connect(pair.hostAddress, { handshake });
  pair.runUntil(() => guest.state === 'closed' || (guest.state === 'connected' && accepted !== undefined), maxMs);
  stop();
  return { guest, host: accepted };
}

/** Pairs the two installs over `pair` with a code read from the host. */
async function pairUp(pair: SimPair, hostInstall: Install, guestInstall: Install, pairing: PairingHost): Promise<void> {
  const made = pairing.offer(pair.clock.now());
  if (!made.ok) throw new Error(made.text);
  const started = createPairingJoiner({ identity: guestInstall.identity, name: guestInstall.name, code: made.offer.display(), now: pair.clock.now(), random: seededRandom('joiner') });
  if (!started.ok) throw new Error(started.failure.text);
  const { guest, host } = dial(pair, pairingJoinerDriver(started.joiner, () => pair.clock.now()));
  if (guest.state !== 'connected' || host === undefined) throw new Error(`pairing did not connect: ${JSON.stringify(guest.closeInfo)}`);
  const atGuest = guest.peer as PairedLink;
  const atHost = host.peer as PairedLink;
  expect(atGuest.kind).toBe('paired');
  expect(atHost.kind).toBe('paired');
  await guestInstall.friends.add({ publicKey: atGuest.peer.publicKey, name: atGuest.peer.name }, pair.clock.now());
  await hostInstall.friends.add({ publicKey: atHost.peer.publicKey, name: atHost.peer.name }, pair.clock.now());
  // The pairing connection carried the pairing and nothing else.
  guest.close(0);
  pair.run(50);
}

describe('pairing, then a friend session, over the transport', () => {
  it('two strangers pair with a code and then talk under AES-256-GCM', async () => {
    const hattie = await install('Hattie');
    const jo = await install('Jo');
    const pair = simPair({ conditions: { latencyMs: 8, jitterMs: 4 } });
    const { pairing, responder } = serve(pair, hattie);

    // Before pairing: Jo is a stranger, and is told so.
    const early = dial(pair, sessionInitiatorDriver({ identity: jo.identity, build: BUILD, isFriend: jo.friends.isFriend, random: seededRandom('early') }));
    expect(early.guest.state).toBe('closed');
    expect(early.guest.closeInfo).toMatchObject({ reason: 'rejected', code: RejectReason.Refused, detail: REFUSAL_BYTE['not-friends'] });
    expect(refusalFromLinkCode(early.guest.closeInfo!.detail, BUILD)?.code).toBe('not-friends');
    expect(early.host).toBeUndefined();

    await pairUp(pair, hattie, jo, pairing);
    expect(hattie.friends.list().map((f) => [f.name, toHex(f.publicKey)])).toEqual([['Jo', toHex(jo.identity.publicKey)]]);
    expect(jo.friends.list().map((f) => [f.name, toHex(f.publicKey)])).toEqual([['Hattie', toHex(hattie.identity.publicKey)]]);

    // After pairing: the session opens, and each end knows who it is talking to.
    const wire: Uint8Array[] = [];
    pair.network.tap((d) => wire.push(d.data));
    const session = dial(pair, sessionInitiatorDriver({ identity: jo.identity, build: BUILD, isFriend: jo.friends.isFriend, expect: hattie.identity.publicKey, random: seededRandom('session') }));
    expect(session.guest.state).toBe('connected');
    const atGuest = session.guest.peer as FriendLink;
    const atHost = session.host!.peer as FriendLink;
    expect([atGuest.kind, toHex(atGuest.publicKey)]).toEqual(['friend', toHex(hattie.identity.publicKey)]);
    expect([atHost.kind, toHex(atHost.publicKey)]).toEqual(['friend', toHex(jo.identity.publicKey)]);
    expect(toHex(atGuest.sessionId)).toBe(toHex(atHost.sessionId));
    expect(atHost.build.simAbi).toBe(BUILD.simAbi);
    expect(responder.stats.completed).toBe(1);

    const atHostSeen: string[] = [];
    const atGuestSeen: string[] = [];
    session.host!.onMessage((_, data) => atHostSeen.push(asText(data)));
    session.guest.onMessage((_, data) => atGuestSeen.push(asText(data)));
    session.guest.send(CHANNEL_CONTROL, text('quack from the reeds'));
    session.host!.send(CHANNEL_CONTROL, text('honk from the far bank'));
    session.guest.send(CHANNEL_CONTROL, text('x'.repeat(5000)));
    pair.run(400);
    expect(atHostSeen).toEqual(['quack from the reeds', 'x'.repeat(5000)]);
    expect(atGuestSeen).toEqual(['honk from the far bank']);

    // Nothing that was said is on the wire, and every data packet is sealed.
    const all = wire.map((d) => asText(d)).join('\n');
    expect(all.includes('quack from the reeds')).toBe(false);
    expect(all.includes('honk from the far bank')).toBe(false);
    expect(all.includes('xxxxxxxx')).toBe(false);
    const data = wire.filter((d) => {
      const prefix = decodePrefix(d);
      return typeof prefix !== 'string' && prefix.type === PacketType.Data;
    });
    expect(data.length).toBeGreaterThan(5);
    expect(data.every((d) => {
      const prefix = decodePrefix(d);
      return typeof prefix !== 'string' && prefix.sealed;
    })).toBe(true);
    expect(atHost.cipherStats().opened).toBeGreaterThan(0);
    expect(atHost.cipherStats().rejectedTotal).toBe(0);

    // A recorded data packet sent again is refused as a replay and delivers nothing twice.
    for (const recorded of data.filter((d) => d.length > 60)) pair.network.inject(pair.guestAddress, pair.hostAddress, recorded);
    pair.run(50);
    expect(atHost.cipherStats().rejected.replay).toBeGreaterThanOrEqual(1);
    expect(atHostSeen).toHaveLength(2);

    // A packet changed on its way (here: a forged copy that arrives before the real one) fails its
    // tag, and does not stop the real packet from being accepted afterwards.
    let forge = true;
    const stopForging = pair.network.tap((d) => {
      const prefix = decodePrefix(d.data);
      if (!forge || d.from.host !== pair.guestAddress.host || typeof prefix === 'string' || prefix.type !== PacketType.Data) return;
      forge = false;
      const forged = d.data.slice();
      forged[forged.length - 1]! ^= 1;
      pair.network.inject(pair.guestAddress, pair.hostAddress, forged);
      const reheaded = d.data.slice();
      reheaded[PREFIX_BYTES + 7]! ^= 1;
      pair.network.inject(pair.guestAddress, pair.hostAddress, reheaded);
    });
    session.guest.send(CHANNEL_CONTROL, text('after the forgery'));
    pair.run(400);
    stopForging();
    expect(forge).toBe(false);
    expect(atHost.cipherStats().rejected.auth).toBe(2);
    expect(atHostSeen).toEqual(['quack from the reeds', 'x'.repeat(5000), 'after the forgery']);
    expect(session.host!.state).toBe('connected');

    // Unfriended: the next session is refused.
    session.guest.close(0);
    pair.run(50);
    expect(await hattie.friends.remove(jo.identity.publicKey)).toBe(true);
    const after = dial(pair, sessionInitiatorDriver({ identity: jo.identity, build: BUILD, isFriend: jo.friends.isFriend, random: seededRandom('after') }));
    expect(after.guest.closeInfo).toMatchObject({ reason: 'rejected', detail: REFUSAL_BYTE['not-friends'] });
  });

  it('the connection that carried a pairing is sealed too: nothing on it travels in the clear', async () => {
    const hattie = await install('Hattie');
    const jo = await install('Jo');
    const pair = simPair({ conditions: { latencyMs: 8, jitterMs: 4 } });
    const { pairing } = serve(pair, hattie);
    const made = pairing.offer(pair.clock.now());
    if (!made.ok) throw new Error(made.text);
    const started = createPairingJoiner({ identity: jo.identity, name: jo.name, code: made.offer.display(), now: pair.clock.now(), random: seededRandom('sealed link') });
    if (!started.ok) throw new Error(started.failure.text);
    const wire: { readonly from: string; readonly data: Uint8Array }[] = [];
    pair.network.tap((d) => wire.push({ from: d.from.host, data: d.data }));
    const { guest, host } = dial(pair, pairingJoinerDriver(started.joiner, () => pair.clock.now()));
    expect(guest.state).toBe('connected');
    const atGuest = guest.peer as PairedLink;
    const atHost = host!.peer as PairedLink;
    expect([atGuest.kind, atHost.kind]).toEqual(['paired', 'paired']);

    // A caller that keeps the connection (against the rules) still sends nothing readable.
    const seen: string[] = [];
    host!.onMessage((_, data) => seen.push(asText(data)));
    guest.onMessage((_, data) => seen.push(asText(data)));
    guest.send(CHANNEL_CONTROL, text('my move is the centre square'));
    host!.send(CHANNEL_CONTROL, text('mine is the corner'));
    pair.run(400);
    expect(seen.sort()).toEqual(['mine is the corner', 'my move is the centre square']);
    const all = wire.map((d) => asText(d.data)).join('\n');
    expect(all.includes('centre square')).toBe(false);
    expect(all.includes('the corner')).toBe(false);
    const data = wire.filter((d) => {
      const prefix = decodePrefix(d.data);
      return typeof prefix !== 'string' && (prefix.type === PacketType.Data || prefix.type === PacketType.Disconnect);
    });
    expect(data.length).toBeGreaterThan(2);
    expect(data.every((d) => {
      const prefix = decodePrefix(d.data);
      return typeof prefix !== 'string' && prefix.sealed;
    })).toBe(true);
    expect(atHost.cipherStats().opened).toBeGreaterThan(0);
    expect(atGuest.cipherStats().opened).toBeGreaterThan(0);

    // Replayed and forged packets on it are refused and counted, and deliver nothing.
    const fromGuest = data.filter((d) => d.from === pair.guestAddress.host);
    for (const recorded of fromGuest) pair.network.inject(pair.guestAddress, pair.hostAddress, recorded.data);
    const forged = fromGuest.at(-1)!.data.slice();
    forged[forged.length - 1]! ^= 1;
    pair.network.inject(pair.guestAddress, pair.hostAddress, forged);
    pair.run(50);
    expect(atHost.cipherStats().rejected.replay).toBeGreaterThanOrEqual(1);
    expect(atHost.cipherStats().rejectedTotal).toBe(fromGuest.length + 1);
    // A forged packet with a sequence number not seen yet fails its tag.
    const fresh = fromGuest.at(-1)!.data.slice();
    fresh[PREFIX_BYTES + 7]! ^= 0x40;
    pair.network.inject(pair.guestAddress, pair.hostAddress, fresh);
    pair.run(50);
    expect(atHost.cipherStats().rejected.auth).toBe(1);
    expect(seen).toHaveLength(2);

    // The disconnect is sealed as well.
    guest.close(0);
    pair.run(50);
    expect(host!.state).toBe('closed');
    const disconnects = wire.filter((d) => {
      const prefix = decodePrefix(d.data);
      return typeof prefix !== 'string' && prefix.type === PacketType.Disconnect;
    });
    expect(disconnects.length).toBeGreaterThan(0);
    expect(disconnects.every((d) => {
      const prefix = decodePrefix(d.data);
      return typeof prefix !== 'string' && prefix.sealed;
    })).toBe(true);
  });

  it('pairs and opens a session on a bad link (loss, duplicates, reordering)', async () => {
    const hattie = await install('Hattie');
    const jo = await install('Jo');
    const pair = simPair({ seed: 7, conditions: { latencyMs: 30, jitterMs: 20, loss: 0.2, duplicate: 0.1, reorder: 0.1 } });
    const { pairing } = serve(pair, hattie);
    await pairUp(pair, hattie, jo, pairing);
    const session = dial(pair, sessionInitiatorDriver({ identity: jo.identity, build: BUILD, isFriend: jo.friends.isFriend, random: seededRandom('lossy') }));
    expect(session.guest.state).toBe('connected');
    const got: string[] = [];
    session.host!.onMessage((_, data) => got.push(asText(data)));
    for (let i = 0; i < 40; i++) session.guest.send(CHANNEL_CONTROL, text(`message ${i}`));
    pair.run(8000);
    expect(got).toEqual(Array.from({ length: 40 }, (_, i) => `message ${i}`));
    // Duplicated packets were refused by the replay window, not delivered twice.
    expect((session.host!.peer as FriendLink).cipherStats().rejected.replay).toBeGreaterThan(0);
  });

  it('a wrong code and no code on offer end the same way for the joiner', async () => {
    const hattie = await install('Hattie');
    const jo = await install('Jo');
    const outcomes: unknown[] = [];
    for (const scenario of ['wrong code', 'no code on offer'] as const) {
      const pair = simPair();
      const { pairing } = serve(pair, hattie);
      if (scenario === 'wrong code') pairing.offer(pair.clock.now());
      const started = createPairingJoiner({ identity: jo.identity, name: 'Jo', code: '000-000', now: pair.clock.now(), random: seededRandom('wrong') });
      if (!started.ok) throw new Error('no joiner');
      const sizes: number[] = [];
      pair.network.tap((d) => {
        if (d.from.host === pair.hostAddress.host) sizes.push(d.data.length);
      });
      const { guest, host } = dial(pair, pairingJoinerDriver(started.joiner, () => pair.clock.now()));
      outcomes.push({ state: guest.state, close: guest.closeInfo, failure: started.joiner.failure, hostConnected: host !== undefined, hostSent: sizes[0], paired: pairing.stats.paired });
    }
    expect(outcomes[0]).toEqual(outcomes[1]);
    expect(outcomes[0]).toMatchObject({ state: 'closed', close: { reason: 'handshake-failed', code: PAIRING_FAIL_BYTE }, failure: { reason: 'no-match' }, hostConnected: false, paired: 0 });
    expect(jo.friends.list()).toEqual([]);
  });

  it('builds that cannot play together refuse politely, with the reason', async () => {
    const hattie = await install('Hattie');
    const jo = await install('Jo');
    const pair = simPair();
    const { pairing } = serve(pair, hattie);
    await pairUp(pair, hattie, jo, pairing);
    const other: BuildInfo = { ...BUILD, simAbi: simAbiDigest([{ id: 'tic-tac-toe', simAbi: 'tic-tac-toe/2' }]) };
    const driver = sessionInitiatorDriver({ identity: jo.identity, build: other, isFriend: jo.friends.isFriend, random: seededRandom('abi') });
    const { guest } = dial(pair, driver);
    expect(guest.closeInfo).toMatchObject({ reason: 'rejected', code: RejectReason.Refused, detail: REFUSAL_BYTE['sim-abi'] });
    expect(refusalFromLinkCode(guest.closeInfo!.detail, other)).toEqual({ code: 'sim-abi', text: expect.stringContaining('different') as unknown as string });
    expect(refusalFromLinkCode(LINK_FAIL_BYTE, other)).toBeUndefined();
    expect(refusalFromLinkCode(0, other)).toBeUndefined();
  });

  it('a session attempt is refused where only pairing is served, and the other way round', async () => {
    const hattie = await install('Hattie');
    const jo = await install('Jo');
    const pair = simPair();
    const pairing = createPairingHost({ identity: hattie.identity, name: 'Hattie' });
    pair.host.listen({ handshake: () => responderDriver({ pairing: () => pairingHostDriver(pairing, () => pair.clock.now()) }) });
    const session = dial(pair, sessionInitiatorDriver({ identity: jo.identity, build: BUILD, isFriend: () => true }));
    expect(session.guest.closeInfo).toMatchObject({ reason: 'rejected', detail: PAIRING_FAIL_BYTE });
    pair.host.listen({ handshake: () => responderDriver({}) });
    const started = createPairingJoiner({ identity: jo.identity, name: 'Jo', code: '000-000', now: pair.clock.now() });
    if (!started.ok) throw new Error('no joiner');
    expect(dial(pair, pairingJoinerDriver(started.joiner, () => pair.clock.now())).guest.closeInfo).toMatchObject({ reason: 'rejected', detail: PAIRING_FAIL_BYTE });
  });
});
