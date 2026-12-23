/**
 * The sockets discovery uses, as interfaces. The real ones (node:dgram) are in node-socket.ts; tests
 * use `MemoryNetwork`, so AUTOMATED TESTS NEVER SEND REAL MULTICAST.
 */

import type { Clock } from './clock.js';

export const MDNS_PORT = 5353;
export const MDNS_IPV4 = '224.0.0.251';
export const MDNS_IPV6 = 'ff02::fb';

export interface PacketSource {
  readonly address: string;
  readonly port: number;
}

/** Why a socket could not do its job, in terms the UI can explain (explainer.ts). */
export type SocketProblem =
  /** The port is taken and could not be shared (another program bound 5353 exclusively). */
  | 'port-in-use'
  /** The system refused: macOS Local Network permission (EHOSTUNREACH/EPERM), a firewall. */
  | 'blocked'
  /** No usable network interface (Wi-Fi off, only loopback). */
  | 'no-network'
  /** Anything else; `detail` carries the system message. */
  | 'failed';

export interface SocketError {
  readonly problem: SocketProblem;
  readonly detail: string;
}

/** The multicast DNS socket: joined to 224.0.0.251 (and ff02::fb) on every usable interface, port 5353. */
export interface MdnsSocket {
  /** Sends to the mDNS group on every interface. */
  sendMulticast(data: Uint8Array): void;
  sendUnicast(data: Uint8Array, to: PacketSource): void;
  onPacket(handler: (data: Uint8Array, from: PacketSource) => void): void;
  onError(handler: (error: SocketError) => void): void;
  /**
   * Called after a multicast send left on every interface without an error: the network works again,
   * so a `blocked`/`no-network`/`failed` status can return to `active`.
   */
  onMulticastSent(handler: () => void): void;
  /** Addresses of this machine to put in A/AAAA records (no loopback). */
  localAddresses(): readonly string[];
  /** Called when `localAddresses()` changed (a Wi-Fi switch, a new DHCP lease), so records are announced again. */
  onAddressesChanged(handler: (addresses: readonly string[]) => void): void;
  /**
   * `shared`: on port 5353 beside the system responder. `query-only`: 5353 could not be shared, the
   * socket sits on a random port; it can ask but nobody hears what it announces (RFC 6762 §11).
   */
  readonly mode: 'shared' | 'query-only';
  close(): void;
}

/** A plain UDP socket on the game port (manual join and the double knock). */
export interface DatagramPort {
  readonly port: number;
  send(data: Uint8Array, to: PacketSource): void;
  onPacket(handler: (data: Uint8Array, from: PacketSource) => void): () => void;
  onError(handler: (error: SocketError) => void): () => void;
  close(): void;
}

// ------------------------------------------------------------------------------------------------
// In-memory network

export interface MemoryHostOptions {
  /** The host's addresses; the first is the packet source address. */
  readonly addresses: readonly string[];
  /** Drops every multicast packet this host would receive (a firewall or client isolation). */
  readonly blockMulticastIn?: boolean;
  /** Fails every multicast send with `blocked` (the macOS Local Network prompt was denied). */
  readonly blockMulticastOut?: boolean;
  /** Stands for a socket that could not share 5353 (see `MdnsSocket.mode`). */
  readonly mode?: 'shared' | 'query-only';
}

/** A socket on the in-memory network, with the knobs a test turns while it runs. */
export interface MemorySocket extends MdnsSocket {
  /** The host moved (a Wi-Fi switch): new addresses, the first is the new packet source. */
  setAddresses(addresses: readonly string[]): void;
  /** The person allowed (false) or denied (true) multicast sends. */
  setBlockedOut(blocked: boolean): void;
}

/** The port a query-only memory socket sends from (any port but 5353). */
const QUERY_ONLY_PORT = 49153;

interface MemoryMember {
  host: { addresses: readonly string[]; blockMulticastIn: boolean; blockMulticastOut: boolean };
  readonly handlers: ((data: Uint8Array, from: PacketSource) => void)[];
  readonly errors: ((e: SocketError) => void)[];
  readonly sent: (() => void)[];
  readonly moved: ((addresses: readonly string[]) => void)[];
  readonly mode: 'shared' | 'query-only';
  closed: boolean;
}

