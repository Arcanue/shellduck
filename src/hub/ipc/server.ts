/**
 * The hub's IPC server: the singleton lock and the NDJSON v1 protocol (contracts/ipc.ts,
 * docs/architecture/hub.md §4).
 *
 * Start (`startHubServer`):
 * 1. Make sure `run/` and the socket's directory exist and are private (0700, `privateDirProblems`).
 * 2. Bind the endpoint (bind.ts: **the bind is the lock**; a live hub there means `duplicate`, and
 *    the caller sends it `focus` and exits 0; a socket left by a killed hub is replaced; a listener
 *    there that is not a hub, a squatted pipe name, means `failed` with a message that says so). The
 *    connection handlers exist before the bind, so a client that connects at once is served.
 * 3. chmod the socket 0600, write `run/hub.json` (0600, atomic, a fresh token), remove the launch
 *    claim (from now on the endpoint is the lock), and drop old atomic-write leftovers in `run/`.
 *
 * Types (options, the handler, limits): server-types.ts.
 *
 * Connections (every client is untrusted: any process of the same user can connect):
 * - at most `maxConnections` open (more are closed at accept) and `maxSubscribers` subscribed;
 * - a complete first line within `firstLineMs`, else closed; idle ones close after `idleMs`;
 * - lines over MAX_LINE_BYTES are answered `too-large` and the connection is closed;
 * - every line is validated (`parseRequest`); a wrong token (compared in constant time) is answered
 *   `unauthorized` and the connection is closed;
 * - per connection: at most `maxRequestsPerConnection` lines, `maxInFlight` requests at once, and a
 *   token bucket (`rateBurst`, `ratePerSecond`); past those the answer is `busy`;
 * - a client may half-close after writing its request: the answer is still delivered.
 *
 * `hello` and `subscribe` are answered here; every other op goes to the injected
 * `HubRequestHandler` (the hub's composition root). A handler throws `HubOpError` to answer an error;
 * anything else it throws becomes `internal` with a generic message (no stack, nothing secret).
 * After a successful `restart` or `quit` reply has been flushed, the server starts closing as for
 * `beginClose()` and calls `onShutdownRequested` (default: `close()`), where the hub saves, closes
 * and exits. `beginClose()` is the hub's own "I am ending" (a keyboard quit, a signal): from then on
 * every new request is answered `shutting-down` (a client waits for the hub to go, then starts a new
 * one) while the hub saves and restores. Either way the endpoint stays bound until `close()`, so no
 * second hub can start (and read the saves and stores) under one that is still writing them.
 */

import { chmod, lstat, rm } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { FILE_MODE } from '../contracts/home.js';
import {
  createLineSplitter,
  encodeLine,
  errorResponse,
  HUB_PROTOCOL_VERSION,
  type HubCloseReason,
  MAX_LINE_BYTES,
  okResponse,
  parseRequest,
  upgradeDirection,
  type HubEvent,
  type HubInfo,
  type HubRequest,
  type HubResponse,
  type HubResults,
  type LineSplitter,
  type SubscribeTopic,
} from '../contracts/ipc.js';
import { cleanUntrustedText } from '../contracts/text.js';
import { HUB_APP_ID, HUB_WINDOW_TITLE } from '../contracts/windows.js';
import { cleanupTempFiles, clearLaunchClaim, createAtomicWriter, ensurePrivateDir, isProcessAlive } from '../home/index.js';
import { bindEndpoint, errnoCode, sleep } from './bind.js';
import { hubInfoEndpoint } from './client.js';
import { connectEndpoint } from './endpoint.js';
import { HUB_SERVER_LIMITS, HubOpError, type HubServer, type HubServerLimits, type HubServerOptions, type HubServerStart, type RequestInfo } from './server-types.js';

export { HUB_SERVER_LIMITS, HubOpError } from './server-types.js';
export type { HubRequestHandler, HubServer, HubServerLimits, HubServerOptions, HubServerStart, OpRequest, RequestInfo, ServerLogLevel } from './server-types.js';
import { createHubToken, readHubInfo, removeHubInfo, tokensEqual, writeHubInfo } from './hub-info.js';


