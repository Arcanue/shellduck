/**
 * The real socket: UDP over `node:dgram`, behind the `DatagramSocket` interface. This is the only
 * file of the transport that imports a Node module.
 *
 * Rules it keeps:
 * - Addresses are IP literals. A host that is not one is refused before the system sees it, so no
 *   text from a peer or a person can ever cause a name lookup.
 * - Nothing throws after the socket is open. A send the system refuses arrives at the error handler
 *   with a `kind` the Multiplayer screen can explain (`'local-network-denied'` is what macOS answers
 *   when the terminal app was denied Local Network access, report 05 §4.1).
 * - The socket always has an 'error' listener: an unhandled 'error' event would end the process.
 * - No address or port sharing (`reuseAddr` off): a second hub on the same port fails to bind
 *   instead of silently splitting the traffic.
 */

import { createSocket } from 'node:dgram';
import type { Socket } from 'node:dgram';
import { isIP } from 'node:net';
import { MAX_DATAGRAM_BYTES } from './config.js';
import { classifySocketError, isValidPort } from './socket.js';
import type { DatagramHandler, DatagramSocket, NetAddress, SocketError, SocketErrorHandler } from './socket.js';

/** How to open a UDP socket. */
export interface UdpSocketOptions {
  /** Local IP to bind. Default '0.0.0.0' (every IPv4 interface), or '::' for 'udp6'. Use '127.0.0.1' for same-machine play and tests. */
  readonly host?: string;
  /** Local port. Default 0: the system picks a free one (read it from `local.port`). */
  readonly port?: number;
  /** Address family. Default 'udp4'. */
  readonly family?: 'udp4' | 'udp6';
  /** Let the process exit while the socket is open. Default false. */
  readonly unref?: boolean;
}

/** Why a UDP socket could not be opened. */
export class UdpBindError extends Error {
  override readonly name = 'UdpBindError';
  /** The system's code (`EADDRINUSE`, `EACCES`, `EADDRNOTAVAIL`, …) when there is one. */
  readonly code: string | undefined;
  /** 'in-use': another program has the port. 'denied': the system does not allow it. */
  readonly kind: 'in-use' | 'denied' | 'bad-address' | 'other';

  constructor(message: string, code: string | undefined) {
    super(message);
    this.code = code;
    this.kind = code === 'EADDRINUSE' ? 'in-use' : code === 'EACCES' || code === 'EPERM' ? 'denied' : code === 'EADDRNOTAVAIL' || code === 'EINVAL' ? 'bad-address' : 'other';
  }
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class UdpSocket implements DatagramSocket {
  readonly local: NetAddress;
  closed = false;
  private readonly socket: Socket;
  private handler: DatagramHandler | undefined = undefined;
  private errorHandler: SocketErrorHandler | undefined = undefined;
  private closing: Promise<void> | undefined = undefined;
  /** Datagrams handed to the system whose completion callback has not run yet. */
  private inFlight = 0;
  private flushed: (() => void) | undefined = undefined;

  constructor(socket: Socket, local: NetAddress) {
    this.socket = socket;
    this.local = local;
    socket.on('message', (message, remote) => {
      if (this.closed || this.handler === undefined) return;
      // Node hands over a Buffer, whose slice() is a view where a Uint8Array's is a copy. The
      // transport is written for the second, so it gets a plain Uint8Array over the same bytes.
      this.handler(new Uint8Array(message.buffer, message.byteOffset, message.byteLength), { host: remote.address, port: remote.port });
    });
    socket.on('error', (error) => this.report(error, undefined));
  }

  private report(error: unknown, to: NetAddress | undefined): void {
    const code = errorCode(error);
    const failure: SocketError = { kind: classifySocketError(code), code, message: errorMessage(error), to };
    this.errorHandler?.(failure);
  }

  send(data: Uint8Array, to: NetAddress): void {
    if (this.closed) {
      this.errorHandler?.({ kind: 'closed', code: 'ERR_SOCKET_DGRAM_NOT_RUNNING', message: 'the socket is closed', to });
      return;
    }
    if (data.length > MAX_DATAGRAM_BYTES) {
      this.errorHandler?.({ kind: 'too-large', code: 'EMSGSIZE', message: `a datagram of ${data.length} bytes exceeds ${MAX_DATAGRAM_BYTES}`, to });
      return;
    }
    if (typeof to.host !== 'string' || isIP(to.host) === 0 || !isValidPort(to.port)) {
      this.errorHandler?.({ kind: 'unreachable', code: undefined, message: 'the destination is not an IP address and port', to });
      return;
    }
    this.inFlight++;
    try {
      this.socket.send(data, to.port, to.host, (error) => {
        this.inFlight--;
        if (error !== null && error !== undefined && !this.closed) this.report(error, to);
        if (this.inFlight === 0) this.flushed?.();
      });
    } catch (error) {
      this.inFlight--;
      this.report(error, to);
    }
  }

  receive(handler: DatagramHandler | undefined): void {
    this.handler = handler;
  }

  errors(handler: SocketErrorHandler | undefined): void {
    this.errorHandler = handler;
  }

  close(): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    this.closed = true;
    this.handler = undefined;
    // A datagram handed to send() right before close() (a goodbye) still goes: Node resolves the
    // destination on the next turn, and closing first would drop it. New sends are refused already.
    this.closing = new Promise<void>((resolve) => {
      const finish = (): void => {
        try {
          this.socket.close(() => resolve());
        } catch {
          // Already closed underneath us.
          resolve();
        }
      };
      if (this.inFlight === 0) finish();
      else this.flushed = finish;
    });
    return this.closing;
  }
}

/**
 * Opens and binds a UDP socket. Rejects with `UdpBindError` when the system refuses (the port is
 * taken, the address is not ours).
 */
export function openUdpSocket(options: UdpSocketOptions = {}): Promise<DatagramSocket> {
  const family = options.family ?? 'udp4';
  const host = options.host ?? (family === 'udp4' ? '0.0.0.0' : '::');
  const port = options.port ?? 0;
  return new Promise<DatagramSocket>((resolve, reject) => {
    if (isIP(host) === 0 || !Number.isInteger(port) || port < 0 || port > 65535) {
      reject(new UdpBindError(`cannot bind ${host}:${port}: not an IP address and port`, 'EINVAL'));
      return;
    }
    let socket: Socket;
    try {
      socket = createSocket({ type: family, reuseAddr: false });
    } catch (error) {
      reject(new UdpBindError(errorMessage(error), errorCode(error)));
      return;
    }
    const onError = (error: Error): void => {
      try {
        socket.close();
      } catch {
        // Never bound: nothing to close.
      }
      reject(new UdpBindError(errorMessage(error), errorCode(error)));
    };
    socket.once('error', onError);
    socket.bind(port, host, () => {
      socket.removeListener('error', onError);
      const bound = socket.address();
      if (options.unref === true) socket.unref();
      resolve(new UdpSocket(socket, { host: bound.address, port: bound.port }));
    });
  });
}
