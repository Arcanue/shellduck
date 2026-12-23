/**
 * One friend, heard over one link: the greeting, the version check, presence, liveness and the door
 * every lobby message comes through.
 *
 * - **Greeting.** Both ends say hello as soon as the link is open: lobby version range, app
 *   version, display name, the games they can play over LAN and the table they host, if any. Two
 *   builds that share no lobby version both close with the same reason ('version'), so both players
 *   read the same thing. A peer that does not say hello in time is closed.
 * - **Presence.** A peer tells its friends when it opens, changes or closes a table (`status`), and
 *   what its player's duck looks like (`duck`) once and whenever that changes.
 * - **Chat.** Ducks and quick says need lobby version 2 at both ends (`chats`). An older build is
 *   never sent one, and one from a peer that agreed on version 1 is out of turn like any message in
 *   the wrong state. They are decoration: they have an allowance of their own, what goes over it is
 *   dropped unread, and a link that does not take one stays as it is.
 * - **Liveness.** The link reports half a second of silence ('unstable'); after `waitNoticeMs` the
 *   peer counts as 'waiting' and `graceLeftMs` says how long this end still waits; after
 *   `reconnectGraceMs` of silence it is given up ('timeout'). A packet in between brings it back,
 *   and everything sent meanwhile arrives in order: the link is the transport's reliable channel.
 * - **The door.** Every message is decoded strictly (wire.ts), counted against the link's
 *   allowance, and refused in the wrong state. What a peer may cause here is bounded: one decode,
 *   one state update, at most one small reply. Nothing a peer sends is ever run, written to disk,
 *   passed to another program or shown as anything but its cleaned display name.
 */

import type { Clock } from '../../engine/contracts/loop.js';
import type { DuckFace } from '../../engine/contracts/talk.js';
import { cleanPeerName } from '../identity/names.js';
import { CHAT_SINCE, CloseCode, DEFAULT_SESSION_LIMITS, DEFAULT_SESSION_TIMING, DUCK_EVERY_MS, SESSION_MIN_VERSION, SESSION_VERSION, closeCodeName, createRateGate, type SessionLimits, type SessionTiming } from './limits.js';
import { CHANNEL_RELIABLE, CHANNEL_STATE, Listeners, type LinkClose, type PeerLink } from './link.js';
import { decodeMessage, encodeMessage, isChat, type GameRef, type Liveness, type SessionMessage, type TableSummary } from './wire.js';

/** What this end says about itself. */
export interface PeerSelf {
  readonly name: string;
  /** The app version, for messages to people. */
  readonly app: string;
  /** The games this build can play over LAN. */
  readonly games: readonly GameRef[];
  /** The lobby versions this end speaks (defaults: this build's). Tests pass others. */
  readonly version?: number;
  readonly minVersion?: number;
}

/** What the peer said about itself. Everything here is checked and clean. */
export interface PeerInfo {
  readonly name: string;
  readonly app: string;
  readonly games: readonly GameRef[];
  /** The lobby version both ends use. */
  readonly version: number;
}

/** Why a peer session ended. */
export type PeerCloseReason =
  /** The two builds share no lobby version. */
  | 'version'
  /** The peer sent something that is not a lobby message, or one out of turn. */
  | 'protocol'
  /** The peer sent more than a table needs. */
  | 'flood'
  /** A second link to the same friend gave way to the first. */
  | 'duplicate'
  /** The peer's hub closed, or its player turned LAN play off. */
  | 'quit'
  /** One of the two players removed the other from the friends list. */
  | 'unfriended'
  /** Silence for the whole reconnect time. */
  | 'timeout'
  /** The link failed underneath (the transport closed it). */
  | 'lost'
  /** Closed without a particular reason (no longer needed). */
  | 'done';

export interface PeerClose {
  readonly reason: PeerCloseReason;
  /** Who ended it. */
  readonly by: 'local' | 'remote' | 'lost';
  /** One plain sentence for the player. */
  readonly text: string;
}

export interface PeerSessionStats {
  readonly received: number;
  readonly sent: number;
  /** Messages refused by the decoder or in the wrong state. */
  readonly malformed: number;
  /** Unreliable messages dropped because the allowance was used up. */
  readonly stateDropped: number;
  /** Ducks and quick says dropped because theirs was. */
  readonly chatDropped: number;
}

export interface PeerSessionOptions {
  readonly link: PeerLink;
  readonly clock: Clock;
  readonly self: PeerSelf;
  /** The table this end hosts right now, for the hello. */
  readonly table?: () => TableSummary | undefined;
  /** What this player's duck looks like now. Left out: the peer is not told. */
  readonly duck?: () => DuckFace;
  readonly limits?: Partial<SessionLimits>;
  readonly timing?: Partial<SessionTiming>;
  /** The silence the link has already seen when it reports 'unstable' (the transport's 500 ms). */
  readonly unstableAfterMs?: number;
}

