/**
 * NetSim's in-memory network: sockets that reach each other through simulated links, on a clock
 * the test moves by hand.
 *
 * Nothing here touches the operating system. A datagram sent on one socket is copied, given its
 * fate by the link's `LinkShaper`, and delivered to the destination socket by a timer of the
 * network's clock. With a manual clock that makes a whole session exact and repeatable: same seed,
 * same sends, same arrivals, in the same order (timers that fall due at the same instant fire in the
 * order they were armed).
 *
 * Each direction of each pair of addresses is its own link with its own conditions, statistics and
 * random stream (seeded from the network's seed and the two addresses), so traffic on one link never
 * changes what happens on another.
 */

import type { Clock } from '../../engine/contracts/loop.js';
import { hash32 } from '../../engine/contracts/rng.js';
import { addressKey, formatAddress } from '../transport/socket.js';
import type { DatagramHandler, DatagramSocket, NetAddress, SocketError, SocketErrorHandler } from '../transport/socket.js';
import type { LinkConditions } from './conditions.js';
import { LinkShaper, applyDamage, zeroLinkStats } from './shaper.js';
import type { LinkStats } from './shaper.js';

/** How to make a simulated network. */
export interface SimNetworkOptions {
  /** The clock deliveries are scheduled on (a manual clock in tests). */
  readonly clock: Clock;
  /** Seed of every random decision. Default 1. */
  readonly seed?: number;
  /** Conditions of every link that has none of its own. Default: a perfect link. */
  readonly conditions?: LinkConditions;
}

/** One datagram as the network saw it being sent, before any loss or delay. */
export interface TappedDatagram {
  readonly from: NetAddress;
  readonly to: NetAddress;
  /** The bytes sent. A copy: the tap may keep or change it. */
  readonly data: Uint8Array;
  /** The clock reading at the send. */
  readonly at: number;
}

/** A socket of a simulated network. */
export interface SimSocket extends DatagramSocket {
  /**
   * Makes every later `send` fail with `error` (delivered to the error handler) instead of reaching
   * the network; undefined lets sends through again. For testing what the UI does when the system
   * refuses to send, as macOS does when Local Network access is denied.
   */
  refuseSends(error: Omit<SocketError, 'to'> | undefined): void;
}

/** The first port handed out when a socket binds to port 0. */
const FIRST_EPHEMERAL_PORT = 49152;

class SimSocketImpl implements SimSocket {
  readonly local: NetAddress;
  closed = false;
  handler: DatagramHandler | undefined = undefined;
  private errorHandler: SocketErrorHandler | undefined = undefined;
  private refusal: Omit<SocketError, 'to'> | undefined = undefined;
  private readonly network: SimNetwork;

  constructor(network: SimNetwork, local: NetAddress) {
    this.network = network;
    this.local = local;
  }

  send(data: Uint8Array, to: NetAddress): void {
    if (this.closed) {
      this.errorHandler?.({ kind: 'closed', code: 'ERR_SOCKET_DGRAM_NOT_RUNNING', message: 'the socket is closed', to });
      return;
    }
    if (this.refusal !== undefined) {
      this.errorHandler?.({ ...this.refusal, to });
      return;
    }
    this.network.route(this.local, to, data);
  }

  receive(handler: DatagramHandler | undefined): void {
    this.handler = handler;
  }

  errors(handler: SocketErrorHandler | undefined): void {
    this.errorHandler = handler;
  }

  refuseSends(error: Omit<SocketError, 'to'> | undefined): void {
    this.refusal = error;
  }

  close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.handler = undefined;
      this.network.unbind(this);
    }
    return Promise.resolve();
  }
}

/** A simulated network. Make one with `createSimNetwork`. */
export class SimNetwork {
  readonly clock: Clock;
  private readonly seed: number;
  private defaults: LinkConditions | undefined;
  private readonly sockets = new Map<string, SimSocketImpl>();
  private readonly links = new Map<string, LinkShaper>();
  private readonly taps = new Set<(datagram: TappedDatagram) => void>();
  private nextPort = FIRST_EPHEMERAL_PORT;
  /** Datagrams on their way. */
  inFlight = 0;
  /** Datagrams that arrived where no socket was bound (any more). */
  undeliverable = 0;

  constructor(options: SimNetworkOptions) {
    this.clock = options.clock;
    this.seed = (options.seed ?? 1) >>> 0;
    this.defaults = options.conditions;
  }

