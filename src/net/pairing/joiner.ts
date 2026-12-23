/**
 * The joiner side of pairing: the computer where the friend types the code.
 *
 * A pure state machine like host.ts: bytes in, bytes out, the caller's clock. One joiner is one
 * attempt with one code; to try again, make a new one.
 *
 * ```
 * waiting-reply ──reply whose box opens──► waiting-done ──done──► paired
 *       │                                       │
 *       └── time is up, or giveUp ──► failed ◄──┘
 * ```
 *
 * - The caller sends `hello` and repeats it until a step other than `ignored` comes back, then
 *   sends the `confirm` and repeats that until `paired` (a transport with its own resend does both).
 * - **A failure never says more than the joiner can know.** A reply whose box does not open means
 *   the code this player typed is not a code that host accepts right now: mistyped, expired, used
 *   already, out of tries, or the host is not offering one. The host answers all of those the same
 *   way on purpose (host.ts), so there is one message for them: "That code did not work."
 * - **A reply that does not open does not end the attempt at once.** Anyone on the network can send
 *   a fake reply with the right attempt id; ending on the first one would let them stop every
 *   pairing with one packet. The joiner notes the mismatch, keeps listening for a reply that does
 *   open, and fails with `no-match` when `replyGraceMs` has passed (or after a few such replies).
 *   A caller with a trusted, ordered channel can call `giveUp` straight away instead.
 * - The peer of `paired` is ready for `FriendsStore.add`. The joiner reports it only after the
 *   host's done, so both sides add each other or, if the last message is lost for good, the joiner
 *   says so (`unconfirmed`) and the two pair again.
 */

import { bytesEqual, wipe } from '../crypto/bytes.js';
import { CryptoError, systemRandom, type RandomSource } from '../crypto/primitives.js';
import { classifyNetMessage } from '../crypto/protocol.js';
import type { SessionSecrets } from '../crypto/secrets.js';
import { normalizePairingCode } from './code.js';
import {
  derivePairingKeys,
  encodeConfirm,
  encodeHello,
  extendTranscript,
  openCard,
  openDone,
  PAIR_SID_BYTES,
  pairingLinkSecrets,
  parseDone,
  parseReply,
  sealCard,
  wipeKeys,
  type PairedPeer,
  type PairingIdentity,
} from './messages.js';
import { pakeGenerator, pakeSecret, pakeShare } from './pake.js';

/** How long one attempt may take, start to finish. */
export const PAIRING_JOIN_TIMEOUT_MS = 20_000;
/** How long the joiner keeps listening after a reply that did not open. */
export const PAIRING_REPLY_GRACE_MS = 1_500;
/** Replies that do not open before the joiner stops looking at more. */
export const PAIRING_MISMATCH_LIMIT = 8;

/** Why an attempt failed. */
export type PairingFailureReason =
  /** What was typed cannot be a code. */
  | 'bad-code'
  /** The code is not one the host accepts right now. */
  | 'no-match'
  /** Nothing came back. */
  | 'no-answer'
  /** The host's last message never arrived. */
  | 'unconfirmed'
  /** The code belongs to this very install. */
  | 'self';

/** A failed attempt, with a line for the player. */
export interface PairingFailure {
  readonly reason: PairingFailureReason;
  readonly text: string;
}

const FAILURE_TEXT: Readonly<Record<PairingFailureReason, string>> = {
  'bad-code': 'A pairing code is six letters and digits, like 7K2-M9Q.',
  'no-match': 'That code did not work. Check it with your friend, or ask them for a new one.',
  'no-answer': 'No answer from that computer. Check that you are both on the same network, then try again.',
  unconfirmed: 'Pairing did not finish. Ask your friend for a new code and try again.',
  self: 'That code is from this computer. Type the code your friend sees.',
};

/** The failure for `reason`. */
export function pairingFailure(reason: PairingFailureReason): PairingFailure {
  return { reason, text: FAILURE_TEXT[reason] };
}

/** Where a joiner is. */
export type PairingJoinerState = 'waiting-reply' | 'waiting-done' | 'paired' | 'failed';

/** Why the joiner dropped a message. For counters, never for the peer. */
export type PairingJoinerIgnore =
  /** Not a pairing message for a joiner, or for another attempt. */
  | 'not-ours'
  | 'malformed'
  /** A reply whose box did not open (see the header). */
  | 'no-match'
  /** A done that is not the host's. */
  | 'bad-done'
  /** A message that does not fit the state. */
  | 'unexpected'
  /** The attempt is over. */
  | 'over';

