/**
 * The seam between the transport and the security layer (`src/net/crypto`, `src/net/pairing`).
 *
 * The transport knows nothing about keys. It offers two things instead:
 *
 * 1. **A handshake it carries but does not read.** Opening a connection is an exchange of up to
 *    MAX_HANDSHAKE_STEPS messages that alternate between the two ends, the initiator first. The
 *    transport delivers each message reliably (the initiator repeats its last one every
 *    `handshakeResendMs` until the answer comes; the responder answers a repeated message with the
 *    reply it gave before, without asking the driver twice) and hands the payload to a
 *    `HandshakeDriver`. The driver decides what
 *    to answer, when the handshake is complete, and whether to refuse. A pairing-code exchange, or a
 *    friend handshake with identity keys and an ephemeral key agreement, fits in three messages.
 *
 * 2. **A protector for everything after it.** A driver that completes may hand back a
 *    `PacketProtector`. From then on the body of every data and disconnect packet of the connection
 *    goes through `seal` on the way out and `open` on the way in, with the packet's cleartext prefix
 *    as associated data. A packet that does not open is dropped and counted; it never reaches a
 *    channel, moves no ack and keeps no connection alive.
 *
 * Without a driver the transport runs `plainHandshake()`: three empty messages and no protector.
 * The third message proves the initiator really receives at the address it claims, so a forged
 * source address cannot create a connection. Plain connections are for tests and for a link that is
 * already trusted; the hub always supplies a driver.
 */

import { EMPTY_BYTES } from './bytes.js';

/**
 * Seals and opens packet bodies (AES-256-GCM in production). Counters, nonces, replay windows and
 * rekeying are its own business; the transport only requires what is written here.
 */
export interface PacketProtector {
  /** The most bytes `seal` adds to a body. At most MAX_PROTECTOR_OVERHEAD_BYTES. */
  readonly overhead: number;
  /**
   * Returns the sealed form of `body`, authenticated together with `prefix` (the packet's 10
   * cleartext bytes). Returns undefined when it cannot seal any more (keys used up): the transport
   * then closes the connection. Must not keep or change either argument.
   */
  seal(prefix: Uint8Array, body: Uint8Array): Uint8Array | undefined;
  /**
   * Returns the body of a sealed packet, or undefined when it is not authentic, was seen before, or
   * is damaged. Must never throw on any input (the transport treats a throw as "not authentic").
   */
  open(prefix: Uint8Array, sealed: Uint8Array): Uint8Array | undefined;
}

/** What a driver answers to one handshake message. */
export type HandshakeStep =
  /** Send `payload` and wait for the peer's next message. */
  | { readonly type: 'send'; readonly payload: Uint8Array }
  /**
   * The handshake is complete on this end. `payload`, when given, is the last message and is sent
   * first. `protector`, when given, guards every packet from here on. `peer` is whatever the driver
   * learnt about the other end (its identity key, its name); the transport passes it through as
   * `Connection.peer` without looking at it.
   */
  | { readonly type: 'done'; readonly payload?: Uint8Array; readonly protector?: PacketProtector; readonly peer?: unknown }
  /** Refuse. The peer is told `code` (0–255) in a reject packet and the connection closes. */
  | { readonly type: 'fail'; readonly code?: number };

/**
 * One end of one handshake. The transport calls `step` once per message of the peer, in order, each
 * exactly once; the initiator's first call has no message. A driver that throws has refused.
 */
export interface HandshakeDriver {
  step(message: Uint8Array | undefined): HandshakeStep;
}

/** The handshake used when no driver is given: three empty messages, no protector. */
export function plainHandshake(role: 'initiator' | 'responder'): HandshakeDriver {
  let calls = 0;
  return {
    step(message) {
      calls++;
      if (message !== undefined && message.length !== 0) return { type: 'fail' };
      if (role === 'initiator') {
        if (calls === 1 && message === undefined) return { type: 'send', payload: EMPTY_BYTES };
        if (calls === 2 && message !== undefined) return { type: 'done', payload: EMPTY_BYTES };
      } else {
        if (calls === 1 && message !== undefined) return { type: 'send', payload: EMPTY_BYTES };
        if (calls === 2 && message !== undefined) return { type: 'done' };
      }
      return { type: 'fail' };
    },
  };
}
