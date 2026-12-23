/**
 * Pairing, both sides, on a clock the tests move by hand: the right code pairs; a wrong, expired or
 * reused code fails without telling which; the limits hold; nothing a third party sends pairs,
 * cancels or crashes anything.
 */

import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { redact } from '../../hub/contracts/home.js';
import { ByteWriter, concatBytes, toHex, utf8 } from '../crypto/bytes.js';
import { aesGcmOpen, aesGcmSeal, ed25519Verify, sha256, x25519, type RandomSource } from '../crypto/primitives.js';
import { createSessionCipher } from '../crypto/cipher.js';
import { classifyNetMessage, messageHeader } from '../crypto/protocol.js';
import { manualClock, seededRandom, testIdentity, type ManualClock } from '../crypto/testing.js';
import { fingerprintOf } from '../identity/fingerprint.js';
import { formatPairingCode, generatePairingCode, normalizePairingCode } from './code.js';
import { createPairingHost, PAIRING_ATTEMPT_TTL_MS, PAIRING_ATTEMPTS_PER_CODE, PAIRING_ATTEMPTS_PER_WINDOW, PAIRING_CODE_TTL_MS, PAIRING_WINDOW_MS, type PairingHost, type PairingHostOptions } from './host.js';
import { createPairingJoiner, PAIRING_JOIN_TIMEOUT_MS, PAIRING_MISMATCH_LIMIT, PAIRING_REPLY_GRACE_MS, pairingFailure, type PairingFailure, type PairingJoiner } from './joiner.js';
import {
  derivePairingKeys,
  encodeConfirm,
  encodeHello,
  extendTranscript,
  PAIR_CONFIRM_BYTES,
  PAIR_DONE_BYTES,
  PAIR_HELLO_BYTES,
  PAIR_REPLY_BYTES,
  parseReply,
  type PairedPeer,
  type PairingIdentity,
} from './messages.js';
import { pakeGenerator, pakeSecret, pakeShare } from './pake.js';

const hattie = testIdentity('hattie the host');
const jo = testIdentity('jo the joiner');
const mallory = testIdentity('mallory');

interface World {
  readonly clock: ManualClock;
  readonly host: PairingHost;
  /** Makes a code and returns it as the host's player would read it out. */
  offer(): string;
}

let worlds = 0;
function world(options: Partial<PairingHostOptions> = {}): World {
  const clock = manualClock();
  const host = createPairingHost({ identity: hattie, name: 'Hattie', random: seededRandom(`host ${worlds++}`), ...options });
  return {
    clock,
    host,
    offer() {
      const made = host.offer(clock.now());
      if (!made.ok) throw new Error(`offer refused: ${made.text}`);
      return made.offer.display();
    },
  };
}

let joiners = 0;
function join(code: string, clock: ManualClock, identity: PairingIdentity = jo, name = 'Jo', random: RandomSource = seededRandom(`joiner ${joiners++}`)): PairingJoiner {
  const started = createPairingJoiner({ identity, name, code, now: clock.now(), random });
  if (!started.ok) throw new Error(started.failure.text);
  return started.joiner;
}

/** What one whole attempt looked like from outside and how it ended. */
interface Outcome {
  /** What the host did with the hello, and how long its answer was. */
  readonly answer: string;
  readonly hostPeer?: PairedPeer;
  readonly joinerPeer?: PairedPeer;
  readonly failure?: PairingFailure;
}

/**
 * Carries every message of one attempt between a joiner and a host, then lets the joiner's time
 * pass. With `wait` false the clock is not moved: the joiner gives up at once instead.
 */
function attempt(w: World, joiner: PairingJoiner, wait = true): Outcome {
  const { host, clock } = w;
  const first = host.receive(joiner.hello, clock.now());
  const answer = first.kind === 'reply' ? `reply of ${first.send.length} bytes` : `${first.kind}`;
  if (first.kind !== 'reply') return { answer, failure: joiner.giveUp() };
  const second = joiner.receive(first.send, clock.now());
  if (second.kind === 'confirm') {
    const third = host.receive(second.send, clock.now());
    if (third.kind === 'paired') {
      const fourth = joiner.receive(third.send, clock.now());
      if (fourth.kind === 'paired') return { answer, hostPeer: third.peer, joinerPeer: fourth.peer };
    }
    if (!wait) return { answer, failure: joiner.giveUp() };
    clock.advance(PAIRING_JOIN_TIMEOUT_MS);
  } else {
    if (!wait) return { answer, failure: joiner.giveUp() };
    // The joiner keeps listening for a short while before it says the code did not work.
    expect(joiner.check(clock.now())).toEqual({ kind: 'waiting' });
    clock.advance(PAIRING_REPLY_GRACE_MS);
  }
  const ended = joiner.check(clock.now());
  if (ended.kind !== 'failed') throw new Error(`expected the attempt to have failed, got ${ended.kind}`);
  return { answer, failure: ended.failure };
}

const NO_MATCH: Outcome = { answer: `reply of ${PAIR_REPLY_BYTES} bytes`, failure: pairingFailure('no-match') };

/** A code that is certainly not `code`. */
function otherCode(code: string): string {
  const plain = normalizePairingCode(code)!;
  return `${plain.slice(0, 5)}${plain[5] === '7' ? '8' : '7'}`;
}

describe('pairing codes', () => {
  it('are six Crockford symbols, shown in two groups', () => {
    const random = seededRandom('codes');
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const code = generatePairingCode(random);
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{6}$/);
      expect(formatPairingCode(code)).toBe(`${code.slice(0, 3)}-${code.slice(3)}`);
      expect(normalizePairingCode(formatPairingCode(code))).toBe(code);
      seen.add(code);
    }
    // 2000 draws from 2^30 values: a repeat would mean the code has far fewer than 30 bits.
    expect(seen.size).toBe(2000);
    expect(generatePairingCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{6}$/);
  });

  it('use every symbol in every position (no bias from the bit packing)', () => {
    const random = seededRandom('code spread');
    const counts = Array.from({ length: 6 }, () => new Map<string, number>());
    for (let i = 0; i < 6400; i++) {
      const code = generatePairingCode(random);
      for (let at = 0; at < 6; at++) counts[at]!.set(code[at]!, (counts[at]!.get(code[at]!) ?? 0) + 1);
    }
    for (const position of counts) {
      expect(position.size).toBe(32);
      // 200 expected per symbol; a 5-sigma band.
      for (const n of position.values()) expect(n).toBeGreaterThan(130);
      for (const n of position.values()) expect(n).toBeLessThan(270);
    }
  });

  it('are read forgivingly and refuse what cannot be a code', () => {
    expect(normalizePairingCode('7k2-m9q')).toBe('7K2M9Q');
    expect(normalizePairingCode(' 7K2 M9Q ')).toBe('7K2M9Q');
    expect(normalizePairingCode('OIl-oil')).toBe('011011');
    for (const bad of ['', '7K2M9', '7K2M9QA', '7K2-M9U', '7K2-M9!', '７Ｋ２Ｍ９Ｑ', 'ßßßßßß', '\u001b[2J7K2', 'x'.repeat(10_000)]) expect(normalizePairingCode(bad)).toBeNull();
    const refused = createPairingJoiner({ identity: jo, name: 'Jo', code: 'not a code', now: 0 });
    expect(refused).toEqual({ ok: false, failure: { reason: 'bad-code', text: 'A pairing code is six letters and digits, like 7K2-M9Q.' } });
  });
});

