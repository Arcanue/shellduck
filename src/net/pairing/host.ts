/**
 * The host side of pairing: the computer that shows a code and waits for a friend to type it.
 *
 * A pure state machine: bytes in, bytes out, the time passed in by the caller. It opens no socket
 * and keeps no timer. The caller carries the messages (messages.ts lists them) and adds the peer of
 * a `paired` step to the friends list.
 *
 * What it enforces:
 *
 * - **A code expires**: `codeTtlMs` after `offer` (5 minutes) it stops starting attempts.
 * - **A code is single use**: the first pairing that completes consumes it. Making a new offer or
 *   calling `cancel` also ends the old code and every attempt in flight.
 * - **A code allows few tries**: `attemptsPerCode` (5) different hellos, enough for typing mistakes
 *   and lost packets. Each hello is one guess at the code (pake.ts), so one code gives an attacker
 *   at most 5 chances in 2³⁰.
 * - **Tries are limited across codes too**: `attemptsPerWindow` (20) in any `windowMs` (10 minutes),
 *   so making new codes over and over does not give more guesses. A pairing that succeeds gives its
 *   try back. While the limit is reached `offer` refuses and `status` says until when.
 * - **Work is bounded**: at most `hellosPerSecond` (20) hellos are processed each second, at most
 *   `attemptsPerCode` attempts are held, and every message has one fixed length.
 *
 * **A hello always gets a reply of the same shape.** When there is no code, or it expired, was used,
 * ran out of tries, or the limit is reached, the reply is a decoy: the very same computation with an
 * unguessable secret in place of the code. To the sender a decoy is exactly what a wrong code looks
 * like (a reply whose box does not open), so someone trying codes cannot tell "wrong" from
 * "expired", "already used" or "slow down", and cannot tell whether a code is on offer.
 *
 * **The same hello always gets the same bytes.** The host's share is derived from the hello with a
 * key only this object has, and the host remembers what it decided for a hello: one answered for
 * real keeps its code (the last `REMEMBERED_REAL_HELLOS`), one answered with a decoy stays a decoy
 * (the last `REMEMBERED_DECOY_HELLOS`). So sending an old hello again later, to see whether the
 * answer changed when the code expired or a new one was made, shows nothing; and a repeated hello
 * is never another try. Every hello, new or repeated, real or decoy, goes through the same
 * computation, which makes their timing alike in practice, though nothing here is guaranteed to be
 * constant time. What is left: someone who floods the host with thousands of hellos can push an
 * old decoy out of memory and so notice that a code went live. They still learn nothing about
 * whether a guess was right or why an earlier one failed.
 *
 * A confirm that does not open is dropped and counted and the attempt stays alive, so a third party
 * cannot cancel a pairing by sending rubbish with the right attempt id.
 *
 * The code comes out of `PairingOffer.code()` and `display()` and nowhere else: printing or
 * serialising an offer, a status, a step or the host never shows it. Do not log what they return.
 */

import { bytesEqual, toHex, utf8, wipe } from '../crypto/bytes.js';
import { CryptoError, hkdfExpand, hmacSha256, sha256, systemRandom, type RandomSource } from '../crypto/primitives.js';
import { classifyNetMessage } from '../crypto/protocol.js';
import type { SessionSecrets } from '../crypto/secrets.js';
import { formatPairingCode, generatePairingCode } from './code.js';
import { createAttemptLimiter, createFloodGate } from './limiter.js';
import {
  derivePairingKeys,
  encodeDone,
  encodeReply,
  extendTranscript,
  openCard,
  pairingLinkSecrets,
  parseConfirm,
  parseHello,
  sealCard,
  sealDone,
  wipeKeys,
  type CardProblem,
  type PairedPeer,
  type PairingIdentity,
  type PairingKeys,
} from './messages.js';
import { pakeGenerator, pakeSecret, pakeShare } from './pake.js';

