/**
 * Binding the hub endpoint: **the bind is the lock** (docs/architecture/hub.md §4).
 *
 * `listen()` on the path; on EADDRINUSE, connect to it: a listener that speaks the hub protocol
 * means another hub is alive (`duplicate`); ECONNREFUSED means a socket left by a killed hub. That
 * one is removed only under a bind lock (`<socket>.lock`, O_EXCL) after a second probe, and the new
 * socket is bound while the lock is held, so two hubs that find the same stale socket can never both
 * end up listening. Clients never remove sockets (endpoint.ts).
 *
 * **A squatted endpoint.** A Windows pipe name is global and guessable, so another program can hold
 * it first (libuv binds with FILE_FLAG_FIRST_PIPE_INSTANCE, so the hub never shares it); a stray
 * process of the same user can do the same to the Unix socket. "Something accepted the connection"
 * is therefore not "a hub runs": the probe sends one `hello` with a token no hub has
 * (`identifyListener`). A hub answers it with a protocol line (`unauthorized`), whatever its
 * version. A listener that answers anything else is not a hub: the bind **fails** with a message
 * that says so, instead of `duplicate` (which sent the request to a hub that does not exist and
 * left "another hub is running but did not answer"). A listener that answers nothing is a hub only
 * when `run/hub.json` names a live process for this endpoint (a hub whose event loop is busy);
 * otherwise it is asked twice more (a hub may be between its bind and its first tick, or closing)
 * and then reported as not a hub.
 */

import { lstat, open, rm, stat } from 'node:fs/promises';
import type { Server, Socket } from 'node:net';
import { FILE_MODE, type HubEndpoint } from '../contracts/home.js';
import { createLineSplitter, encodeLine, makeRequest, parseServerMessage } from '../contracts/ipc.js';
import { errnoCode } from '../contracts/runner.js';
import { connectEndpoint } from './endpoint.js';

/** The timings binding uses (from HubServerLimits). */
export interface BindLimits {
  /** Connect timeout when probing an endpoint that is in use. */
  readonly probeMs: number;
  /** A bind lock older than this belongs to a dead hub and is removed. */
  readonly bindLockStaleMs: number;
}

/** Resolves after `ms`. */
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The `code` of a Node error, if any (the contract's one errno reading; re-exported for server.ts). */
export { errnoCode };

function listenOnce(server: Server, path: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const onError = (error: Error): void => {
      server.removeListener('listening', onListening);
      resolve(errnoCode(error) ?? 'EUNKNOWN');
    };
    const onListening = (): void => {
      server.removeListener('error', onError);
      resolve(undefined);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    try {
      server.listen({ path, exclusive: true });
    } catch (error) {
      server.removeListener('error', onError);
      server.removeListener('listening', onListening);
      resolve(errnoCode(error) ?? 'EUNKNOWN');
    }
  });
}

async function takeBindLock(lock: string, now: number, staleMs: number): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(lock, 'wx', FILE_MODE);
      await handle.close();
      return true;
    } catch (error) {
      if (errnoCode(error) !== 'EEXIST') return false;
      const st = await stat(lock).catch(() => undefined);
      if (st === undefined || now - st.mtimeMs < staleMs) return false;
      await rm(lock, { force: true }).catch(() => undefined);
    }
  }
  return false;
}

/** The outcome of `bindEndpoint`. */
export type BindResult = { readonly kind: 'bound'; readonly server: Server } | { readonly kind: 'duplicate' } | { readonly kind: 'failed'; readonly message: string };

/**
 * What holds an endpoint that accepted a connection: a `hub` (it answered with a protocol line),
 * something that is `not-a-hub` (it answered something else), or a listener that stayed `silent`
 * (no complete line within the time: a busy hub, a hub that is closing, or a squatter).
 */
export type ListenerKind = 'hub' | 'not-a-hub' | 'silent';

/** A token no hub can have: tokens are random, and this one is the fixed all-zero string. */
const PROBE_TOKEN = '0'.repeat(64);

/** How often a silent listener nobody vouches for is asked before the bind gives up on it. */
const SILENT_TRIES = 3;

/**
 * Asks the listener behind `socket` whether it is a hub: one `hello` with a token no hub has. Every
 * hub version answers it with one protocol line (`unauthorized`, or `bad-request` /
 * `version-mismatch` from a hub that reads the line differently) and closes. Destroys the socket.
 * Nothing secret is sent: a squatter learns only that a hub tried to start.
 */