describe('the key exchange', () => {
  const sid = seededRandom('pake sid')(16);

  it('gives both ends the same secret for the same code, and different ones otherwise', () => {
    const ya = seededRandom('ya')(32);
    const yb = seededRandom('yb')(32);
    const g = pakeGenerator('7K2M9Q', sid);
    const joinerSecret = pakeSecret(ya, pakeShare(yb, g));
    expect(toHex(joinerSecret)).toBe(toHex(pakeSecret(yb, pakeShare(ya, g))));
    // The host used another code: the two ends no longer agree.
    const wrong = pakeGenerator('7K2M9R', sid);
    expect(toHex(pakeSecret(ya, pakeShare(yb, wrong)))).not.toBe(toHex(pakeSecret(yb, pakeShare(ya, g))));
  });

  it('derives the base point from the code and the attempt, the same way every time', () => {
    expect(toHex(pakeGenerator('7K2M9Q', sid))).toBe(toHex(pakeGenerator('7K2M9Q', sid)));
    expect(toHex(pakeGenerator('7K2M9Q', sid))).not.toBe(toHex(pakeGenerator('7K2M9R', sid)));
    expect(toHex(pakeGenerator('7K2M9Q', sid))).not.toBe(toHex(pakeGenerator('7K2M9Q', seededRandom('another sid')(16))));
    // Pinned: a change to the label, the padding or the map would make two builds unable to pair.
    expect(toHex(pakeGenerator('7K2M9Q', sid))).toMatchInlineSnapshot(`"da113c512fc8f11de8381860753a712b3a9ddc90e7650403d7ad765bd3c8a11c"`);
    expect(() => pakeGenerator('', sid)).toThrow(RangeError);
    expect(() => pakeGenerator('x'.repeat(65), sid)).toThrow(RangeError);
    expect(() => pakeGenerator('7K2M9Q', new Uint8Array(0))).toThrow(RangeError);
  });

  it('refuses a small-order share instead of agreeing on a known secret', () => {
    const scalar = seededRandom('scalar')(32);
    for (const point of ['00'.repeat(32), `01${'00'.repeat(31)}`, 'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800', 'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f']) {
      expect(() => pakeSecret(scalar, Uint8Array.from(Buffer.from(point, 'hex')))).toThrow('the key exchange produced no secret');
    }
  });
});

describe('the right code pairs', () => {
  it('each side learns the other\'s identity key, fingerprint and name', () => {
    const w = world();
    const code = w.offer();
    expect(w.host.status(w.clock.now())).toEqual({ state: 'offering', expiresAt: w.clock.now() + PAIRING_CODE_TTL_MS, attemptsLeft: PAIRING_ATTEMPTS_PER_CODE, text: 'Waiting for your friend to type the code.' });

    const outcome = attempt(w, join(code, w.clock));
    expect(outcome.failure).toBeUndefined();
    expect(outcome.hostPeer).toEqual({ publicKey: jo.publicKey, fingerprint: fingerprintOf(jo.publicKey), name: 'Jo' });
    expect(outcome.joinerPeer).toEqual({ publicKey: hattie.publicKey, fingerprint: fingerprintOf(hattie.publicKey), name: 'Hattie' });
    expect(w.host.status(w.clock.now())).toEqual({ state: 'used', text: 'Paired. That code is used up.' });
    expect(w.host.stats).toMatchObject({ hellos: 1, attempts: 1, decoys: 0, paired: 1 });
  });

  it('however the code is typed', () => {
    for (const typed of [(c: string) => c.toLowerCase(), (c: string) => c.replace('-', ''), (c: string) => ` ${c.replace('-', ' ')} `, (c: string) => c.replace(/0/g, 'o').replace(/1/g, 'L')]) {
      const w = world();
      expect(attempt(w, join(typed(w.offer()), w.clock)).hostPeer?.name).toBe('Jo');
    }
  });

  it('the messages have the documented kinds and fixed lengths', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    const reply = w.host.receive(joiner.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    const confirm = joiner.receive(reply.send, w.clock.now());
    if (confirm.kind !== 'confirm') throw new Error('no confirm');
    const paired = w.host.receive(confirm.send, w.clock.now());
    if (paired.kind !== 'paired') throw new Error('not paired');
    expect([joiner.hello, reply.send, confirm.send, paired.send].map((m) => [classifyNetMessage(m)?.kind, m.length])).toEqual([
      ['pair-hello', PAIR_HELLO_BYTES],
      ['pair-reply', PAIR_REPLY_BYTES],
      ['pair-confirm', PAIR_CONFIRM_BYTES],
      ['pair-done', PAIR_DONE_BYTES],
    ]);
    expect([PAIR_HELLO_BYTES, PAIR_REPLY_BYTES, PAIR_CONFIRM_BYTES, PAIR_DONE_BYTES]).toEqual([263, 263, 231, 38]);
    // The hello is not smaller than the reply: a forged source address gains no amplification.
    expect(joiner.hello.length).toBeGreaterThanOrEqual(reply.send.length);
  });

  it('both ends key one packet cipher for the connection that carried it, and no other run can open it', () => {
    /** One whole pairing: the joiner's and the host's paired steps. */
    const run = (label: string) => {
      const w = world();
      const joiner = join(w.offer(), w.clock, jo, 'Jo', seededRandom(`link ${label}`));
      const reply = w.host.receive(joiner.hello, w.clock.now());
      if (reply.kind !== 'reply') throw new Error('no reply');
      const confirm = joiner.receive(reply.send, w.clock.now());
      if (confirm.kind !== 'confirm') throw new Error('no confirm');
      const atHost = w.host.receive(confirm.send, w.clock.now());
      if (atHost.kind !== 'paired') throw new Error('host not paired');
      const atJoiner = joiner.receive(atHost.send, w.clock.now());
      if (atJoiner.kind !== 'paired') throw new Error('joiner not paired');
      // The secrets come out once: a later check reports the peer only.
      expect(Object.keys(joiner.check(w.clock.now())).sort()).toEqual(['kind', 'peer']);
      return { atHost, atJoiner };
    };
    const one = run('one');
    const two = run('two');
    expect([one.atJoiner.secrets.role, one.atHost.secrets.role]).toEqual(['initiator', 'responder']);
    expect(toHex(one.atJoiner.secrets.sessionId)).toBe(toHex(one.atHost.secrets.sessionId));
    expect(toHex(one.atJoiner.secrets.sessionId)).not.toBe(toHex(two.atJoiner.secrets.sessionId));

    const joinerSide = createSessionCipher(one.atJoiner.secrets);
    const hostSide = createSessionCipher(one.atHost.secrets);
    const toHost = joinerSide.seal(utf8('quack'), utf8('prefix'));
    const toJoiner = hostSide.seal(utf8('honk'));
    expect(hostSide.open(toHost, utf8('prefix'))).toMatchObject({ ok: true, plaintext: utf8('quack') });
    expect(joinerSide.open(toJoiner)).toMatchObject({ ok: true, plaintext: utf8('honk') });
    // Each direction has its own key: a packet sent back to its sender does not open.
    expect(joinerSide.open(joinerSide.seal(utf8('echo'))).ok).toBe(false);
    // Another run of the same two installs has other keys.
    const stranger = createSessionCipher(two.atHost.secrets);
    expect(stranger.open(joinerSide.seal(utf8('quack again'))).ok).toBe(false);
    expect(createSessionCipher(two.atJoiner.secrets).open(toJoiner).ok).toBe(false);
    // One use only: a second cipher from the same secrets would repeat nonces.
    expect(() => createSessionCipher(one.atHost.secrets)).toThrow();
  });

  it('is the same bytes for the same random inputs (the wire format is pinned)', () => {
    const run = (): string => {
      const clock = manualClock(5_000);
      const host = createPairingHost({ identity: hattie, name: 'Hattie', random: seededRandom('golden host') });
      const made = host.offer(clock.now());
      if (!made.ok) throw new Error('no offer');
      const started = createPairingJoiner({ identity: jo, name: 'Jo', code: made.offer.code(), now: clock.now(), random: seededRandom('golden joiner') });
      if (!started.ok) throw new Error('no joiner');
      const reply = host.receive(started.joiner.hello, clock.now());
      if (reply.kind !== 'reply') throw new Error('no reply');
      const confirm = started.joiner.receive(reply.send, clock.now());
      if (confirm.kind !== 'confirm') throw new Error('no confirm');
      const paired = host.receive(confirm.send, clock.now());
      if (paired.kind !== 'paired') throw new Error('not paired');
      return [made.offer.code(), ...[started.joiner.hello, reply.send, confirm.send, paired.send].map((m) => toHex(sha256(m)).slice(0, 32))].join(' ');
    };
    expect(run()).toBe(run());
    expect(run()).toMatchInlineSnapshot(`"VWC7SV 6f224ce8435228564f7789e34af7a1da 97100436a6dafc10d8ed58484218dab7 534525eacf4a398db129222632a28e24 11dd8f8eefa0df551136f94f34090d84"`);
  });

  it('a pairing that succeeds does not count against the attempt limit', () => {
    const w = world();
    for (let i = 0; i < PAIRING_ATTEMPTS_PER_WINDOW * 2; i++) {
      const outcome = attempt(w, join(w.offer(), w.clock));
      expect(outcome.hostPeer?.name, `pairing ${i}`).toBe('Jo');
      w.clock.advance(1000);
    }
    expect(w.host.stats.paired).toBe(PAIRING_ATTEMPTS_PER_WINDOW * 2);
  });
});