/** How long a code works. */
export const PAIRING_CODE_TTL_MS = 5 * 60_000;
/** Different hellos one code answers for real. */
export const PAIRING_ATTEMPTS_PER_CODE = 5;
/** Attempts allowed in any window, over all codes. */
export const PAIRING_ATTEMPTS_PER_WINDOW = 20;
/** The window of `PAIRING_ATTEMPTS_PER_WINDOW`. */
export const PAIRING_WINDOW_MS = 10 * 60_000;
/** How long an attempt may take from its hello to its confirm. */
export const PAIRING_ATTEMPT_TTL_MS = 30_000;
/** Hellos processed each second. */
export const PAIRING_HELLOS_PER_SECOND = 20;
/** How long a repeated confirm of a finished pairing is still answered with its done. */
export const PAIRING_DONE_MEMORY_MS = 60_000;

/** Hellos answered for real whose code is remembered, so that they get the same reply again. */
export const REMEMBERED_REAL_HELLOS = 64;
/** Hellos answered with a decoy that stay decoys. About seven minutes of the heaviest flood. */
export const REMEMBERED_DECOY_HELLOS = 8192;

const REPLY_LABEL = utf8('ducky/pair/v1 host reply');
const DECOY_SECRET_LABEL = utf8('decoy secret');
const SCALAR_LABEL = utf8('scalar');

/**
 * A code on offer. The code is handed out only by calling `code()` or `display()`: it is not a
 * property and not a getter, so no way of printing an offer (a log line, `JSON.stringify`,
 * `util.inspect` with any options) shows it.
 */
export class PairingOffer {
  readonly #code: string;
  /** Epoch ms when the code stops starting attempts. */
  readonly expiresAt: number;

  constructor(code: string, expiresAt: number) {
    this.#code = code;
    this.expiresAt = expiresAt;
  }

  /** The canonical code: "7K2M9Q". Secret until it expires. */
  code(): string {
    return this.#code;
  }

