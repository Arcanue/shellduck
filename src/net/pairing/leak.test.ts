/**
 * Keys are never logged. This file records every secret the layers make while a pairing, a
 * handshake and a session run (each X25519 result, each HKDF output, each 32-byte draw from the
 * random source, each AES key), then prints every object a caller can reach, the way a log line or
 * a debugger would, and checks that no secret shows in any spelling: hex, base64, or a list of
 * numbers. It also checks the hub's log redaction against the shape of the key material, for the
 * day someone logs a key on purpose.
 */

import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { redact, redactText } from '../../hub/contracts/home.js';
import { toHex, utf8 } from '../crypto/bytes.js';
import { maskKeyHex } from '../crypto/secrets.js';
import type { RandomSource } from '../crypto/primitives.js';

/** Hex of every secret seen, with where it came from. */
const secrets = new Map<string, string>();
const note = (what: string, bytes: Uint8Array): void => {
  // 32-byte values are keys and scalars; 12-byte ones are the per-epoch nonce masks. Shorter HKDF
  // outputs (the 8-byte session id) are public by design.
  if (bytes.length === 32 || bytes.length === 12) secrets.set(toHex(bytes), what);
};

vi.mock('../crypto/primitives.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../crypto/primitives.js')>();
  return {
    ...real,
    x25519: (scalar: Uint8Array, point: Uint8Array) => {
      note('an X25519 scalar', scalar);
      const out = real.x25519(scalar, point);
      // A scalar times the base point or a pairing generator is a public share; times a peer's
      // share it is the shared secret. Both are recorded: the shares are then taken out below.
      note('an X25519 result', out);
      return out;
    },
    hkdfExtract: (salt: Uint8Array, ikm: Uint8Array) => {
      const out = real.hkdfExtract(salt, ikm);
      note('an HKDF pseudorandom key', out);
      return out;
    },
    hkdfExpand: (prk: Uint8Array, info: Uint8Array, length: number) => {
      const out = real.hkdfExpand(prk, info, length);
      note('an HKDF output', out);
      return out;
    },
    aesGcmSeal: (key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, aad: Uint8Array) => {
      note('an AES key', key);
      return real.aesGcmSeal(key, nonce, plaintext, aad);
    },
  };
});

const { createSessionCipher, SessionClosedError } = await import('../crypto/cipher.js');
const { createHandshakeInitiator, createHandshakeResponder } = await import('../crypto/handshake.js');
const { protectorFor } = await import('../crypto/link.js');
const { CryptoError, x25519Public } = await import('../crypto/primitives.js');
const { seededRandom, testIdentity } = await import('../crypto/testing.js');
const { createPairingHost } = await import('./host.js');
const { createPairingJoiner } = await import('./joiner.js');

/** A random source that remembers its 32-byte draws: scalars and keys. */
function watched(label: string): RandomSource {
  const inner = seededRandom(label);
  return (count) => {
    const out = inner(count);
    note(`a 32-byte draw of ${label}`, out);
    return out;
  };
}

/** Everything a logger, a debugger or a careless `JSON.stringify` could print of `value`. */
function everyPrinting(value: unknown): string {
  const parts = [inspect(value, { depth: 12, showHidden: true, getters: true, maxArrayLength: null, maxStringLength: null, breakLength: Infinity })];
  try {
    parts.push(JSON.stringify(value, (_key, v: unknown) => (v instanceof Uint8Array ? { hex: toHex(v), base64: Buffer.from(v).toString('base64'), list: Array.from(v).join(',') } : typeof v === 'bigint' ? v.toString() : v)) ?? '');
  } catch {
    // Circular: inspect covered it.
  }
  parts.push(JSON.stringify(redact(value)) ?? '');
  parts.push(String(value));
  if (value instanceof Error) parts.push(value.stack ?? '', value.message);
  return parts.join('\n');
}

/** The spellings of a secret a printing could hold. */
function spellings(hex: string): string[] {
  const bytes = Buffer.from(hex, 'hex');
  return [hex, hex.toUpperCase(), bytes.toString('base64'), bytes.toString('base64url'), Array.from(bytes).join(','), Array.from(bytes).join(', ')];
}