describe('a wrong, expired or reused code fails without telling which', () => {
  it('every way a code can be no good looks the same from the joiner\'s side', () => {
    const outcomes: Record<string, Outcome> = {};

    // A wrong code while a code is on offer.
    let w = world();
    let code = w.offer();
    outcomes.wrong = attempt(w, join(otherCode(code), w.clock));

    // The right code, one millisecond too late.
    w = world();
    code = w.offer();
    w.clock.advance(PAIRING_CODE_TTL_MS);
    outcomes.expired = attempt(w, join(code, w.clock));
    expect(w.host.status(w.clock.now())).toEqual({ state: 'expired', text: 'That code ran out of time. Make a new one.' });

    // The right code, a second time.
    w = world();
    code = w.offer();
    expect(attempt(w, join(code, w.clock)).hostPeer).toBeDefined();
    outcomes.reused = attempt(w, join(code, w.clock, mallory, 'Mallory'));

    // The right code after the host cancelled it.
    w = world();
    code = w.offer();
    w.host.cancel();
    outcomes.cancelled = attempt(w, join(code, w.clock));

    // The right code of an offer that was replaced by a newer one.
    w = world();
    code = w.offer();
    w.offer();
    outcomes.replaced = attempt(w, join(code, w.clock));

    // No code was ever offered.
    w = world();
    outcomes.none = attempt(w, join('7K2-M9Q', w.clock));

    // The right code after too many wrong tries with it.
    w = world();
    code = w.offer();
    for (let i = 0; i < PAIRING_ATTEMPTS_PER_CODE; i++) attempt(w, join(otherCode(code), w.clock));
    outcomes.spent = attempt(w, join(code, w.clock));

    // The right code while the host is slowing everyone down.
    w = world({ attemptsPerCode: 1000 });
    code = w.offer();
    for (let i = 0; i < PAIRING_ATTEMPTS_PER_WINDOW; i++) attempt(w, join(otherCode(code), w.clock));
    outcomes.paused = attempt(w, join(code, w.clock));

    for (const [cause, outcome] of Object.entries(outcomes)) expect(outcome, cause).toEqual(NO_MATCH);
    expect(NO_MATCH.failure?.text).toBe('That code did not work. Check it with your friend, or ask them for a new one.');
  });

  it('a decoy reply is a reply like any other: same length, same layout, new bytes for a new hello, the same bytes for the same hello', () => {
    const w = world();
    const code = w.offer();
    w.clock.advance(PAIRING_CODE_TTL_MS + 1);
    const a = join(code, w.clock);
    const b = join(code, w.clock);
    const replyA = w.host.receive(a.hello, w.clock.now());
    const replyA2 = w.host.receive(a.hello, w.clock.now() + 50);
    const replyB = w.host.receive(b.hello, w.clock.now());
    if (replyA.kind !== 'reply' || replyA2.kind !== 'reply' || replyB.kind !== 'reply') throw new Error('no reply');
    expect(toHex(replyA2.send)).toBe(toHex(replyA.send));
    expect(toHex(replyB.send)).not.toBe(toHex(replyA.send));
    const parsed = parseReply(replyA.send);
    expect(parsed).not.toBeNull();
    expect(toHex(parsed!.sid)).toBe(toHex(a.hello.subarray(6, 22)));
    // The share is a real curve point, as a real reply's is: the joiner can run the exchange on it.
    expect(() => x25519(seededRandom('probe')(32), parsed!.share)).not.toThrow();
    expect(w.host.stats).toMatchObject({ hellos: 3, attempts: 0, decoys: 3 });
    // Another host (another decoy key) answers the same hello differently: nothing about a decoy is predictable from outside.
    const other = world();
    const elsewhere = other.host.receive(a.hello, other.clock.now());
    expect(elsewhere.kind === 'reply' && toHex(elsewhere.send)).not.toBe(toHex(replyA.send));
  });

  it('a code that expires while an attempt is under way still completes that attempt, and nothing after it', () => {
    const w = world();
    const code = w.offer();
    const joiner = join(code, w.clock);
    w.clock.advance(PAIRING_CODE_TTL_MS - 1);
    const reply = w.host.receive(joiner.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    w.clock.advance(5000);
    expect(w.host.status(w.clock.now()).state).toBe('expired');
    const confirm = joiner.receive(reply.send, w.clock.now());
    if (confirm.kind !== 'confirm') throw new Error('no confirm');
    expect(w.host.receive(confirm.send, w.clock.now()).kind).toBe('paired');
    expect(attempt(w, join(code, w.clock, mallory))).toEqual(NO_MATCH);
  });

  it('an attempt has its own time limit', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    const reply = w.host.receive(joiner.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    const confirm = joiner.receive(reply.send, w.clock.now());
    if (confirm.kind !== 'confirm') throw new Error('no confirm');
    w.clock.advance(PAIRING_ATTEMPT_TTL_MS - 1);
    const late = w.host.receive(confirm.send.slice(0, -1), w.clock.now());
    expect(late).toEqual({ kind: 'ignored', why: 'malformed' });
    w.clock.advance(1);
    expect(w.host.receive(confirm.send, w.clock.now())).toEqual({ kind: 'ignored', why: 'expired' });
    expect(w.host.receive(confirm.send, w.clock.now())).toEqual({ kind: 'ignored', why: 'unknown-attempt' });
    expect(w.host.stats.paired).toBe(0);
  });

  it('silence is reported as no answer, which is not the wrong-code message', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    w.clock.advance(PAIRING_JOIN_TIMEOUT_MS - 1);
    expect(joiner.check(w.clock.now())).toEqual({ kind: 'waiting' });
    w.clock.advance(1);
    expect(joiner.check(w.clock.now())).toEqual({ kind: 'failed', failure: { reason: 'no-answer', text: 'No answer from that computer. Check that you are both on the same network, then try again.' } });
    expect(joiner.state).toBe('failed');
    expect(joiner.receive(new Uint8Array(PAIR_REPLY_BYTES), w.clock.now())).toEqual({ kind: 'ignored', why: 'over' });
  });
});