/** What `check` reports: a step, where `paired` carries the peer but no secrets. */
export type PairingJoinerCheck = Exclude<PairingJoinerStep, { readonly kind: 'paired' }> | { readonly kind: 'paired'; readonly peer: PairedPeer };

/** What the joiner does with one incoming message, or with the passing of time. */
export type PairingJoinerStep =
  /** The host knows the code: send the confirm (and repeat it until `paired`). */
  | { readonly kind: 'confirm'; readonly send: Uint8Array }
  /**
   * Paired: add `peer` to the friends list. `secrets` key the packet cipher of the connection that
   * carried the pairing (./link.ts uses them), once.
   */
  | { readonly kind: 'paired'; readonly peer: PairedPeer; readonly secrets: SessionSecrets }
  /** A repeat of the reply already accepted: send the confirm again. */
  | { readonly kind: 'resend'; readonly send: Uint8Array }
  | { readonly kind: 'failed'; readonly failure: PairingFailure }
  | { readonly kind: 'ignored'; readonly why: PairingJoinerIgnore }
  /** From `check`: nothing to do yet. */
  | { readonly kind: 'waiting' };

/** Options of `createPairingJoiner`. */
export interface PairingJoinerOptions {
  readonly identity: PairingIdentity;
  /** This install's display name, sent to the host inside the sealed card. */
  readonly name: string;
  /** What the player typed: any case, spaces and hyphens allowed. */
  readonly code: string;
  /** The time the attempt starts. */
  readonly now: number;
  /** Random bytes (default the system CSPRNG). */
  readonly random?: RandomSource;
  readonly timeoutMs?: number;
  readonly replyGraceMs?: number;
}

/** One pairing attempt from the joiner's side. */
export interface PairingJoiner {
  /** The first message: send it to the host, and repeat it until an answer comes. */
  readonly hello: Uint8Array;
  readonly state: PairingJoinerState;
  /** The host, once `paired`. */
  readonly peer: PairedPeer | undefined;
  /** Why it failed, once `failed`. */
  readonly failure: PairingFailure | undefined;
  /** Handles one message. Never throws on any input. */
  receive(message: Uint8Array, now: number): PairingJoinerStep;
  /**
   * Call on a timer: fails the attempt when its time is up, otherwise `waiting`. After a pairing it
   * reports `paired` with the peer only: the link secrets came out of `receive`, once.
   */
  check(now: number): PairingJoinerCheck;
  /** Stops waiting now and fails with the reason that fits what was seen. */
  giveUp(): PairingFailure;
  /** Wipes every key. */
  close(): void;
}

/**
 * Starts a pairing attempt with the code the player typed. Refuses text that cannot be a code
 * before anything is sent.
 */
