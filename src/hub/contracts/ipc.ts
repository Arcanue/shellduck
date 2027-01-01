/**
 * Hub IPC, protocol v1: newline-delimited JSON over the hub endpoint (home.ts `HubEndpoint`;
 * synthesis §3.3, research 07 §7.2–§7.3).
 *
 * Connection rules:
 * - Binding the endpoint is the singleton lock. A hub that finds it taken connects and sends one
 *   `hello` with a token no hub has: a protocol line in answer means another hub is alive (send it
 *   `focus` and exit: 0 in a hub window, HUB_DUPLICATE_EXIT_CODE otherwise); any other answer, or
 *   none from a listener `run/hub.json` does not vouch for, means another program holds the
 *   endpoint (a squatted pipe name), and the hub fails with a message that says so. ECONNREFUSED
 *   means a socket left by a killed hub, which only a hub removes, under a bind lock and after
 *   probing it again, then binds once more (src/hub/ipc/bind.ts; it retries a few times when
 *   another hub races it). Clients never remove a socket. Windows pipes vanish with their owner and
 *   are never stale.
 * - A client writes request lines and reads response lines; responses carry the request's `id` and
 *   may come back in any order. One request per connection is the common case (`sudocade open`).
 * - Every request carries `v` (the protocol version) and `token` (from `run/hub.json`, mode 0600:
 *   file permissions plus this token are the whole authentication, since Node has no peer
 *   credentials). The hub compares tokens in constant time, answers `unauthorized` and closes.
 * - `subscribe` keeps the connection open: the hub pushes event lines (no `id`) for the topics and
 *   still answers further requests on it. Other connections close after IPC_TIMEOUTS.idleMs idle.
 * - A line over MAX_LINE_BYTES is answered with `too-large` and the connection is closed.
 *
 * Versioning:
 * - `v` is the protocol major. The hub answers `version-mismatch` (with its own protocol and
 *   version) to any request whose `v` it does not speak, except the frozen ops `hello`, `restart` and
 *   `quit`, whose shape never changes and which every hub accepts at any `v`. So a newer client can
 *   always ask an older hub to restart.
 * - Package versions (semver) travel in `hello` and in focus/open replies. A newer `sudocade open`
 *   asks an older hub with no live game to `restart`: the hub saves, exits with
 *   HUB_RESTART_EXIT_CODE, and the launcher script runs the (new) `sudocade hub` again in the same
 *   window.
 */

import type { GameRuntime } from './catalog.js';
import { cleanText, isSafeSessionId, projectName, type SessionCounts, type SessionState, type SessionView } from './sessions.js';
import type { Precision } from './windows.js';
import { utf8Length } from './home.js';
import { MAX_LINE_BYTES, type UpgradeDirection } from './ipc-wire.js';

export * from './ipc-wire.js';

/** The protocol version this build speaks. */
export const HUB_PROTOCOL_VERSION = 1;

/** Timeouts on the client side, and the hub's idle close. */
export const IPC_TIMEOUTS = Object.freeze({
  /** Connecting to the endpoint (a live hub answers in well under this). */
  connectMs: 150,
  /** A plain request. */
  requestMs: 2_000,
  /** focus and open, which may run osascript (5 s) on the hub side. */
  focusMs: 7_000,
  /** The hub closes a connection with no request in flight and no subscription after this. */
  idleMs: 10_000,
});

/** Exit code a hub uses to ask its launcher to start `sudocade hub` again (EX_TEMPFAIL). */
export const HUB_RESTART_EXIT_CODE = 75;

/**
 * Exit code of a `sudocade hub` that found another hub answering and handed it the request (`focus`)
 * instead of starting. `sudocade open` running the hub inline maps it to "Sudocade is open in
 * another window" (not "closed"). A hub started in its own window (`--window`) exits 0 instead, so
 * the window just closes. Not a failure: the launcher never waits for a key after it.
 */
export const HUB_DUPLICATE_EXIT_CODE = 76;

/**
 * The launcher restarts the hub on HUB_RESTART_EXIT_CODE at most `max` times within `windowMs`; past
 * that it prints why and stops, so a hub that keeps asking (a broken upgrade) cannot loop forever.
 */
export const LAUNCHER_RESTART_LIMIT = Object.freeze({ max: 3, windowMs: 60_000 });