describe('the limits hold', () => {
  it('one code answers five different hellos for real, then only with decoys', () => {
    const w = world();
    const code = w.offer();
    for (let i = 0; i < PAIRING_ATTEMPTS_PER_CODE; i++) {
      expect(w.host.status(w.clock.now())).toMatchObject({ state: 'offering', attemptsLeft: PAIRING_ATTEMPTS_PER_CODE - i });
      expect(attempt(w, join(otherCode(code), w.clock))).toEqual(NO_MATCH);
    }
    expect(w.host.status(w.clock.now())).toEqual({ state: 'spent', text: 'Too many tries with that code. Make a new one.' });
    expect(attempt(w, join(code, w.clock))).toEqual(NO_MATCH);
    expect(w.host.stats).toMatchObject({ attempts: PAIRING_ATTEMPTS_PER_CODE, decoys: 1, paired: 0 });
    // A new code works again.
    expect(attempt(w, join(w.offer(), w.clock)).hostPeer?.name).toBe('Jo');
  });

  it('a typing mistake or two does not lock a friend out', () => {
    const w = world();
    const code = w.offer();
    expect(attempt(w, join(otherCode(code), w.clock))).toEqual(NO_MATCH);
    expect(attempt(w, join(otherCode(code), w.clock))).toEqual(NO_MATCH);
    expect(attempt(w, join(code, w.clock)).hostPeer?.name).toBe('Jo');
  });

  it('new codes do not buy more guesses: twenty tries in any ten minutes, then the host pauses', () => {
    const w = world();
    const start = w.clock.now();
    // Four codes, five wrong tries each, one try every 100 ms.
    for (let round = 0; round < PAIRING_ATTEMPTS_PER_WINDOW / PAIRING_ATTEMPTS_PER_CODE; round++) {
      const code = w.offer();
      for (let i = 0; i < PAIRING_ATTEMPTS_PER_CODE; i++) {
        expect(attempt(w, join(otherCode(code), w.clock), false)).toEqual(NO_MATCH);
        w.clock.advance(100);
      }
    }
    expect(w.host.stats.attempts).toBe(PAIRING_ATTEMPTS_PER_WINDOW);

    // The fifth code is refused, with the time it will work again.
    const refused = w.host.offer(w.clock.now());
    expect(refused).toMatchObject({ ok: false, reason: 'paused', until: start + PAIRING_WINDOW_MS });
    expect(!refused.ok && refused.text).toBe('Too many wrong tries. Pairing is paused for 10 more minutes.');
    expect(w.host.status(w.clock.now())).toMatchObject({ state: 'paused', pausedUntil: start + PAIRING_WINDOW_MS });

    // One millisecond before the window lets go: still paused.
    w.clock.set(start + PAIRING_WINDOW_MS - 1);
    const stillRefused = w.host.offer(w.clock.now());
    expect(!stillRefused.ok && stillRefused.text).toBe('Too many wrong tries. Pairing is paused for 1 more minute.');
    // The window slides: when the oldest try is ten minutes old, exactly one frees up.
    w.clock.set(start + PAIRING_WINDOW_MS);
    const code = w.offer();
    expect(attempt(w, join(otherCode(code), w.clock), false)).toEqual(NO_MATCH);
    expect(w.host.stats.attempts).toBe(PAIRING_ATTEMPTS_PER_WINDOW + 1);
    // That one is taken; the next frees 100 ms later, as the second-oldest try ages out.
    expect(w.host.status(w.clock.now())).toMatchObject({ state: 'paused', pausedUntil: start + 100 + PAIRING_WINDOW_MS });
    expect(attempt(w, join(code, w.clock), false)).toEqual(NO_MATCH);
    expect(w.host.stats).toMatchObject({ attempts: PAIRING_ATTEMPTS_PER_WINDOW + 1, paired: 0 });
    w.clock.advance(100);
    expect(attempt(w, join(code, w.clock), false).hostPeer?.name).toBe('Jo');
  });

  it('while paused, even the right code of a live offer gets a decoy; afterwards a code pairs', () => {
    const w = world({ attemptsPerCode: 1000 });
    const start = w.clock.now();
    const code = w.offer();
    for (let i = 0; i < PAIRING_ATTEMPTS_PER_WINDOW; i++) {
      expect(attempt(w, join(otherCode(code), w.clock), false)).toEqual(NO_MATCH);
      w.clock.advance(1000);
    }
    expect(w.host.status(w.clock.now())).toMatchObject({ state: 'paused', pausedUntil: start + PAIRING_WINDOW_MS });
    expect(attempt(w, join(code, w.clock), false)).toEqual(NO_MATCH);
    expect(w.host.stats).toMatchObject({ attempts: PAIRING_ATTEMPTS_PER_WINDOW, decoys: 1, paired: 0 });
    w.clock.set(start + PAIRING_WINDOW_MS);
    expect(attempt(w, join(w.offer(), w.clock)).hostPeer?.name).toBe('Jo');
  });

  it('the chance of guessing is bounded: a day of trying is 2880 guesses out of 2^30', () => {
    const perDay = (24 * 60 * 60_000 / PAIRING_WINDOW_MS) * PAIRING_ATTEMPTS_PER_WINDOW;
    expect(perDay).toBe(2880);
    expect(perDay / 2 ** 30).toBeLessThan(3e-6);
    expect(PAIRING_ATTEMPTS_PER_CODE / 2 ** 30).toBeLessThan(5e-9);
  });

  it('a repeated hello is answered from memory and is not another try', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    const first = w.host.receive(joiner.hello, w.clock.now());
    for (let i = 0; i < 10; i++) {
      w.clock.advance(200);
      const again = w.host.receive(joiner.hello, w.clock.now());
      expect(again.kind === 'reply' && first.kind === 'reply' && toHex(again.send)).toBe(first.kind === 'reply' ? toHex(first.send) : '');
    }
    expect(w.host.stats).toMatchObject({ hellos: 11, attempts: 1, repeats: 10 });
    expect(w.host.status(w.clock.now())).toMatchObject({ attemptsLeft: PAIRING_ATTEMPTS_PER_CODE - 1 });
  });

  it('a flood of hellos is cut off by the second, without touching the attempt limits', () => {
    const w = world();
    w.offer();
    const kinds: string[] = [];
    for (let i = 0; i < 200; i++) {
      const hello = encodeHello(seededRandom(`flood sid ${i}`)(16), pakeShare(seededRandom(`flood ${i}`)(32), pakeGenerator('000000', new Uint8Array(16).fill(i))));
      const step = w.host.receive(hello, w.clock.now());
      kinds.push(step.kind === 'ignored' ? step.why : step.kind);
    }
    expect(kinds.filter((k) => k === 'reply')).toHaveLength(20);
    expect(kinds.filter((k) => k === 'flood')).toHaveLength(180);
    expect(w.host.stats.ignored.flood).toBe(180);
    // A second later there is room again.
    w.clock.advance(1000);
    expect(w.host.receive(encodeHello(new Uint8Array(16).fill(9), pakeShare(seededRandom('later')(32), pakeGenerator('000000', new Uint8Array(16).fill(9)))), w.clock.now()).kind).toBe('reply');
  });

  it('the host never holds more attempts than a code allows', () => {
    const w = world();
    const code = w.offer();
    const waiting = Array.from({ length: 12 }, () => join(code, w.clock));
    const replies = waiting.map((j) => w.host.receive(j.hello, w.clock.now()));
    expect(replies.every((r) => r.kind === 'reply')).toBe(true);
    expect(w.host.stats).toMatchObject({ attempts: PAIRING_ATTEMPTS_PER_CODE, decoys: 12 - PAIRING_ATTEMPTS_PER_CODE });
    // Of twelve joiners who all know the code, the first five hold real replies; one of them pairs and the code is gone.
    const confirms = waiting.map((j, i) => (replies[i]!.kind === 'reply' ? j.receive((replies[i] as { send: Uint8Array }).send, w.clock.now()) : null));
    expect(confirms.filter((c) => c?.kind === 'confirm')).toHaveLength(PAIRING_ATTEMPTS_PER_CODE);
    const results = confirms.map((c) => (c?.kind === 'confirm' ? w.host.receive(c.send, w.clock.now()).kind : 'none'));
    expect(results.filter((k) => k === 'paired')).toHaveLength(1);
    expect(results[0]).toBe('paired');
  });
});

