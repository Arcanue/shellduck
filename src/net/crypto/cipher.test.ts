/**
 * The packet cipher: round trips, every way a packet can be wrong (tampered, replayed, too old,
 * wrong keys, reflected, malformed), the replay window against a model, and rekeying.
 */

import { describe, expect, it } from 'vitest';
import { concatBytes, readU32, toHex, utf8, writeU32 } from './bytes.js';
import {
  createSessionCipher,
  MAX_EPOCH,
  MAX_EPOCH_SKIP,
  MAX_SEALED_BYTES,
  REKEY_AFTER_PACKETS,
  REKEY_AFTER_PACKETS_MAX,
  REPLAY_WINDOW_PACKETS,
  ReplayWindow,
  SEAL_HEADER_BYTES,
  SEAL_OVERHEAD_BYTES,
  sendSlot,
  SessionClosedError,
} from './cipher.js';
import { createRng } from '../../engine/contracts/index.js';
import { cipherPair, seededRandom, sessionSecretsPair } from './testing.js';

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

describe('seal and open', () => {
  it('round-trips in both directions and counts', () => {
    const { initiator, responder } = cipherPair();
    const a = initiator.seal(utf8('quack'));
    const b = responder.seal(utf8('honk'));
    expect(a).toHaveLength(5 + SEAL_OVERHEAD_BYTES);
    const openedA = responder.open(a);
    const openedB = initiator.open(b);
    expect(openedA.ok && text(openedA.plaintext)).toBe('quack');
    expect(openedB.ok && text(openedB.plaintext)).toBe('honk');
    expect(openedA).toMatchObject({ epoch: 0, seq: 0 });
    expect(initiator.stats).toMatchObject({ sealed: 1, opened: 1, rejectedTotal: 0 });
    expect(responder.stats).toMatchObject({ sealed: 1, opened: 1, rejectedTotal: 0 });
  });

  it('carries an empty packet and the largest one', () => {
    const { initiator, responder } = cipherPair();
    const empty = responder.open(initiator.seal(new Uint8Array(0)));
    expect(empty.ok && empty.plaintext.length).toBe(0);
    const big = new Uint8Array(initiator.maxPlaintextBytes).fill(7);
    const sealed = initiator.seal(big);
    expect(sealed).toHaveLength(MAX_SEALED_BYTES);
    const opened = responder.open(sealed);
    expect(opened.ok && toHex(opened.plaintext)).toBe(toHex(big));
    expect(() => initiator.seal(new Uint8Array(initiator.maxPlaintextBytes + 1))).toThrow(RangeError);
  });

  it('writes epoch and seq in the clear and hides the plaintext', () => {
    const { initiator } = cipherPair();
    const plain = utf8('the same sixteen bytes, twice....the same sixteen bytes, twice....');
    const first = initiator.seal(plain);
    const second = initiator.seal(plain);
    expect([readU32(first, 0), readU32(first, 4)]).toEqual([0, 0]);
    expect([readU32(second, 0), readU32(second, 4)]).toEqual([0, 1]);
    expect(toHex(first)).not.toContain(toHex(plain).slice(0, 32));
    // Same plaintext, different nonce: nothing of the ciphertext repeats.
    expect(toHex(first.subarray(SEAL_HEADER_BYTES))).not.toBe(toHex(second.subarray(SEAL_HEADER_BYTES)));
  });

  it('authenticates the associated data', () => {
    const { initiator, responder } = cipherPair();
    const sealed = initiator.seal(utf8('move e4'), utf8('channel 1'));
    expect(responder.open(sealed, utf8('channel 2'))).toEqual({ ok: false, reason: 'auth' });
    expect(responder.open(sealed)).toEqual({ ok: false, reason: 'auth' });
    const opened = responder.open(sealed, utf8('channel 1'));
    expect(opened.ok && text(opened.plaintext)).toBe('move e4');
    expect(responder.stats.rejected.auth).toBe(2);
  });

  it('the same secrets cannot key two ciphers', () => {
    const secrets = sessionSecretsPair();
    expect(secrets.initiator.unused).toBe(true);
    createSessionCipher(secrets.initiator);
    expect(secrets.initiator.unused).toBe(false);
    expect(() => createSessionCipher(secrets.initiator)).toThrow(/exactly one cipher/);
  });

  it('bad options are refused before the secrets are spent', () => {
    const secrets = sessionSecretsPair();
    expect(() => createSessionCipher(secrets.initiator, { replayWindow: 100 })).toThrow(RangeError);
    expect(() => createSessionCipher(secrets.initiator, { rekeyAfterPackets: 0 })).toThrow(RangeError);
    expect(() => createSessionCipher(secrets.initiator, { rekeyAfterPackets: REKEY_AFTER_PACKETS_MAX + 1 })).toThrow(RangeError);
    expect(() => createSessionCipher(secrets.initiator, { maxSealedBytes: 10 })).toThrow(RangeError);
    expect(secrets.initiator.unused).toBe(true);
  });
});