export function identifyListener(socket: Socket, timeoutMs: number): Promise<ListenerKind> {
  return new Promise((resolve) => {
    const splitter = createLineSplitter();
    let settled = false;
    const finish = (kind: ListenerKind): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(kind);
    };
    const timer = setTimeout(() => finish('silent'), Math.max(1, timeoutMs));
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      const line = splitter.push(chunk)[0];
      if (line !== undefined) return finish(parseServerMessage(line)?.kind === 'response' ? 'hub' : 'not-a-hub');
      if (splitter.overflow) finish('not-a-hub');
    });
    // Closed without a line: a hub that is closing (or full) drops new connections just like that.
    socket.on('close', () => finish('silent'));
    socket.on('error', () => finish('silent'));
    try {
      socket.write(encodeLine(makeRequest('hello', { client: 'sudocade-hub-bind', version: '0.0.0' }, { id: 'bind-probe', token: PROBE_TOKEN })));
    } catch {
      finish('silent');
    }
  });
}

/** What `bindEndpoint` may ask about the home it binds for. */
export interface BindContext {
  /**
   * True when `run/hub.json` names a live process for this endpoint: a hub that does not answer the
   * probe in time (its event loop is busy) is still a hub. Default: nobody vouches for a silent
   * listener.
   */
  readonly hubRecorded?: () => Promise<boolean>;
}

/** Binds the endpoint (see the module comment). `makeServer` must attach the connection handler. */
export async function bindEndpoint(endpoint: HubEndpoint, makeServer: () => Server, limits: BindLimits, now: () => number, context: BindContext = {}): Promise<BindResult> {
  const where = endpoint.kind === 'unix' ? 'the hub socket' : 'the hub pipe';
  const squatted = (how: string): BindResult => ({
    kind: 'failed',
    message: `${where} ${endpoint.path} is held by another program that is not a Sudocade hub (${how}); close that program and start the hub again`,
  });
  let silent = 0;
  for (let attempt = 0; attempt < 10; attempt++) {
    const server = makeServer();
    const code = await listenOnce(server, endpoint.path);
    if (code === undefined) return { kind: 'bound', server };
    if (code !== 'EADDRINUSE') return { kind: 'failed', message: `cannot bind ${where} ${endpoint.path} (${code})` };
    const probe = await connectEndpoint(endpoint, limits.probeMs);
    if (probe.ok) {
      const kind = await identifyListener(probe.socket, limits.probeMs);
      if (kind === 'hub') return { kind: 'duplicate' };
      if (kind === 'not-a-hub') return squatted('it does not speak the hub protocol');
      // Silent. A hub on record that is merely busy is a duplicate, as before.
      if ((await context.hubRecorded?.().catch(() => false)) === true) return { kind: 'duplicate' };
      if (++silent >= SILENT_TRIES) return squatted('it accepts connections and answers nothing, and no running hub is on record');
      await sleep(25 * (attempt + 1));
      continue;
    }
    if (probe.reason === 'timeout') return { kind: 'failed', message: `${where} is held by a process that does not answer; close the other hub window, or run \`sudocade doctor\`` };
    if (probe.reason === 'denied') return { kind: 'failed', message: `${where} ${endpoint.path} belongs to someone else` };
    if (endpoint.kind === 'pipe' || probe.reason === 'absent') {
      // A pipe vanishes with its owner, and a socket that just went away needs no cleanup: retry.
      await sleep(25 * (attempt + 1));
      continue;
    }
    // ECONNREFUSED: a socket left behind by a hub that was killed. Remove it under the bind lock.
    const lock = `${endpoint.path}.lock`;
    if (!(await takeBindLock(lock, now(), limits.bindLockStaleMs))) {
      await sleep(25 * (attempt + 1));
      continue;
    }
    try {
      // Let a hub that is between bind() and listen() finish, then look again while holding the lock.
      await sleep(15);
      const again = await connectEndpoint(endpoint, limits.probeMs);
      if (again.ok) {
        // Whoever it is bound it while this hub waited for the lock: the next round identifies them.
        again.socket.destroy();
        continue;
      }
      if (again.reason === 'refused') {
        const st = await lstat(endpoint.path).catch(() => undefined);
        if (st !== undefined && !st.isSocket()) return { kind: 'failed', message: `${endpoint.path} exists and is not a socket; remove it and try again` };
        await rm(endpoint.path, { force: true }).catch(() => undefined);
      }
      const fresh = makeServer();
      const code2 = await listenOnce(fresh, endpoint.path);
      if (code2 === undefined) return { kind: 'bound', server: fresh };
      if (code2 !== 'EADDRINUSE') return { kind: 'failed', message: `cannot bind ${where} ${endpoint.path} (${code2})` };
      // Someone bound it first: the next probe finds them.
    } finally {
      await rm(lock, { force: true }).catch(() => undefined);
    }
  }
  return { kind: 'failed', message: `cannot bind ${where} ${endpoint.path} (it stays busy)` };
}
