/**
 * The packet cipher: AES-256-GCM over every datagram of an established session.
 *
 * ```
 * sealed packet = epoch (u32, big-endian) | seq (u32, big-endian) | ciphertext | tag (16 bytes)
 * ```
 *
 * - **Per-direction keys.** Each direction has its own chain of secrets (from the handshake). A
 *   packet I sent can never be opened as one I receive, so it cannot be reflected back at me.
 * - **Counters as nonces.** `nonce = iv XOR (0⁴ | epoch | seq)`, with a 12-byte `iv` per direction
 *   and epoch. `seq` starts at 0 in each epoch and only counts up; it is claimed before encrypting,
 *   so even a failed `seal` never reuses one. The 8 header bytes, and the caller's `aad` after them,
 *   are authenticated but not encrypted.
 * - **Rekeying before a counter can wrap.** After `rekeyAfterPackets` packets (default 2²⁴, never
 *   more than 2³¹, far below the 2³² a u32 holds) the sender moves to the next epoch: `secret(e+1) =
 *   HKDF-Expand(secret(e), "next")`, and the old secret is wiped, so capturing a machine later does
 *   not open earlier epochs. The receiver follows when a packet of a later epoch authenticates under
 *   the keys it derives for it; nothing is negotiated, so the limit is the sender's own policy. A
 *   session whose epoch counter is used up refuses to send (`SessionExhaustedError`): at one epoch
 *   per 2²⁴ packets that is 2⁵⁶ packets away.
 * - **Replay window.** Per epoch, the receiver remembers the highest `seq` it accepted and a bitmap
 *   of the 1024 before it. A packet seen before is `replay`; one older than the window is `old`.
 *   The window moves only after the tag has verified, so a forged packet cannot push real ones out.
 *   The previous epoch's keys and window stay until the next rekey, so stragglers from just before a
 *   rekey still open exactly once.
 * - **Everything rejected is counted** (`stats.rejected`), by reason, and `open` never throws.
 *
 * UDP reorders and loses packets; this layer tolerates both and promises neither order nor delivery.
 * That is the transport's reliable channel.
 */

import { concatBytes, readU32, utf8, wipe, writeU32 } from './bytes.js';
import { aesGcmOpen, aesGcmSeal, hkdfExpand, KEY_BYTES, NONCE_BYTES, TAG_BYTES } from './primitives.js';
import { takeTrafficSecrets, type SessionRole, type SessionSecrets } from './secrets.js';

/** Bytes before the ciphertext: epoch and seq. */
export const SEAL_HEADER_BYTES = 8;
/** Bytes a sealed packet is longer than its plaintext. */
export const SEAL_OVERHEAD_BYTES = SEAL_HEADER_BYTES + TAG_BYTES;
/** Default cap on a sealed packet: the datagram limit (synthesis §3.10). */
export const MAX_SEALED_BYTES = 1200;
/** Default packets per epoch before the sender rekeys. */
export const REKEY_AFTER_PACKETS = 2 ** 24;
/** The most packets one epoch may ever carry. */
export const REKEY_AFTER_PACKETS_MAX = 2 ** 31;
/** Default replay window, in packets. */
export const REPLAY_WINDOW_PACKETS = 1024;
/** The last epoch number. */
export const MAX_EPOCH = 0xffff_ffff;
/** How many epochs ahead of the current one a receiver will try (a sender that rekeyed more than once unseen). */
export const MAX_EPOCH_SKIP = 4;

const LABEL_KEY = utf8('ducky/net/v1/key');
const LABEL_IV = utf8('ducky/net/v1/iv');
const LABEL_NEXT = utf8('ducky/net/v1/next');
const NO_AAD = new Uint8Array(0);

/** Thrown by `seal` after `close()`. */
export class SessionClosedError extends Error {
  constructor() {
    super('this session is closed');
    this.name = 'SessionClosedError';
  }
}

/** Thrown by `seal` when no epoch is left. The session must end and a new handshake run. */
export class SessionExhaustedError extends Error {
  constructor() {
    super('this session has used every key it can derive: start a new one');
    this.name = 'SessionExhaustedError';
  }
}

/** Why `open` refused a packet. */
export type OpenRejectReason =
  /** Shorter than header + tag, or longer than the cap. */
  | 'malformed'
  /** The tag did not verify: tampered with, or sealed under other keys. */
  | 'auth'
  /** This (epoch, seq) was accepted before. */
  | 'replay'
  /** Older than the replay window. */
  | 'old'
  /** An epoch already retired, or too far ahead. */
  | 'epoch'
  /** The cipher is closed. */
  | 'closed';