/** Random bytes in a hub token (64 hex digits). A new token is drawn at every hub start. */
export const HUB_TOKEN_BYTES = 32;

/** Server-side limits, so a misbehaving local client cannot exhaust the hub. */
export const IPC_LIMITS = Object.freeze({
  /** Open connections at once; more are closed at accept. */
  maxConnections: 64,
  /** Connections holding a `subscribe` at once. */
  maxSubscribers: 16,
  /** Requests answered on one connection before it is closed. */
  maxRequestsPerConnection: 64,
  /** A connection that does not send a complete first line within this long is closed. */
  firstLineMs: 2_000,
  /** Requests of one connection being handled at once; more are answered `busy`. */
  maxInFlight: 8,
  /** Per-connection token bucket: this many lines at once… */
  rateBurst: 32,
  /** …refilled at this rate (lines per second); past it the answer is `busy`. */
  ratePerSecond: 16,
  /** A subscriber whose unsent output passes this many bytes is dropped (it stopped reading). */
  maxSubscriberBacklogBytes: 1024 * 1024,
});

/** Ops whose request shape is frozen across protocol versions. */
export const FROZEN_OPS: ReadonlySet<string> = new Set(['hello', 'restart', 'quit']);

/** Who asked for the hub. */
export type OpenSource = 'claude' | 'codex' | 'shell';

/** Every OpenSource. */
export const OPEN_SOURCES: readonly OpenSource[] = Object.freeze(['claude', 'codex', 'shell']);

/** True for an OpenSource (requests and `--from` are checked against OPEN_SOURCES). */
export function isOpenSource(value: unknown): value is OpenSource {
  return typeof value === 'string' && (OPEN_SOURCES as readonly string[]).includes(value);
}

/** Topics a subscriber can follow. */
export type SubscribeTopic = 'sessions' | 'game' | 'hub';

/** Fields every request has. */
export interface RequestBase {
  readonly v: number;
  /** Chosen by the client, unique per connection, 1–64 printable characters. */
  readonly id: string;
  /** The hub token (64 lowercase hex digits). */
  readonly token: string;
}

/** Client → hub. */
export type HubRequest =
  /** Who is there, and which versions. Frozen. */
  | (RequestBase & { readonly op: 'hello'; readonly client: string; readonly version: string })
  /**
   * Raise the hub window (`/play`, `!sudocade`, `sudocade`); with `game`, also start or resume it. A live
   * or paused game is shown as it is, still paused (O3). The asking `session` is marked seen.
   */
  | (RequestBase & { readonly op: 'focus'; readonly from: OpenSource; readonly session?: string; readonly game?: string })
  /** Start or resume a game, then raise the window. */
  | (RequestBase & { readonly op: 'open'; readonly game: string; readonly from: OpenSource; readonly session?: string })
  /** Pause the live game. */
  | (RequestBase & { readonly op: 'pause'; readonly reason?: 'client' | 'session-jump' })
  | (RequestBase & { readonly op: 'status' })
  | (RequestBase & { readonly op: 'subscribe'; readonly topics: readonly SubscribeTopic[] })
  /** A fire-and-forget nudge from a hook or the mod: rescan sessions now. */
  | (RequestBase & { readonly op: 'sessions-changed'; readonly agent?: string; readonly session?: string })
  /** Save and restart (version upgrade, or the user asked). Frozen. */
  | (RequestBase & { readonly op: 'restart'; readonly reason: 'upgrade' | 'user'; readonly clientVersion?: string })
  /** Save and quit. Frozen. */
  | (RequestBase & { readonly op: 'quit'; readonly force?: boolean });

/** A request op. */
export type HubOp = HubRequest['op'];

/** Every op. */
export const HUB_OPS: readonly HubOp[] = Object.freeze(['hello', 'focus', 'open', 'pause', 'status', 'subscribe', 'sessions-changed', 'restart', 'quit']);

/** The request for one op, without the base fields. */
export type RequestBody<O extends HubOp> = Omit<Extract<HubRequest, { readonly op: O }>, keyof RequestBase | 'op'>;

/** What the game slot looks like from outside. */
export interface GameSlotSummary {
  readonly status: 'idle' | 'running' | 'paused';
  readonly gameId?: string;
  readonly runtime?: GameRuntime;
}