/** A lobby message that is neither greeting nor presence: what tables and matches handle. */
export type TableMessage = Exclude<SessionMessage, { type: 'hello' | 'status' | 'duck' }>;

export interface PeerSession {
  /** 'greeting' until the peer's hello is in; then 'ready'; 'closed' for good. */
  readonly state: 'greeting' | 'ready' | 'closed';
  /** The peer, once its hello is in. After a 'version' close it holds the name only (`version` 0, no games). */
  readonly peer: PeerInfo | undefined;
  /** The table the peer hosts, as it last said. */
  readonly remoteTable: TableSummary | undefined;
  /** What the peer's duck looks like, as it last said; undefined until it does. */
  readonly remoteDuck: DuckFace | undefined;
  /** Both ends know `duck` and `say`. */
  readonly chats: boolean;
  readonly liveness: Liveness;
  /** While the peer is silent: how long this end still waits for it, ms. Undefined while it is heard. */
  graceLeftMs(): number | undefined;
  /** Set once closed. */
  readonly closed: PeerClose | undefined;
  readonly stats: PeerSessionStats;
  /**
   * Sends a lobby message. False when the session is not ready or the link did not take it. A `say`
   * goes only to a peer that knows it and is there to hear it: nothing said into silence comes out
   * in one burst when the computer is back.
   */
  send(message: TableMessage): boolean;
  /** Sends a game message on the unreliable channel: it may be lost, and never arrives late. */
  sendState(matchId: number, payload: Uint8Array): boolean;
  /** Tells the peer about this end's table (or that it has none any more). */
  announce(table: TableSummary | undefined): void;
  /** Tells the peer what this player's duck looks like now, if that is news. Looks that follow each other fast are told as one. */
  showDuck(): void;
  /** Ends the session and tells the peer why (default 'done'). */
  close(reason?: PeerCloseReason): void;
  onReady(listener: (peer: PeerInfo) => void): () => void;
  onMessage(listener: (message: TableMessage, channel: 'reliable' | 'state') => void): () => void;
  onPresence(listener: (table: TableSummary | undefined) => void): () => void;
  onDuck(listener: (duck: DuckFace) => void): () => void;
  onLiveness(listener: (liveness: Liveness) => void): () => void;
  onClose(listener: (close: PeerClose) => void): () => void;
}

/** The lobby version two ends use, or undefined when they share none. */
export function agreeSessionVersion(a: { readonly version: number; readonly minVersion: number }, b: { readonly version: number; readonly minVersion: number }): number | undefined {
  const version = Math.min(a.version, b.version);
  return version >= Math.max(a.minVersion, b.minVersion) ? version : undefined;
}

/** One plain sentence for each way a peer session ends. `name` is the peer's clean name. */
export function describePeerClose(reason: PeerCloseReason, by: PeerClose['by'], name: string): string {
  switch (reason) {
    case 'version':
      return `${name} runs a different version of Ducky Games. Update both computers to the same version to play together.`;
    case 'protocol':
      return by === 'remote' ? `${name}'s computer did not understand this one and hung up.` : `${name}'s computer sent something this one does not understand, so the connection was closed.`;
    case 'flood':
      return by === 'remote' ? `${name}'s computer closed the connection: too many messages.` : `${name}'s computer sent far too many messages, so the connection was closed.`;
    case 'duplicate':
      return `A second connection to ${name} was closed; the first one stays.`;
    case 'quit':
      return by === 'remote' ? `${name} closed Ducky Games or turned Friends off.` : 'Friends stopped on this computer.';
    case 'unfriended':
      return by === 'remote' ? `${name} removed you from their friends.` : `${name} is no longer in your friends.`;
    case 'timeout':
      return `${name} did not come back in time.`;
    case 'lost':
      return `The connection to ${name} was lost.`;
    case 'done':
      return by === 'remote' ? `${name} disconnected.` : `Disconnected from ${name}.`;
  }
}

const REMOTE_REASONS: Readonly<Record<string, PeerCloseReason>> = { version: 'version', protocol: 'protocol', flood: 'flood', duplicate: 'duplicate', quit: 'quit', unfriended: 'unfriended', timeout: 'timeout', done: 'done' };

