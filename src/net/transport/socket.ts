/**
 * The datagram socket the transport runs on.
 *
 * The transport never touches `node:dgram` itself: it talks to this interface, so the same code runs
 * on a real UDP socket (`udp.ts`), on the in-memory simulated network of `src/net/sim` (tests, with a
 * virtual clock), on a real socket wrapped in simulated bad weather (`src/net/sim/impair.ts`), and
 * later on a relay socket whose "address" is a route through a relay rather than an IP and port.
 */

/** Where a datagram goes to or came from. For UDP: an IP literal and a port. */
export interface NetAddress {
  readonly host: string;
  readonly port: number;
}

/** Called for each datagram that arrives. The receiver owns `data` and may keep it. */
export type DatagramHandler = (data: Uint8Array, from: NetAddress) => void;

/** Why a socket operation failed, in terms the Multiplayer screen can act on. */
export type SocketErrorKind =
  /** The system refused to send to the local network. On macOS this is what a denied Local Network permission looks like. */
  | 'local-network-denied'
  /** No route to the address, or the network is down. */
  | 'unreachable'
  /** The datagram was larger than the system allows. */
  | 'too-large'
  /** The socket is closed. */
  | 'closed'
  /** Anything else. */
  | 'other';

/** A socket failure. Never thrown: it arrives at the error handler. */
export interface SocketError {
  readonly kind: SocketErrorKind;
  /** The system's error code when there is one (`EHOSTUNREACH`, `EADDRINUSE`, …). */
  readonly code: string | undefined;
  readonly message: string;
  /** The destination of the failed send, when the failure belongs to one. */
  readonly to: NetAddress | undefined;
}

/** Called for each socket failure. */
export type SocketErrorHandler = (error: SocketError) => void;

/** An open datagram socket. */
export interface DatagramSocket {
  /** The address this socket is bound to. */
  readonly local: NetAddress;
  /** True after `close()`. */
  readonly closed: boolean;
  /**
   * Sends one datagram. Never throws: a failure arrives at the error handler, and a datagram may
   * always be lost without one. The socket may hold on to `data` until the datagram has left, so
   * callers pass a buffer they will not change afterwards (the transport builds a fresh one for
   * every datagram).
   */
  send(data: Uint8Array, to: NetAddress): void;
  /**
   * Sets the one receiver of incoming datagrams (replacing the previous one); undefined drops them.
   * The handler gets a plain `Uint8Array` (never a subclass such as Node's Buffer) that it may keep.
   */
  receive(handler: DatagramHandler | undefined): void;
  /** Sets the one receiver of failures (replacing the previous one). */
  errors(handler: SocketErrorHandler | undefined): void;
  /** Closes the socket. Safe to call twice. Resolves when the system has let go of the port. */
  close(): Promise<void>;
}

/** The longest host text accepted in an address (an IPv6 literal with a zone fits). */
export const MAX_HOST_CHARS = 64;

/** True for a usable port number. */
export function isValidPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

/** One line for an address: `host:port`, with IPv6 literals in brackets. */
export function formatAddress(address: NetAddress): string {
  return address.host.includes(':') ? `[${address.host}]:${address.port}` : `${address.host}:${address.port}`;
}

/** The key two equal addresses share (host compared without case). */
export function addressKey(address: NetAddress): string {
  return `${address.host.toLowerCase()}|${address.port}`;
}

/** True when both name the same host and port. */
export function sameAddress(a: NetAddress, b: NetAddress): boolean {
  return a.port === b.port && a.host.toLowerCase() === b.host.toLowerCase();
}

/**
 * Reads `host:port` or `[v6]:port` as typed by a person. Returns undefined for anything else: no
 * name lookups happen here, and the host is kept only when it is made of address characters.
 */
export function parseAddress(text: string): NetAddress | undefined {
  const t = text.trim();
  if (t.length === 0 || t.length > MAX_HOST_CHARS + 8) return undefined;
  let host: string;
  let portText: string;
  if (t.startsWith('[')) {
    const close = t.indexOf(']');
    if (close < 0 || t[close + 1] !== ':') return undefined;
    host = t.slice(1, close);
    portText = t.slice(close + 2);
  } else {
    const colon = t.lastIndexOf(':');
    if (colon <= 0 || t.indexOf(':') !== colon) return undefined;
    host = t.slice(0, colon);
    portText = t.slice(colon + 1);
  }
  if (host.length === 0 || host.length > MAX_HOST_CHARS || !/^[0-9A-Za-z.:%_-]+$/.test(host)) return undefined;
  if (!/^[0-9]{1,5}$/.test(portText)) return undefined;
  const port = Number(portText);
  if (!isValidPort(port)) return undefined;
  return { host, port };
}

/** Maps a system error code to what the user can do about it. */
export function classifySocketError(code: string | undefined): SocketErrorKind {
  switch (code) {
    case 'EHOSTUNREACH':
    case 'EPERM':
    case 'EACCES':
      // macOS answers EHOSTUNREACH ("No route to host") when Local Network access is denied to the
      // terminal app (report 05 §4.1); Linux firewalls that reject outgoing packets give EPERM.
      return 'local-network-denied';
    case 'ENETUNREACH':
    case 'ENETDOWN':
    case 'EADDRNOTAVAIL':
    case 'EHOSTDOWN':
      return 'unreachable';
    case 'EMSGSIZE':
      return 'too-large';
    case 'ERR_SOCKET_DGRAM_NOT_RUNNING':
    case 'EBADF':
      return 'closed';
    default:
      return 'other';
  }
}