/** Result of `hello`. */
export interface HelloResult {
  readonly hubVersion: string;
  readonly protocol: number;
  readonly pid: number;
  readonly startedAt: number;
  readonly platform: string;
  /** Which side is newer (`upgradeDirection(client, hub)`). */
  readonly upgrade: UpgradeDirection;
}

/** Result of `focus` and `open`. */
export interface FocusReply {
  readonly hubVersion: string;
  /** How precisely the hub raised its own window. */
  readonly precision: Precision;
  readonly game: GameSlotSummary;
  /** Shown by the client when precision is poor. */
  readonly directions?: string;
  /** With `game`: it was started fresh (false: resumed). */
  readonly started?: boolean;
  /**
   * With `game`: its title from the hub's catalog ("Cloud Hopper"), for the client's one line. Older
   * hubs leave it out; clients then show the id. Cleaned again before it is printed.
   */
  readonly gameTitle?: string;
  /** With `game`: the game that was live before and got saved to Continue or stopped. */
  readonly replaced?: string;
}

/** Result of `restart`. */
export interface RestartReply {
  readonly restarting: true;
  /**
   * The live game was saved to the Continue shelf: the result of the save itself, which runs before
   * this reply is sent (false when nothing was live, or a game had nothing to save).
   */
  readonly saved: boolean;
}

/** A session as IPC and `sudocade status` show it. */
export interface SessionSummary {
  readonly key: string;
  readonly agent: string;
  readonly id: string;
  /** The shown state (done turns idle once seen). */
  readonly state: SessionState;
  readonly since: number;
  readonly project: string;
  readonly title?: string;
  readonly waitingFor?: string;
  readonly precision?: Precision;
  readonly seen: boolean;
}

/** The hub half of a status report. */
export type HubStatus =
  | { readonly running: false }
  | {
      readonly running: true;
      readonly pid: number;
      readonly version: string;
      readonly protocol: number;
      readonly startedAt: number;
      readonly game: GameSlotSummary;
      /** The terminal app the hub runs in ("ghostty"). */
      readonly terminal?: string;
    };

/** Result of `status`, and the `sudocade status --json` document (also without a hub). */
export interface StatusReport {
  readonly v: 1;
  readonly hub: HubStatus;
  readonly sessions: {
    readonly counts: SessionCounts;
    readonly list: readonly SessionSummary[];
    /** The list was cut to fit one IPC line (`capSessionSummaries`); `counts` still covers everything. */
    readonly truncated?: boolean;
  };
}

/** Result type per op. */
export interface HubResults {
  readonly hello: HelloResult;
  readonly focus: FocusReply;
  readonly open: FocusReply;
  readonly pause: { readonly game: GameSlotSummary };
  readonly status: StatusReport;
  readonly subscribe: { readonly topics: readonly SubscribeTopic[] };
  readonly 'sessions-changed': Readonly<Record<string, never>>;
  readonly restart: RestartReply;
  readonly quit: { readonly quitting: true };
}

/** Error codes. */
export type IpcErrorCode =
  | 'bad-request'
  | 'too-large'
  | 'unauthorized'
  | 'version-mismatch'
  | 'unknown-op'
  | 'unknown-game'
  /** A game is live and cannot be saved now (restart, open of another game while a LAN match runs). */
  | 'busy'
  | 'shutting-down'
  | 'internal';

/** An error answer. */
export interface IpcError {
  readonly code: IpcErrorCode;
  /** One readable line, safe to show to the user (never a token or a stack). */
  readonly message: string;
  /** With 'version-mismatch': what the hub speaks. */
  readonly protocol?: number;
  readonly hubVersion?: string;
}

/** Hub → client answer to one request. `id` is null when the request was unreadable. */
export type HubResponse<O extends HubOp = HubOp> =
  | { readonly v: number; readonly id: string; readonly ok: true; readonly result: HubResults[O] }
  | { readonly v: number; readonly id: string | null; readonly ok: false; readonly error: IpcError };

/** Hub → subscriber pushes. */
export type HubEvent =
  | { readonly v: number; readonly event: 'sessions-changed'; readonly counts: SessionCounts; readonly sessions: readonly SessionSummary[]; readonly truncated?: boolean }
  | { readonly v: number; readonly event: 'game-changed'; readonly game: GameSlotSummary }
  | { readonly v: number; readonly event: 'hub-closing'; readonly reason: HubCloseReason };