/** The outcome of `open`. */
export type OpenResult =
  | { readonly ok: true; readonly plaintext: Uint8Array; readonly epoch: number; readonly seq: number }
  | { readonly ok: false; readonly reason: OpenRejectReason };

/** Counters of one cipher. */
export interface CipherStats {
  readonly sealed: number;
  readonly opened: number;
  /** Rejected packets by reason. */
  readonly rejected: Readonly<Record<OpenRejectReason, number>>;
  /** The sum of `rejected`. */
  readonly rejectedTotal: number;
  /** Epoch changes made when sending. */
  readonly rekeysSent: number;
  /** Epoch changes followed when receiving. */
  readonly rekeysReceived: number;
}

/** Options of `createSessionCipher`. */
export interface SessionCipherOptions {
  /** Packets per epoch before this side rekeys (1 … REKEY_AFTER_PACKETS_MAX; default REKEY_AFTER_PACKETS). */
  readonly rekeyAfterPackets?: number;
  /** Replay window in packets: a multiple of 32 from 64 to 8192 (default REPLAY_WINDOW_PACKETS). */
  readonly replayWindow?: number;
  /** Largest sealed packet made or accepted (default MAX_SEALED_BYTES). */
  readonly maxSealedBytes?: number;
  /**
   * The epoch number both directions start at (default 0; both ends must agree). A handshake always
   * starts at 0. It exists so tests can reach the end of the epoch range and see the session refuse
   * to wrap.
   */
  readonly firstEpoch?: number;
}

/** One session's packet protection. Not shareable between sessions; made by `createSessionCipher`. */
export interface SessionCipher {
  readonly role: SessionRole;
  readonly sessionId: Uint8Array;
  /** Largest plaintext `seal` takes. */
  readonly maxPlaintextBytes: number;
  /**
   * Encrypts one packet. Throws `RangeError` for an oversized plaintext, `SessionClosedError` after
   * `close()`, `SessionExhaustedError` when no epoch is left.
   */
  seal(plaintext: Uint8Array, aad?: Uint8Array): Uint8Array;
  /** Verifies and decrypts one packet. Never throws; every refusal is counted. */
  open(packet: Uint8Array, aad?: Uint8Array): OpenResult;
  /** Makes the next sent packet start a new epoch (no effect while the current one is unused). */
  rekey(): void;
  /** Wipes the keys. `seal` throws afterwards and `open` answers `closed`. */
  close(): void;
  readonly closed: boolean;
  /** The (epoch, seq) the next sent packet will carry. */
  readonly sendPosition: { readonly epoch: number; readonly seq: number };
  /** A snapshot of the counters. */
  readonly stats: CipherStats;
}

/**
 * The slot of the next packet: `sent` packets have already gone out in `epoch`. Either the next
 * `seq` in this epoch, or the first of the next epoch once `rekeyAfter` is reached, or `exhausted`
 * when there is no next epoch. Pure, so the boundaries are tested without sending 2²⁴ packets.
 */
export function sendSlot(epoch: number, sent: number, rekeyAfter: number): { readonly epoch: number; readonly seq: number } | 'exhausted' {
  if (sent < rekeyAfter) return { epoch, seq: sent };
  if (epoch >= MAX_EPOCH) return 'exhausted';
  return { epoch: epoch + 1, seq: 0 };
}

/**
 * A sliding replay window over one epoch's `seq` numbers: a ring bitmap of `size` bits below the
 * highest accepted number.
 */
export class ReplayWindow {
  readonly size: number;
  readonly #bits: Uint32Array;
  #top = -1;

  constructor(size: number = REPLAY_WINDOW_PACKETS) {
    if (!Number.isInteger(size) || size < 64 || size > 8192 || size % 32 !== 0) throw new RangeError('a replay window is a multiple of 32 from 64 to 8192');
    this.size = size;
    this.#bits = new Uint32Array(size / 32);
  }

  /** The highest accepted number, or -1. */
  get top(): number {
    return this.#top;
  }

