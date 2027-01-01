/**
 * The IPC client (contracts/ipc.ts): `sudocade open`, `sudocade status`, `sudocade doctor` and tests talk to
 * the hub through it.
 *
 * - `connectHub`: the private-directory check, then a connect with a timeout (150 ms by default:
 *   a live hub answers in well under that).
 * - `connectHubAt`: `connectHub` on the endpoint this client computed, falling back to the endpoint
 *   `run/hub.json` names when nothing answers there. On Linux the endpoint depends on the caller's
 *   `XDG_RUNTIME_DIR`: a client without it (cron, `sudo -u`, some sandboxes) or with another one
 *   computes `<home>/run/hub.sock` while the hub listens in `$XDG_RUNTIME_DIR/sudocade`, and would
 *   start a second hub. The fallback is used only when `run/` and the named socket's directory are
 *   both private to this user (`checkPrivateDir`: owned, 0700, not a symlink).
 * - `HubConnection.request`: one NDJSON request, matched to its response by id, with a timeout;
 *   pushed events go to `onEvent` listeners. Lines from the hub are capped like the hub caps ours.
 * - `requestAuthorized` / `callHub`: read the token from `run/hub.json` fresh before every
 *   connection. A hub that has just bound may not have written its `hub.json` yet (or the file
 *   still holds a dead hub's token), so a missing file or an `unauthorized` answer is retried with
 *   a re-read for up to `tokenWaitMs`.
 *
 * Nothing here prints, logs or returns the token.
 */

import type { Socket } from 'node:net';
import type { SudocadePaths, HubEndpoint } from '../contracts/home.js';
import {
  createLineSplitter,
  encodeLine,
  IPC_TIMEOUTS,
  makeRequest,
  MAX_LINE_BYTES,
  parseServerMessage,
  type HubEvent,
  type HubOp,
  type HubResponse,
  type HubResults,
  type IpcError,
  type IpcErrorCode,
  type RequestBody,
} from '../contracts/ipc.js';
import { dirnameOf, isAbsolutePath } from '../contracts/home.js';
import type { ConnectFailure } from '../contracts/open.js';
import { checkPrivateDir, type DirOwner } from '../home/index.js';
import { connectChecked, connectEndpoint } from './endpoint.js';
import { readHubInfo } from './hub-info.js';

/** Why a request got no result. */
export type RequestFailureCode = IpcErrorCode | 'timeout' | 'closed';

/** The outcome of one request. */
export type RequestOutcome<O extends HubOp> =
  | { readonly ok: true; readonly result: HubResults[O] }
  | { readonly ok: false; readonly code: RequestFailureCode; readonly message: string; readonly error?: IpcError };

/** Options of one request. */
export interface RequestOptions {
  /** The hub token (from `run/hub.json`). */
  readonly token: string;
  readonly timeoutMs: number;
  /** Protocol version to send (default HUB_PROTOCOL_VERSION; tests send others). */
  readonly v?: number;
}

/** An open connection to the hub. */
export interface HubConnection {
  request<O extends HubOp>(op: O, body: RequestBody<O>, options: RequestOptions): Promise<RequestOutcome<O>>;
  /** Listens for pushed events (after `subscribe`); returns the unsubscribe function. */
  onEvent(listener: (event: HubEvent) => void): () => void;
  readonly closed: boolean;
  /** Resolves once the connection is closed (by either side). */
  readonly done: Promise<void>;
  close(): void;
}

