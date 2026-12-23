/**
 * The session handshake, both roles: the happy path, every refusal, and every way a message can be
 * wrong (tampered, replayed, from a stranger, signed with the wrong key, a substituted key).
 */

import { describe, expect, it } from 'vitest';
import { bytesEqual, ByteWriter, concatBytes, toHex, utf8 } from './bytes.js';
import { createSessionCipher } from './cipher.js';
import {
  createHandshakeInitiator,
  createHandshakeResponder,
  createRefusal,
  describeRefusal,
  HANDSHAKE_MAX_PENDING,
  HANDSHAKE_PENDING_TTL_MS,
  SESSION_HELLO_BYTES,
  type HandshakeIdentity,
  type HandshakeResult,
  type InitiatorOptions,
  type ResponderOptions,
} from './handshake.js';
import { ed25519Verify, hkdfExpand, hkdfExtract, hmacSha256, sha256, x25519, x25519Public } from './primitives.js';
import { classifyNetMessage, messageHeader, NET_CRYPTO_SUITE, resolveBuild, simAbiDigest, type BuildInfo } from './protocol.js';
import { seededRandom, testIdentity } from './testing.js';

const BUILD: BuildInfo = { protocol: 1, app: '0.3.0-alpha.0', simAbi: simAbiDigest([{ id: 'tic-tac-toe', simAbi: 'tic-tac-toe/1' }]) };

const alice = testIdentity('alice');
const bob = testIdentity('bob');
const mallory = testIdentity('mallory');

const friendsOf = (...keys: readonly Uint8Array[]) => (candidate: Uint8Array): boolean => keys.some((k) => bytesEqual(k, candidate));

function initiatorFor(overrides: Partial<InitiatorOptions> = {}) {
  return createHandshakeInitiator({ identity: alice, build: BUILD, isFriend: friendsOf(bob.publicKey), expect: bob.publicKey, ...overrides });
}

function responderFor(overrides: Partial<ResponderOptions> = {}) {
  return createHandshakeResponder({ identity: bob, build: BUILD, isFriend: friendsOf(alice.publicKey), ...overrides });
}

/** Runs a whole handshake and returns both results. */
function connect(initiatorOverrides: Partial<InitiatorOptions> = {}, responderOverrides: Partial<ResponderOptions> = {}): { readonly mine: HandshakeResult; readonly theirs: HandshakeResult } {
  const initiator = initiatorFor(initiatorOverrides);
  const responder = responderFor(responderOverrides);
  const reply = responder.receive(initiator.hello, 0);
  if (reply.kind !== 'reply') throw new Error(`expected a reply, got ${reply.kind}`);
  const done = initiator.receive(reply.send);
  if (done.kind !== 'done') throw new Error(`expected done, got ${done.kind}`);
  const finished = responder.receive(done.send, 0);
  if (finished.kind !== 'done') throw new Error(`expected done, got ${finished.kind}`);
  return { mine: done.result, theirs: finished.result };
}

/** Where the ephemeral key sits in a hello made with `build`. */
function helloEphemeralOffset(build: BuildInfo): number {
  return 6 + 16 + 2 + 2 + 1 + build.app.length + 1 + build.simAbi.length + 32;
}

/**
 * A reply built by hand from the formulas in handshake.ts's header, not by the responder: an
 * independent second implementation of the responder's side. It lets the tests check that the
 * documentation and the code agree, and present signed replies a correct responder would never send.
 */
function handBuiltReply(hello: Uint8Array, signer: HandshakeIdentity, build: BuildInfo, agreed: number): Uint8Array {
  return handBuiltReplyFor(hello, BUILD, signer, build, agreed);
}

/** `handBuiltReply` for a hello that was made with `helloBuild`. */
function handBuiltReplyFor(hello: Uint8Array, helloBuild: BuildInfo, signer: HandshakeIdentity, build: BuildInfo, agreed: number): Uint8Array {
  const b = resolveBuild(build);
  const helloNonce = hello.subarray(6, 22);
  const theirEphemeral = hello.subarray(helloEphemeralOffset(helloBuild), helloEphemeralOffset(helloBuild) + 32);
  const secret = seededRandom('hand-built reply')(32);
  const core = new ByteWriter()
    .bytes(messageHeader('session-reply'))
    .bytes(helloNonce)
    .bytes(seededRandom('hand-built nonce')(16))
    .u16(agreed)
    .u16(b.protocol)
    .u16(b.minProtocol)
    .var8(utf8(b.app))
    .var8(utf8(b.simAbi))
    .bytes(signer.publicKey)
    .bytes(x25519Public(secret))
    .finish();
  const t1 = sha256(utf8('ducky/hs/v1 transcript'), hello);
  const t2 = sha256(t1, core);
  const signature = signer.sign(concatBytes(utf8('ducky/hs/v1 responder signature\0'), t2));
  const prk = hkdfExtract(t2, x25519(secret, theirEphemeral));
  const mac = hmacSha256(hkdfExpand(prk, utf8('ducky/hs/v1 confirm responder'), 32), t2, signature);
  return concatBytes(core, signature, mac);
}

