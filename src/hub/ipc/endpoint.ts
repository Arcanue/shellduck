/**
 * Reaching the hub endpoint (contracts/home.ts `HubEndpoint`): a Unix socket in a private directory,
 * or a Windows named pipe.
 *
 * A connect resolves to a socket or to one of the contract's `ConnectFailure`s, never throws:
 * - `absent`: nothing there (ENOENT), or the socket's directory does not exist yet;
 * - `refused`: a socket file nobody listens on (ECONNREFUSED): a stale one from a killed hub;
 * - `timeout`: something holds the endpoint but does not answer in time (a hung hub; a full
 *   backlog, EAGAIN; every pipe instance busy, EBUSY);
 * - `denied`: not ours (EACCES/EPERM, or the directory fails `privateDirProblems`).
 *
 * Clients never unlink a stale socket: between a new hub's bind() and listen() a connect is refused
 * too, so only the hub (under its bind lock, server.ts) may remove one.
 */

import { connect, type Socket } from 'node:net';
import type { HubEndpoint } from '../contracts/home.js';
import type { ConnectFailure } from '../contracts/open.js';
import { tightenOwnedDir, type DirOwner } from '../home/index.js';

/** The outcome of a connect. */
export type EndpointConnect = { readonly ok: true; readonly socket: Socket } | { readonly ok: false; readonly reason: ConnectFailure; readonly code?: string };

/** Maps a connect error code to a ConnectFailure. */
export function connectFailureOf(code: string | undefined): ConnectFailure {
  switch (code) {
    case 'ECONNREFUSED':
    case 'ENOTSOCK':
      return 'refused';
    case 'EACCES':
    case 'EPERM':
      return 'denied';
    case 'ETIMEDOUT':
    case 'EAGAIN':
    case 'EBUSY':
      return 'timeout';
    default:
      // ENOENT, ENOTDIR, ENAMETOOLONG and anything unexpected: treat as no hub. A new hub's own bind
      // then says what is wrong.
      return 'absent';
  }
}

/**
 * Checks a Unix endpoint's directory before connecting: `absent` when it does not exist, `denied`
 * when it is not private to this user. Undefined when fine (and always for pipes). A directory this
 * user owns whose mode is merely loose (0777 after a backup restore) is tightened to 0700 first
 * (`tightenOwnedDir`), so `denied` means what its message says: owned by someone else, or a symlink.
 */
export async function endpointDirFailure(endpoint: HubEndpoint, owner: DirOwner): Promise<ConnectFailure | undefined> {
  if (endpoint.kind !== 'unix') return undefined;
  const check = await tightenOwnedDir(endpoint.dir, owner);
  if (check.ok) return undefined;
  return check.exists ? 'denied' : 'absent';
}

/** Connects to the endpoint within `timeoutMs`. Never throws. */
export function connectEndpoint(endpoint: HubEndpoint, timeoutMs: number): Promise<EndpointConnect> {
  return new Promise((resolve) => {
    let settled = false;
    let socket: Socket;
    const finish = (result: EndpointConnect): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('error', onError);
      socket.removeListener('connect', onConnect);
      if (!result.ok) socket.destroy();
      // An error before the caller attaches its own listener must not become an uncaught exception.
      else socket.on('error', () => undefined);
      resolve(result);
    };
    const onError = (error: NodeJS.ErrnoException): void => finish({ ok: false, reason: connectFailureOf(error.code), ...(error.code !== undefined ? { code: error.code } : {}) });
    const onConnect = (): void => finish({ ok: true, socket });
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), Math.max(1, timeoutMs));
    try {
      socket = connect({ path: endpoint.path });
    } catch (error) {
      clearTimeout(timer);
      settled = true;
      const code = (error as NodeJS.ErrnoException).code;
      resolve({ ok: false, reason: connectFailureOf(code), ...(code !== undefined ? { code } : {}) });
      return;
    }
    socket.once('error', onError);
    socket.once('connect', onConnect);
  });
}

/** Connects after the directory check (`endpointDirFailure`). */
export async function connectChecked(endpoint: HubEndpoint, owner: DirOwner, timeoutMs: number): Promise<EndpointConnect> {
  const dir = await endpointDirFailure(endpoint, owner);
  if (dir !== undefined) return { ok: false, reason: dir };
  return connectEndpoint(endpoint, timeoutMs);
}