describe('lost and repeated messages', () => {
  it('every message can be repeated; the pairing still happens once', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    const reply = w.host.receive(joiner.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    const confirm = joiner.receive(reply.send, w.clock.now());
    if (confirm.kind !== 'confirm') throw new Error('no confirm');
    // The reply arrives again: the joiner repeats its confirm.
    expect(joiner.receive(reply.send, w.clock.now())).toEqual({ kind: 'resend', send: confirm.send });
    const paired = w.host.receive(confirm.send, w.clock.now());
    if (paired.kind !== 'paired') throw new Error('not paired');
    // The confirm arrives again (the done was lost): the host repeats its done, and does not pair twice.
    expect(w.host.receive(confirm.send, w.clock.now() + 500)).toEqual({ kind: 'resend', send: paired.send });
    expect(w.host.stats.paired).toBe(1);
    expect(joiner.receive(paired.send, w.clock.now())).toMatchObject({ kind: 'paired', peer: { name: 'Hattie' } });
    expect(joiner.state).toBe('paired');
    expect(joiner.peer?.fingerprint).toBe(fingerprintOf(hattie.publicKey));
    expect(joiner.check(w.clock.now() + 60_000)).toMatchObject({ kind: 'paired' });
  });

  it('if the host\'s last message never arrives the joiner says the pairing did not finish', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    const reply = w.host.receive(joiner.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    expect(joiner.receive(reply.send, w.clock.now()).kind).toBe('confirm');
    expect(joiner.state).toBe('waiting-done');
    w.clock.advance(PAIRING_JOIN_TIMEOUT_MS);
    expect(joiner.check(w.clock.now())).toEqual({ kind: 'failed', failure: { reason: 'unconfirmed', text: 'Pairing did not finish. Ask your friend for a new code and try again.' } });
    expect(joiner.peer).toBeUndefined();
  });
});