describe('a handshake between friends', () => {
  it('gives both roles the same session and working keys in both directions', () => {
    const { mine, theirs } = connect();
    expect(toHex(mine.sessionId)).toBe(toHex(theirs.sessionId));
    expect(mine.sessionId).toHaveLength(8);
    expect(toHex(mine.transcriptHash)).toBe(toHex(theirs.transcriptHash));
    expect(toHex(mine.peer.publicKey)).toBe(toHex(bob.publicKey));
    expect(toHex(theirs.peer.publicKey)).toBe(toHex(alice.publicKey));
    expect(mine.protocol).toBe(1);
    expect(theirs.protocol).toBe(1);
    expect(mine.peer.build).toEqual(resolveBuild(BUILD));
    expect(mine.secrets.role).toBe('initiator');
    expect(theirs.secrets.role).toBe('responder');

    const a = createSessionCipher(mine.secrets);
    const b = createSessionCipher(theirs.secrets);
    const there = b.open(a.seal(utf8('x to centre')));
    const back = a.open(b.seal(utf8('o to corner')));
    expect(there.ok && new TextDecoder().decode(there.plaintext)).toBe('x to centre');
    expect(back.ok && new TextDecoder().decode(back.plaintext)).toBe('o to corner');
  });

  it('every handshake has fresh keys: two sessions between the same friends cannot read each other', () => {
    const one = connect();
    const two = connect();
    expect(toHex(one.mine.sessionId)).not.toBe(toHex(two.mine.sessionId));
    const sealed = createSessionCipher(one.mine.secrets).seal(utf8('secret'));
    expect(createSessionCipher(two.theirs.secrets).open(sealed)).toEqual({ ok: false, reason: 'auth' });
  });

  it('messages have the documented sizes and no reply is longer than the hello', () => {
    const initiator = initiatorFor({ build: { ...BUILD, app: 'a'.repeat(32), simAbi: 'b'.repeat(64) } });
    const responder = responderFor({ build: { ...BUILD, app: 'a'.repeat(32), simAbi: 'b'.repeat(64) } });
    expect(initiator.hello).toHaveLength(SESSION_HELLO_BYTES);
    expect(classifyNetMessage(initiator.hello)).toEqual({ kind: 'session-hello', suite: NET_CRYPTO_SUITE });
    const reply = responder.receive(initiator.hello, 0);
    expect(reply.kind).toBe('reply');
    if (reply.kind !== 'reply') return;
    expect(reply.send.length).toBeLessThanOrEqual(SESSION_HELLO_BYTES);
    expect(classifyNetMessage(reply.send)?.kind).toBe('session-reply');
    const done = initiator.receive(reply.send);
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    expect(done.send).toHaveLength(6 + 16 + 16 + 64 + 32);
    expect(classifyNetMessage(done.send)?.kind).toBe('session-finish');
    const stranger = createHandshakeResponder({ identity: bob, build: BUILD, isFriend: () => false });
    const refused = stranger.receive(initiator.hello, 0);
    expect(refused.kind === 'refuse' && refused.send.length <= SESSION_HELLO_BYTES).toBe(true);
  });

  it('is reproducible from its random source (golden transcript)', () => {
    const run = () => {
      const initiator = initiatorFor({ random: seededRandom('hs initiator') });
      const responder = responderFor({ random: seededRandom('hs responder') });
      const reply = responder.receive(initiator.hello, 0);
      if (reply.kind !== 'reply') throw new Error('no reply');
      const done = initiator.receive(reply.send);
      if (done.kind !== 'done') throw new Error('not done');
      return { hello: initiator.hello, reply: reply.send, finish: done.send, sessionId: done.result.sessionId, transcript: done.result.transcriptHash };
    };
    const first = run();
    const second = run();
    expect(toHex(first.hello)).toBe(toHex(second.hello));
    expect(toHex(first.reply)).toBe(toHex(second.reply));
    expect(toHex(first.finish)).toBe(toHex(second.finish));
    // A change to any format, label or derivation shows up in these.
    expect(toHex(sha256(first.hello))).toMatchInlineSnapshot(`"56a76dd418e7ccc4855d5ee8de0b07d21a1470423f809002d476f47efc9ca506"`);
    expect(toHex(sha256(first.reply))).toMatchInlineSnapshot(`"2fbe89d62222cc7504766af655040a86d6533cbcdeaf9a3a19a119f0e1d1684b"`);
    expect(toHex(sha256(first.finish))).toMatchInlineSnapshot(`"73a68344a8631d0a103dcb8cf7d343bf4dd1f3ff1f332759d8a32cdf1c0882ec"`);
    expect(toHex(first.transcript)).toMatchInlineSnapshot(`"b9b3c790253632b9d4f585b97f60315113418fee60ed1ec7f4a2cf4062ce4e29"`);
    expect(toHex(first.sessionId)).toMatchInlineSnapshot(`"8fc3e7ff654c9966"`);
  });

  it('agrees on the newest protocol version both speak', () => {
    const { mine, theirs } = connect({ build: { ...BUILD, protocol: 3, minProtocol: 1 } }, { build: { ...BUILD, protocol: 5, minProtocol: 2 } });
    expect(mine.protocol).toBe(3);
    expect(theirs.protocol).toBe(3);
    expect(theirs.peer.build).toMatchObject({ protocol: 3, minProtocol: 1 });
    expect(mine.peer.build).toMatchObject({ protocol: 5, minProtocol: 2 });
  });
});

