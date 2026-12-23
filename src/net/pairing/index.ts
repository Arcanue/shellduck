/**
 * Pairing: how two installs on the same network become friends, with a six-symbol code that one
 * person reads to the other.
 *
 * - `code.ts`      the code: 30 bits as six Crockford symbols ("7K2-M9Q").
 * - `pake.ts`      the key exchange keyed by the code, and exactly what it does and does not stop.
 * - `messages.ts`  the four messages, the keys and the sealed identity cards.
 * - `host.ts`      the side that shows the code: expiry, single use, attempt limits, decoy replies.
 * - `joiner.ts`    the side that types the code.
 * - `limiter.ts`   the sliding-window and flood limits, on the caller's clock.
 * - `link.ts`      both sides as drivers for the transport's handshake seam.
 *
 * ```
 * const host = createPairingHost({ identity, name });
 * const made = host.offer(now);                         // show made.offer.display() to the player
 * const started = createPairingJoiner({ identity, name, code: typed, now });
 * // carry started.joiner.hello to the host, then every `send` of each step back and forth:
 * //   host.receive(bytes, now) → reply → joiner.receive → confirm → host.receive → paired → joiner.receive → paired
 * // each side then calls friends.add({ publicKey: step.peer.publicKey, name: step.peer.name }, now)
 * ```
 *
 * The result of a pairing is one pinned public key on each side and nothing else: no session key
 * outlives it. Sessions between friends are opened afterwards with `src/net/crypto/handshake.ts`.
 *
 * What pairing protects against, and what it does not, is written once for the whole of
 * `src/net/{crypto,identity,pairing}` in the header of `src/net/crypto/index.ts`.
 */

export { formatPairingCode, generatePairingCode, normalizePairingCode, PAIRING_CODE_BITS, PAIRING_CODE_SYMBOLS } from './code.js';
export {
  createPairingHost,
  PAIRING_ATTEMPT_TTL_MS,
  PAIRING_ATTEMPTS_PER_CODE,
  PAIRING_ATTEMPTS_PER_WINDOW,
  PAIRING_CODE_TTL_MS,
  PAIRING_DONE_MEMORY_MS,
  PAIRING_HELLOS_PER_SECOND,
  PAIRING_WINDOW_MS,
  PairingOffer,
  REMEMBERED_DECOY_HELLOS,
  REMEMBERED_REAL_HELLOS,
  type PairingHost,
  type PairingHostIgnore,
  type PairingHostOptions,
  type PairingHostState,
  type PairingHostStats,
  type PairingHostStatus,
  type PairingHostStep,
} from './host.js';
export {
  createPairingJoiner,
  PAIRING_JOIN_TIMEOUT_MS,
  PAIRING_MISMATCH_LIMIT,
  PAIRING_REPLY_GRACE_MS,
  pairingFailure,
  type PairingFailure,
  type PairingFailureReason,
  type PairingJoiner,
  type PairingJoinerCheck,
  type PairingJoinerIgnore,
  type PairingJoinerOptions,
  type PairingJoinerState,
  type PairingJoinerStep,
} from './joiner.js';
export { createAttemptLimiter, createFloodGate, type AttemptLimiter, type FloodGate } from './limiter.js';
export { PAIRING_FAIL_BYTE, pairingHostDriver, pairingJoinerDriver, responderDriver, type PairedLink } from './link.js';
export { PAIR_CONFIRM_BYTES, PAIR_DONE_BYTES, PAIR_HELLO_BYTES, PAIR_REPLY_BYTES, PAIR_SID_BYTES, type PairedPeer, type PairingIdentity } from './messages.js';