  /**
   * Opens a socket at `address`. Port 0 picks a free port. Throws when the address is taken, as a
   * real bind would fail (a mistake in the test, not something a peer does).
   */
  bind(address: NetAddress): SimSocket {
    let local = address;
    if (address.port === 0) {
      while (this.sockets.has(addressKey({ host: address.host, port: this.nextPort }))) this.nextPort++;
      local = { host: address.host, port: this.nextPort++ };
    }
    const key = addressKey(local);
    if (this.sockets.has(key)) throw new Error(`simulated address ${formatAddress(local)} is already in use`);
    const socket = new SimSocketImpl(this, { host: local.host, port: local.port });
    this.sockets.set(key, socket);
    return socket;
  }

  /** Called by a socket when it closes. */
  unbind(socket: SimSocket): void {
    const key = addressKey(socket.local);
    if (this.sockets.get(key) === socket) this.sockets.delete(key);
  }

  private link(from: NetAddress, to: NetAddress): LinkShaper {
    const key = `${addressKey(from)}>${addressKey(to)}`;
    let link = this.links.get(key);
    if (link === undefined) {
      link = new LinkShaper(this.defaults, hash32(`${this.seed}|${key}`), this.clock.now());
      this.links.set(key, link);
    }
    return link;
  }

  /** Sets the conditions of every link, existing and future, in both directions. */
  setConditions(conditions: LinkConditions | undefined): void {
    this.defaults = conditions;
    const now = this.clock.now();
    for (const link of this.links.values()) link.setConditions(conditions, now);
  }

  /** Sets the conditions of the one direction `from` → `to`. */
  setLink(from: NetAddress, to: NetAddress, conditions: LinkConditions | undefined): void {
    this.link(from, to).setConditions(conditions, this.clock.now());
  }

  /** Cuts the link between `a` and `b`: nothing gets through in either direction until `mend`. */
  cut(a: NetAddress, b: NetAddress): void {
    this.link(a, b).cut = true;
    this.link(b, a).cut = true;
  }

  /** Undoes `cut`. Datagrams lost meanwhile stay lost. */
  mend(a: NetAddress, b: NetAddress): void {
    this.link(a, b).cut = false;
    this.link(b, a).cut = false;
  }

  /** What the direction `from` → `to` did so far (a copy). */
  stats(from: NetAddress, to: NetAddress): LinkStats {
    return { ...this.link(from, to).stats };
  }

  /** The sum of every link's statistics. */
  totals(): LinkStats {
    const sum = zeroLinkStats();
    for (const link of this.links.values()) {
      for (const key of Object.keys(sum) as (keyof LinkStats)[]) sum[key] += link.stats[key];
    }
    return sum;
  }

  /** Watches every datagram as it is sent, before loss and delay. Returns a function that stops watching. */
  tap(listener: (datagram: TappedDatagram) => void): () => void {
    this.taps.add(listener);
    return () => void this.taps.delete(listener);
  }

  /**
   * Delivers `data` to the socket at `to` right now, as if it came from `from`: no link, no delay,
   * and `from` need not exist. This is how tests forge, replay and fuzz datagrams.
   */
  inject(from: NetAddress, to: NetAddress, data: Uint8Array): void {
    this.deliver({ host: from.host, port: from.port }, to, data.slice());
  }

  /** A socket sends: copy, tap, shape, schedule. */
  route(from: NetAddress, to: NetAddress, data: Uint8Array): void {
    const now = this.clock.now();
    if (this.taps.size > 0) for (const tap of [...this.taps]) tap({ from, to, data: data.slice(), at: now });
    const arrivals = this.link(from, to).plan(now);
    for (const arrival of arrivals) {
      const bytes = applyDamage(data, arrival);
      this.inFlight++;
      this.clock.at(arrival.at, () => {
        this.inFlight--;
        this.deliver(from, to, bytes);
      });
    }
  }

  private deliver(from: NetAddress, to: NetAddress, data: Uint8Array): void {
    const socket = this.sockets.get(addressKey(to));
    if (socket === undefined || socket.closed || socket.handler === undefined) {
      this.undeliverable++;
      return;
    }
    socket.handler(data, from);
  }
}

/** Makes a simulated network. */
export function createSimNetwork(options: SimNetworkOptions): SimNetwork {
  return new SimNetwork(options);
}
