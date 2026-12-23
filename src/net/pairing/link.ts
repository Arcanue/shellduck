/**
 * Pairing in the shape the transport asks for (see ../crypto/link.ts for the seam and for the
 * friend handshake's drivers).
 *
 * A pairing is carried by a connection attempt whose handshake is the four pairing messages:
 * hello and confirm from the joiner, reply and done from the host. The transport repeats a message
 * until its answer comes and asks a driver once per message, so the drivers here use none of the
 * state machines' own repeat handling.
 *
 * ```
 * // the side that shows the code
 * endpoint.listen({ handshake: () => responderDriver({
 *   session: () => sessionResponderDriver(responder, { now }),
 *   pairing: () => pairingHostDriver(host, now),
 * }) });
 * // the side that types it
 * const connection = endpoint.connect(address, { handshake: pairingJoinerDriver(joiner, now) });
 * ```
 *
 * A connection that paired is protected like a friend session from its first data packet on: the
 * pairing's last transcript keys an AES-256-GCM packet cipher (messages.ts, `pairingLinkSecrets`)
 * with per-direction keys, counters as nonces and the replay window, so nothing on it ever travels
 * in the clear, and nobody but the two ends of that run can inject into it. It still exists only to
 * carry the pairing: `Connection.peer` is a `PairedLink` (never a `FriendLink`), and it carries no
 * build check. Add its peer to the friends list, close the connection, and open a friend session
 * for play, which checks the protocol and sim-ABI.
 *
 * The host's driver answers every hello and refuses every confirm that does not pair with the same
 * code (`PAIRING_FAIL_BYTE`), so a wrong, expired, used or throttled code still cannot be told
 * apart at this level.
 */

import { createSessionCipher, type CipherStats, type SessionCipherOptions } from '../crypto/cipher.js';
import { protectorFor, type LinkDriver, type LinkStep } from '../crypto/link.js';
import { classifyNetMessage } from '../crypto/protocol.js';
import type { SessionSecrets } from '../crypto/secrets.js';
import type { PairingHost } from './host.js';
import type { PairingJoiner } from './joiner.js';
import type { PairedPeer } from './messages.js';

/** What `Connection.peer` holds after a pairing. */
export interface PairedLink {
  readonly kind: 'paired';
  /** The other computer: pass it to `FriendsStore.add`. */
  readonly peer: PairedPeer;
  /** The packet cipher's counters on this connection: sealed, opened, and rejected by reason. */
  cipherStats(): CipherStats;
}

/** The `done` step of a pairing: the link and the protector keyed by the pairing itself. */
function pairedStep(peer: PairedPeer, secrets: SessionSecrets, options: SessionCipherOptions | undefined, payload?: Uint8Array): LinkStep {
  const cipher = createSessionCipher(secrets, options);
  const link: PairedLink = { kind: 'paired', peer, cipherStats: () => cipher.stats };
  return { type: 'done', ...(payload !== undefined ? { payload } : {}), protector: protectorFor(cipher), peer: link };
}

/** The reject detail for a pairing that did not happen, whatever the reason. */
export const PAIRING_FAIL_BYTE = 32;

const FAIL: LinkStep = Object.freeze({ type: 'fail', code: PAIRING_FAIL_BYTE });

/** A driver for the side that types the code. Read `joiner.failure` when the connection fails. */
export function pairingJoinerDriver(joiner: PairingJoiner, now: () => number, cipher?: SessionCipherOptions): LinkDriver {
  let calls = 0;
  return {
    step(message) {
      calls++;
      if (calls === 1 && message === undefined) return { type: 'send', payload: joiner.hello };
      if (message === undefined || calls > 3) return FAIL;
      const step = joiner.receive(message, now());
      if (calls === 2 && step.kind === 'confirm') return { type: 'send', payload: step.send };
      if (calls === 3 && step.kind === 'paired') return pairedStep(step.peer, step.secrets, cipher);
      // The transport delivers each message once and in order, so there is nothing to wait for.
      if (joiner.state !== 'paired' && joiner.state !== 'failed') joiner.giveUp();
      return FAIL;
    },
  };
}

/** A driver for one connection attempt at the side that shows the code. `host` is shared by all. */
export function pairingHostDriver(host: PairingHost, now: () => number, cipher?: SessionCipherOptions): LinkDriver {
  let calls = 0;
  return {
    step(message) {
      calls++;
      if (message === undefined || calls > 2) return FAIL;
      const step = host.receive(message, now());
      if (calls === 1 && step.kind === 'reply') return { type: 'send', payload: step.send };
      if (calls === 2 && step.kind === 'paired') return pairedStep(step.peer, step.secrets, cipher, step.send);
      return FAIL;
    },
  };
}

/**
 * The driver for an incoming connection attempt: its first message decides whether it is a friend
 * session or a pairing. An attempt of a kind that is left out is refused.
 *
 * Keep `pairing` in whenever LAN play is on, also while no code is on offer: the host then answers
 * with decoys, and "no code right now" stays indistinguishable from "wrong code". Leaving it out
 * tells anyone who asks that this install is not pairing at the moment.
 */
export function responderDriver(parts: { readonly session?: () => LinkDriver; readonly pairing?: () => LinkDriver }): LinkDriver {
  let chosen: LinkDriver | undefined;
  return {
    step(message) {
      if (chosen === undefined) {
        if (message === undefined) return FAIL;
        const kind = classifyNetMessage(message)?.kind;
        chosen = kind === 'session-hello' ? parts.session?.() : kind === 'pair-hello' ? parts.pairing?.() : undefined;
        if (chosen === undefined) return FAIL;
      }
      return chosen.step(message);
    },
  };
}
