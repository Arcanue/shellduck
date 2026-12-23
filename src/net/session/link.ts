/**
 * What the session layer needs from a connection to one peer, and nothing more: two channels, a
 * close with a code, and news about messages, health and the end. The transport's `Connection`
 * fits through `linkOf`; a relay connection (O5: relay-ready) or a test double fits the same way.
 *
 * The lobby only ever runs on a link whose packets are encrypted and authenticated end to end (a
 * friend session, src/net/crypto/link.ts). That is the caller's duty: `friendOf` tells a friend
 * session from anything else, and the hub opens a peer session on nothing else.
 */

import type { Connection } from '../transport/connection.js';

/** The reliable-ordered channel: every lobby message. */
export const CHANNEL_RELIABLE = 0;
/** The unreliable-sequenced channel: a game model's state stream (progress, later inputs). */
export const CHANNEL_STATE = 1;

/** How a link ended. */
export interface LinkClose {
  /** 'local': closed here. 'remote': the peer closed and said `code`. 'lost': timeout, a failed handshake, a closed endpoint. */
  readonly by: 'local' | 'remote' | 'lost';
  readonly code: number;
}

/** A connection to one peer. */
export interface PeerLink {
  /** False once the link is closed. */
  readonly open: boolean;
  /** Queues one message. False when the link did not take it (closed, too large, queue full). */
  send(channel: number, data: Uint8Array): boolean;
  /** Closes the link and tells the peer `code`. */
  close(code: number): void;
  onMessage(listener: (channel: number, data: Uint8Array) => void): () => void;
  onClose(listener: (info: LinkClose) => void): () => void;
  /** 'unstable' when nothing arrived for half a second; 'ok' with the next packet. */
  onHealth(listener: (health: 'ok' | 'unstable') => void): () => void;
  /** Sends what is queued now. */
  flush(): void;
}

/** A transport connection as a peer link. */
export function linkOf(connection: Connection): PeerLink {
  return {
    get open() {
      return connection.state !== 'closed';
    },
    send: (channel, data) => connection.send(channel, data) === 'ok',
    close: (code) => connection.close(code),
    onMessage: (listener) => connection.onMessage(listener),
    onClose: (listener) => connection.onClose((info) => listener({ by: info.reason === 'local' ? 'local' : info.reason === 'remote' ? 'remote' : 'lost', code: info.reason === 'remote' || info.reason === 'local' ? info.code : 0 })),
    onHealth: (listener) => connection.onHealth(listener),
    flush: () => connection.flush(),
  };
}

/** A set of listeners. A listener that throws does not stop the others; the first error is thrown again afterwards. */
export class Listeners<T> {
  private readonly set = new Set<(value: T) => void>();

  add(listener: (value: T) => void): () => void {
    this.set.add(listener);
    return () => void this.set.delete(listener);
  }

  emit(value: T): void {
    let failed = false;
    let first: unknown;
    for (const listener of [...this.set]) {
      try {
        listener(value);
      } catch (error) {
        if (!failed) first = error;
        failed = true;
      }
    }
    if (failed) throw first;
  }

  clear(): void {
    this.set.clear();
  }
}