describe('what a third party on the network cannot do', () => {
  /** A whole run with every message recorded, as someone listening would have it. */
  function recorded(): { readonly w: World; readonly code: string; readonly messages: readonly Uint8Array[] } {
    const w = world();
    const code = w.offer();
    const joiner = join(code, w.clock);
    const reply = w.host.receive(joiner.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    const confirm = joiner.receive(reply.send, w.clock.now());
    if (confirm.kind !== 'confirm') throw new Error('no confirm');
    const paired = w.host.receive(confirm.send, w.clock.now());
    if (paired.kind !== 'paired') throw new Error('not paired');
    return { w, code, messages: [joiner.hello, reply.send, confirm.send, paired.send] };
  }

  it('change any byte of the reply: the joiner does not pair', () => {
    const w = world();
    const code = w.offer();
    const probe = join(code, w.clock, jo, 'Jo', seededRandom('tamper reply'));
    const reply = w.host.receive(probe.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    for (let at = 0; at < reply.send.length; at++) {
      // The same joiner each time (same random source), so the genuine reply would have been accepted.
      const joiner = join(code, w.clock, jo, 'Jo', seededRandom('tamper reply'));
      const changed = reply.send.slice();
      changed[at]! ^= 1 << (at % 8);
      const step = joiner.receive(changed, w.clock.now());
      expect(step.kind, `byte ${at}`).toBe('ignored');
      expect(joiner.state).toBe('waiting-reply');
      // And the genuine reply still works afterwards: the forgery did not end the attempt.
      if (at % 40 === 0) expect(joiner.receive(reply.send, w.clock.now()).kind).toBe('confirm');
    }
  });

  it('change any byte of the confirm: the host does not pair, and the real confirm still does', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    const reply = w.host.receive(joiner.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    const confirm = joiner.receive(reply.send, w.clock.now());
    if (confirm.kind !== 'confirm') throw new Error('no confirm');
    for (let at = 0; at < confirm.send.length; at++) {
      const changed = confirm.send.slice();
      changed[at]! ^= 1 << (at % 8);
      expect(w.host.receive(changed, w.clock.now()).kind, `byte ${at}`).toBe('ignored');
    }
    expect(w.host.stats.paired).toBe(0);
    expect(w.host.stats.ignored['bad-confirm']).toBeGreaterThan(200);
    // 231 forged confirms later, the attempt is still alive.
    expect(w.host.receive(confirm.send, w.clock.now()).kind).toBe('paired');
  });

  it('change any byte of the done: the joiner does not believe it', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    const reply = w.host.receive(joiner.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    const confirm = joiner.receive(reply.send, w.clock.now());
    if (confirm.kind !== 'confirm') throw new Error('no confirm');
    const paired = w.host.receive(confirm.send, w.clock.now());
    if (paired.kind !== 'paired') throw new Error('not paired');
    for (let at = 0; at < paired.send.length; at++) {
      const changed = paired.send.slice();
      changed[at]! ^= 0x80 >> (at % 8);
      expect(joiner.receive(changed, w.clock.now()).kind, `byte ${at}`).toBe('ignored');
    }
    expect(joiner.state).toBe('waiting-done');
    expect(joiner.receive(paired.send, w.clock.now()).kind).toBe('paired');
  });

  it('change the hello on its way: the host answers, but the joiner cannot use the answer', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    const changed = joiner.hello.slice();
    changed[30]! ^= 1;
    const reply = w.host.receive(changed, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    expect(joiner.receive(reply.send, w.clock.now())).toEqual({ kind: 'ignored', why: 'no-match' });
  });

  it('replay a recorded run: nothing pairs again', () => {
    const { w, messages } = recorded();
    const [hello, , confirm] = messages as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
    w.clock.advance(120_000);
    // The old hello gets a decoy now (the code is used), and the old confirm matches no attempt.
    expect(w.host.receive(hello, w.clock.now()).kind).toBe('reply');
    expect(w.host.receive(confirm, w.clock.now())).toEqual({ kind: 'ignored', why: 'unknown-attempt' });
    // Even against a new code.
    w.offer();
    expect(w.host.receive(hello, w.clock.now()).kind).toBe('reply');
    expect(w.host.receive(confirm, w.clock.now()).kind).toBe('ignored');
    expect(w.host.stats.paired).toBe(1);
  });

  it('replay a recorded reply to a new joiner: it does not open', () => {
    const { w, code, messages } = recorded();
    const joiner = join(code, w.clock);
    const old = messages[1]!.slice();
    // Even with the new attempt's id written into it.
    old.set(joiner.hello.subarray(6, 22), 6);
    expect(joiner.receive(old, w.clock.now())).toEqual({ kind: 'ignored', why: 'no-match' });
  });

  it('inject a fake reply first: the joiner waits for the real one and pairs', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    const fake = concatBytes(messageHeader('pair-reply'), joiner.hello.subarray(6, 22), seededRandom('fake reply')(32 + 209));
    expect(joiner.receive(fake, w.clock.now())).toEqual({ kind: 'ignored', why: 'no-match' });
    const reply = w.host.receive(joiner.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    w.clock.advance(PAIRING_REPLY_GRACE_MS - 1);
    expect(joiner.check(w.clock.now())).toEqual({ kind: 'waiting' });
    expect(joiner.receive(reply.send, w.clock.now()).kind).toBe('confirm');
  });

  it('a stream of fake replies ends the attempt after a few, not after unbounded work', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    const random = seededRandom('many fakes');
    let last = '';
    let processed = 0;
    for (let i = 0; i < 50 && joiner.state === 'waiting-reply'; i++) {
      const step = joiner.receive(concatBytes(messageHeader('pair-reply'), joiner.hello.subarray(6, 22), random(32 + 209)), w.clock.now());
      last = step.kind;
      processed++;
    }
    expect(processed).toBe(PAIRING_MISMATCH_LIMIT);
    expect(last).toBe('failed');
    expect(joiner.failure).toEqual(pairingFailure('no-match'));
  });

  it('guess the code while taking part: one guess per run, and learning the code later opens nothing', () => {
    const w = world();
    const code = normalizePairingCode(w.offer())!;
    const zeroNonce = new Uint8Array(12);
    // Mallory plays the joiner with a wrong guess and keeps everything she saw and chose.
    const sid = seededRandom('mallory sid')(16);
    const ya = seededRandom('mallory scalar')(32);
    const guess = otherCode(code);
    const hello = encodeHello(sid, pakeShare(ya, pakeGenerator(guess, sid)));
    const step = w.host.receive(hello, w.clock.now());
    if (step.kind !== 'reply') throw new Error('no reply');
    const reply = parseReply(step.send)!;
    // The one secret she can compute from this run does not open the host's box.
    const hers = derivePairingKeys(hello, sid, reply.share, pakeSecret(ya, reply.share.slice()));
    expect(aesGcmOpen(hers.hostKey, zeroNonce, reply.box, hers.transcript)).toBeNull();
    // Later she learns the real code. Nothing in the key derivation takes a code: it entered only
    // through the share she already sent, a multiple of the wrong base point. With the right code
    // her hello would have been a different one, and the reply to the old hello stays shut.
    const later = createPairingJoiner({ identity: mallory, name: 'M', code, now: w.clock.now(), random: sequence(sid, ya) });
    if (!later.ok) throw new Error('no joiner');
    expect(toHex(later.joiner.hello)).not.toBe(toHex(hello));
    expect(later.joiner.receive(step.send, w.clock.now())).toEqual({ kind: 'ignored', why: 'no-match' });
    // The control: had she guessed right, the very same steps open the box.
    const sid2 = seededRandom('mallory sid 2')(16);
    const right = encodeHello(sid2, pakeShare(ya, pakeGenerator(code, sid2)));
    const step2 = w.host.receive(right, w.clock.now());
    if (step2.kind !== 'reply') throw new Error('no reply');
    const reply2 = parseReply(step2.send)!;
    const keys2 = derivePairingKeys(right, sid2, reply2.share, pakeSecret(ya, reply2.share.slice()));
    expect(aesGcmOpen(keys2.hostKey, zeroNonce, reply2.box, keys2.transcript)).not.toBeNull();
    // Each hello cost one of the code's five tries.
    expect(w.host.status(w.clock.now())).toMatchObject({ attemptsLeft: PAIRING_ATTEMPTS_PER_CODE - 2 });
  });

  it('stand in the middle with a guess: neither side pairs with her', () => {
    const w = world();
    const code = w.offer();
    const joiner = join(code, w.clock);
    // Mallory answers the joiner herself, as a host with her own (wrong) code...
    const fakeHost = createPairingHost({ identity: mallory, name: 'Hattie', random: seededRandom('mallory host') });
    fakeHost.offer(w.clock.now());
    const fakeReply = fakeHost.receive(joiner.hello, w.clock.now());
    if (fakeReply.kind !== 'reply') throw new Error('no reply');
    expect(joiner.receive(fakeReply.send, w.clock.now())).toEqual({ kind: 'ignored', why: 'no-match' });
    // ...and talks to the real host as a joiner with a guess.
    expect(attempt(w, join(otherCode(code), w.clock, mallory, 'Jo'))).toEqual(NO_MATCH);
    expect(w.host.stats.paired).toBe(0);
    expect(fakeHost.stats.paired).toBe(0);
    // The real pair still completes afterwards.
    const reply = w.host.receive(joiner.hello, w.clock.now());
    expect(reply.kind === 'reply' && joiner.receive(reply.send, w.clock.now()).kind).toBe('confirm');
  });

  it('reuse someone\'s attempt id: it is a separate attempt, and the real joiner still pairs', () => {
    const w = world();
    const code = w.offer();
    const joiner = join(code, w.clock);
    const reply = w.host.receive(joiner.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    const sid = joiner.hello.subarray(6, 22);
    // A rival who guesses wrong, with the joiner's attempt id...
    const rival = encodeHello(sid, pakeShare(seededRandom('rival')(32), pakeGenerator(otherCode(code).replace('-', ''), sid)));
    expect(w.host.receive(rival, w.clock.now()).kind).toBe('reply');
    expect(w.host.stats).toMatchObject({ attempts: 2, decoys: 0 });
    // ...and rubbish confirms under that id.
    expect(w.host.receive(encodeConfirm(sid, seededRandom('rubbish confirm')(209)), w.clock.now())).toEqual({ kind: 'ignored', why: 'bad-confirm' });
    // The real joiner is not disturbed.
    const confirm = joiner.receive(reply.send, w.clock.now());
    expect(confirm.kind === 'confirm' && w.host.receive(confirm.send, w.clock.now()).kind).toBe('paired');
  });

  it('send the same hello again later: the answer never changes, so it says nothing about the code\'s state', () => {
    const w = world();
    // A hello that arrives while no code is on offer...
    const early = join('7K2-M9Q', w.clock);
    const earlyReply = w.host.receive(early.hello, w.clock.now());
    // ...and one that arrives while a code is live (a wrong guess).
    const code = w.offer();
    const live = join(otherCode(code), w.clock);
    const liveReply = w.host.receive(live.hello, w.clock.now());
    if (earlyReply.kind !== 'reply' || liveReply.kind !== 'reply') throw new Error('no reply');
    expect(w.host.stats).toMatchObject({ attempts: 1, decoys: 1 });

    const same = (label: string): void => {
      const a = w.host.receive(early.hello, w.clock.now());
      const b = w.host.receive(live.hello, w.clock.now());
      expect(a.kind === 'reply' && toHex(a.send), `early hello, ${label}`).toBe(toHex(earlyReply.send));
      expect(b.kind === 'reply' && toHex(b.send), `live hello, ${label}`).toBe(toHex(liveReply.send));
    };
    same('while the code is live');
    w.clock.advance(PAIRING_ATTEMPT_TTL_MS + 1);
    same('after the attempt ran out');
    w.clock.advance(PAIRING_CODE_TTL_MS);
    same('after the code expired');
    const next = w.offer();
    same('after a new code was made');
    expect(attempt(w, join(next, w.clock)).hostPeer).toBeDefined();
    same('after that code was used');
    w.host.cancel();
    same('after a cancel');
    // None of those repeats was another try, and the early hello never became a real attempt.
    expect(w.host.stats).toMatchObject({ attempts: 2, decoys: 1 + 6, repeats: 6, paired: 1 });
    // The old real reply is of no use to anyone now: its confirm matches no attempt.
    const confirm = encodeConfirm(live.hello.subarray(6, 22), seededRandom('late confirm')(209));
    expect(w.host.receive(confirm, w.clock.now())).toEqual({ kind: 'ignored', why: 'unknown-attempt' });
  });

  it('send a small-order share: no reply, and no try is used up', () => {
    const w = world();
    w.offer();
    const hello = encodeHello(seededRandom('low sid')(16), new Uint8Array(32));
    expect(w.host.receive(hello, w.clock.now())).toEqual({ kind: 'ignored', why: 'low-order' });
    expect(w.host.status(w.clock.now())).toMatchObject({ attemptsLeft: PAIRING_ATTEMPTS_PER_CODE });
    // And from the other side: a reply with a small-order share never yields a key.
    const joiner = join('7K2-M9Q', w.clock);
    const reply = concatBytes(messageHeader('pair-reply'), joiner.hello.subarray(6, 22), new Uint8Array(32), new Uint8Array(209));
    expect(joiner.receive(reply, w.clock.now())).toEqual({ kind: 'ignored', why: 'no-match' });
  });

  it('send rubbish: nothing throws, nothing pairs', () => {
    const w = world();
    const code = w.offer();
    const joiner = join(code, w.clock);
    const random = seededRandom('rubbish');
    const headers = (['pair-hello', 'pair-reply', 'pair-confirm', 'pair-done', 'session-hello'] as const).map((k) => messageHeader(k));
    for (let i = 0; i < 3000; i++) {
      const length = [0, 1, 5, 6, 22, 38, 54, 231, 262, 263, 264, 600][i % 12]!;
      const junk = random(length);
      if (i % 3 !== 0 && length >= 6) junk.set(headers[i % headers.length]!, 0);
      if (i % 5 === 0 && length >= 22) junk.set(joiner.hello.subarray(6, 22), 6);
      const hostStep = w.host.receive(junk, w.clock.now() + i * 100);
      expect(['ignored', 'reply']).toContain(hostStep.kind);
      if (joiner.state === 'waiting-reply') expect(joiner.receive(junk, w.clock.now()).kind).toMatch(/ignored|failed/);
    }
    expect(w.host.stats.paired).toBe(0);
    expect(joiner.peer).toBeUndefined();
    // Messages of the wrong kind for a side are not its business.
    expect(w.host.receive(encodeConfirm(new Uint8Array(16), new Uint8Array(209)), w.clock.now())).toEqual({ kind: 'ignored', why: 'unknown-attempt' });
    expect(w.host.receive(concatBytes(messageHeader('pair-done'), new Uint8Array(32)), w.clock.now())).toEqual({ kind: 'ignored', why: 'not-ours' });
    const hello = join(code, w.clock).hello.slice();
    hello[5] = 2;
    expect(w.host.receive(hello, w.clock.now() + 1e6)).toEqual({ kind: 'ignored', why: 'malformed' });
    const padded = join(code, w.clock).hello.slice();
    padded[262] = 1;
    expect(w.host.receive(padded, w.clock.now() + 1e6)).toEqual({ kind: 'ignored', why: 'malformed' });
  });
});

/** A random source that hands out the given values in order. */
function sequence(...values: readonly Uint8Array[]): RandomSource {
  let at = 0;
  return (count) => {
    const next = values[at++];
    if (next === undefined || next.length !== count) throw new Error('unexpected random request');
    return next.slice();
  };
}

describe('what someone who knows the code still cannot do', () => {
  /** Plays the joiner by hand up to the confirm, with a card of the caller's making. */
  function forgedConfirm(w: World, code: string, card: (transcript: Uint8Array) => Uint8Array): Uint8Array {
    const sid = seededRandom(`forged sid ${joiners++}`)(16);
    const ya = seededRandom(`forged scalar ${joiners++}`)(32);
    const hello = encodeHello(sid, pakeShare(ya, pakeGenerator(normalizePairingCode(code)!, sid)));
    const step = w.host.receive(hello, w.clock.now());
    if (step.kind !== 'reply') throw new Error('no reply');
    const reply = parseReply(step.send)!;
    const keys = derivePairingKeys(hello, sid, reply.share, pakeSecret(ya, reply.share));
    const transcript = extendTranscript(keys.transcript, reply.box);
    return encodeConfirm(sid, aesGcmSeal(keys.joinerKey, new Uint8Array(12), card(transcript), transcript));
  }

  const SIGN_LABEL = utf8('ducky/pair/v1 joiner signature\0');
  const cardOf = (publicKey: Uint8Array, signature: Uint8Array, name: Uint8Array): Uint8Array =>
    new ByteWriter()
      .bytes(publicKey)
      .bytes(signature)
      .var8(name)
      .zeros(96 - name.length)
      .finish();

  it('a confirm built by hand from the documented formulas is accepted (the header and the code agree)', () => {
    const w = world();
    const confirm = forgedConfirm(w, w.offer(), (t) => cardOf(mallory.publicKey, mallory.sign(concatBytes(SIGN_LABEL, t)), utf8('Mal')));
    expect(w.host.receive(confirm, w.clock.now())).toMatchObject({ kind: 'paired', peer: { name: 'Mal', fingerprint: fingerprintOf(mallory.publicKey) } });
  });

  it('register someone else\'s identity key as their own', () => {
    const w = world();
    // Mallory presents Jo's public key, signed with her own key (she does not have Jo's).
    const confirm = forgedConfirm(w, w.offer(), (t) => cardOf(jo.publicKey, mallory.sign(concatBytes(SIGN_LABEL, t)), utf8('Jo')));
    expect(w.host.receive(confirm, w.clock.now())).toEqual({ kind: 'ignored', why: 'bad-signature' });
    expect(w.host.stats.paired).toBe(0);
  });

  it('reuse a signature from another run', () => {
    const w = world();
    let stolen: Uint8Array | undefined;
    forgedConfirm(w, w.offer(), (t) => {
      stolen = jo.sign(concatBytes(SIGN_LABEL, t));
      return cardOf(jo.publicKey, stolen, utf8('Jo'));
    });
    const confirm = forgedConfirm(w, w.offer(), () => cardOf(jo.publicKey, stolen!, utf8('Jo')));
    expect(w.host.receive(confirm, w.clock.now())).toEqual({ kind: 'ignored', why: 'bad-signature' });
  });

  it('use a signature made for the session handshake', () => {
    const w = world();
    const confirm = forgedConfirm(w, w.offer(), (t) => cardOf(jo.publicKey, jo.sign(concatBytes(utf8('ducky/hs/v1 initiator signature\0'), t)), utf8('Jo')));
    expect(w.host.receive(confirm, w.clock.now())).toEqual({ kind: 'ignored', why: 'bad-signature' });
  });

  it('pin a key that is not a real key', () => {
    for (const bad of [new Uint8Array(32), Uint8Array.of(1, ...new Array<number>(31).fill(0)), new Uint8Array(32).fill(0xff)]) {
      const w = world();
      const confirm = forgedConfirm(w, w.offer(), () => cardOf(bad, new Uint8Array(64), utf8('Zero')));
      expect(w.host.receive(confirm, w.clock.now())).toEqual({ kind: 'ignored', why: 'bad-card' });
    }
  });

  it('pair an install with itself', () => {
    const w = world();
    const code = w.offer();
    const confirm = forgedConfirm(w, code, (t) => cardOf(hattie.publicKey, hattie.sign(concatBytes(SIGN_LABEL, t)), utf8('Me')));
    expect(w.host.receive(confirm, w.clock.now())).toEqual({ kind: 'ignored', why: 'self' });
    // And from the joiner's side, with a plain message for the player.
    const w2 = world();
    const outcome = attempt(w2, join(w2.offer(), w2.clock, hattie, 'Hattie'));
    expect(outcome.failure).toEqual({ reason: 'self', text: 'That code is from this computer. Type the code your friend sees.' });
  });

  it('send a card that is not laid out as one', () => {
    const w = world();
    const signature = (t: Uint8Array): Uint8Array => mallory.sign(concatBytes(SIGN_LABEL, t));
    // A name length past the field, and non-zero bytes after the name.
    const tooLong = forgedConfirm(w, w.offer(), (t) => concatBytes(mallory.publicKey, signature(t), Uint8Array.of(97), new Uint8Array(96)));
    expect(w.host.receive(tooLong, w.clock.now())).toEqual({ kind: 'ignored', why: 'bad-card' });
    const dirtyPad = forgedConfirm(w, w.offer(), (t) => concatBytes(mallory.publicKey, signature(t), Uint8Array.of(3), utf8('Mal'), new Uint8Array(93).fill(7)));
    expect(w.host.receive(dirtyPad, w.clock.now())).toEqual({ kind: 'ignored', why: 'bad-card' });
  });

  it('put escape sequences on the host\'s screen through their name', () => {
    const ESC = '\u001b';
    const hostile = utf8(`${ESC}]52;c;ZXZpbA==\u0007${ESC}[2J\u202eEve\nrun this\u0000`);
    const w = world();
    const confirm = forgedConfirm(w, w.offer(), (t) => cardOf(mallory.publicKey, mallory.sign(concatBytes(SIGN_LABEL, t)), hostile));
    const step = w.host.receive(confirm, w.clock.now());
    if (step.kind !== 'paired') throw new Error(`not paired: ${JSON.stringify(step)}`);
    expect(step.peer.name).toBe(']52;c;ZXZpbA== [2JEve r…');
    // eslint-disable-next-line no-control-regex
    expect(step.peer.name).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/);
    // Invalid UTF-8 and a name of nothing visible are handled too.
    const w2 = world();
    const odd = forgedConfirm(w2, w2.offer(), (t) => cardOf(mallory.publicKey, mallory.sign(concatBytes(SIGN_LABEL, t)), Uint8Array.of(0xff, 0xfe, 0x1b, 0x00)));
    const oddStep = w2.host.receive(odd, w2.clock.now());
    expect(oddStep.kind === 'paired' && oddStep.peer.name).toBe('\ufffd\ufffd');
    const w3 = world();
    const blank = forgedConfirm(w3, w3.offer(), (t) => cardOf(mallory.publicKey, mallory.sign(concatBytes(SIGN_LABEL, t)), utf8('\u200b\u001b ')));
    const blankStep = w3.host.receive(blank, w3.clock.now());
    expect(blankStep.kind === 'paired' && blankStep.peer.name).toBe('Mystery Duck');
  });

  it('our own name is cleaned before it is sent', () => {
    const clock = manualClock();
    const host = createPairingHost({ identity: hattie, name: 'Hat\u001b[31mtie\nfrom\tthe pond with a very long name', random: seededRandom('dirty host') });
    const made = host.offer(clock.now());
    if (!made.ok) throw new Error('no offer');
    const joiner = join(made.offer.code(), clock);
    const reply = host.receive(joiner.hello, clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    const confirm = joiner.receive(reply.send, clock.now());
    if (confirm.kind !== 'confirm') throw new Error('no confirm');
    const paired = host.receive(confirm.send, clock.now());
    if (paired.kind !== 'paired') throw new Error('not paired');
    const done = joiner.receive(paired.send, clock.now());
    expect(done.kind === 'paired' && done.peer.name).toBe('Hat [31mtie from the po…');
  });

  it('a reply read by hand from the documented formulas holds the host\'s key, name and a signature of the transcript', () => {
    const w = world();
    const code = normalizePairingCode(w.offer())!;
    const sid = seededRandom('sig sid')(16);
    const ya = seededRandom('sig scalar')(32);
    const hello = encodeHello(sid, pakeShare(ya, pakeGenerator(code, sid)));
    const step = w.host.receive(hello, w.clock.now());
    if (step.kind !== 'reply') throw new Error('no reply');
    const reply = parseReply(step.send)!;
    const keys = derivePairingKeys(hello, sid, reply.share, pakeSecret(ya, reply.share.slice()));
    const transcript = sha256(utf8('ducky/pair/v1 transcript'), hello, messageHeader('pair-reply'), sid, reply.share);
    expect(toHex(keys.transcript)).toBe(toHex(transcript));
    const card = aesGcmOpen(keys.hostKey, new Uint8Array(12), reply.box, transcript);
    if (card === null) throw new Error('the box did not open');
    expect(card).toHaveLength(193);
    expect(toHex(card.subarray(0, 32))).toBe(toHex(hattie.publicKey));
    expect(ed25519Verify(hattie.publicKey, concatBytes(utf8('ducky/pair/v1 host signature\0'), transcript), card.subarray(32, 96))).toBe(true);
    // Not a signature of anything else: the joiner's label, or the bare transcript.
    expect(ed25519Verify(hattie.publicKey, concatBytes(utf8('ducky/pair/v1 joiner signature\0'), transcript), card.subarray(32, 96))).toBe(false);
    expect(ed25519Verify(hattie.publicKey, transcript, card.subarray(32, 96))).toBe(false);
    expect(card[96]).toBe(6);
    expect(new TextDecoder().decode(card.subarray(97, 103))).toBe('Hattie');
    expect(card.subarray(103).every((b) => b === 0)).toBe(true);
  });
});

describe('the host as an object', () => {
  it('never prints the code: not the offer, not the status, not a step, not the stats', () => {
    const w = world();
    const made = w.host.offer(w.clock.now());
    if (!made.ok) throw new Error('no offer');
    const code = made.offer.code();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{6}$/);
    expect(made.offer.display()).toBe(formatPairingCode(code));
    const joiner = join(code, w.clock);
    const reply = w.host.receive(joiner.hello, w.clock.now());
    const shown = [
      inspect(made, { depth: 10, showHidden: true }),
      JSON.stringify(made),
      JSON.stringify(redact(made)),
      String(made.offer),
      inspect(w.host, { depth: 10, showHidden: true }),
      JSON.stringify(w.host.status(w.clock.now())),
      JSON.stringify(w.host.stats),
      inspect(reply, { depth: 10 }),
      inspect(joiner, { depth: 10, showHidden: true }),
      JSON.stringify(joiner),
    ].join('\n');
    expect(shown.includes(code)).toBe(false);
    expect(shown.includes(made.offer.display())).toBe(false);
    expect(Object.keys(made.offer)).toEqual(['expiresAt']);
  });

  it('cancel ends the attempts in flight; close ends everything', () => {
    const w = world();
    const joiner = join(w.offer(), w.clock);
    const reply = w.host.receive(joiner.hello, w.clock.now());
    if (reply.kind !== 'reply') throw new Error('no reply');
    const confirm = joiner.receive(reply.send, w.clock.now());
    if (confirm.kind !== 'confirm') throw new Error('no confirm');
    w.host.cancel();
    expect(w.host.status(w.clock.now())).toEqual({ state: 'idle', text: 'No pairing code is active.' });
    expect(w.host.receive(confirm.send, w.clock.now())).toEqual({ kind: 'ignored', why: 'unknown-attempt' });
    w.host.close();
    expect(w.host.receive(joiner.hello, w.clock.now())).toEqual({ kind: 'ignored', why: 'closed' });
    expect(() => w.host.offer(w.clock.now())).toThrow('closed');
  });

  it('refuses nonsense options', () => {
    expect(() => createPairingHost({ identity: hattie, name: 'H', codeTtlMs: 0 })).toThrow(RangeError);
    expect(() => createPairingHost({ identity: hattie, name: 'H', attemptsPerCode: -1 })).toThrow(RangeError);
    expect(() => createPairingHost({ identity: hattie, name: 'H', attemptsPerWindow: 0 })).toThrow(RangeError);
    expect(() => createPairingHost({ identity: hattie, name: 'H', windowMs: Number.NaN })).toThrow(RangeError);
    expect(() => createPairingHost({ identity: hattie, name: 'H', hellosPerSecond: 0 })).toThrow(RangeError);
  });

  it('a joiner can give up, and close is safe at any time', () => {
    const clock = manualClock();
    const joiner = join('7K2-M9Q', clock);
    expect(joiner.giveUp()).toEqual(pairingFailure('no-answer'));
    expect(joiner.giveUp()).toEqual(pairingFailure('no-answer'));
    joiner.close();
    expect(joiner.state).toBe('failed');
    const other = join('7K2-M9Q', clock);
    other.close();
    expect(other.failure).toEqual(pairingFailure('no-answer'));
  });
});