export function createPairingJoiner(options: PairingJoinerOptions): { readonly ok: true; readonly joiner: PairingJoiner } | { readonly ok: false; readonly failure: PairingFailure } {
  const code = normalizePairingCode(options.code);
  if (code === null) return { ok: false, failure: pairingFailure('bad-code') };
  const { identity, name } = options;
  const random = options.random ?? systemRandom;
  const timeoutMs = options.timeoutMs ?? PAIRING_JOIN_TIMEOUT_MS;
  const replyGraceMs = options.replyGraceMs ?? PAIRING_REPLY_GRACE_MS;
  const startedAt = options.now;

  const sid = random(PAIR_SID_BYTES);
  const scalar = random(32);
  const hello = encodeHello(sid, pakeShare(scalar, pakeGenerator(code, sid)));

  let state: PairingJoinerState = 'waiting-reply';
  let failure: PairingFailure | undefined;
  let peer: PairedPeer | undefined;
  /** Set once a reply opened. */
  let accepted: { readonly reply: Uint8Array; readonly confirm: Uint8Array; readonly doneKey: Uint8Array; readonly linkKey: Uint8Array; readonly transcript: Uint8Array; readonly peer: PairedPeer } | undefined;
  let mismatches = 0;
  let firstMismatchAt: number | undefined;
  let sawSelf = false;

  const wipeAll = (): void => {
    wipe(scalar);
    if (accepted !== undefined) {
      wipe(accepted.doneKey);
      wipe(accepted.linkKey);
    }
  };
  const fail = (reason: PairingFailureReason): PairingJoinerStep => {
    state = 'failed';
    failure = pairingFailure(reason);
    wipeAll();
    return { kind: 'failed', failure };
  };
  /** The reason that fits what was seen so far. */
  const reasonNow = (): PairingFailureReason => (state === 'waiting-done' ? 'unconfirmed' : sawSelf ? 'self' : mismatches > 0 ? 'no-match' : 'no-answer');

  function onReply(message: Uint8Array, now: number): PairingJoinerStep {
    const reply = parseReply(message);
    if (reply === null) return { kind: 'ignored', why: 'malformed' };
    if (!bytesEqual(reply.sid, sid)) return { kind: 'ignored', why: 'not-ours' };
    if (state === 'waiting-done') {
      return accepted !== undefined && bytesEqual(accepted.reply, message) ? { kind: 'resend', send: accepted.confirm.slice() } : { kind: 'ignored', why: 'unexpected' };
    }

    const mismatch = (): PairingJoinerStep => {
      mismatches++;
      firstMismatchAt ??= now;
      return mismatches >= PAIRING_MISMATCH_LIMIT ? fail(reasonNow()) : { kind: 'ignored', why: 'no-match' };
    };
    let shared: Uint8Array;
    try {
      shared = pakeSecret(scalar, reply.share);
    } catch (error) {
      if (error instanceof CryptoError) return mismatch();
      throw error;
    }
    const keys = derivePairingKeys(hello, sid, reply.share, shared);
    const host = openCard('host', keys.hostKey, keys.transcript, reply.box, identity.publicKey);
    if (typeof host === 'string') {
      wipeKeys(keys);
      if (host === 'self') sawSelf = true;
      return mismatch();
    }
    const afterHost = extendTranscript(keys.transcript, reply.box);
    const box = sealCard('joiner', keys.joinerKey, afterHost, identity, name);
    const confirm = encodeConfirm(sid, box);
    accepted = { reply: message.slice(), confirm, doneKey: keys.doneKey.slice(), linkKey: keys.linkKey.slice(), transcript: extendTranscript(afterHost, box), peer: host };
    wipeKeys(keys);
    wipe(scalar);
    state = 'waiting-done';
    return { kind: 'confirm', send: confirm.slice() };
  }

  function onDone(message: Uint8Array): PairingJoinerStep {
    const done = parseDone(message);
    if (done === null) return { kind: 'ignored', why: 'malformed' };
    if (!bytesEqual(done.sid, sid)) return { kind: 'ignored', why: 'not-ours' };
    if (state !== 'waiting-done' || accepted === undefined) return { kind: 'ignored', why: 'unexpected' };
    if (!openDone(accepted.doneKey, accepted.transcript, done.box)) return { kind: 'ignored', why: 'bad-done' };
    peer = accepted.peer;
    const secrets = pairingLinkSecrets('joiner', accepted.linkKey, accepted.transcript);
    state = 'paired';
    wipeAll();
    return { kind: 'paired', peer, secrets };
  }

  const joiner: PairingJoiner = {
    hello,
    get state() {
      return state;
    },
    get peer() {
      return peer;
    },
    get failure() {
      return failure;
    },

    receive(message, now) {
      if (state === 'paired' || state === 'failed') return { kind: 'ignored', why: 'over' };
      try {
        const kind = classifyNetMessage(message)?.kind;
        if (kind === 'pair-reply') return onReply(message, now);
        if (kind === 'pair-done') return onDone(message);
        return { kind: 'ignored', why: 'not-ours' };
      } catch {
        // Nothing a stranger sends may throw out of here.
        return { kind: 'ignored', why: 'malformed' };
      }
    },

    check(now) {
      if (state === 'paired' && peer !== undefined) return { kind: 'paired', peer };
      if (state === 'failed' && failure !== undefined) return { kind: 'failed', failure };
      const timedOut = now - startedAt >= timeoutMs || now < startedAt;
      const graceOver = state === 'waiting-reply' && firstMismatchAt !== undefined && (now - firstMismatchAt >= replyGraceMs || now < firstMismatchAt);
      return timedOut || graceOver ? fail(reasonNow()) : { kind: 'waiting' };
    },

    giveUp() {
      if (state === 'failed' && failure !== undefined) return failure;
      if (state === 'paired') throw new Error('this pairing already succeeded');
      fail(reasonNow());
      return failure ?? pairingFailure('no-answer');
    },

    close() {
      if (state !== 'paired' && state !== 'failed') fail(reasonNow());
      wipeAll();
    },
  };
  return { ok: true, joiner };
}
