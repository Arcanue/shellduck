/**
 * The session handshake and the packet cipher in the shape the transport asks for.
 *
 * `src/net/transport/handshake.ts` defines a seam and knows nothing about keys: a `HandshakeDriver`
 * whose `step` is called once per handshake message, in order, and a `PacketProtector` that seals
 * and opens packet bodies with the packet's cleartext prefix as associated data. This file fills
 * both from handshake.ts and cipher.ts. The seam's types are restated here (`LinkDriver`,
 * `LinkStep`, `LinkProtector`) so that this folder does not import the transport; they are
 * structurally the same, and src/net/pairing/link.test.ts runs them through a real transport
 * endpoint to prove it.
 *
 * ```
 * // dialling a friend
 * endpoint.connect(address, { handshake: sessionInitiatorDriver({ identity, build, isFriend, expect: friend.publicKey }) });
 * // answering
 * const responder = createHandshakeResponder({ identity, build, isFriend });
 * endpoint.listen({ handshake: () => sessionResponderDriver(responder, { now }) });
 * // either end, once open: connection.peer is a FriendLink
 * ```
 *
 * How the three handshake messages map onto the seam: the initiator sends the hello, the responder
 * answers with the reply, and the initiator finishes with `done` carrying the finish message; the
 * responder is done when that arrives. From then on every data and disconnect packet goes through
 * AES-256-GCM (cipher.ts), and a packet that does not open never reaches a channel.
 *
 * A refusal travels as the transport's reject packet with one of `REFUSAL_BYTE` as its detail
 * (this folder's own refuse message is for carriers without such a packet). The dialling side
 * turns the detail back into words with `refusalFromLinkCode`. Like every refusal before the
 * handshake completes it is unauthenticated: it may tell the player why a connection failed, and
 * nothing else may depend on it.
 */

import { createSessionCipher, SEAL_OVERHEAD_BYTES, type CipherStats, type SessionCipher, type SessionCipherOptions } from './cipher.js';
import { createHandshakeInitiator, describeRefusal, type HandshakeResponder, type HandshakeResult, type InitiatorOptions, type Refusal, type RefusalCode } from './handshake.js';
import { resolveBuild, type BuildInfo, type ResolvedBuild } from './protocol.js';

/** The transport's `PacketProtector`. */
export interface LinkProtector {
  /** Bytes `seal` adds to a body. */
  readonly overhead: number;
  /** The sealed body, or undefined when the session can seal no more (the transport then closes). */
  seal(prefix: Uint8Array, body: Uint8Array): Uint8Array | undefined;
  /** The body of a sealed packet, or undefined when it is not authentic, a repeat, or damaged. */
  open(prefix: Uint8Array, sealed: Uint8Array): Uint8Array | undefined;
}

/** The transport's `HandshakeStep`. */
export type LinkStep =
  | { readonly type: 'send'; readonly payload: Uint8Array }
  | { readonly type: 'done'; readonly payload?: Uint8Array; readonly protector?: LinkProtector; readonly peer?: unknown }
  | { readonly type: 'fail'; readonly code?: number };

/** The transport's `HandshakeDriver`. */
export interface LinkDriver {
  step(message: Uint8Array | undefined): LinkStep;
}

/** What `Connection.peer` holds after a friend handshake. */
export interface FriendLink {
  readonly kind: 'friend';
  /** The friend's pinned identity key (32 bytes), proven by the handshake. */
  readonly publicKey: Uint8Array;
  /** The friend's build, as signed in the handshake. */
  readonly build: ResolvedBuild;
  /** The transport protocol version both ends agreed on. */
  readonly protocol: number;
  /** Eight public bytes naming the session. */
  readonly sessionId: Uint8Array;
  /** The packet cipher's counters: sealed, opened, and rejected by reason. */
  cipherStats(): CipherStats;
}