describe('packets that must be rejected, and counted', () => {
  it('a tampered packet: any flipped bit, anywhere', () => {
    const { initiator, responder } = cipherPair();
    const sealed = initiator.seal(utf8('pay 10 breadcrumbs to P2'), utf8('aad'));
    let rejected = 0;
    for (let byte = 0; byte < sealed.length; byte++) {
      for (const bit of [0x01, 0x80]) {
        const bent = sealed.slice();
        bent[byte]! ^= bit;
        const result = responder.open(bent, utf8('aad'));
        expect(result.ok, `byte ${byte} bit ${bit}`).toBe(false);
        rejected++;
      }
    }
    expect(responder.stats.rejectedTotal).toBe(rejected);
    expect(responder.stats.opened).toBe(0);
    // Body and tag changes are authentication failures; a changed epoch is refused before decrypting.
    expect(responder.stats.rejected.auth).toBeGreaterThanOrEqual((sealed.length - 4) * 2);
    // The untouched packet still opens: failed attempts did not move the window.
    expect(responder.open(sealed, utf8('aad')).ok).toBe(true);
  });

  it('a truncated or extended packet', () => {
    const { initiator, responder } = cipherPair();
    const sealed = initiator.seal(utf8('hello'));
    expect(responder.open(sealed.subarray(0, sealed.length - 1))).toEqual({ ok: false, reason: 'auth' });
    expect(responder.open(concatBytes(sealed, Uint8Array.of(0)))).toEqual({ ok: false, reason: 'auth' });
    expect(responder.open(sealed.subarray(0, SEAL_OVERHEAD_BYTES - 1))).toEqual({ ok: false, reason: 'malformed' });
    expect(responder.open(new Uint8Array(0))).toEqual({ ok: false, reason: 'malformed' });
    expect(responder.open(new Uint8Array(MAX_SEALED_BYTES + 1))).toEqual({ ok: false, reason: 'malformed' });
    expect(responder.stats.rejected).toMatchObject({ auth: 2, malformed: 3 });
  });

  it('a replayed packet', () => {
    const { initiator, responder } = cipherPair();
    const sealed = initiator.seal(utf8('fire'));
    expect(responder.open(sealed).ok).toBe(true);
    expect(responder.open(sealed)).toEqual({ ok: false, reason: 'replay' });
    expect(responder.open(sealed.slice())).toEqual({ ok: false, reason: 'replay' });
    expect(responder.stats).toMatchObject({ opened: 1, rejectedTotal: 2 });
    expect(responder.stats.rejected.replay).toBe(2);
  });

  it('reordering inside the window is fine, each packet exactly once', () => {
    const { initiator, responder } = cipherPair();
    const packets = Array.from({ length: 40 }, (_, i) => initiator.seal(Uint8Array.of(i)));
    const order = [...packets.keys()].reverse();
    for (const i of order) {
      const opened = responder.open(packets[i]!);
      expect(opened.ok && opened.plaintext[0]).toBe(i);
    }
    for (const i of order) expect(responder.open(packets[i]!)).toEqual({ ok: false, reason: 'replay' });
    expect(responder.stats).toMatchObject({ opened: 40 });
    expect(responder.stats.rejected.replay).toBe(40);
  });

  it('a packet reordered beyond the window', () => {
    const { initiator, responder } = cipherPair();
    const first = initiator.seal(utf8('late'));
    const inWindow = initiator.seal(utf8('just in time'));
    let last = inWindow;
    // seq 0 is `first`, seq 1 is `inWindow`; send up to seq REPLAY_WINDOW_PACKETS.
    for (let seq = 2; seq <= REPLAY_WINDOW_PACKETS; seq++) last = initiator.seal(Uint8Array.of(seq & 0xff));
    expect(responder.open(last)).toMatchObject({ ok: true, seq: REPLAY_WINDOW_PACKETS });
    // seq 0 is now exactly one window behind: too old. seq 1 is the oldest still acceptable.
    expect(responder.open(first)).toEqual({ ok: false, reason: 'old' });
    expect(responder.open(inWindow)).toMatchObject({ ok: true, seq: 1 });
    expect(responder.open(inWindow)).toEqual({ ok: false, reason: 'replay' });
    expect(responder.stats.rejected).toMatchObject({ old: 1, replay: 1 });
  });

  it('a packet sealed under other keys (another session)', () => {
    const ours = cipherPair();
    const theirs = cipherPair();
    const foreign = theirs.initiator.seal(utf8('let me in'));
    expect(ours.responder.open(foreign)).toEqual({ ok: false, reason: 'auth' });
    expect(ours.responder.stats.rejected.auth).toBe(1);
    // And the real peer is not disturbed by it.
    expect(ours.responder.open(ours.initiator.seal(utf8('hi'))).ok).toBe(true);
  });

  it('a reflected packet: what I sent cannot come back as if the peer sent it', () => {
    const { initiator, responder } = cipherPair();
    const mine = initiator.seal(utf8('my move'));
    expect(initiator.open(mine)).toEqual({ ok: false, reason: 'auth' });
    expect(responder.open(mine).ok).toBe(true);
  });

  it('forged packets cannot move the replay window or the epoch', () => {
    const { initiator, responder } = cipherPair();
    const real = initiator.seal(utf8('real'));
    for (const [epoch, seq] of [[0, 5000], [0, 0xffff_ffff], [1, 0], [MAX_EPOCH_SKIP, 7], [MAX_EPOCH_SKIP + 1, 0], [MAX_EPOCH, 0]] as const) {
      const forged = real.slice();
      writeU32(forged, 0, epoch);
      writeU32(forged, 4, seq);
      const result = responder.open(forged);
      expect(result.ok, `${epoch}/${seq}`).toBe(false);
    }
    expect(responder.stats.rejected.epoch).toBe(2);
    expect(responder.stats.rejected.auth).toBe(4);
    expect(responder.stats.rekeysReceived).toBe(0);
    expect(responder.open(real)).toMatchObject({ ok: true, epoch: 0, seq: 0 });
  });

  it('after close: seal throws, open answers closed', () => {
    const { initiator, responder } = cipherPair();
    const sealed = initiator.seal(utf8('bye'));
    responder.close();
    responder.close();
    expect(responder.closed).toBe(true);
    expect(responder.open(sealed)).toEqual({ ok: false, reason: 'closed' });
    expect(() => responder.seal(utf8('x'))).toThrow(SessionClosedError);
    expect(responder.stats.rejected.closed).toBe(1);
  });
});