describe('lost and repeated messages', () => {
  it('a repeated hello gets the same reply, and only one attempt is held', () => {
    const initiator = initiatorFor();
    const responder = responderFor();
    const first = responder.receive(initiator.hello, 0);
    const again = responder.receive(initiator.hello, 100);
    expect(first.kind).toBe('reply');
    expect(again.kind).toBe('reply');
    if (first.kind !== 'reply' || again.kind !== 'reply') return;
    expect(toHex(again.send)).toBe(toHex(first.send));
    expect(responder.pending).toBe(1);
  });

  it('a repeated reply after done asks for the finish again; a repeated finish is not a second session', () => {
    const initiator = initiatorFor();
    const responder = responderFor();
    const reply = responder.receive(initiator.hello, 0);
    if (reply.kind !== 'reply') throw new Error('no reply');
    const done = initiator.receive(reply.send);
    if (done.kind !== 'done') throw new Error('not done');
    expect(initiator.state).toBe('done');
    const again = initiator.receive(reply.send);
    expect(again.kind).toBe('resend');
    expect(again.kind === 'resend' && toHex(again.send)).toBe(toHex(done.send));

    expect(responder.receive(done.send, 0).kind).toBe('done');
    expect(responder.pending).toBe(0);
    expect(responder.receive(done.send, 0)).toEqual({ kind: 'ignored', why: 'unknown-attempt' });
    expect(responder.stats).toMatchObject({ completed: 1, ignoredTotal: 1 });
  });

  it('several callers are served at once', () => {
    const carol = testIdentity('carol');
    const responder = responderFor({ isFriend: friendsOf(alice.publicKey, carol.publicKey) });
    const a = initiatorFor();
    const c = createHandshakeInitiator({ identity: carol, build: BUILD, isFriend: friendsOf(bob.publicKey) });
    const replyA = responder.receive(a.hello, 0);
    const replyC = responder.receive(c.hello, 0);
    if (replyA.kind !== 'reply' || replyC.kind !== 'reply') throw new Error('no reply');
    expect(responder.pending).toBe(2);
    const doneC = c.receive(replyC.send);
    const doneA = a.receive(replyA.send);
    if (doneA.kind !== 'done' || doneC.kind !== 'done') throw new Error('not done');
    // Each reply only fits its own attempt.
    expect(a.receive(replyC.send).kind).toBe('ignored');
    const sessionC = responder.receive(doneC.send, 0);
    const sessionA = responder.receive(doneA.send, 0);
    expect(sessionC.kind === 'done' && toHex(sessionC.result.peer.publicKey)).toBe(toHex(carol.publicKey));
    expect(sessionA.kind === 'done' && toHex(sessionA.result.peer.publicKey)).toBe(toHex(alice.publicKey));
  });

  it('half-finished attempts expire, and the table is capped', () => {
    const responder = responderFor();
    const stale = initiatorFor();
    const reply = responder.receive(stale.hello, 1000);
    if (reply.kind !== 'reply') throw new Error('no reply');
    const done = stale.receive(reply.send);
    if (done.kind !== 'done') throw new Error('not done');
    // Just inside the limit the attempt is still there; at the limit it is gone.
    expect(responder.receive(new Uint8Array(4), 1000 + HANDSHAKE_PENDING_TTL_MS - 1).kind).toBe('ignored');
    expect(responder.pending).toBe(1);
    expect(responder.receive(done.send, 1000 + HANDSHAKE_PENDING_TTL_MS)).toEqual({ kind: 'ignored', why: 'unknown-attempt' });
    expect(responder.pending).toBe(0);

    const first = initiatorFor();
    const firstReply = responder.receive(first.hello, 50_000);
    for (let i = 0; i < HANDSHAKE_MAX_PENDING; i++) responder.receive(initiatorFor().hello, 50_000);
    expect(responder.pending).toBe(HANDSHAKE_MAX_PENDING);
    // The oldest attempt made room.
    if (firstReply.kind !== 'reply') throw new Error('no reply');
    const late = first.receive(firstReply.send);
    expect(late.kind === 'done' && responder.receive(late.send, 50_000)).toEqual({ kind: 'ignored', why: 'unknown-attempt' });
    responder.close();
    expect(responder.pending).toBe(0);
  });
});

