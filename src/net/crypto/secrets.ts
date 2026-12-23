/**
 * `SessionSecrets`: what a finished handshake hands to the packet cipher.
 *
 * The two traffic secrets are not properties of the object. They sit in a module-private WeakMap, so
 * `console.log`, `util.inspect`, `JSON.stringify` and the hub's `redact` see only the public fields
 * (role and session id). `takeTrafficSecrets` hands them out **once**: a second cipher built from the
 * same secrets would send under the same keys and counters, which is the one mistake AES-GCM does not
 * forgive, so the second call throws instead.
 */

import { KEY_BYTES } from './primitives.js';

/** Who started the handshake. It decides which secret is "mine to send with". */
export type SessionRole = 'initiator' | 'responder';

/** Length of the public session id. */
export const SESSION_ID_BYTES = 8;

interface TrafficSecrets {
  readonly send: Uint8Array;
  readonly receive: Uint8Array;
}

const vault = new WeakMap<SessionSecrets, TrafficSecrets>();

/** The keys of one session, opaque. Give it to `createSessionCipher` exactly once. */
export class SessionSecrets {
  readonly role: SessionRole;
  /** Eight public bytes both peers derive: a transport may use them to tell sessions apart. */
  readonly sessionId: Uint8Array;

  /** @internal Use `makeSessionSecrets`. */
  constructor(role: SessionRole, sessionId: Uint8Array) {
    this.role = role;
    this.sessionId = sessionId;
    Object.freeze(this);
  }

  /** True until a cipher has taken the secrets. */
  get unused(): boolean {
    return vault.has(this);
  }
}

/**
 * Wraps the two directions' first chain secrets (32 bytes each, copied). `initiatorToResponder` is
 * the initiator's sending secret and the responder's receiving one.
 */
export function makeSessionSecrets(role: SessionRole, sessionId: Uint8Array, initiatorToResponder: Uint8Array, responderToInitiator: Uint8Array): SessionSecrets {
  if (sessionId.length !== SESSION_ID_BYTES) throw new RangeError(`a session id is ${SESSION_ID_BYTES} bytes`);
  if (initiatorToResponder.length !== KEY_BYTES || responderToInitiator.length !== KEY_BYTES) throw new RangeError(`a traffic secret is ${KEY_BYTES} bytes`);
  const secrets = new SessionSecrets(role, sessionId.slice());
  const i2r = initiatorToResponder.slice();
  const r2i = responderToInitiator.slice();
  vault.set(secrets, role === 'initiator' ? { send: i2r, receive: r2i } : { send: r2i, receive: i2r });
  return secrets;
}

/** The traffic secrets, once. The caller owns the arrays (and wipes them when done). */
export function takeTrafficSecrets(secrets: SessionSecrets): TrafficSecrets {
  const found = vault.get(secrets);
  if (found === undefined) throw new Error('these session secrets already key a cipher: one handshake keys exactly one cipher');
  vault.delete(secrets);
  return found;
}

/**
 * Masks key-shaped hex in a line of text before it is logged: any run of 64 or more hex digits, also
 * glued to other text or to another key (`x<key>`, `<key><key>`). The hub's own `redactText` masks
 * a 64-digit word; LAN code passes every log line through this first, so no shape of key material
 * this layer could ever print reaches hub.log.
 */
export function maskKeyHex(text: string): string {
  return text.replace(/[0-9a-f]{64,}/gi, '[token]');
}