interface Pending {
  readonly resolve: (outcome: RequestOutcome<HubOp>) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** Wraps a connected socket. */
export function wrapSocket(socket: Socket): HubConnection {
  const splitter = createLineSplitter(MAX_LINE_BYTES);
  const pending = new Map<string, Pending>();
  const listeners = new Set<(event: HubEvent) => void>();
  let closed = false;
  let counter = 0;
  let markDone: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    markDone = resolve;
  });

  const settle = (id: string, outcome: RequestOutcome<HubOp>): void => {
    const p = pending.get(id);
    if (p === undefined) return;
    pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(outcome);
  };

  const failAll = (code: RequestFailureCode, message: string, error?: IpcError): void => {
    for (const id of [...pending.keys()]) settle(id, { ok: false, code, message, ...(error !== undefined ? { error } : {}) });
  };

  const onResponse = (response: HubResponse): void => {
    if (response.ok) return settle(response.id, { ok: true, result: response.result });
    const { code, message } = response.error;
    // An error with no id answers a line the hub could not read: it belongs to no single request.
    if (response.id === null) return failAll(code, message, response.error);
    settle(response.id, { ok: false, code, message, error: response.error });
  };

  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    for (const line of splitter.push(chunk)) {
      const msg = parseServerMessage(line);
      if (msg === undefined) continue;
      if (msg.kind === 'response') onResponse(msg.response);
      else for (const l of [...listeners]) l(msg.event);
    }
    if (splitter.overflow) {
      failAll('internal', 'the hub sent a line that is too long');
      socket.destroy();
    }
  });
  socket.on('error', () => undefined);
  socket.on('close', () => {
    closed = true;
    failAll('closed', 'the hub closed the connection');
    markDone();
  });

  return {
    request<O extends HubOp>(op: O, body: RequestBody<O>, options: RequestOptions): Promise<RequestOutcome<O>> {
      if (closed || socket.destroyed) return Promise.resolve({ ok: false, code: 'closed', message: 'the connection is closed' });
      const id = `c${++counter}`;
      let line: string;
      try {
        line = encodeLine(makeRequest(op, body, { id, token: options.token, ...(options.v !== undefined ? { v: options.v } : {}) }));
      } catch {
        return Promise.resolve({ ok: false, code: 'too-large', message: 'the request is too large' });
      }
      return new Promise<RequestOutcome<O>>((resolve) => {
        const timer = setTimeout(() => settle(id, { ok: false, code: 'timeout', message: `no answer to ${op} within ${options.timeoutMs} ms` }), Math.max(1, options.timeoutMs));
        pending.set(id, { resolve: resolve as (outcome: RequestOutcome<HubOp>) => void, timer });
        socket.write(line);
      });
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get closed() {
      return closed;
    },
    done,
    close() {
      if (!socket.destroyed) socket.end();
      // Do not wait for the hub's FIN: a client that is done is done.
      setTimeout(() => socket.destroy(), 200).unref();
    },
  };
}

/** The outcome of `connectHub`. */
export type HubConnect = { readonly ok: true; readonly connection: HubConnection } | { readonly ok: false; readonly reason: ConnectFailure; readonly code?: string };

/** Connects to the hub endpoint (directory check, then a timed connect). Never throws. */
export async function connectHub(endpoint: HubEndpoint, owner: DirOwner, timeoutMs: number = IPC_TIMEOUTS.connectMs): Promise<HubConnect> {
  const r = await connectChecked(endpoint, owner, timeoutMs);
  if (!r.ok) return r;
  return { ok: true, connection: wrapSocket(r.socket) };
}

/**
 * The endpoint `run/hub.json` names, when it is not `computed` and may be trusted: a Unix socket
 * path whose directory, like `run/` itself, is private to this user. Undefined otherwise (no file,
 * the same endpoint, a pipe, a foreign or loose directory, a symlink). Never throws.
 */
export async function hubInfoEndpoint(paths: Pick<SudocadePaths, 'endpoint' | 'hubInfo'>, owner: DirOwner): Promise<HubEndpoint | undefined> {
  if (paths.endpoint.kind !== 'unix' || owner.platform === 'win32') return undefined;
  const info = await readHubInfo(paths);
  if (info === undefined || info.endpoint === paths.endpoint.path || !isAbsolutePath(info.endpoint, owner.platform) || !info.endpoint.endsWith('.sock')) return undefined;
  const dir = dirnameOf(info.endpoint);
  const [run, sock] = await Promise.all([checkPrivateDir(dirnameOf(paths.hubInfo), owner), checkPrivateDir(dir, owner)]);
  if (!run.ok || !sock.ok) return undefined;
  return { kind: 'unix', path: info.endpoint, dir, fallback: false };
}

/**
 * `connectHub` on `paths.endpoint`; when nothing answers there (absent or a stale socket), on the
 * endpoint `run/hub.json` names instead (`hubInfoEndpoint`; see the module comment). The first
 * failure is what a caller sees when the fallback finds nothing either. Never throws.
 */