/** Opens a peer session on `link` and says hello. */
export function createPeerSession(options: PeerSessionOptions): PeerSession {
  const { link, clock, self } = options;
  const limits: SessionLimits = { ...DEFAULT_SESSION_LIMITS, ...options.limits };
  const timing: SessionTiming = { ...DEFAULT_SESSION_TIMING, ...options.timing };
  const unstableAfterMs = options.unstableAfterMs ?? 500;
  const mine = { version: self.version ?? SESSION_VERSION, minVersion: self.minVersion ?? SESSION_MIN_VERSION };

  let state: PeerSession['state'] = 'greeting';
  let peer: PeerInfo | undefined;
  let remoteTable: TableSummary | undefined;
  let remoteDuck: DuckFace | undefined;
  /** The duck the peer was last told of, and when. */
  let toldDuck = '';
  let toldAt = Number.NEGATIVE_INFINITY;
  let liveness: Liveness = 'ok';
  let silentSince: number | undefined;
  let closed: PeerClose | undefined;
  const counts = { received: 0, sent: 0, malformed: 0, stateDropped: 0, chatDropped: 0 };
  const reliableGate = createRateGate(limits.messagesPerSec, limits.messageBurst);
  const stateGate = createRateGate(limits.statePerSec, limits.stateBurst);
  const chatGate = createRateGate(limits.chatPerSec, limits.chatBurst);

  const ready = new Listeners<PeerInfo>();
  const messages = new Listeners<{ message: TableMessage; channel: 'reliable' | 'state' }>();
  const presence = new Listeners<TableSummary | undefined>();
  const ducks = new Listeners<DuckFace>();
  const livenessChanged = new Listeners<Liveness>();
  const closes = new Listeners<PeerClose>();

  let cancelHello: (() => void) | undefined;
  let cancelWait: (() => void) | undefined;
  let cancelGrace: (() => void) | undefined;
  let cancelDuck: (() => void) | undefined;
  const unsubscribe: (() => void)[] = [];

  const peerName = (): string => peer?.name ?? cleanPeerName('');
  const chats = (): boolean => peer !== undefined && peer.version >= CHAT_SINCE;

  const stopTimers = (): void => {
    cancelHello?.();
    cancelWait?.();
    cancelGrace?.();
    cancelDuck?.();
    cancelHello = cancelWait = cancelGrace = cancelDuck = undefined;
  };

  /** Ends the session once. `tell` closes the link with the reason's code when it is still open. */
  const finish = (reason: PeerCloseReason, by: PeerClose['by'], tell: boolean): void => {
    if (state === 'closed') return;
    state = 'closed';
    stopTimers();
    for (const stop of unsubscribe.splice(0)) stop();
    if (tell && link.open) link.close(CloseCode[reason === 'lost' ? 'done' : reason]);
    closed = { reason, by, text: describePeerClose(reason, by, peerName()) };
    try {
      closes.emit(closed);
    } finally {
      ready.clear();
      messages.clear();
      presence.clear();
      ducks.clear();
      livenessChanged.clear();
      closes.clear();
    }
  };

  const setLiveness = (next: Liveness): void => {
    if (liveness === next || state === 'closed') return;
    liveness = next;
    livenessChanged.emit(next);
  };

  const onHealth = (health: 'ok' | 'unstable'): void => {
    if (state === 'closed') return;
    if (health === 'ok') {
      cancelWait?.();
      cancelGrace?.();
      cancelWait = cancelGrace = undefined;
      silentSince = undefined;
      setLiveness('ok');
      showDuck();
      return;
    }
    if (silentSince !== undefined) return;
    silentSince = clock.now() - unstableAfterMs;
    cancelWait = clock.at(silentSince + timing.waitNoticeMs, () => setLiveness('waiting'));
    cancelGrace = clock.at(silentSince + timing.reconnectGraceMs, () => finish('timeout', 'local', true));
    setLiveness('unstable');
  };

  const sendRaw = (channel: number, message: SessionMessage): boolean => {
    if (state === 'closed' || !link.open) return false;
    const ok = link.send(channel, encodeMessage(message));
    if (ok) counts.sent++;
    else if (channel === CHANNEL_RELIABLE && message.type !== 'duck' && message.type !== 'say') {
      // A lobby message the link would not take leaves the two ends with different tables.
      finish('lost', 'local', true);
    }
    return ok;
  };

  const showDuck = (): void => {
    const duck = options.duck?.();
    // A peer that does not answer is shown the duck as it is when it is back, not every look in between.
    if (state !== 'ready' || !chats() || duck === undefined || liveness === 'waiting' || cancelDuck !== undefined) return;
    const message: SessionMessage = { type: 'duck', duck };
    const look = encodeMessage(message).join();
    if (look === toldDuck) return;
    // A player who tries on every hat changes looks faster than the peer's allowance: the last one counts.
    const wait = toldAt + DUCK_EVERY_MS - clock.now();
    if (wait > 0) {
      cancelDuck = clock.at(clock.now() + wait, () => {
        cancelDuck = undefined;
        showDuck();
      });
      return;
    }
    if (!sendRaw(CHANNEL_RELIABLE, message)) return;
    toldDuck = look;
    toldAt = clock.now();
  };

  const onHello = (hello: Extract<SessionMessage, { type: 'hello' }>): void => {
    const version = agreeSessionVersion(mine, hello);
    if (version === undefined) {
      peer = { name: hello.name, app: hello.app, games: [], version: 0 };
      finish('version', 'local', true);
      return;
    }
    cancelHello?.();
    cancelHello = undefined;
    peer = { name: hello.name, app: hello.app, games: hello.games, version };
    remoteTable = hello.table;
    state = 'ready';
    showDuck();
    ready.emit(peer);
  };

  const onBytes = (channel: number, data: Uint8Array): void => {
    if (state === 'closed') return;
    if (channel === CHANNEL_STATE) {
      if (!stateGate.take(clock.now())) {
        counts.stateDropped++;
        return;
      }
    } else if (channel !== CHANNEL_RELIABLE) {
      return;
    } else if (chats() && isChat(data)) {
      if (!chatGate.take(clock.now())) {
        counts.chatDropped++;
        return;
      }
    } else if (!reliableGate.take(clock.now())) {
      finish('flood', 'local', true);
      return;
    }
    const where = channel === CHANNEL_STATE ? 'state' : 'reliable';
    const message = decodeMessage(data, where);
    const outOfTurn = message !== undefined && (state === 'greeting' ? message.type !== 'hello' : message.type === 'hello' || ((message.type === 'duck' || message.type === 'say') && !chats()));
    if (message === undefined || outOfTurn) {
      counts.malformed++;
      // The unreliable channel may carry a stray datagram of a match that just ended: dropped, not punished.
      if (where === 'state' && state === 'ready') return;
      if (counts.malformed > limits.malformedAllowed) finish('protocol', 'local', true);
      return;
    }
    counts.received++;
    if (message.type === 'hello') onHello(message);
    else if (message.type === 'status') {
      remoteTable = message.table;
      presence.emit(remoteTable);
    } else if (message.type === 'duck') {
      remoteDuck = message.duck;
      ducks.emit(remoteDuck);
    } else messages.emit({ message, channel: where });
  };

  const onLinkClose = (info: LinkClose): void => {
    if (info.by === 'remote') finish(REMOTE_REASONS[closeCodeName(info.code)] ?? 'done', 'remote', false);
    else finish('lost', info.by, false);
  };

  unsubscribe.push(link.onMessage(onBytes), link.onClose(onLinkClose), link.onHealth(onHealth));
  cancelHello = clock.at(clock.now() + timing.helloTimeoutMs, () => finish('protocol', 'local', true));
  sendRaw(CHANNEL_RELIABLE, { type: 'hello', version: mine.version, minVersion: mine.minVersion, app: self.app, name: self.name, games: self.games, table: options.table?.() });
  link.flush();

  return {
    get state() {
      return state;
    },
    get peer() {
      return peer;
    },
    get remoteTable() {
      return state === 'ready' ? remoteTable : undefined;
    },
    get remoteDuck() {
      return remoteDuck;
    },
    get chats() {
      return chats();
    },
    get liveness() {
      return liveness;
    },
    graceLeftMs: () => (silentSince === undefined || state === 'closed' ? undefined : Math.max(0, silentSince + timing.reconnectGraceMs - clock.now())),
    get closed() {
      return closed;
    },
    get stats() {
      return { ...counts };
    },
    send(message) {
      if (state !== 'ready' || (message.type === 'say' && (!chats() || liveness === 'waiting'))) return false;
      const ok = sendRaw(CHANNEL_RELIABLE, message);
      if (ok) link.flush();
      return ok;
    },
    sendState(matchId, payload) {
      if (state !== 'ready') return false;
      return sendRaw(CHANNEL_STATE, { type: 'game', matchId, payload });
    },
    announce(table) {
      if (state === 'ready') sendRaw(CHANNEL_RELIABLE, { type: 'status', table });
    },
    showDuck,
    close: (reason = 'done') => finish(reason, 'local', true),
    onReady: (listener) => ready.add(listener),
    onMessage: (listener) => messages.add(({ message, channel }) => listener(message, channel)),
    onPresence: (listener) => presence.add(listener),
    onDuck: (listener) => ducks.add(listener),
    onLiveness: (listener) => livenessChanged.add(listener),
    onClose: (listener) => closes.add(listener),
  };
}