/** Per-connection state. */
interface Conn {
  readonly id: number;
  readonly socket: Socket;
  readonly splitter: LineSplitter;
  lines: number;
  inFlight: number;
  gotLine: boolean;
  peerEnded: boolean;
  ending: boolean;
  topics: Set<SubscribeTopic> | undefined;
  tokens: number;
  refilledAt: number;
  strikes: number;
  firstLineTimer: ReturnType<typeof setTimeout> | undefined;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}

const EVENT_TOPIC: Readonly<Record<HubEvent['event'], SubscribeTopic>> = Object.freeze({ 'sessions-changed': 'sessions', 'game-changed': 'game', 'hub-closing': 'hub' });

/** Binds the endpoint and serves IPC v1 (see the module comment). Never throws. */
export async function startHubServer(options: HubServerOptions): Promise<HubServerStart> {
  const limits: HubServerLimits = { ...HUB_SERVER_LIMITS, ...options.limits };
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const endpoint = options.endpoint ?? options.paths.endpoint;
  const writer = options.writer ?? createAtomicWriter({ platform: options.platform });
  const pid = options.pid ?? process.pid;
  const owner = { platform: options.platform, ...(options.uid !== undefined ? { uid: options.uid } : {}) };

  // 1. Private directories.
  const problems: string[] = [];
  const dirs = endpoint.kind === 'unix' && endpoint.dir !== options.paths.run ? [options.paths.run, endpoint.dir] : [options.paths.run];
  for (const dir of dirs) {
    const check = await ensurePrivateDir(dir, owner);
    for (const p of check.problems) problems.push(`${dir} ${p}`);
  }
  if (problems.length > 0) return { kind: 'failed', message: 'the hub directories are not private to this user', problems };

  const conns = new Set<Conn>();
  let subscribers = 0;
  let nextId = 0;
  let closing = false;
  /** `beginClose()` ran: requests are refused, the endpoint still answers. */
  let draining = false;
  let closingPublished = false;
  let shutdownAsked = false;
  let closePromise: Promise<void> | undefined;
  let listener: Server | undefined;
  let ino: number | undefined;
  const token = createHubToken();
  const startedAt = now();

  const info: Omit<HubInfo, 'token'> = {
    v: 1,
    pid,
    startedAt,
    version: options.version,
    protocol: HUB_PROTOCOL_VERSION,
    endpoint: endpoint.path,
    platform: options.platform,
    title: options.identity?.title ?? HUB_WINDOW_TITLE,
    appId: options.identity?.appId ?? HUB_APP_ID,
    terminal: options.identity?.terminal ?? {},
  };

  // ─── Connections (defined before the bind: a client may connect the moment it succeeds) ───────────────────────────────────────────────────────────────────────────────

  const write = (conn: Conn, message: HubResponse | HubEvent): Promise<void> =>
    new Promise((resolve) => {
      let line: string;
      try {
        line = encodeLine(message);
      } catch {
        const id = 'id' in message ? message.id : null;
        line = encodeLine(errorResponse(id, 'internal', 'the reply was too large'));
      }
      if (conn.socket.destroyed || !conn.socket.writable) return resolve();
      conn.socket.write(line, () => resolve());
    });

  const clearTimers = (conn: Conn): void => {
    if (conn.firstLineTimer !== undefined) clearTimeout(conn.firstLineTimer);
    if (conn.idleTimer !== undefined) clearTimeout(conn.idleTimer);
    conn.firstLineTimer = undefined;
    conn.idleTimer = undefined;
  };

  const endConn = (conn: Conn): void => {
    if (conn.ending) return;
    conn.ending = true;
    clearTimers(conn);
    conn.socket.end();
    setTimeout(() => conn.socket.destroy(), limits.closeGraceMs).unref();
  };

  const armIdle = (conn: Conn): void => {
    if (conn.idleTimer !== undefined) clearTimeout(conn.idleTimer);
    conn.idleTimer = undefined;
    if (conn.ending) return;
    if ((closing || conn.peerEnded) && conn.inFlight === 0) return endConn(conn);
    if (conn.topics !== undefined || conn.inFlight > 0 || !conn.gotLine) return;
    conn.idleTimer = setTimeout(() => endConn(conn), limits.idleMs);
  };

  const accept = (socket: Socket): void => {
    if (closing || conns.size >= limits.maxConnections) {
      socket.on('error', () => undefined);
      socket.destroy();
      return;
    }
    const conn: Conn = {
      id: ++nextId,
      socket,
      splitter: createLineSplitter(MAX_LINE_BYTES),
      lines: 0,
      inFlight: 0,
      gotLine: false,
      peerEnded: false,
      ending: false,
      topics: undefined,
      tokens: limits.rateBurst,
      refilledAt: now(),
      strikes: 0,
      firstLineTimer: undefined,
      idleTimer: undefined,
    };
    conns.add(conn);
    socket.setEncoding('utf8');
    conn.firstLineTimer = setTimeout(() => endConn(conn), limits.firstLineMs);
    socket.on('data', (chunk: string) => onData(conn, chunk));
    socket.on('end', () => {
      conn.peerEnded = true;
      if (conn.inFlight === 0) endConn(conn);
    });
    socket.on('error', () => undefined);
    socket.on('close', () => {
      clearTimers(conn);
      if (conns.delete(conn) && conn.topics !== undefined) subscribers--;
    });
  };

  const onData = (conn: Conn, chunk: string): void => {
    if (conn.ending) return;
    for (const line of conn.splitter.push(chunk)) {
      if (conn.ending) return;
      onLine(conn, line);
    }
    if (conn.splitter.overflow && !conn.ending) {
      log('debug', `ipc: connection ${conn.id} sent an oversized line`);
      void write(conn, errorResponse(null, 'too-large', 'request line is too long'));
      endConn(conn);
    }
  };

  const takeRateToken = (conn: Conn): boolean => {
    const t = now();
    conn.tokens = Math.min(limits.rateBurst, conn.tokens + ((t - conn.refilledAt) / 1000) * limits.ratePerSecond);
    conn.refilledAt = t;
    if (conn.tokens < 1) return false;
    conn.tokens -= 1;
    return true;
  };

  const onLine = (conn: Conn, line: string): void => {
    if (!conn.gotLine) {
      conn.gotLine = true;
      if (conn.firstLineTimer !== undefined) clearTimeout(conn.firstLineTimer);
      conn.firstLineTimer = undefined;
    }
    if (conn.idleTimer !== undefined) clearTimeout(conn.idleTimer);
    conn.idleTimer = undefined;
    conn.lines++;
    if (conn.lines > limits.maxRequestsPerConnection) {
      void write(conn, errorResponse(null, 'busy', 'too many requests on one connection'));
      return endConn(conn);
    }
    const parsed = parseRequest(line, { protocol: HUB_PROTOCOL_VERSION, version: options.version });
    if (!takeRateToken(conn)) {
      if (++conn.strikes > limits.rateBurst) return endConn(conn);
      // With the request's id, so a client with other requests pending can tell which one it was.
      void write(conn, errorResponse(parsed.ok ? parsed.request.id : parsed.id, 'busy', 'too many requests; slow down'));
      return armIdle(conn);
    }
    if (!parsed.ok) {
      const { code, message, protocol, hubVersion } = parsed.error;
      void write(conn, errorResponse(parsed.id, code, message, { ...(protocol !== undefined ? { protocol } : {}), ...(hubVersion !== undefined ? { hubVersion } : {}) }));
      if (code === 'unauthorized' || code === 'too-large') return endConn(conn);
      return armIdle(conn);
    }
    const request = parsed.request;
    if (!tokensEqual(request.token, token)) {
      log('debug', `ipc: connection ${conn.id} sent a wrong token`);
      void write(conn, errorResponse(request.id, 'unauthorized', 'wrong token'));
      return endConn(conn);
    }
    if (closing || draining) {
      void write(conn, errorResponse(request.id, 'shutting-down', 'the hub is closing'));
      return armIdle(conn);
    }
    if (conn.inFlight >= limits.maxInFlight) {
      void write(conn, errorResponse(request.id, 'busy', 'too many requests in flight'));
      return armIdle(conn);
    }
    conn.inFlight++;
    void serve(conn, request).finally(() => {
      conn.inFlight--;
      armIdle(conn);
    });
  };

  const dispatch = async (conn: Conn, request: HubRequest): Promise<unknown> => {
    const who: RequestInfo = { connection: conn.id };
    const h = options.handler;
    switch (request.op) {
      case 'hello':
        return {
          hubVersion: options.version,
          protocol: HUB_PROTOCOL_VERSION,
          pid,
          startedAt,
          platform: options.platform,
          upgrade: upgradeDirection(request.version, options.version),
        } satisfies HubResults['hello'];
      case 'subscribe': {
        if (conn.topics === undefined) {
          if (subscribers >= limits.maxSubscribers) throw new HubOpError('busy', 'too many subscribers');
          subscribers++;
          conn.topics = new Set();
        }
        for (const t of request.topics) conn.topics.add(t);
        return { topics: [...conn.topics] } satisfies HubResults['subscribe'];
      }
      case 'focus':
        return h.focus(request, who);
      case 'open':
        return h.open(request, who);
      case 'pause':
        return h.pause(request, who);
      case 'status':
        return h.status(request, who);
      case 'sessions-changed':
        await h.sessionsChanged(request, who);
        return {};
      case 'restart':
        return h.restart(request, who);
      case 'quit':
        return h.quit(request, who);
    }
  };

  const serve = async (conn: Conn, request: HubRequest): Promise<void> => {
    let response: HubResponse;
    try {
      response = okResponse(request.id, (await dispatch(conn, request)) as HubResults[typeof request.op]);
    } catch (error) {
      if (error instanceof HubOpError) {
        response = errorResponse(request.id, error.code, cleanUntrustedText(error.message, 200));
      } else {
        log('error', `ipc: ${request.op} failed (${error instanceof Error ? error.name : 'error'})`);
        response = errorResponse(request.id, 'internal', 'the hub hit an internal error');
      }
    }
    await write(conn, response);
    if (response.ok && (request.op === 'restart' || request.op === 'quit')) askShutdown(request.op);
  };

  const stopListening = (): void => {
    const l = listener;
    listener = undefined;
    // libuv unlinks a Unix socket path when its listening handle closes.
    l?.close();
  };

  const askShutdown = (reason: 'restart' | 'quit'): void => {
    if (shutdownAsked) return;
    shutdownAsked = true;
    log('info', `ipc: ${reason} requested`);
    // Still bound until close(): the hub saves the live game and flushes its stores first, and a
    // second hub started meanwhile would read them half-written. New requests get shutting-down.
    beginClose(reason);
    if (options.onShutdownRequested !== undefined) options.onShutdownRequested(reason, server);
    else void server.close(reason);
  };

  const publish = (event: HubEvent): number => {
    const topic = EVENT_TOPIC[event.event];
    let line: string;
    try {
      line = encodeLine(event);
    } catch {
      log('warn', `ipc: dropped an oversized ${event.event} event`);
      return 0;
    }
    let sent = 0;
    for (const conn of conns) {
      if (conn.topics === undefined || !conn.topics.has(topic) || conn.ending || conn.socket.destroyed) continue;
      if (conn.socket.writableLength > limits.maxSubscriberBacklogBytes) {
        log('debug', `ipc: dropped subscriber ${conn.id} (not reading)`);
        conn.socket.destroy();
        continue;
      }
      conn.socket.write(line);
      sent++;
    }
    return sent;
  };

  const announceClosing = (reason: HubCloseReason): void => {
    if (closingPublished) return;
    closingPublished = true;
    publish({ v: HUB_PROTOCOL_VERSION, event: 'hub-closing', reason });
  };

  const beginClose = (reason: HubCloseReason = 'quit', detail?: string): void => {
    if (draining || closePromise !== undefined) return;
    draining = true;
    announceClosing(reason);
    const why = detail !== undefined && /^[A-Za-z0-9_-]{1,32}$/.test(detail) ? `${reason} ${detail}` : reason;
    log('info', `ipc: closing (${why}); new requests are answered shutting-down`);
  };

  const close = (reason: HubCloseReason = 'quit'): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closing = true;
    closePromise = (async () => {
      announceClosing(reason);
      stopListening();
      // Connections with requests in flight end once their replies are written (armIdle).
      for (const conn of conns) if (conn.inFlight === 0) endConn(conn);
      const deadline = now() + limits.closeGraceMs;
      while (conns.size > 0 && now() < deadline) await sleep(10);
      for (const conn of conns) conn.socket.destroy();
      if (endpoint.kind === 'unix' && ino !== undefined) {
        const st = await lstat(endpoint.path).catch(() => undefined);
        if (st !== undefined && st.ino === ino) await rm(endpoint.path, { force: true }).catch(() => undefined);
      }
      await removeHubInfo(options.paths, token);
      log('info', `ipc: closed (${reason})`);
    })();
    return closePromise;
  };

  const server: HubServer = {
    endpoint,
    info,
    publish,
    get connections() {
      return conns.size;
    },
    get subscribers() {
      return subscribers;
    },
    get closing() {
      return closing || draining;
    },
    beginClose,
    close,
  };

  // 2. Bind. A hub that answers on the endpoint `run/hub.json` names (another XDG_RUNTIME_DIR on
  // Linux, client.ts `hubInfoEndpoint`) holds the lock just as well: never start a second one.
  if (options.endpoint === undefined) {
    const named = await hubInfoEndpoint(options.paths, owner);
    if (named !== undefined) {
      const probe = await connectEndpoint(named, limits.probeMs);
      if (probe.ok) {
        probe.socket.destroy();
        log('info', 'ipc: a hub answers on the endpoint run/hub.json names; not starting a second one');
        return { kind: 'duplicate' };
      }
    }
  }
  const bound = await bindEndpoint(endpoint, () => createServer({ allowHalfOpen: true }, accept), limits, now, {
    // A listener that answers nothing is another hub only when hub.json names a live one for this endpoint.
    hubRecorded: async () => {
      const recorded = await readHubInfo(options.paths);
      return recorded !== undefined && recorded.endpoint === endpoint.path && recorded.pid !== pid && isProcessAlive(recorded.pid);
    },
  });
  if (bound.kind !== 'bound') return bound;
  listener = bound.server;
  listener.on('error', (error) => log('warn', `ipc: listener error ${errnoCode(error) ?? ''}`));

  // 3. Permissions, hub.json, claim, leftovers. Until hub.json exists every request is refused
  // (no client has the token yet; they retry, client.ts).
  if (endpoint.kind === 'unix') {
    await chmod(endpoint.path, FILE_MODE).catch((error: unknown) => log('warn', `ipc: cannot chmod the socket (${errnoCode(error) ?? 'error'})`));
    ino = await lstat(endpoint.path).then((st) => st.ino, () => undefined);
  }
  try {
    await writeHubInfo(options.paths, { ...info, token }, writer);
  } catch (error) {
    closing = true;
    stopListening();
    for (const conn of conns) conn.socket.destroy();
    return { kind: 'failed', message: `cannot write ${options.paths.hubInfo} (${errnoCode(error) ?? 'error'})` };
  }
  await clearLaunchClaim(options.paths.launchLock);
  await cleanupTempFiles(options.paths.run, now(), 60_000, options.platform);
  log('info', `ipc: listening on ${endpoint.kind} endpoint (pid ${pid}, version ${options.version})`);
  return { kind: 'started', server };
}