export async function connectHubAt(paths: Pick<SudocadePaths, 'endpoint' | 'hubInfo'>, owner: DirOwner, timeoutMs: number = IPC_TIMEOUTS.connectMs): Promise<HubConnect> {
  const first = await connectHub(paths.endpoint, owner, timeoutMs);
  if (first.ok || (first.reason !== 'absent' && first.reason !== 'refused')) return first;
  const named = await hubInfoEndpoint(paths, owner);
  if (named === undefined) return first;
  const r = await connectEndpoint(named, timeoutMs);
  return r.ok ? { ok: true, connection: wrapSocket(r.socket) } : first;
}

/** The outcome of a whole call (connect, token, request). */
export type HubCall<O extends HubOp> =
  | { readonly kind: 'ok'; readonly result: HubResults[O] }
  | { readonly kind: 'error'; readonly code: RequestFailureCode; readonly message: string; readonly error?: IpcError }
  | { readonly kind: 'unreachable'; readonly reason: ConnectFailure };

/** What an authorized request needs. */
export interface AuthorizedRequestOptions {
  readonly paths: Pick<SudocadePaths, 'hubInfo'>;
  /** Opens a new connection (the endpoint, after the directory check). */
  readonly connect: () => Promise<HubConnect>;
  readonly timeoutMs: number;
  /** How long a missing `hub.json` or an `unauthorized` answer is retried (default 1 s). */
  readonly tokenWaitMs?: number;
  /** A connection to use first (it is closed if the hub rejects it). */
  readonly connection?: HubConnection;
  readonly v?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The outcome of `requestAuthorized`: the call, plus the connection still open after it (if any). */
export interface AuthorizedRequest<O extends HubOp> {
  readonly call: HubCall<O>;
  readonly connection?: HubConnection;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends one request with the token from `run/hub.json`, retrying a token race (see module comment). */
export async function requestAuthorized<O extends HubOp>(op: O, body: RequestBody<O>, options: AuthorizedRequestOptions): Promise<AuthorizedRequest<O>> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const deadline = now() + (options.tokenWaitMs ?? 1_000);
  let conn = options.connection;
  for (;;) {
    // Connect first: with no hub there is nothing to wait for.
    if (conn === undefined || conn.closed) {
      const c = await options.connect();
      if (!c.ok) return { call: { kind: 'unreachable', reason: c.reason } };
      conn = c.connection;
    }
    const info = await readHubInfo(options.paths);
    if (info === undefined) {
      if (now() < deadline) {
        await sleep(50);
        continue;
      }
      conn.close();
      return { call: { kind: 'error', code: 'unauthorized', message: 'run/hub.json is missing or unreadable' } };
    }
    const out = await conn.request(op, body, { token: info.token, timeoutMs: options.timeoutMs, ...(options.v !== undefined ? { v: options.v } : {}) });
    if (out.ok) return { call: { kind: 'ok', result: out.result }, connection: conn };
    if (out.code !== 'unauthorized' || now() >= deadline) {
      const call: HubCall<O> = { kind: 'error', code: out.code, message: out.message, ...(out.error !== undefined ? { error: out.error } : {}) };
      return conn.closed ? { call } : { call, connection: conn };
    }
    // The hub may have bound before writing hub.json: it closes on a bad token, so reconnect.
    conn.close();
    conn = undefined;
    await sleep(50);
  }
}

/** Options of `callHub`. */
export interface CallHubOptions {
  readonly paths: Pick<SudocadePaths, 'hubInfo' | 'endpoint'>;
  readonly owner: DirOwner;
  readonly connectTimeoutMs?: number;
  readonly timeoutMs?: number;
  readonly tokenWaitMs?: number;
  readonly v?: number;
}

/** Connects (`connectHubAt`), sends one request with the current token, closes. Never throws. */
export async function callHub<O extends HubOp>(op: O, body: RequestBody<O>, options: CallHubOptions): Promise<HubCall<O>> {
  const r = await requestAuthorized(op, body, {
    paths: options.paths,
    connect: () => connectHubAt(options.paths, options.owner, options.connectTimeoutMs ?? IPC_TIMEOUTS.connectMs),
    timeoutMs: options.timeoutMs ?? IPC_TIMEOUTS.requestMs,
    ...(options.tokenWaitMs !== undefined ? { tokenWaitMs: options.tokenWaitMs } : {}),
    ...(options.v !== undefined ? { v: options.v } : {}),
  });
  r.connection?.close();
  return r.call;
}