  /** Whether `seq` could still be accepted. Changes nothing. */
  check(seq: number): 'fresh' | 'replay' | 'old' {
    if (seq > this.#top) return 'fresh';
    if (this.#top - seq >= this.size) return 'old';
    const slot = seq % this.size;
    return (this.#bits[slot >>> 5]! & (1 << (slot & 31))) !== 0 ? 'replay' : 'fresh';
  }

  /** Records `seq` as accepted. Call only after `check` said `fresh` and the packet authenticated. */
  accept(seq: number): void {
    if (seq > this.#top) {
      const gap = seq - this.#top;
      if (gap >= this.size) this.#bits.fill(0);
      else {
        for (let s = this.#top + 1; s < seq; s++) {
          const slot = s % this.size;
          this.#bits[slot >>> 5]! &= ~(1 << (slot & 31));
        }
      }
      this.#top = seq;
    }
    const slot = seq % this.size;
    this.#bits[slot >>> 5]! |= 1 << (slot & 31);
  }
}

interface EpochKeys {
  readonly epoch: number;
  readonly key: Uint8Array;
  readonly iv: Uint8Array;
  /** The chain secret of the next epoch. */
  readonly next: Uint8Array;
}

/** The keys of `epoch` from its chain secret (which the caller wipes). */
function deriveEpoch(secret: Uint8Array, epoch: number): EpochKeys {
  return { epoch, key: hkdfExpand(secret, LABEL_KEY, KEY_BYTES), iv: hkdfExpand(secret, LABEL_IV, NONCE_BYTES), next: hkdfExpand(secret, LABEL_NEXT, KEY_BYTES) };
}

function wipeEpoch(keys: EpochKeys): void {
  wipe(keys.key);
  wipe(keys.iv);
  wipe(keys.next);
}

function nonceFor(keys: EpochKeys, seq: number): Uint8Array {
  const nonce = keys.iv.slice();
  const counter = new Uint8Array(8);
  writeU32(counter, 0, keys.epoch);
  writeU32(counter, 4, seq);
  for (let i = 0; i < 8; i++) nonce[4 + i]! ^= counter[i]!;
  return nonce;
}

interface ReceiveEpoch {
  readonly keys: EpochKeys;
  readonly window: ReplayWindow;
}

function integerOption(value: number | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

/**
 * The cipher for one session. Takes the secrets out of `secrets` (see `takeTrafficSecrets`): the
 * same `SessionSecrets` cannot key a second cipher.
 */
export function createSessionCipher(secrets: SessionSecrets, options: SessionCipherOptions = {}): SessionCipher {
  const rekeyAfter = integerOption(options.rekeyAfterPackets, REKEY_AFTER_PACKETS, 1, REKEY_AFTER_PACKETS_MAX, 'rekeyAfterPackets');
  const windowSize = options.replayWindow ?? REPLAY_WINDOW_PACKETS;
  const maxSealed = integerOption(options.maxSealedBytes, MAX_SEALED_BYTES, SEAL_OVERHEAD_BYTES, 65_507, 'maxSealedBytes');
  const firstEpoch = integerOption(options.firstEpoch, 0, 0, MAX_EPOCH, 'firstEpoch');
  // Validates the window size before the secrets are taken.
  const firstWindow = new ReplayWindow(windowSize);

  const traffic = takeTrafficSecrets(secrets);
  let send = deriveEpoch(traffic.send, firstEpoch);
  let sent = 0;
  let rekeyRequested = false;
  let current: ReceiveEpoch = { keys: deriveEpoch(traffic.receive, firstEpoch), window: firstWindow };
  let previous: ReceiveEpoch | undefined;
  /** Keys of epochs after `current`, derived the first time a packet claims one. Index 0 is current + 1. */
  let ahead: EpochKeys[] = [];
  wipe(traffic.send);
  wipe(traffic.receive);

  let closed = false;
  let sealedCount = 0;
  let openedCount = 0;
  let rekeysSent = 0;
  let rekeysReceived = 0;
  const rejected: Record<OpenRejectReason, number> = { malformed: 0, auth: 0, replay: 0, old: 0, epoch: 0, closed: 0 };

  const reject = (reason: OpenRejectReason): OpenResult => {
    rejected[reason]++;
    return { ok: false, reason };
  };

  /** The keys of `epoch`, an epoch after the current one, deriving and caching what is missing. */
  const keysAhead = (epoch: number): EpochKeys => {
    const index = epoch - current.keys.epoch - 1;
    while (ahead.length <= index) {
      const from = ahead.length === 0 ? current.keys : ahead[ahead.length - 1]!;
      ahead.push(deriveEpoch(from.next, from.epoch + 1));
    }
    return ahead[index]!;
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    wipeEpoch(send);
    wipeEpoch(current.keys);
    if (previous !== undefined) wipeEpoch(previous.keys);
    for (const keys of ahead) wipeEpoch(keys);
    ahead = [];
    previous = undefined;
  };

  /** Where the next packet goes: a requested rekey counts as a used-up epoch once the epoch has sent anything. */
  const nextSlot = (): ReturnType<typeof sendSlot> => sendSlot(send.epoch, rekeyRequested && sent > 0 ? rekeyAfter : sent, rekeyAfter);

  return {
    role: secrets.role,
    sessionId: secrets.sessionId,
    maxPlaintextBytes: maxSealed - SEAL_OVERHEAD_BYTES,

    seal(plaintext, aad = NO_AAD) {
      if (closed) throw new SessionClosedError();
      if (plaintext.length > maxSealed - SEAL_OVERHEAD_BYTES) throw new RangeError(`a packet holds at most ${maxSealed - SEAL_OVERHEAD_BYTES} bytes`);
      const slot = nextSlot();
      if (slot === 'exhausted') {
        close();
        throw new SessionExhaustedError();
      }
      if (slot.epoch !== send.epoch) {
        const before = send;
        send = deriveEpoch(before.next, slot.epoch);
        wipeEpoch(before);
        sent = 0;
        rekeysSent++;
      }
      rekeyRequested = false;
      // Claim the counter before encrypting: whatever happens next, this (epoch, seq) is spent.
      const seq = sent++;
      const header = new Uint8Array(SEAL_HEADER_BYTES);
      writeU32(header, 0, send.epoch);
      writeU32(header, 4, seq);
      const body = aesGcmSeal(send.key, nonceFor(send, seq), plaintext, aad.length === 0 ? header : concatBytes(header, aad));
      sealedCount++;
      return concatBytes(header, body);
    },

    open(packet, aad = NO_AAD) {
      if (closed) return reject('closed');
      if (packet.length < SEAL_OVERHEAD_BYTES || packet.length > maxSealed) return reject('malformed');
      const epoch = readU32(packet, 0);
      const seq = readU32(packet, 4);

      let target: ReceiveEpoch;
      let advancing = false;
      if (epoch === current.keys.epoch) target = current;
      else if (previous !== undefined && epoch === previous.keys.epoch) target = previous;
      else if (epoch > current.keys.epoch && epoch - current.keys.epoch <= MAX_EPOCH_SKIP) {
        target = { keys: keysAhead(epoch), window: new ReplayWindow(windowSize) };
        advancing = true;
      } else return reject('epoch');

      const seen = target.window.check(seq);
      if (seen !== 'fresh') return reject(seen);

      const header = packet.subarray(0, SEAL_HEADER_BYTES);
      const plaintext = aesGcmOpen(target.keys.key, nonceFor(target.keys, seq), packet.subarray(SEAL_HEADER_BYTES), aad.length === 0 ? header : concatBytes(header, aad));
      if (plaintext === null) return reject('auth');

      if (advancing) {
        // The packet proved the peer holds the later epoch's keys: follow it.
        if (previous !== undefined) wipeEpoch(previous.keys);
        for (const other of ahead) if (other !== target.keys) wipeEpoch(other);
        // The retired epoch keeps its key and window for stragglers, but not the way forward.
        wipe(current.keys.next);
        previous = current;
        current = target;
        ahead = [];
        rekeysReceived++;
      }
      target.window.accept(seq);
      openedCount++;
      return { ok: true, plaintext, epoch, seq };
    },

    rekey() {
      if (!closed) rekeyRequested = true;
    },

    close,

    get closed() {
      return closed;
    },

    get sendPosition() {
      const slot = nextSlot();
      return slot === 'exhausted' ? { epoch: send.epoch, seq: sent } : slot;
    },

    get stats(): CipherStats {
      const copy = { ...rejected };
      return Object.freeze({
        sealed: sealedCount,
        opened: openedCount,
        rejected: Object.freeze(copy),
        rejectedTotal: copy.malformed + copy.auth + copy.replay + copy.old + copy.epoch + copy.closed,
        rekeysSent,
        rekeysReceived,
      });
    },
  };
}
