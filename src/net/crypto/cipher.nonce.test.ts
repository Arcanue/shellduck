/**
 * Nonces never repeat. This file watches the real AES-GCM call: every (key, nonce) pair the cipher
 * encrypts under is recorded at the moment of the call, while a session is driven up to its rekey
 * point and through several epochs in both directions. One repeated pair would break AES-GCM, so the
 * test asserts there is none, and that every nonce follows the documented layout.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readU32, toHex, utf8 } from './bytes.js';

const sealCalls: { readonly key: string; readonly nonce: string }[] = [];
let failNextSeal = false;
/** Every HKDF-Expand output in order, as hex: an epoch's key is followed by its 12-byte IV. */
const expandOutputs: string[] = [];

vi.mock('./primitives.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./primitives.js')>();
  return {
    ...real,
    hkdfExpand: (prk: Uint8Array, info: Uint8Array, length: number) => {
      const out = real.hkdfExpand(prk, info, length);
      expandOutputs.push(toHex(out));
      return out;
    },
    aesGcmSeal: (key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, aad: Uint8Array) => {
      // Hex now: the cipher wipes key arrays when an epoch ends.
      sealCalls.push({ key: toHex(key), nonce: toHex(nonce) });
      if (failNextSeal) {
        failNextSeal = false;
        throw new Error('simulated cipher failure');
      }
      return real.aesGcmSeal(key, nonce, plaintext, aad);
    },
  };
});

const { createSessionCipher, MAX_EPOCH, SessionClosedError, SessionExhaustedError } = await import('./cipher.js');
const { cipherPair, seededRandom, sessionSecretsPair } = await import('./testing.js');

beforeEach(() => {
  sealCalls.length = 0;
  expandOutputs.length = 0;
  failNextSeal = false;
});

describe('nonce use', () => {
  it('no (key, nonce) pair is ever used twice while the counter runs to the rekey point and past it', () => {
    const limit = 300;
    const { initiator, responder } = cipherPair({ rekeyAfterPackets: limit });
    const headers = new Set<string>();
    const packets = 4 * limit + 17;
    for (let i = 0; i < packets; i++) {
      const sealed = initiator.seal(utf8('same plaintext every time'));
      headers.add(`${readU32(sealed, 0)}/${readU32(sealed, 4)}`);
      expect(responder.open(sealed).ok).toBe(true);
      // The other direction sends less often, so the two counters drift apart.
      if (i % 3 === 0) expect(initiator.open(responder.seal(utf8('same plaintext every time'))).ok).toBe(true);
    }
    const total = packets + Math.ceil(packets / 3);
    expect(sealCalls).toHaveLength(total);

    const pairs = new Set(sealCalls.map((c) => `${c.key}:${c.nonce}`));
    expect(pairs.size).toBe(total);
    // Stronger than needed, and true by construction: no nonce repeats even across keys.
    expect(new Set(sealCalls.map((c) => c.nonce)).size).toBe(total);
    // Every (epoch, seq) header was used once, and no seq reached the limit.
    expect(headers.size).toBe(packets);
    for (const header of headers) expect(Number(header.split('/')[1])).toBeLessThan(limit);

    // One key per direction and epoch: 5 epochs one way (0 … 4), 2 the other.
    const keys = new Set(sealCalls.map((c) => c.key));
    expect(initiator.stats.rekeysSent).toBe(4);
    expect(responder.stats.rekeysSent).toBe(1);
    expect(keys.size).toBe(5 + 2);
    for (const key of keys) expect(sealCalls.filter((c) => c.key === key).length).toBeLessThanOrEqual(limit);
  });

  it('a nonce is the epoch IV with epoch and seq XORed into its last eight bytes', () => {
    const { initiator } = cipherPair({ rekeyAfterPackets: 4 }, seededRandom('nonce layout'));
    for (let i = 0; i < 9; i++) initiator.seal(utf8('x'));
    const byKey = new Map<string, string[]>();
    for (const call of sealCalls) byKey.set(call.key, [...(byKey.get(call.key) ?? []), call.nonce]);
    expect(byKey.size).toBe(3);
    let epoch = 0;
    for (const [key, nonces] of byKey) {
      // The epoch's IV is the HKDF output right after its key.
      const at = expandOutputs.indexOf(key);
      expect(at, `key of epoch ${epoch} derived`).toBeGreaterThanOrEqual(0);
      const iv = Buffer.from(expandOutputs[at + 1]!, 'hex');
      expect(iv).toHaveLength(12);
      for (const [seq, hex] of nonces.entries()) {
        const nonce = Buffer.from(hex, 'hex');
        // Bytes 0-3 are the IV's; 4-7 are the IV's XOR the epoch; 8-11 the IV's XOR the seq.
        expect(nonce.subarray(0, 4).equals(iv.subarray(0, 4)), `epoch ${epoch} seq ${seq}`).toBe(true);
        expect((nonce.readUInt32BE(4) ^ iv.readUInt32BE(4)) >>> 0, `epoch ${epoch} seq ${seq}`).toBe(epoch);
        expect((nonce.readUInt32BE(8) ^ iv.readUInt32BE(8)) >>> 0, `epoch ${epoch} seq ${seq}`).toBe(seq);
      }
      epoch++;
    }
    expect(epoch).toBe(3);
  });

  it('a seal that fails still spends its counter', () => {
    const secrets = sessionSecretsPair(seededRandom('failing seal'));
    const cipher = createSessionCipher(secrets.initiator);
    cipher.seal(utf8('first'));
    failNextSeal = true;
    expect(() => cipher.seal(utf8('second'))).toThrow('simulated cipher failure');
    const third = cipher.seal(utf8('third'));
    expect(readU32(third, 4)).toBe(2);
    expect(sealCalls).toHaveLength(3);
    expect(new Set(sealCalls.map((c) => c.nonce)).size).toBe(3);
  });

  it('at the end of the epoch range the session refuses to send: no counter wraps', () => {
    const limit = 3;
    const { initiator, responder } = cipherPair({ rekeyAfterPackets: limit, firstEpoch: MAX_EPOCH - 1 });
    const headers: string[] = [];
    for (let i = 0; i < 2 * limit; i++) {
      const sealed = initiator.seal(utf8('x'));
      headers.push(`${readU32(sealed, 0)}/${readU32(sealed, 4)}`);
      expect(responder.open(sealed).ok).toBe(true);
    }
    expect(headers).toEqual([`${MAX_EPOCH - 1}/0`, `${MAX_EPOCH - 1}/1`, `${MAX_EPOCH - 1}/2`, `${MAX_EPOCH}/0`, `${MAX_EPOCH}/1`, `${MAX_EPOCH}/2`]);
    // The last epoch is full. There is no epoch after it, and epoch 0 must never come round again.
    expect(() => initiator.seal(utf8('one too many'))).toThrow(SessionExhaustedError);
    expect(initiator.closed).toBe(true);
    expect(() => initiator.seal(utf8('still no'))).toThrow(SessionClosedError);
    expect(sealCalls).toHaveLength(2 * limit);
    expect(new Set(sealCalls.map((c) => `${c.key}:${c.nonce}`)).size).toBe(2 * limit);
    // A forged packet claiming to be past the end is refused like any other epoch out of range.
    const wrapped = initiator.closed ? responder.seal(utf8('y')) : new Uint8Array(0);
    wrapped.set([0, 0, 0, 0], 0);
    expect(responder.open(wrapped)).toEqual({ ok: false, reason: 'epoch' });
  });
});