  /** The code as shown to the player: "7K2-M9Q". */
  display(): string {
    return formatPairingCode(this.#code);
  }
}

/** Options of `createPairingHost`. */
export interface PairingHostOptions {
  readonly identity: PairingIdentity;
  /** This install's display name, sent to the friend inside the sealed card. */
  readonly name: string;
  /** Random bytes (default the system CSPRNG). */
  readonly random?: RandomSource;
  readonly codeTtlMs?: number;
  readonly attemptsPerCode?: number;
  readonly attemptsPerWindow?: number;
  readonly windowMs?: number;
  readonly attemptTtlMs?: number;
  readonly hellosPerSecond?: number;
}

/** Where the host is. */
export type PairingHostState =
  /** No code has been offered, or it was cancelled. */
  | 'idle'
  /** A code is on offer and can start attempts. */
  | 'offering'
  /** The code ran out of time. */
  | 'expired'
  /** The code paired someone. */
  | 'used'
  /** The code ran out of tries. */
  | 'spent'
  /** Too many tries lately: no code starts attempts until `pausedUntil`. */
  | 'paused';

/** What the pairing screen shows. Holds no secret. */
export interface PairingHostStatus {
  readonly state: PairingHostState;
  /** While offering: when the code stops working. */
  readonly expiresAt?: number;
  /** While offering: hellos the code still answers. */
  readonly attemptsLeft?: number;
  /** While paused: when codes work again. */
  readonly pausedUntil?: number;
  /** One line for the player. */
  readonly text: string;
}

/** Why the host dropped a message. For counters and the doctor, never for the peer. */
export type PairingHostIgnore =
  /** Not a pairing message for a host. */
  | 'not-ours'
  /** Wrong length, suite or padding. */
  | 'malformed'
  /** More hellos this second than the host processes. */
  | 'flood'
  /** The share is a small-order point. */
  | 'low-order'
  /** A confirm for an attempt this host does not hold. */
  | 'unknown-attempt'
  /** A confirm that came after its attempt's time ran out. */
  | 'expired'
  /** A confirm whose box did not open. */
  | 'bad-confirm'
  /** A confirm from someone who knows the code but presents an unusable identity. */
  | 'bad-card'
  | 'bad-signature'
  /** A confirm from this install itself. */
  | 'self'
  | 'closed';

/** What the host does with one incoming message. */
export type PairingHostStep =
  /** Send this back to the hello's sender. Says nothing about whether the code was right. */
  | { readonly kind: 'reply'; readonly send: Uint8Array }
  /**
   * Paired: send `send`, and add `peer` to the friends list. The code is used up. `secrets` key the
   * packet cipher of the connection that carried the pairing (./link.ts uses them), once.
   */
  | { readonly kind: 'paired'; readonly send: Uint8Array; readonly peer: PairedPeer; readonly secrets: SessionSecrets }
  /** A repeat of the confirm that paired: send the same done again. */
  | { readonly kind: 'resend'; readonly send: Uint8Array }
  | { readonly kind: 'ignored'; readonly why: PairingHostIgnore };

/** Counters. Local diagnostics only: `decoys` in particular must never be shown to a peer. */
export interface PairingHostStats {
  /** Well-formed hellos processed. */
  readonly hellos: number;
  /** Hellos that started a real attempt. */
  readonly attempts: number;
  /** Hellos answered with a decoy. */
  readonly decoys: number;
  /** Repeated hellos answered from memory. */
  readonly repeats: number;
  /** Pairings completed. */
  readonly paired: number;
  /** Messages dropped, by reason. */
  readonly ignored: Readonly<Partial<Record<PairingHostIgnore, number>>>;
}

/** The host side of pairing. */
export interface PairingHost {
  /**
   * Makes a new code, ending any earlier one. Refuses while too many attempts were made lately
   * (the player is told until when); a code made then would only answer with decoys.
   */
  offer(now: number): { readonly ok: true; readonly offer: PairingOffer } | { readonly ok: false; readonly reason: 'paused'; readonly until: number; readonly text: string };
  /** Ends the code on offer and every attempt in flight. */
  cancel(): void;
  status(now: number): PairingHostStatus;
  /** Handles one message. Never throws on any input. */
  receive(message: Uint8Array, now: number): PairingHostStep;
  readonly stats: PairingHostStats;
  /** Wipes every key. The host answers nothing afterwards. */
  close(): void;
}

interface Attempt {
  /** The attempt id, hex. Several attempts may share one: each hello is its own attempt. */
  readonly sid: string;
  readonly keys: PairingKeys;
  /** TH2: the transcript after the host's box. */
  readonly transcript: Uint8Array;
  readonly startedAt: number;
  /** The attempt's entry in the window limiter. */
  readonly token: number;
}

function positive(value: number | undefined, fallback: number, what: string): number {
  const v = value ?? fallback;
  if (!Number.isFinite(v) || v <= 0) throw new RangeError(`${what} must be a positive number`);
  return v;
}

function pausedText(until: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((until - now) / 60_000));
  return `Too many wrong tries. Pairing is paused for ${minutes} more minute${minutes === 1 ? '' : 's'}.`;
}

