/**
 * The hub server's public types: its limits, the request handler the hub implements, options and
 * the running server (server.ts implements them).
 */

import type { AtomicWriter, SudocadePaths, HubEndpoint } from '../contracts/home.js';
import { IPC_LIMITS, IPC_TIMEOUTS, type FocusReply, type HubCloseReason, type HubEvent, type HubInfo, type HubRequest, type HubResults, type IpcErrorCode, type RestartReply, type StatusReport } from '../contracts/ipc.js';

/** Server limits: the contract's IPC_LIMITS plus the per-connection rate limits and timings. */
export interface HubServerLimits {
  readonly maxConnections: number;
  readonly maxSubscribers: number;
  readonly maxRequestsPerConnection: number;
  readonly firstLineMs: number;
  readonly idleMs: number;
  /** Requests of one connection being handled at once. */
  readonly maxInFlight: number;
  /** Token bucket per connection: this many lines at once… */
  readonly rateBurst: number;
  /** …refilled at this rate. */
  readonly ratePerSecond: number;
  /** A subscriber whose unsent output passes this is dropped (it stopped reading). */
  readonly maxSubscriberBacklogBytes: number;
  /** How long `close()` lets connections finish before destroying them. */
  readonly closeGraceMs: number;
  /** Connect timeout when probing an endpoint that is in use. */
  readonly probeMs: number;
  /** A bind lock older than this belongs to a dead hub and is removed. */
  readonly bindLockStaleMs: number;
}

/**
 * Defaults: every connection limit comes from the contract (IPC_LIMITS, IPC_TIMEOUTS.idleMs); only
 * the server's own timings (closing, probing a taken endpoint, the bind lock) are local.
 */
export const HUB_SERVER_LIMITS: HubServerLimits = Object.freeze({
  ...IPC_LIMITS,
  idleMs: IPC_TIMEOUTS.idleMs,
  closeGraceMs: 1_000,
  probeMs: 300,
  bindLockStaleMs: 2_000,
});

/** The request of one op. */
export type OpRequest<O extends HubRequest['op']> = Extract<HubRequest, { readonly op: O }>;

/** Who asked (for logs and per-connection state in the handler). */
export interface RequestInfo {
  /** A small per-server connection number (not secret, not stable across hubs). */
  readonly connection: number;
}

type MaybePromise<T> = T | Promise<T>;

/** The hub's answers to the ops the server does not handle itself. */
export interface HubRequestHandler {
  /** Raise the hub window; with `game`, also start or resume it. Mark `session` seen. */
  focus(request: OpRequest<'focus'>, info: RequestInfo): MaybePromise<FocusReply>;
  open(request: OpRequest<'open'>, info: RequestInfo): MaybePromise<FocusReply>;
  pause(request: OpRequest<'pause'>, info: RequestInfo): MaybePromise<HubResults['pause']>;
  /** Build with `toSessionSummary` + `capSessionSummaries`. */
  status(request: OpRequest<'status'>, info: RequestInfo): MaybePromise<StatusReport>;
  sessionsChanged(request: OpRequest<'sessions-changed'>, info: RequestInfo): MaybePromise<void>;
  /** Save and agree to restart, or throw HubOpError('busy') while a game cannot be saved. */
  restart(request: OpRequest<'restart'>, info: RequestInfo): MaybePromise<RestartReply>;
  quit(request: OpRequest<'quit'>, info: RequestInfo): MaybePromise<HubResults['quit']>;
}

/** Thrown by a handler to answer an IPC error (the message must be safe to show). */
export class HubOpError extends Error {
  readonly code: IpcErrorCode;
  constructor(code: IpcErrorCode, message: string) {
    super(message);
    this.name = 'HubOpError';
    this.code = code;
  }
}

/** Log levels the server uses. */
export type ServerLogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Options of `startHubServer`. */
export interface HubServerOptions {
  readonly paths: SudocadePaths;
  readonly platform: string;
  /** This hub's package version. */
  readonly version: string;
  readonly handler: HubRequestHandler;
  /** Default `paths.endpoint` (tests pass a short-path stand-in for the `/tmp` fallback). */
  readonly endpoint?: HubEndpoint;
  readonly writer?: AtomicWriter;
  readonly pid?: number;
  /** This process's uid, for the private-directory checks (undefined on Windows). */
  readonly uid?: number;
  /** Epoch ms (default Date.now). */
  readonly now?: () => number;
  /** The hub's own window and terminal, for `run/hub.json`. */
  readonly identity?: { readonly title?: string; readonly appId?: string; readonly terminal?: HubInfo['terminal'] };
  readonly limits?: Partial<HubServerLimits>;
  /**
   * Called once a `restart` or `quit` reply was flushed (default: `close(reason)`). The endpoint is
   * still bound then (new requests get `shutting-down`): the hub saves, then calls `close()`.
   */
  readonly onShutdownRequested?: (reason: 'restart' | 'quit', server: HubServer) => void;
  /** Never receives tokens or payloads: op names, counts, error codes. */
  readonly log?: (level: ServerLogLevel, message: string) => void;
}

/** A running server. */
export interface HubServer {
  readonly endpoint: HubEndpoint;
  /** `run/hub.json` without the token. */
  readonly info: Omit<HubInfo, 'token'>;
  /** Pushes an event to the subscribers of its topic; returns how many got it. */
  publish(event: HubEvent): number;
  /** Open connections. */
  readonly connections: number;
  readonly subscribers: number;
  /** Closing (or asked to: a `restart`/`quit` was answered, or `beginClose` ran). */
  readonly closing: boolean;
  /**
   * The hub is ending (a keyboard quit, a signal, an IPC quit or restart): every new request is
   * answered `shutting-down` from now on, subscribers get `hub-closing`, and the endpoint stays
   * bound (connections are still accepted, to be told) until `close()`, so no second hub can start
   * while this one still saves. `detail` goes to the log only (the signal's name). Idempotent; a
   * no-op once `close()` ran.
   */
  beginClose(reason?: HubCloseReason, detail?: string): void;
  /**
   * Stops accepting, tells subscribers (`hub-closing`), lets requests in flight finish and their
   * replies flush (up to `closeGraceMs`), removes the socket and `run/hub.json` (only if still
   * this hub's). Idempotent.
   */
  close(reason?: HubCloseReason): Promise<void>;
}

/** The outcome of `startHubServer`. */
export type HubServerStart =
  | { readonly kind: 'started'; readonly server: HubServer }
  /** Another hub answers on the endpoint: send it `focus` and exit 0. */
  | { readonly kind: 'duplicate' }
  /** Cannot run (a directory is not private, the endpoint is held by something else, …). */
  | { readonly kind: 'failed'; readonly message: string; readonly problems?: readonly string[] };