/** The reject detail for each refusal. */
export const REFUSAL_BYTE: Readonly<Record<RefusalCode, number>> = Object.freeze({ protocol: 1, 'sim-abi': 2, 'not-friends': 3, busy: 4 });
/** The reject detail for a handshake message that was not acceptable (damaged, forged, out of turn). */
export const LINK_FAIL_BYTE = 16;

/**
 * The refusal behind a reject detail byte, in this build's words, or undefined for a byte that is
 * not a refusal. Unauthenticated: for display only.
 */
export function refusalFromLinkCode(detail: number, build: BuildInfo): Refusal | undefined {
  for (const [code, byte] of Object.entries(REFUSAL_BYTE) as [RefusalCode, number][]) {
    if (byte === detail) return { code, text: describeRefusal(code, resolveBuild(build)) };
  }
  return undefined;
}

/** A session cipher as the transport's protector. */
export function protectorFor(cipher: SessionCipher): LinkProtector {
  return {
    overhead: SEAL_OVERHEAD_BYTES,
    seal(prefix, body) {
      try {
        return cipher.seal(body, prefix);
      } catch {
        // Closed, out of keys, or a body larger than a packet: the transport closes the connection.
        return undefined;
      }
    },
    open(prefix, sealed) {
      try {
        const opened = cipher.open(sealed, prefix);
        return opened.ok ? opened.plaintext : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

function finished(result: HandshakeResult, options: SessionCipherOptions | undefined, payload?: Uint8Array): LinkStep {
  const cipher = createSessionCipher(result.secrets, options);
  const peer: FriendLink = {
    kind: 'friend',
    publicKey: result.peer.publicKey,
    build: result.peer.build,
    protocol: result.protocol,
    sessionId: result.sessionId,
    cipherStats: () => cipher.stats,
  };
  return { type: 'done', ...(payload !== undefined ? { payload } : {}), protector: protectorFor(cipher), peer };
}

/** A driver for dialling a friend. `refusal` is set when the friend's signed reply showed the builds cannot play together. */
export function sessionInitiatorDriver(options: InitiatorOptions & { readonly cipher?: SessionCipherOptions }): LinkDriver & { readonly refusal: Refusal | undefined } {
  const initiator = createHandshakeInitiator(options);
  let refusal: Refusal | undefined;
  let calls = 0;
  return {
    get refusal() {
      return refusal;
    },
    step(message) {
      calls++;
      if (calls === 1 && message === undefined) return { type: 'send', payload: initiator.hello };
      if (calls !== 2 || message === undefined) return { type: 'fail', code: LINK_FAIL_BYTE };
      const step = initiator.receive(message);
      if (step.kind === 'done') return finished(step.result, options.cipher, step.send);
      initiator.close();
      if (step.kind === 'refused') {
        refusal = step.refusal;
        return { type: 'fail', code: REFUSAL_BYTE[step.refusal.code] };
      }
      return { type: 'fail', code: LINK_FAIL_BYTE };
    },
  };
}

/**
 * A driver for answering one connection attempt. `responder` is shared by all of them: it holds the
 * identity, the friends check and the table of handshakes in flight.
 */
export function sessionResponderDriver(responder: HandshakeResponder, options: { readonly now: () => number; readonly cipher?: SessionCipherOptions }): LinkDriver {
  let calls = 0;
  return {
    step(message) {
      calls++;
      if (message === undefined || calls > 2) return { type: 'fail', code: LINK_FAIL_BYTE };
      const step = responder.receive(message, options.now());
      if (calls === 1) {
        if (step.kind === 'reply') return { type: 'send', payload: step.send };
        if (step.kind === 'refuse') return { type: 'fail', code: REFUSAL_BYTE[step.refusal.code] };
        return { type: 'fail', code: LINK_FAIL_BYTE };
      }
      return step.kind === 'done' ? finished(step.result, options.cipher) : { type: 'fail', code: LINK_FAIL_BYTE };
    },
  };
}