/**
 * Why a hub is closing: the user or a client quit, a restart (upgrade), a crash, or a signal
 * (SIGTERM, SIGHUP from a closed window, SIGINT) that ended it.
 */
export type HubCloseReason = 'quit' | 'restart' | 'error' | 'signal';

/** A session as IPC shows it (text fields cleaned again: a reply can end up printed in a terminal). */
export function toSessionSummary(view: SessionView): SessionSummary {
  const r = view.record;
  return {
    key: view.key,
    agent: r.agent,
    id: r.id,
    state: view.shown,
    since: r.since,
    project: cleanText(projectName(r.cwd), 80),
    seen: view.seen,
    ...(r.title !== undefined ? { title: cleanText(r.title, 200) } : {}),
    ...(r.waitingFor !== undefined ? { waitingFor: cleanText(r.waitingFor, 200) } : {}),
    ...(view.precision !== undefined ? { precision: view.precision } : {}),
  };
}

/**
 * Keeps the first summaries (display order) whose JSON fits `maxBytes` in all, so a status reply or
 * a `sessions-changed` event always fits one line (MAX_LINE_BYTES, with room for the envelope).
 */
export function capSessionSummaries(list: readonly SessionSummary[], maxBytes: number = MAX_LINE_BYTES - 4096): { readonly list: readonly SessionSummary[]; readonly truncated: boolean } {
  let used = 2;
  const out: SessionSummary[] = [];
  for (const s of list) {
    const n = utf8Length(JSON.stringify(s)) + 1;
    if (used + n > maxBytes) return { list: out, truncated: true };
    used += n;
    out.push(s);
  }
  return { list: out, truncated: false };
}

/**
 * `run/hub.json` (mode 0600), written atomically once the endpoint is bound and removed on exit. It
 * is metadata only: liveness is "does the endpoint answer", never this file's pid. The token is
 * HUB_TOKEN_BYTES of `crypto.randomBytes`, new at every hub start (never reused, never logged,
 * never printed, never in `--json` output); clients read it fresh before every connection.
 */
export interface HubInfo {
  readonly v: 1;
  readonly pid: number;
  readonly startedAt: number;
  readonly version: string;
  readonly protocol: number;
  readonly token: string;
  /** The endpoint path, for clients that did not resolve it themselves. */
  readonly endpoint: string;
  readonly platform: string;
  /** The hub's window title and app id (windows.ts HUB_WINDOW_TITLE, HUB_APP_ID). */
  readonly title: string;
  readonly appId: string;
  /** The hub's own terminal, for self-focus and `open -b` from the client side. */
  readonly terminal: { readonly program?: string; readonly version?: string; readonly bundleId?: string; readonly tty?: string };
}