describe('keys never show in anything a caller can print', () => {
  it('a pairing, a handshake and a session leave no secret in any reachable object', () => {
    secrets.clear();
    const alice = testIdentity('leak alice');
    const bob = testIdentity('leak bob');
    const reachable: unknown[] = [];
    const wire: Uint8Array[] = [];

    // Pairing.
    const host = createPairingHost({ identity: alice, name: 'Alice', random: watched('pairing host') });
    const made = host.offer(1000);
    if (!made.ok) throw new Error('no offer');
    const code = made.offer.code();
    const started = createPairingJoiner({ identity: bob, name: 'Bob', code, now: 1000, random: watched('pairing joiner') });
    if (!started.ok) throw new Error('no joiner');
    const reply = host.receive(started.joiner.hello, 1000);
    if (reply.kind !== 'reply') throw new Error('no reply');
    const confirm = started.joiner.receive(reply.send, 1000);
    if (confirm.kind !== 'confirm') throw new Error('no confirm');
    const paired = host.receive(confirm.send, 1000);
    if (paired.kind !== 'paired') throw new Error('not paired');
    const done = started.joiner.receive(paired.send, 1000);
    if (done.kind !== 'paired') throw new Error('joiner not paired');
    wire.push(started.joiner.hello, reply.send, confirm.send, paired.send);
    // The connection that carried the pairing: its packet ciphers, keyed by the pairing.
    const linkAtJoiner = createSessionCipher(done.secrets);
    const linkAtHost = createSessionCipher(paired.secrets);
    const linkPacket = linkAtJoiner.seal(utf8('over the pairing link'));
    expect(linkAtHost.open(linkPacket).ok).toBe(true);
    wire.push(linkPacket);
    reachable.push(linkAtJoiner, linkAtHost, linkAtJoiner.stats, protectorFor(linkAtHost));
    // A second offer and an attempt left in flight, so live attempt state is reachable too.
    const second = host.offer(2000);
    if (!second.ok) throw new Error('no second offer');
    const waiting = createPairingJoiner({ identity: bob, name: 'Bob', code: second.offer.code(), now: 2000, random: watched('pairing joiner 2') });
    if (!waiting.ok) throw new Error('no joiner');
    const pendingReply = host.receive(waiting.joiner.hello, 2000);
    if (pendingReply.kind !== 'reply') throw new Error('no reply');
    wire.push(waiting.joiner.hello, pendingReply.send);
    reachable.push(host, made, second, started, waiting, reply, confirm, paired, done, pendingReply, host.stats, host.status(2000));

    // Handshake.
    const build = { protocol: 1, app: '0.3.0', simAbi: 'abi-0123456789abcdef' };
    const initiator = createHandshakeInitiator({ identity: bob, build, isFriend: () => true, random: watched('initiator') });
    const responder = createHandshakeResponder({ identity: alice, build, isFriend: () => true, random: watched('responder') });
    const answer = responder.receive(initiator.hello, 0);
    if (answer.kind !== 'reply') throw new Error('no reply');
    const mine = initiator.receive(answer.send);
    if (mine.kind !== 'done') throw new Error('not done');
    const theirs = responder.receive(mine.send, 0);
    if (theirs.kind !== 'done') throw new Error('not done');
    wire.push(initiator.hello, answer.send, mine.send);
    // A handshake left half way, so pending state is reachable.
    const half = createHandshakeInitiator({ identity: bob, build, isFriend: () => true, random: watched('initiator 2') });
    const halfAnswer = responder.receive(half.hello, 0);
    reachable.push(initiator, responder, answer, mine, theirs, half, halfAnswer, initiator.stats, responder.stats, mine.result.secrets, theirs.result.secrets);

    // Session, across a rekey, with rejects.
    const a = createSessionCipher(mine.result.secrets, { rekeyAfterPackets: 3 });
    const b = createSessionCipher(theirs.result.secrets, { rekeyAfterPackets: 3 });
    const packets: Uint8Array[] = [];
    for (let i = 0; i < 10; i++) {
      const sealed = a.seal(utf8(`packet ${i}`));
      packets.push(sealed);
      expect(b.open(sealed).ok).toBe(true);
      expect(a.open(b.seal(utf8(`back ${i}`))).ok).toBe(true);
    }
    const replayed = b.open(packets[9]!);
    const forged = b.open(packets[9]!.map((byte, i) => (i === 20 ? byte ^ 1 : byte)));
    const protector = protectorFor(a);
    wire.push(...packets);
    reachable.push(a, b, a.stats, b.stats, replayed, forged, protector, mine.result.secrets, theirs.result.secrets);

    // Errors.
    const errors: unknown[] = [];
    b.close();
    try {
      b.seal(utf8('late'));
    } catch (error) {
      errors.push(error);
    }
    try {
      createSessionCipher(mine.result.secrets);
    } catch (error) {
      errors.push(error);
    }
    try {
      x25519Public(new Uint8Array(31));
    } catch (error) {
      errors.push(error);
    }
    expect(errors).toHaveLength(3);
    expect(errors[0]).toBeInstanceOf(SessionClosedError);
    expect(errors[2]).toBeInstanceOf(CryptoError);
    reachable.push(...errors);

    // What travelled in the clear is public by definition: the pairing shares are X25519 results
    // that were recorded above, and they are on the wire on purpose.
    const sent = wire.map((m) => toHex(m)).join('|');
    let publicShares = 0;
    for (const hex of [...secrets.keys()]) {
      if (sent.includes(hex)) {
        secrets.delete(hex);
        publicShares++;
      }
    }
    // Two pairing runs, two shares each.
    expect(publicShares).toBe(4);
    // Enough was recorded for the check to mean something: scalars, shared secrets, PRKs, traffic
    // secrets, confirm keys, per-epoch keys and nonce masks of several epochs.
    expect(secrets.size).toBeGreaterThanOrEqual(50);

    const printed = reachable.map(everyPrinting).join('\n');
    const leaks: string[] = [];
    for (const [hex, what] of secrets) {
      for (const spelling of spellings(hex)) if (printed.includes(spelling)) leaks.push(`${what}: ${spelling.slice(0, 16)}…`);
    }
    expect(leaks).toEqual([]);
    // The pairing codes do not show either.
    expect(printed.includes(code)).toBe(false);
    expect(printed.includes(second.offer.code())).toBe(false);
    // The printing was a real one: public things are in it.
    expect(printed).toContain(toHex(mine.result.sessionId));
    expect(printed).toContain("role: 'initiator'");
    expect(printed.length).toBeGreaterThan(5000);
  });

  it('the log redaction covers the shape of the key material', () => {
    // Every secret in these layers is 32 bytes and is only ever written as 64 hex digits (the
    // identity file) or not at all. The hub's redaction masks exactly that shape in free text, and
    // masks values under secret-looking key names in structured logs.
    const random = seededRandom('redaction');
    for (let i = 0; i < 200; i++) {
      const key = toHex(random(32));
      for (const line of [key, key.toUpperCase(), `key=${key}`, `{"privateKey":"${key}"}`, `seed ${key}.`, `handshake failed: prk ${key}, transcript ${toHex(random(32))}`, `(${key})`, `<${key}>`, `a:${key}:b`, `\n${key}\n`, `x${key}`, `${key}g`, `${key}${key}`, `id_${key}_v1`, `k${key.toUpperCase()}z`, `${toHex(random(32))}${key}`]) {
        // What the LAN layers log passes maskKeyHex, then the hub log's redactText.
        const safe = redactText(maskKeyHex(line));
        expect(safe.toLowerCase().includes(key), line.slice(0, 30)).toBe(false);

      }
      // The hub's own redaction alone still masks a key standing as a word.
      for (const line of [key, `seed ${key}.`, `(${key})`, `key=${key}`]) expect(redactText(line).toLowerCase().includes(key), line.slice(0, 30)).toBe(false);
      expect(JSON.stringify(redact({ note: `leaked ${key}`, nested: { deep: [key] } }))).not.toContain(key);
      for (const name of ['privateKey', 'private_key', 'secret', 'trafficSecret', 'sessionToken', 'token']) {
        expect(JSON.stringify(redact({ [name]: key })), name).not.toContain(key);
        // Under such a name even a spelling the text pattern would miss is masked.
        expect(JSON.stringify(redact({ [name]: Buffer.from(key, 'hex').toString('base64') })), name).toBe(JSON.stringify({ [name]: '[redacted]' }));
      }
    }
  });

  it('errors of these layers never quote key bytes', () => {
    const key = seededRandom('error key')(32);
    const hex = toHex(key);
    const thrown: unknown[] = [];
    for (const attempt of [
      () => createSessionCipher(null as never),
      () => x25519Public(key.subarray(0, 31)),
      () => createSessionCipher({ role: 'initiator', sessionId: key } as never),
    ]) {
      try {
        attempt();
      } catch (error) {
        thrown.push(error);
      }
    }
    expect(thrown).toHaveLength(3);
    for (const error of thrown) {
      const shown = everyPrinting(error);
      for (const spelling of spellings(hex)) expect(shown.includes(spelling)).toBe(false);
      for (const spelling of spellings(toHex(key.subarray(0, 31)))) expect(shown.includes(spelling)).toBe(false);
    }
  });
});