/**
 * A multicast LAN in memory: every packet is delivered `latencyMs` later through the clock, copied so a
 * receiver cannot change the sender's bytes. `drop` lets a test lose packets on purpose.
 */
export class MemoryNetwork {
  private readonly members: MemoryMember[] = [];
  /** Every packet sent, for tests that inspect what went on the wire. */
  readonly log: { from: string; to: string; data: Uint8Array }[] = [];
  drop: (data: Uint8Array, from: string, to: string) => boolean = () => false;
  private readonly clock: Clock;
  private readonly latencyMs: number;

  constructor(clock: Clock, latencyMs = 1) {
    this.clock = clock;
    this.latencyMs = latencyMs;
  }

  attach(host: MemoryHostOptions): MemorySocket {
    const member: MemoryMember = {
      host: { addresses: [...host.addresses], blockMulticastIn: host.blockMulticastIn ?? false, blockMulticastOut: host.blockMulticastOut ?? false },
      handlers: [],
      errors: [],
      sent: [],
      moved: [],
      mode: host.mode ?? 'shared',
      closed: false,
    };
    this.members.push(member);
    const mode = member.mode;
    // A query-only socket sends from a random port, so its responses are ignored by RFC 6762 §11.
    const port = mode === 'shared' ? MDNS_PORT : QUERY_ONLY_PORT;
    const source = (): PacketSource => ({ address: member.host.addresses[0]!, port });
    const deliver = (to: MemoryMember, data: Uint8Array, dest: string): void => {
      const from = source();
      if (this.drop(data, from.address, dest)) return;
      const copy = Uint8Array.from(data);
      this.clock.setTimeout(() => {
        if (to.closed) return;
        for (const h of to.handlers) h(copy, from);
      }, this.latencyMs);
    };
    return {
      mode,
      sendMulticast: (data) => {
        if (member.closed) return;
        if (member.host.blockMulticastOut) {
          const err: SocketError = { problem: 'blocked', detail: 'send EHOSTUNREACH 224.0.0.251:5353' };
          this.clock.setTimeout(() => member.errors.forEach((h) => h(err)), 0);
          return;
        }
        this.log.push({ from: source().address, to: MDNS_IPV4, data: Uint8Array.from(data) });
        // Multicast loops back to the sender too, as IP_MULTICAST_LOOP does by default. A query-only
        // socket is not on 5353, so the group's traffic never reaches it.
        for (const m of this.members) {
          if (m.closed || (m.host.blockMulticastIn && m !== member)) continue;
          if (m !== member && m.mode === 'query-only') continue;
          deliver(m, data, MDNS_IPV4);
        }
        this.clock.setTimeout(() => {
          if (!member.closed) member.sent.forEach((h) => h());
        }, 0);
      },
      sendUnicast: (data, to) => {
        if (member.closed) return;
        this.log.push({ from: source().address, to: to.address, data: Uint8Array.from(data) });
        const target = this.members.find((m) => !m.closed && m.host.addresses.includes(to.address));
        if (target && to.port === (target.mode === 'query-only' ? QUERY_ONLY_PORT : MDNS_PORT)) deliver(target, data, to.address);
      },
      onPacket: (h) => void member.handlers.push(h),
      onError: (h) => void member.errors.push(h),
      onMulticastSent: (h) => void member.sent.push(h),
      localAddresses: () => member.host.addresses,
      onAddressesChanged: (h) => void member.moved.push(h),
      setAddresses: (addresses) => {
        if (addresses.length === 0) throw new Error('a memory host needs at least one address');
        member.host.addresses = [...addresses];
        const current = member.host.addresses;
        member.moved.forEach((h) => h(current));
      },
      setBlockedOut: (blocked) => {
        member.host.blockMulticastOut = blocked;
      },
      close: () => {
        member.closed = true;
      },
    };
  }

  /** Sends raw bytes into the network as if from `source` (for hostile-input tests). */
  inject(data: Uint8Array, source: PacketSource): void {
    for (const m of this.members) {
      if (m.closed) continue;
      const copy = Uint8Array.from(data);
      this.clock.setTimeout(() => m.handlers.forEach((h) => h(copy, source)), this.latencyMs);
    }
  }
}