describe('ReplayWindow', () => {
  it('matches a simple model on random traffic with loss, duplicates and reordering', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const rng = createRng(seed);
      const size = [64, 128, 1024][seed % 3]!;
      const window = new ReplayWindow(size);
      const accepted = new Set<number>();
      let top = -1;
      let next = 0;
      for (let step = 0; step < 6000; step++) {
        // Mostly near the front, sometimes far back, sometimes a jump ahead.
        const roll = rng.int(100);
        let seq: number;
        if (roll < 55) seq = next++;
        else if (roll < 85) seq = Math.max(0, top - rng.int(size + 40));
        else if (roll < 97) seq = Math.max(0, top - rng.int(12));
        else {
          next += rng.int(3 * size);
          seq = next++;
        }
        const expected = seq > top ? 'fresh' : top - seq >= size ? 'old' : accepted.has(seq) ? 'replay' : 'fresh';
        expect(window.check(seq), `seed ${seed} step ${step} seq ${seq} top ${top}`).toBe(expected);
        if (expected === 'fresh') {
          window.accept(seq);
          accepted.add(seq);
          top = Math.max(top, seq);
        }
        expect(window.top).toBe(top);
      }
    }
  });

  it('works at the top of the u32 range', () => {
    const window = new ReplayWindow(64);
    window.accept(0xffff_fffe);
    expect(window.check(0xffff_ffff)).toBe('fresh');
    window.accept(0xffff_ffff);
    expect(window.check(0xffff_ffff)).toBe('replay');
    expect(window.check(0xffff_fffe)).toBe('replay');
    expect(window.check(0xffff_fffd)).toBe('fresh');
    expect(window.check(0xffff_ffff - 64)).toBe('old');
  });

  it('refuses odd sizes', () => {
    for (const size of [0, 32, 63, 100, 8192 + 32, 1.5]) expect(() => new ReplayWindow(size)).toThrow(RangeError);
  });
});