describe('polite refusals', () => {
  it('a stranger is told it is not a friend, and learns nothing else', () => {
    const responder = responderFor({ isFriend: () => false });
    const initiator = initiatorFor();
    const step = responder.receive(initiator.hello, 0);
    expect(step.kind).toBe('refuse');
    if (step.kind !== 'refuse') return;
    expect(step.refusal.code).toBe('not-friends');
    expect(responder.pending).toBe(0);
    const got = initiator.receive(step.send);
    expect(got).toMatchObject({ kind: 'refused', authenticated: false, refusal: { code: 'not-friends' } });
    expect(got.kind === 'refused' && got.refusal.text).toBe('That computer does not have you in its friends list. Pair with a code again.');
    // A bare refusal is not proof: the attempt stays open for a real reply.
    expect(initiator.state).toBe('awaiting-reply');
  });

  it('builds with no common protocol version refuse, naming both versions', () => {
    const responder = responderFor({ build: { ...BUILD, app: '0.9.0', protocol: 4, minProtocol: 3 } });
    const initiator = initiatorFor({ build: { ...BUILD, protocol: 2, minProtocol: 1 } });
    const step = responder.receive(initiator.hello, 0);
    expect(step.kind === 'refuse' && step.refusal.code).toBe('protocol');
    if (step.kind !== 'refuse') return;
    const got = initiator.receive(step.send);
    expect(got.kind === 'refused' && got.refusal.text).toBe(
      'That computer runs Ducky Games 0.9.0 (network version 3 to 4); this one runs 0.3.0-alpha.0 (network version 1 to 2). They cannot talk to each other: update the older one to play together.',
    );
    expect(got.kind === 'refused' && got.refusal.theirs).toMatchObject({ protocol: 4, minProtocol: 3, app: '0.9.0' });
  });

  it('builds with different sim-ABI tokens refuse, naming both', () => {
    const responder = responderFor({ build: { ...BUILD, app: '0.4.0', simAbi: 'abi-0000000000000000' } });
    const initiator = initiatorFor();
    const step = responder.receive(initiator.hello, 0);
    expect(step.kind === 'refuse' && step.refusal.code).toBe('sim-abi');
    if (step.kind !== 'refuse') return;
    expect(step.refusal.text).toContain('theirs: 0.3.0-alpha.0');
    const got = initiator.receive(step.send);
    expect(got.kind === 'refused' && got.refusal.text).toBe(
      `The games on that computer are a different version (theirs: 0.4.0, abi-0000000000000000; yours: 0.3.0-alpha.0, ${BUILD.simAbi}), so a match would go out of step. Update both computers to the same Ducky Games.`,
    );
    expect(responder.stats.refused).toBe(1);
    expect(initiator.stats.refused).toBe(1);
  });

  it('a busy responder says so, to friends only', () => {
    let busy = true;
    const responder = responderFor({ busy: () => busy });
    const initiator = initiatorFor();
    const step = responder.receive(initiator.hello, 0);
    expect(step.kind === 'refuse' && step.refusal.code).toBe('busy');
    busy = false;
    expect(responder.receive(initiator.hello, 0).kind).toBe('reply');
    const stranger = createHandshakeInitiator({ identity: mallory, build: BUILD, isFriend: () => true });
    busy = true;
    const refused = responder.receive(stranger.hello, 0);
    expect(refused.kind === 'refuse' && refused.refusal.code).toBe('not-friends');
  });

  it('a hello in a newer message format is refused as a version mismatch', () => {
    const responder = responderFor();
    const initiator = initiatorFor();
    const newer = initiator.hello.slice();
    newer[5] = NET_CRYPTO_SUITE + 1;
    const step = responder.receive(newer, 0);
    expect(step.kind === 'refuse' && step.refusal.code).toBe('protocol');
    if (step.kind !== 'refuse') return;
    expect(step.refusal.text).toBe('That computer runs a Ducky Games that cannot talk to this one. Update the older one to play together.');
    // The refusal names the attempt by its nonce, so the caller can match it.
    expect(initiator.receive(step.send)).toMatchObject({ kind: 'refused', refusal: { code: 'protocol' } });
  });

  it('the documented formulas are the implemented ones: a reply built by hand is accepted', () => {
    const initiator = initiatorFor();
    const reply = handBuiltReply(initiator.hello, bob, BUILD, 1);
    const done = initiator.receive(reply);
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    // And the finish verifies under the documented formulas too.
    const t1 = sha256(utf8('ducky/hs/v1 transcript'), initiator.hello);
    const t2 = sha256(t1, reply.subarray(0, reply.length - 96));
    const t3 = sha256(t2, reply.subarray(reply.length - 96));
    const signature = done.send.subarray(38, 38 + 64);
    expect(ed25519Verify(alice.publicKey, concatBytes(utf8('ducky/hs/v1 initiator signature\0'), t3), signature)).toBe(true);
    const t4 = sha256(t3, done.send.subarray(38));
    expect(toHex(done.result.transcriptHash)).toBe(toHex(t4));
  });

  it('a signed reply whose build does not match is a final refusal', () => {
    // A correct responder refuses these itself; the caller checks the signed reply again anyway.
    const abi = initiatorFor();
    const wrongAbi = abi.receive(handBuiltReply(abi.hello, bob, { ...BUILD, app: '0.5.0', simAbi: 'abi-ffffffffffffffff' }, 1));
    expect(wrongAbi).toMatchObject({ kind: 'refused', authenticated: true, refusal: { code: 'sim-abi', theirs: { app: '0.5.0' } } });
    expect(abi.state).toBe('refused');
    // Final: even a good reply is not taken afterwards.
    expect(abi.receive(handBuiltReply(abi.hello, bob, BUILD, 1))).toEqual({ kind: 'ignored', why: 'unexpected' });

    const version = initiatorFor();
    const wrongVersion = version.receive(handBuiltReply(version.hello, bob, { ...BUILD, protocol: 7, minProtocol: 5 }, 5));
    expect(wrongVersion).toMatchObject({ kind: 'refused', authenticated: true, refusal: { code: 'protocol' } });

    // A reply that claims a version other than the newest both speak is a downgrade: refused.
    const downgrade = initiatorFor({ build: { ...BUILD, protocol: 3, minProtocol: 1 } });
    const offer = { ...BUILD, protocol: 3, minProtocol: 1 };
    const lowered = downgrade.receive(handBuiltReplyFor(downgrade.hello, offer, bob, offer, 1));
    expect(lowered).toMatchObject({ kind: 'refused', authenticated: true, refusal: { code: 'protocol' } });
  });

  it('createRefusal answers a hello without a responder', () => {
    const initiator = initiatorFor();
    const refusal = createRefusal(initiator.hello, 'busy', BUILD);
    expect(refusal).not.toBeNull();
    expect(initiator.receive(refusal!)).toMatchObject({ kind: 'refused', refusal: { code: 'busy', text: 'That player cannot take a game right now. Try again in a moment.' } });
    expect(createRefusal(new Uint8Array(10), 'busy', BUILD)).toBeNull();
    expect(createRefusal(refusal!, 'busy', BUILD)).toBeNull();
  });

  it('refusal texts are plain sentences for every code', () => {
    const mine = resolveBuild(BUILD);
    for (const code of ['protocol', 'sim-abi', 'not-friends', 'busy'] as const) {
      for (const theirs of [undefined, mine]) {
        const text = describeRefusal(code, mine, theirs);
        expect(text).toMatch(/^[A-Z].*\.$/);
        // eslint-disable-next-line no-control-regex
        expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
      }
    }
  });
});