/** The host side of pairing for this install. */
export function createPairingHost(options: PairingHostOptions): PairingHost {
  const { identity, name } = options;
  const random = options.random ?? systemRandom;
  const codeTtlMs = positive(options.codeTtlMs, PAIRING_CODE_TTL_MS, 'the code lifetime');
  const attemptsPerCode = positive(options.attemptsPerCode, PAIRING_ATTEMPTS_PER_CODE, 'the attempts per code');
  const attemptTtlMs = positive(options.attemptTtlMs, PAIRING_ATTEMPT_TTL_MS, 'the attempt lifetime');
  const limiter = createAttemptLimiter({ max: options.attemptsPerWindow ?? PAIRING_ATTEMPTS_PER_WINDOW, windowMs: options.windowMs ?? PAIRING_WINDOW_MS });
  const flood = createFloodGate(options.hellosPerSecond ?? PAIRING_HELLOS_PER_SECOND);
  /** Keys the host's share and the decoy secret of every reply; never leaves this closure. */
  const replyKey = random(32);

  let current: { readonly offer: PairingOffer; attempts: number } | null = null;
  let ended: 'none' | 'used' = 'none';
  /** Attempts in flight, by the hash of their hello (hex). At most `attemptsPerCode`. */
  const pending = new Map<string, Attempt>();
  /** Hellos answered for real (hash hex → the code used), oldest first. */
  const realHellos = new Map<string, string>();
  /** Hellos answered with a decoy (hash hex), oldest first. */
  const decoyHellos = new Set<string>();
  let finished: { readonly sid: string; readonly confirmHash: Uint8Array; readonly done: Uint8Array; readonly at: number } | null = null;
  let closed = false;

  const counts = { hellos: 0, attempts: 0, decoys: 0, repeats: 0, paired: 0 };
  const ignoredCounts: Partial<Record<PairingHostIgnore, number>> = {};
  const ignore = (why: PairingHostIgnore): PairingHostStep => {
    ignoredCounts[why] = (ignoredCounts[why] ?? 0) + 1;
    return { kind: 'ignored', why };
  };

  const drop = (hello: string): void => {
    const attempt = pending.get(hello);
    if (attempt === undefined) return;
    wipeKeys(attempt.keys);
    pending.delete(hello);
  };
  const dropAll = (): void => {
    for (const hello of [...pending.keys()]) drop(hello);
  };
  const stale = (attempt: Attempt, now: number): boolean => now - attempt.startedAt >= attemptTtlMs || now < attempt.startedAt;

  /** True when a new hello arriving now would start a real attempt. */
  const open = (now: number): boolean => current !== null && now < current.offer.expiresAt && current.attempts < attemptsPerCode && limiter.canTake(now);

  function onHello(message: Uint8Array, now: number): PairingHostStep {
    const hello = parseHello(message);
    if (hello === null) return ignore('malformed');
    if (!flood.pass(now)) return ignore('flood');
    counts.hellos++;
    for (const [started, attempt] of [...pending]) if (stale(attempt, now)) drop(started);

    const helloHash = sha256(message);
    const id = toHex(helloHash);
    // What this hello is answered with was decided the first time it came, and stays decided:
    // the code it was answered with, or a decoy. A new hello starts a real attempt only when a
    // code is live, has tries left, and the window allows one.
    const remembered = realHellos.get(id);
    const real = remembered === undefined && !decoyHellos.has(id) && open(now);
    const seed = hmacSha256(replyKey, REPLY_LABEL, helloHash);
    const decoySecret = toHex(hkdfExpand(seed, DECOY_SECRET_LABEL, 32));
    const scalar = hkdfExpand(seed, SCALAR_LABEL, 32);
    wipe(seed);
    const secret = remembered ?? (real ? current!.offer.code() : decoySecret);

    // One computation for every hello, whatever was decided above.
    let share: Uint8Array;
    let shared: Uint8Array;
    try {
      share = pakeShare(scalar, pakeGenerator(secret, hello.sid));
      shared = pakeSecret(scalar, hello.share);
    } catch (error) {
      if (error instanceof CryptoError) return ignore('low-order');
      throw error;
    } finally {
      wipe(scalar);
    }
    const keys = derivePairingKeys(message, hello.sid, share, shared);
    const box = sealCard('host', keys.hostKey, keys.transcript, identity, name);
    const reply = encodeReply(hello.sid, share, box);

    const token = real ? limiter.take(now) : null;
    if (real && token !== null && current !== null) {
      current.attempts++;
      counts.attempts++;
      pending.set(id, { sid: toHex(hello.sid), keys, transcript: extendTranscript(keys.transcript, box), startedAt: now, token });
      realHellos.set(id, secret);
      if (realHellos.size > REMEMBERED_REAL_HELLOS) realHellos.delete(realHellos.keys().next().value as string);
      return { kind: 'reply', send: reply };
    }
    // A repeat of a real hello (its attempt, if still alive, already holds these keys) or a decoy.
    wipeKeys(keys);
    if (remembered !== undefined) counts.repeats++;
    else {
      counts.decoys++;
      decoyHellos.add(id);
      if (decoyHellos.size > REMEMBERED_DECOY_HELLOS) decoyHellos.delete(decoyHellos.values().next().value as string);
    }
    return { kind: 'reply', send: reply };
  }

  function onConfirm(message: Uint8Array, now: number): PairingHostStep {
    const confirm = parseConfirm(message);
    if (confirm === null) return ignore('malformed');
    const sid = toHex(confirm.sid);
    const candidates = [...pending].filter(([, attempt]) => attempt.sid === sid);
    if (candidates.length === 0) {
      if (finished !== null && finished.sid === sid && now - finished.at < PAIRING_DONE_MEMORY_MS && bytesEqual(finished.confirmHash, sha256(message))) {
        return { kind: 'resend', send: finished.done.slice() };
      }
      return ignore('unknown-attempt');
    }
    let sawLive = false;
    for (const [hello, attempt] of candidates) {
      if (stale(attempt, now)) {
        drop(hello);
        continue;
      }
      sawLive = true;
      const peer = openCard('joiner', attempt.keys.joinerKey, attempt.transcript, confirm.box, identity.publicKey);
      // A box that does not open may be anyone's rubbish, or belong to another attempt with the
      // same id: this attempt stays.
      if (peer === 'no-match') continue;
      if (typeof peer === 'string') {
        // It opened, so it came from someone who knows the code, and is still unusable: this
        // attempt is over.
        const problem: CardProblem = peer;
        drop(hello);
        return ignore(problem);
      }

      const afterJoiner = extendTranscript(attempt.transcript, confirm.box);
      const done = encodeDone(confirm.sid, sealDone(attempt.keys.doneKey, afterJoiner));
      const secrets = pairingLinkSecrets('host', attempt.keys.linkKey, afterJoiner);
      limiter.refund(attempt.token);
      finished = { sid, confirmHash: sha256(message), done, at: now };
      // Single use: the code is gone, and so is every other attempt made with it.
      current = null;
      ended = 'used';
      dropAll();
      counts.paired++;
      return { kind: 'paired', send: done.slice(), peer, secrets };
    }
    return ignore(sawLive ? 'bad-confirm' : 'expired');
  }

  return {
    offer(now) {
      if (closed) throw new Error('this pairing host is closed');
      if (!limiter.canTake(now)) {
        const until = limiter.freeAt(now);
        return { ok: false, reason: 'paused', until, text: pausedText(until, now) };
      }
      dropAll();
      const made = new PairingOffer(generatePairingCode(random), now + codeTtlMs);
      current = { offer: made, attempts: 0 };
      ended = 'none';
      return { ok: true, offer: made };
    },

    cancel() {
      dropAll();
      current = null;
      ended = 'none';
    },

    status(now) {
      if (current === null && ended === 'used') return { state: 'used', text: 'Paired. That code is used up.' };
      // Paused comes before the state of the code: while it lasts, a new code would not help.
      if (!limiter.canTake(now)) {
        const pausedUntil = limiter.freeAt(now);
        return { state: 'paused', pausedUntil, text: pausedText(pausedUntil, now) };
      }
      if (current === null) return { state: 'idle', text: 'No pairing code is active.' };
      if (now >= current.offer.expiresAt) return { state: 'expired', text: 'That code ran out of time. Make a new one.' };
      if (current.attempts >= attemptsPerCode) return { state: 'spent', text: 'Too many tries with that code. Make a new one.' };
      return { state: 'offering', expiresAt: current.offer.expiresAt, attemptsLeft: attemptsPerCode - current.attempts, text: 'Waiting for your friend to type the code.' };
    },

    receive(message, now) {
      if (closed) return ignore('closed');
      try {
        const kind = classifyNetMessage(message)?.kind;
        if (kind === 'pair-hello') return onHello(message, now);
        if (kind === 'pair-confirm') return onConfirm(message, now);
        return ignore('not-ours');
      } catch {
        // Nothing a stranger sends may throw out of here.
        return ignore('malformed');
      }
    },

    get stats(): PairingHostStats {
      return { ...counts, ignored: { ...ignoredCounts } };
    },

    close() {
      closed = true;
      dropAll();
      current = null;
      finished = null;
      realHellos.clear();
      decoyHellos.clear();
      wipe(replyKey);
    },
  };
}