/** True for a well-formed token. */
export function isToken(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/** Validates `run/hub.json`; undefined when unusable (then the client treats the hub as absent). */
export function parseHubInfo(input: unknown): HubInfo | undefined {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const o = input as Record<string, unknown>;
  const int = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
  if (o.v !== 1 || !int(o.pid) || typeof o.startedAt !== 'number' || typeof o.version !== 'string' || !int(o.protocol)) return undefined;
  if (!isToken(o.token) || typeof o.endpoint !== 'string' || o.endpoint === '' || typeof o.platform !== 'string') return undefined;
  const t = o.terminal !== null && typeof o.terminal === 'object' ? (o.terminal as Record<string, unknown>) : {};
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
  const program = str(t.program);
  const version = str(t.version);
  const bundleId = str(t.bundleId);
  const tty = str(t.tty);
  return {
    v: 1,
    pid: o.pid,
    startedAt: o.startedAt,
    version: o.version,
    protocol: o.protocol,
    token: o.token,
    endpoint: o.endpoint,
    platform: o.platform,
    title: str(o.title) ?? 'Sudocade',
    appId: str(o.appId) ?? 'dev.sudocade.hub',
    terminal: { ...(program !== undefined ? { program } : {}), ...(version !== undefined ? { version } : {}), ...(bundleId !== undefined ? { bundleId } : {}), ...(tty !== undefined ? { tty } : {}) },
  };
}

// ─── Encoding and parsing ────────────────────────────────────────────────────────────────────────

/** One message as a line (JSON + '\n'). Throws RangeError when over MAX_LINE_BYTES. */
export function encodeLine(message: HubRequest | HubResponse | HubEvent): string {
  const json = JSON.stringify(message);
  if (utf8Length(json) > MAX_LINE_BYTES) throw new RangeError(`IPC message of ${utf8Length(json)} bytes is over the ${MAX_LINE_BYTES}-byte limit`);
  return `${json}\n`;
}

/** Builds a request with the base fields. */
export function makeRequest<O extends HubOp>(op: O, body: RequestBody<O>, base: { readonly id: string; readonly token: string; readonly v?: number }): Extract<HubRequest, { readonly op: O }> {
  return { v: base.v ?? HUB_PROTOCOL_VERSION, id: base.id, token: base.token, op, ...body } as unknown as Extract<HubRequest, { readonly op: O }>;
}

/** A successful response. */
export function okResponse<O extends HubOp>(id: string, result: HubResults[O]): HubResponse<O> {
  return { v: HUB_PROTOCOL_VERSION, id, ok: true, result };
}

/** An error response. */
export function errorResponse(id: string | null, code: IpcErrorCode, message: string, extra: Pick<IpcError, 'protocol' | 'hubVersion'> = {}): HubResponse {
  return { v: HUB_PROTOCOL_VERSION, id, ok: false, error: { code, message, ...extra } };
}

/** The outcome of parsing a request line on the hub side. */
export type ParsedRequest = { readonly ok: true; readonly request: HubRequest } | { readonly ok: false; readonly id: string | null; readonly error: IpcError };

const REQUEST_ID = /^[\x21-\x7e]{1,64}$/;
const GAME_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const TOPICS: ReadonlySet<string> = new Set(['sessions', 'game', 'hub']);

/**
 * Parses and validates one request line (untrusted: any local process of the same user can connect).
 * Checks size, JSON, `v` (frozen ops excepted), `id`, token shape (not its value: the hub compares
 * that), the op and its fields. Strings are bounded; unknown fields are dropped.
 */
export function parseRequest(line: string, hub: { readonly protocol?: number; readonly version?: string } = {}): ParsedRequest {
  const protocol = hub.protocol ?? HUB_PROTOCOL_VERSION;
  const fail = (id: string | null, code: IpcErrorCode, message: string): ParsedRequest => ({
    ok: false,
    id,
    error: code === 'version-mismatch' ? { code, message, protocol, ...(hub.version !== undefined ? { hubVersion: hub.version } : {}) } : { code, message },
  });
  if (utf8Length(line) > MAX_LINE_BYTES) return fail(null, 'too-large', 'request line is too long');
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return fail(null, 'bad-request', 'not JSON');
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return fail(null, 'bad-request', 'not a JSON object');
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === 'string' && REQUEST_ID.test(o.id) ? o.id : null;
  if (id === null) return fail(null, 'bad-request', 'id must be 1-64 printable characters');
  if (typeof o.op !== 'string') return fail(id, 'bad-request', 'op is missing');
  if (typeof o.v !== 'number' || !Number.isInteger(o.v) || o.v < 1) return fail(id, 'bad-request', 'v must be a positive integer');
  if (o.v !== protocol && !FROZEN_OPS.has(o.op)) return fail(id, 'version-mismatch', `this hub speaks protocol ${protocol}, not ${o.v}`);
  if (!isToken(o.token)) return fail(id, 'unauthorized', 'missing or malformed token');
  if (!(HUB_OPS as readonly string[]).includes(o.op)) return fail(id, 'unknown-op', `unknown op "${o.op.slice(0, 32)}"`);
  const base = { v: o.v, id, token: o.token };
  const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v : undefined);
  const from = (v: unknown): OpenSource | undefined => (isOpenSource(v) ? v : undefined);
  const session = (v: unknown): string | undefined | false => (v === undefined ? undefined : typeof v === 'string' && isSafeSessionId(v) ? v : false);
  const game = (v: unknown): string | undefined | false => (v === undefined ? undefined : typeof v === 'string' && GAME_ID.test(v) && v.length <= 32 ? v : false);
  switch (o.op as HubOp) {
    case 'hello': {
      const client = str(o.client, 64);
      const version = str(o.version, 64);
      if (client === undefined || version === undefined) return fail(id, 'bad-request', 'hello needs client and version');
      return { ok: true, request: { ...base, op: 'hello', client, version } };
    }
    case 'focus':
    case 'open': {
      const f = from(o.from);
      const s = session(o.session);
      const g = game(o.game);
      if (f === undefined) return fail(id, 'bad-request', "from must be 'claude', 'codex' or 'shell'");
      if (s === false) return fail(id, 'bad-request', 'session is not a valid session id');
      if (g === false) return fail(id, 'bad-request', 'game is not a valid game id');
      const opt = { ...(s !== undefined ? { session: s } : {}) };
      if (o.op === 'open') {
        if (g === undefined) return fail(id, 'bad-request', 'open needs a game');
        return { ok: true, request: { ...base, op: 'open', from: f, game: g, ...opt } };
      }
      return { ok: true, request: { ...base, op: 'focus', from: f, ...opt, ...(g !== undefined ? { game: g } : {}) } };
    }
    case 'pause': {
      if (o.reason !== undefined && o.reason !== 'client' && o.reason !== 'session-jump') return fail(id, 'bad-request', 'bad pause reason');
      return { ok: true, request: { ...base, op: 'pause', ...(o.reason !== undefined ? { reason: o.reason } : {}) } };
    }
    case 'status':
      return { ok: true, request: { ...base, op: 'status' } };
    case 'subscribe': {
      if (!Array.isArray(o.topics) || o.topics.length === 0 || o.topics.length > 3 || !o.topics.every((t) => typeof t === 'string' && TOPICS.has(t))) {
        return fail(id, 'bad-request', "topics must list 'sessions', 'game' or 'hub'");
      }
      return { ok: true, request: { ...base, op: 'subscribe', topics: [...new Set(o.topics as SubscribeTopic[])] } };
    }
    case 'sessions-changed': {
      const agent = o.agent === undefined ? undefined : str(o.agent, 32);
      const s = session(o.session);
      if ((o.agent !== undefined && agent === undefined) || s === false) return fail(id, 'bad-request', 'bad agent or session');
      return { ok: true, request: { ...base, op: 'sessions-changed', ...(agent !== undefined ? { agent } : {}), ...(s !== undefined ? { session: s } : {}) } };
    }
    case 'restart': {
      if (o.reason !== 'upgrade' && o.reason !== 'user') return fail(id, 'bad-request', "reason must be 'upgrade' or 'user'");
      const cv = o.clientVersion === undefined ? undefined : str(o.clientVersion, 64);
      return { ok: true, request: { ...base, op: 'restart', reason: o.reason, ...(cv !== undefined ? { clientVersion: cv } : {}) } };
    }
    case 'quit':
      return { ok: true, request: { ...base, op: 'quit', ...(o.force === true ? { force: true } : {}) } };
  }
}

/** What a client reads: a response to one of its requests, or a pushed event. */
export type ServerMessage = { readonly kind: 'response'; readonly response: HubResponse } | { readonly kind: 'event'; readonly event: HubEvent };

/**
 * Parses a line from the hub (client side). Only the envelope is checked; result bodies are trusted
 * to the degree the hub is (same user, token-authenticated). Undefined for garbage.
 */
export function parseServerMessage(line: string): ServerMessage | undefined {
  if (utf8Length(line) > MAX_LINE_BYTES) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.v !== 'number') return undefined;
  if (typeof o.event === 'string') {
    if (o.event !== 'sessions-changed' && o.event !== 'game-changed' && o.event !== 'hub-closing') return undefined;
    return { kind: 'event', event: o as unknown as HubEvent };
  }
  if (o.ok === true && typeof o.id === 'string' && 'result' in o) return { kind: 'response', response: o as unknown as HubResponse };
  if (o.ok === false && (typeof o.id === 'string' || o.id === null) && o.error !== null && typeof o.error === 'object') {
    const e = o.error as Record<string, unknown>;
    if (typeof e.code === 'string' && typeof e.message === 'string') return { kind: 'response', response: o as unknown as HubResponse };
  }
  return undefined;
}