describe('messages that must not be accepted', () => {
  it('a reply with any bit flipped never completes the handshake', () => {
    const initiator = initiatorFor({ random: seededRandom('tamper reply i') });
    const responder = responderFor({ random: seededRandom('tamper reply r') });
    const reply = responder.receive(initiator.hello, 0);
    if (reply.kind !== 'reply') throw new Error('no reply');
    for (let byte = 0; byte < reply.send.length; byte++) {
      const bent = reply.send.slice();
      bent[byte]! ^= 0x01;
      const step = initiator.receive(bent);
      expect(step.kind, `byte ${byte}`).toBe('ignored');
    }
    expect(initiator.stats.ignoredTotal).toBe(reply.send.length);
    expect(initiator.state).toBe('awaiting-reply');
    // The untouched reply still works afterwards.
    expect(initiator.receive(reply.send).kind).toBe('done');
  });

  it('a finish with any bit flipped never completes the handshake', () => {
    const initiator = initiatorFor();
    const responder = responderFor();
    const reply = responder.receive(initiator.hello, 0);
    if (reply.kind !== 'reply') throw new Error('no reply');
    const done = initiator.receive(reply.send);
    if (done.kind !== 'done') throw new Error('not done');
    for (let byte = 0; byte < done.send.length; byte++) {
      const bent = done.send.slice();
      bent[byte]! ^= 0x80;
      expect(responder.receive(bent, 0).kind, `byte ${byte}`).toBe('ignored');
    }
    expect(responder.stats.completed).toBe(0);
    expect(responder.stats.ignoredTotal).toBe(done.send.length);
    expect(responder.receive(done.send, 0).kind).toBe('done');
  });

  it('a hello changed on the way cannot be finished: no silent downgrade', () => {
    const range = { ...BUILD, protocol: 3, minProtocol: 1 };
    const initiator = initiatorFor({ build: range });
    const responder = responderFor({ build: range });
    // Someone in the middle lowers the caller's newest version from 3 to 1 (the low byte of the u16 at 22).
    const lowered = initiator.hello.slice();
    expect(lowered[23]).toBe(3);
    lowered[23] = 1;
    const step = responder.receive(lowered, 0);
    expect(step.kind).toBe('reply');
    if (step.kind !== 'reply') return;
    // The responder signed the hello it saw; the caller's transcript has the real one.
    expect(initiator.receive(step.send)).toEqual({ kind: 'ignored', why: 'bad-signature' });
    expect(initiator.state).toBe('awaiting-reply');
    // Changed padding is not even parsed.
    const padded = initiator.hello.slice();
    padded[SESSION_HELLO_BYTES - 1] = 1;
    expect(responder.receive(padded, 0)).toEqual({ kind: 'ignored', why: 'malformed' });
    expect(responder.receive(initiator.hello.subarray(0, SESSION_HELLO_BYTES - 1), 0)).toEqual({ kind: 'ignored', why: 'malformed' });
  });

  it('a substituted ephemeral key (someone in the middle) breaks the signature', () => {
    const initiator = initiatorFor();
    const responder = responderFor();
    const reply = responder.receive(initiator.hello, 0);
    if (reply.kind !== 'reply') throw new Error('no reply');
    const swapped = reply.send.slice();
    const evil = x25519Public(seededRandom('evil')(32));
    // The ephemeral key is the 32 bytes before the signature and the MAC.
    swapped.set(evil, swapped.length - 96 - 32);
    expect(initiator.receive(swapped)).toEqual({ kind: 'ignored', why: 'bad-signature' });
  });

  it('a responder that is not the pinned friend is ignored, whoever it claims to be', () => {
    const initiator = initiatorFor();
    // Mallory answers as herself: not a friend.
    const asHerself = createHandshakeResponder({ identity: mallory, build: BUILD, isFriend: () => true });
    const r1 = asHerself.receive(initiator.hello, 0);
    expect(r1.kind === 'reply' && initiator.receive(r1.send)).toEqual({ kind: 'ignored', why: 'wrong-identity' });
    // Mallory answers with Bob's public key but her own signing key.
    const asBob = createHandshakeResponder({ identity: { publicKey: bob.publicKey, sign: mallory.sign }, build: BUILD, isFriend: () => true });
    const r2 = asBob.receive(initiator.hello, 0);
    expect(r2.kind === 'reply' && initiator.receive(r2.send)).toEqual({ kind: 'ignored', why: 'bad-signature' });
    expect(initiator.stats.ignored).toEqual({ 'wrong-identity': 1, 'bad-signature': 1 });
    // The real Bob still gets through.
    const real = responderFor().receive(initiator.hello, 0);
    expect(real.kind === 'reply' && initiator.receive(real.send).kind).toBe('done');
  });

  it('without `expect`, any pinned friend may answer, and nobody else', () => {
    const open = createHandshakeInitiator({ identity: alice, build: BUILD, isFriend: friendsOf(bob.publicKey) });
    const stranger = createHandshakeResponder({ identity: mallory, build: BUILD, isFriend: () => true });
    const r = stranger.receive(open.hello, 0);
    expect(r.kind === 'reply' && open.receive(r.send)).toEqual({ kind: 'ignored', why: 'not-friends' });
    const real = responderFor().receive(open.hello, 0);
    expect(real.kind === 'reply' && open.receive(real.send).kind).toBe('done');
  });

  it('a caller using a friend\'s public key without its private key fails at the finish, and is counted', () => {
    const responder = responderFor();
    const impostor: HandshakeIdentity = { publicKey: alice.publicKey, sign: mallory.sign };
    const initiator = createHandshakeInitiator({ identity: impostor, build: BUILD, isFriend: friendsOf(bob.publicKey) });
    const reply = responder.receive(initiator.hello, 0);
    if (reply.kind !== 'reply') throw new Error('no reply');
    const done = initiator.receive(reply.send);
    if (done.kind !== 'done') throw new Error('not done');
    expect(responder.receive(done.send, 0)).toEqual({ kind: 'ignored', why: 'bad-signature' });
    expect(responder.stats).toMatchObject({ completed: 0, ignored: { 'bad-signature': 1 } });
  });

  it('a recorded handshake cannot be replayed', () => {
    const initiator = initiatorFor();
    const responder = responderFor();
    const reply = responder.receive(initiator.hello, 0);
    if (reply.kind !== 'reply') throw new Error('no reply');
    const done = initiator.receive(reply.send);
    if (done.kind !== 'done') throw new Error('not done');
    expect(responder.receive(done.send, 0).kind).toBe('done');

    // Later, an attacker replays the recorded hello and finish at the responder.
    const replayed = responder.receive(initiator.hello, 60_000);
    expect(replayed.kind).toBe('reply');
    if (replayed.kind !== 'reply') return;
    // The responder made fresh keys, so its reply differs and the old finish matches nothing.
    expect(toHex(replayed.send)).not.toBe(toHex(reply.send));
    expect(responder.receive(done.send, 60_000)).toEqual({ kind: 'ignored', why: 'unknown-attempt' });
    expect(responder.stats.completed).toBe(1);
    // And a recorded reply is useless to a new attempt of the caller.
    const fresh = initiatorFor();
    expect(fresh.receive(reply.send)).toEqual({ kind: 'ignored', why: 'unknown-attempt' });
  });

  it('an ephemeral key that gives no shared secret is ignored by both roles', () => {
    const responder = responderFor();
    const initiator = initiatorFor();
    const weakHello = initiator.hello.slice();
    const helloKeyAt = helloEphemeralOffset(BUILD);
    expect(toHex(weakHello.subarray(helloKeyAt - 32, helloKeyAt))).toBe(toHex(alice.publicKey));
    weakHello.fill(0, helloKeyAt, helloKeyAt + 32);
    expect(responder.receive(weakHello, 0)).toEqual({ kind: 'ignored', why: 'low-order' });

    const reply = responder.receive(initiator.hello, 0);
    if (reply.kind !== 'reply') throw new Error('no reply');
    const weakReply = reply.send.slice();
    weakReply.fill(0, weakReply.length - 96 - 32, weakReply.length - 96);
    expect(initiator.receive(weakReply)).toEqual({ kind: 'ignored', why: 'low-order' });
  });

  it('our own identity coming back at us is ignored by both roles', () => {
    const initiator = initiatorFor({ isFriend: () => true, expect: alice.publicKey });
    const mirror = createHandshakeResponder({ identity: alice, build: BUILD, isFriend: () => true });
    expect(mirror.receive(initiator.hello, 0)).toEqual({ kind: 'ignored', why: 'self' });
    // A reply signed with our own key (our hello reflected through someone who holds a copy of it).
    expect(initiator.receive(handBuiltReply(initiator.hello, alice, BUILD, 1))).toEqual({ kind: 'ignored', why: 'self' });
  });

  it('a friend removed while its attempt is pending cannot finish', () => {
    let friends = true;
    const responder = responderFor({ isFriend: (k) => friends && bytesEqual(k, alice.publicKey) });
    const initiator = initiatorFor();
    const reply = responder.receive(initiator.hello, 0);
    if (reply.kind !== 'reply') throw new Error('no reply');
    const done = initiator.receive(reply.send);
    if (done.kind !== 'done') throw new Error('not done');
    friends = false;
    expect(responder.receive(done.send, 0)).toEqual({ kind: 'ignored', why: 'not-friends' });
    expect(responder.pending).toBe(0);
  });

  it('a second, different hello under the same nonce is a conflict, not a reset', () => {
    const responder = responderFor();
    const initiator = initiatorFor({ random: seededRandom('same nonce') });
    const reply = responder.receive(initiator.hello, 0);
    // Same nonce (same random stream), different build text: another hello, same attempt name.
    const other = initiatorFor({ random: seededRandom('same nonce'), build: { ...BUILD, protocol: 2, minProtocol: 1 } });
    expect(toHex(other.hello.subarray(6, 22))).toBe(toHex(initiator.hello.subarray(6, 22)));
    expect(responder.receive(other.hello, 0)).toEqual({ kind: 'ignored', why: 'conflict' });
    if (reply.kind !== 'reply') throw new Error('no reply');
    expect(initiator.receive(reply.send).kind).toBe('done');
  });

  it('junk never throws and never opens a session', () => {
    const responder = responderFor();
    const initiator = initiatorFor();
    const random = seededRandom('junk');
    const kinds = [0x11, 0x12, 0x13, 0x1f, 0x21, 0x00, 0xff];
    for (let i = 0; i < 400; i++) {
      const length = [0, 3, 6, 22, 38, 134, 302, SESSION_HELLO_BYTES, 500][i % 9]!;
      const junk = random(length);
      if (i % 2 === 0 && length >= 6) {
        junk.set([0x44, 0x55, 0x43, 0x4b, kinds[i % kinds.length]!, i % 5 === 0 ? 2 : 1], 0);
      }
      const r = responder.receive(junk, i);
      const s = initiator.receive(junk);
      expect(r.kind === 'ignored' || r.kind === 'refuse', `responder ${i}`).toBe(true);
      expect(s.kind, `initiator ${i}`).toBe('ignored');
    }
    expect(responder.stats.completed).toBe(0);
    expect(responder.pending).toBe(0);
    expect(initiator.state).toBe('awaiting-reply');
  });

  it('messages of the wrong kind for a role are ignored', () => {
    const responder = responderFor();
    const initiator = initiatorFor();
    const reply = responder.receive(initiator.hello, 0);
    if (reply.kind !== 'reply') throw new Error('no reply');
    expect(responder.receive(reply.send, 0)).toEqual({ kind: 'ignored', why: 'unexpected' });
    expect(initiator.receive(initiator.hello)).toEqual({ kind: 'ignored', why: 'unexpected' });
    expect(initiator.receive(utf8('hello there'))).toEqual({ kind: 'ignored', why: 'not-ours' });
    initiator.close();
    expect(initiator.state).toBe('closed');
    expect(initiator.receive(reply.send)).toEqual({ kind: 'ignored', why: 'unexpected' });
  });
});