describe('rekeying', () => {
  it('the default limits keep every counter far from wrapping', () => {
    expect(REKEY_AFTER_PACKETS).toBe(2 ** 24);
    expect(REKEY_AFTER_PACKETS_MAX).toBeLessThan(2 ** 32);
    // The last packet of an epoch, then the first of the next.
    expect(sendSlot(0, REKEY_AFTER_PACKETS - 1, REKEY_AFTER_PACKETS)).toEqual({ epoch: 0, seq: REKEY_AFTER_PACKETS - 1 });
    expect(sendSlot(0, REKEY_AFTER_PACKETS, REKEY_AFTER_PACKETS)).toEqual({ epoch: 1, seq: 0 });
    expect(sendSlot(41, REKEY_AFTER_PACKETS_MAX, REKEY_AFTER_PACKETS_MAX)).toEqual({ epoch: 42, seq: 0 });
    // The last epoch is used to its limit and then the session is over: nothing wraps to epoch 0.
    expect(sendSlot(MAX_EPOCH, REKEY_AFTER_PACKETS - 1, REKEY_AFTER_PACKETS)).toEqual({ epoch: MAX_EPOCH, seq: REKEY_AFTER_PACKETS - 1 });
    expect(sendSlot(MAX_EPOCH, REKEY_AFTER_PACKETS, REKEY_AFTER_PACKETS)).toBe('exhausted');
  });

  it('driving the counter to the rekey point starts a new epoch at seq 0, and the receiver follows', () => {
    const limit = 500;
    const { initiator, responder } = cipherPair({ rekeyAfterPackets: limit });
    for (let i = 0; i < limit; i++) {
      expect(initiator.sendPosition).toEqual({ epoch: 0, seq: i });
      const opened = responder.open(initiator.seal(Uint8Array.of(i & 0xff)));
      expect(opened).toMatchObject({ ok: true, epoch: 0, seq: i });
    }
    expect(initiator.stats.rekeysSent).toBe(0);
    expect(initiator.sendPosition).toEqual({ epoch: 1, seq: 0 });
    const first = initiator.seal(utf8('new epoch'));
    expect([readU32(first, 0), readU32(first, 4)]).toEqual([1, 0]);
    expect(initiator.stats.rekeysSent).toBe(1);
    expect(responder.open(first)).toMatchObject({ ok: true, epoch: 1, seq: 0 });
    expect(responder.stats.rekeysReceived).toBe(1);
    // The other direction has its own counter and has not moved.
    expect(responder.sendPosition).toEqual({ epoch: 0, seq: 0 });
    expect(initiator.open(responder.seal(utf8('still epoch 0')))).toMatchObject({ ok: true, epoch: 0, seq: 0 });
  });

  it('runs through many epochs in both directions with loss and reordering', () => {
    const rng = createRng(77);
    const { initiator, responder } = cipherPair({ rekeyAfterPackets: 50, replayWindow: 64 });
    let delivered = 0;
    for (const [from, to] of [[initiator, responder], [responder, initiator]] as const) {
      const inFlight: { readonly sealed: Uint8Array; readonly value: number }[] = [];
      for (let i = 0; i < 1000; i++) {
        inFlight.push({ sealed: from.seal(Uint8Array.of(i & 0xff, i >> 8)), value: i });
        // Deliver in small shuffled batches; drop about one in ten.
        if (inFlight.length >= 4 || i === 999) {
          while (inFlight.length > 0) {
            const [packet] = inFlight.splice(rng.int(inFlight.length), 1);
            if (rng.int(10) === 0) continue;
            const opened = to.open(packet!.sealed);
            expect(opened.ok, `packet ${packet!.value}`).toBe(true);
            if (opened.ok) expect(opened.plaintext[0]! | (opened.plaintext[1]! << 8)).toBe(packet!.value);
            delivered++;
          }
        }
      }
      expect(from.stats.rekeysSent).toBe(19);
      expect(to.stats.rekeysReceived).toBe(19);
      expect(to.stats.rejectedTotal).toBe(0);
    }
    expect(delivered).toBeGreaterThan(1700);
  });

  it('stragglers from the epoch before a rekey open once; older epochs are refused', () => {
    const { initiator, responder } = cipherPair({ rekeyAfterPackets: 3 });
    const e0 = [initiator.seal(utf8('a')), initiator.seal(utf8('b')), initiator.seal(utf8('c'))];
    const e1 = [initiator.seal(utf8('d')), initiator.seal(utf8('e')), initiator.seal(utf8('f'))];
    const e2 = [initiator.seal(utf8('g'))];
    expect(responder.open(e0[0]!).ok).toBe(true);
    expect(responder.open(e1[0]!)).toMatchObject({ ok: true, epoch: 1 });
    // A straggler from epoch 0 arrives after the rekey.
    expect(responder.open(e0[2]!)).toMatchObject({ ok: true, epoch: 0, seq: 2 });
    expect(responder.open(e0[2]!)).toEqual({ ok: false, reason: 'replay' });
    expect(responder.open(e0[0]!)).toEqual({ ok: false, reason: 'replay' });
    expect(responder.open(e2[0]!)).toMatchObject({ ok: true, epoch: 2 });
    // Epoch 0 is two rekeys back now: retired, whatever the packet.
    expect(responder.open(e0[1]!)).toEqual({ ok: false, reason: 'epoch' });
    // Epoch 1 is the previous epoch and still opens.
    expect(responder.open(e1[2]!)).toMatchObject({ ok: true, epoch: 1, seq: 2 });
    expect(responder.stats.rekeysReceived).toBe(2);
  });

  it('a receiver that missed a whole epoch still follows, within MAX_EPOCH_SKIP', () => {
    const { initiator, responder } = cipherPair({ rekeyAfterPackets: 2 });
    const packets = Array.from({ length: 2 * (MAX_EPOCH_SKIP + 2) }, (_, i) => initiator.seal(Uint8Array.of(i)));
    const epochOf = (i: number): number => readU32(packets[i]!, 0);
    expect(responder.open(packets[0]!).ok).toBe(true);
    // Everything of epochs 1 … MAX_EPOCH_SKIP - 1 is lost.
    const jump = 2 * MAX_EPOCH_SKIP;
    expect(epochOf(jump)).toBe(MAX_EPOCH_SKIP);
    expect(responder.open(packets[jump]!)).toMatchObject({ ok: true, epoch: MAX_EPOCH_SKIP });
    expect(responder.stats.rekeysReceived).toBe(1);

    const far = cipherPair({ rekeyAfterPackets: 1 });
    const sent = Array.from({ length: MAX_EPOCH_SKIP + 2 }, (_, i) => far.initiator.seal(Uint8Array.of(i)));
    expect(far.responder.open(sent[MAX_EPOCH_SKIP + 1]!)).toEqual({ ok: false, reason: 'epoch' });
    expect(far.responder.open(sent[MAX_EPOCH_SKIP]!)).toMatchObject({ ok: true, epoch: MAX_EPOCH_SKIP });
  });

  it('rekey() on request: the next packet opens a new epoch, once', () => {
    const { initiator, responder } = cipherPair();
    initiator.rekey();
    // Nothing was sent in epoch 0 yet, so there is nothing to protect by leaving it.
    expect(responder.open(initiator.seal(utf8('one')))).toMatchObject({ ok: true, epoch: 0, seq: 0 });
    initiator.rekey();
    initiator.rekey();
    expect(initiator.sendPosition).toEqual({ epoch: 1, seq: 0 });
    expect(responder.open(initiator.seal(utf8('two')))).toMatchObject({ ok: true, epoch: 1, seq: 0 });
    expect(responder.open(initiator.seal(utf8('three')))).toMatchObject({ ok: true, epoch: 1, seq: 1 });
    expect(initiator.stats.rekeysSent).toBe(1);
  });

  it('is deterministic: the same secrets and packets give the same bytes', () => {
    const one = cipherPair({ rekeyAfterPackets: 2 }, seededRandom('cipher'));
    const two = cipherPair({ rekeyAfterPackets: 2 }, seededRandom('cipher'));
    for (let i = 0; i < 6; i++) expect(toHex(one.initiator.seal(Uint8Array.of(i)))).toBe(toHex(two.initiator.seal(Uint8Array.of(i))));
    // Golden bytes: a change to the key schedule, the nonce layout or the header shows up here.
    const golden = cipherPair({}, seededRandom('cipher golden'));
    expect(toHex(golden.initiator.seal(utf8('duck'), utf8('aad')))).toMatchInlineSnapshot(`"0000000000000000e6369509d40a443492ba9668daa5fd57bb91e658"`);
    expect(toHex(golden.responder.seal(utf8('duck')))).toMatchInlineSnapshot(`"0000000000000000981c16563ef00e19575f771d8fb696c9c1835ab4"`);
  });
});