describe('options', () => {
  it('bad build descriptions are a programming error', () => {
    expect(() => initiatorFor({ build: { ...BUILD, protocol: 0 } })).toThrow(RangeError);
    expect(() => initiatorFor({ build: { ...BUILD, minProtocol: 2 } })).toThrow(RangeError);
    expect(() => initiatorFor({ build: { ...BUILD, app: 'has space' } })).toThrow(RangeError);
    expect(() => responderFor({ build: { ...BUILD, simAbi: '' } })).toThrow(RangeError);
    expect(() => responderFor({ build: { ...BUILD, simAbi: 'x'.repeat(65) } })).toThrow(RangeError);
    expect(() => responderFor({ maxPending: 0 })).toThrow(RangeError);
    expect(() => responderFor({ pendingTtlMs: 0 })).toThrow(RangeError);
    expect(() => initiatorFor({ identity: { publicKey: new Uint8Array(31), sign: alice.sign } })).toThrow(RangeError);
  });

  it('simAbiDigest depends on the set of games, not their order', () => {
    const a = simAbiDigest([{ id: 'tic-tac-toe', simAbi: 'tic-tac-toe/1' }, { id: 'snake', simAbi: 'snake/1' }]);
    const b = simAbiDigest([{ id: 'snake', simAbi: 'snake/1' }, { id: 'tic-tac-toe', simAbi: 'tic-tac-toe/1' }]);
    const c = simAbiDigest([{ id: 'snake', simAbi: 'snake/2' }, { id: 'tic-tac-toe', simAbi: 'tic-tac-toe/1' }]);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^abi-[0-9a-f]{16}$/);
    expect(() => resolveBuild({ protocol: 1, app: '1.0.0', simAbi: a })).not.toThrow();
  });
});
