/**
 * The hook inbox: the wire format between hook writers and the hub (research 07 §7.4, 06 §5.2–§5.5,
 * synthesis §1 row 6 and §3.4).
 *
 * Writers, all write-only and done in milliseconds (the same rules in all three; the plugins ship
 * the first two, so a marketplace install needs no sudocade on PATH):
 * - the POSIX sh shim `sudocade-report <agent> <event>` (plugin/libexec and plugin-codex/bin: the hooks
 *   on macOS and Linux; about 10 ms, no JSON parser, no Node);
 * - `sudocade-report.mjs` (Node built-ins only, about 25 ms), which the Windows hooks run through
 *   `sudocade-report.cmd`; it alone writes the `agentpid=` header;
 * - `sudocade report <agent> <event>` (the sudocade CLI, src/hub/sessions/report.ts): the same writer for
 *   hooks a user wires up by hand, and the reference the two shims are tested against.
 * Each event is one file `inbox/<epoch-s>-<pid>-<agent>-<event>.evt`, written as `….tmp` then
 * renamed. The hub (the only reader) folds events into `sessions/*.json` in mtime order (name as the
 * tie-break) and deletes them; `sudocade status` without a hub folds them read-only.
 *
 * The Claude mod does not use the inbox: it writes its SessionRecord directly (sessions.ts).
 *
 * File content: `key=value` lines, a line `--`, then the few fields of the hook's stdin JSON the hub
 * reads (`minimalHookPayload`), as one small JSON object:
 *
 * ```text
 * agent=codex
 * event=permission
 * ppid=48121
 * TERM_PROGRAM=ghostty
 * GHOSTTY_SURFACE_ID=0x656b5f52024bf310
 * --
 * {"session_id":"…","cwd":"/Users/me/web-app","hook_event_name":"PermissionRequest","tool_name":"Bash"}
 * ```
 *
 * Every hook prints `{}` (or nothing for PermissionRequest, so it never makes an allow/deny decision)
 * and exits 0 whatever happens: a full disk only means "no status".
 *
 * Header keys (all optional except agent and event; unknown keys are ignored, values never span
 * lines): `agent`, `event`, `ppid` ($PPID), `agentpid` (the agent's own pid when the writer resolved
 * it: the win32 Node writer, whose `$PPID` is a short-lived cmd.exe, normally on the start event),
 * `ts` (epoch ms, Node writers), `session` (the session id when the writer knows it without parsing
 * JSON), `cwd` (the hook's $PWD, which is the session's cwd), plus whitelisted terminal variables
 * (sessions.ts TERMINAL_ENV_KEYS) and nothing else.
 *
 * Writers keep payloads small and private:
 * - Every writer exits at once when SUDOCADE_INTERNAL is set (sessions.ts `isInternalAgentEnv`).
 * - A writer reads at most INBOX_PAYLOAD_LIMITS[event] bytes of stdin (`head -c` in sh) and only
 *   searches them: what it writes after `--` is `minimalHookPayload` (session_id, cwd, and for
 *   'permission' tool_name, for 'notify' notification_type and message). The prompt, the tool input
 *   and output, the assistant's last message and the transcript path never reach the disk, so an
 *   inbox nobody empties (no hub running) holds no conversation text. The sh shim finds the fields
 *   without a JSON parser (the first `"key":"value"` with no escape in it) and writes the `cwd=`
 *   header too, so the cwd survives a payload it cannot read.
 * - Only top-level keys count. In a body that does not parse (cut short), a key is taken only when
 *   nothing but the body's own opening brace opens an object or array before it (`isTopLevelAt`): a
 *   `tool_input`'s `cwd` or `session_id` is never the session's.
 * - The hub still accepts an older writer's full or cut-short body: `looseSessionId` / `looseCwd`
 *   recover the (top-level) id and cwd from a body that is not valid JSON.
 * - With more than INBOX_LIMITS.writerMaxFiles events waiting, writers add none (nothing has emptied
 *   the inbox for a long while).
 * - `sudocade report` stops reading stdin after REPORT_STDIN_TIMEOUT_MS.
 */

import { cleanText, isSafeAgentId, isSafeSessionId, pickTerminalEnv, type AgentId, type SessionRecord, type SessionState, type TerminalEnv } from './sessions.js';

/** The event names hook writers pass as their second argument. */
export const HOOK_EVENTS = Object.freeze(['start', 'prompt', 'tool', 'permission', 'notify', 'stop', 'error', 'interrupt', 'end'] as const);

/** A hook event name. */
export type HookEvent = (typeof HOOK_EVENTS)[number];

/** True for a known hook event name. */
export function isHookEvent(value: string): value is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(value);
}

/** Extension of a finished event file. */
export const INBOX_EVENT_EXT = '.evt';

/** The hub reads at most this much of one event file (PostToolUse payloads can be large). */
export const MAX_INBOX_EVENT_BYTES = 256 * 1024;

/** Events older than this are folded for history but never raise an alert. */
export const INBOX_ALERT_MAX_AGE_MS = 5 * 60_000;

/**
 * Bytes of the hook's stdin a writer reads per event to find the fields it keeps
 * (`minimalHookPayload`); none of the rest is written. 'permission' reads the most because
 * `tool_name` can follow a long transcript path.
 */
export const INBOX_PAYLOAD_LIMITS: Readonly<Record<HookEvent, number>> = Object.freeze({
  start: 8 * 1024,
  prompt: 2 * 1024,
  tool: 2 * 1024,
  permission: 16 * 1024,
  notify: 8 * 1024,
  stop: 4 * 1024,
  error: 8 * 1024,
  interrupt: 4 * 1024,
  end: 4 * 1024,
});

/** How the hub keeps `inbox/` bounded. */
export const INBOX_LIMITS = Object.freeze({
  /** Event files folded per rescan; the rest wait for the next one (oldest first). */
  maxFilesPerScan: 512,
  /** Event files (folded or not, parsable or not) older than this are deleted. */
  maxAgeMs: 24 * 60 * 60_000,
  /** Unparsable files are deleted after this long (a writer may still be renaming). */
  junkGraceMs: 60_000,
  /** Writers add no event while more than this many wait (no hub has emptied the inbox for long). */
  writerMaxFiles: 1_000,
});

/** Longest values `minimalHookPayload` keeps. */
export const HOOK_FIELD_LIMITS = Object.freeze({ cwd: 1024, toolName: 128, notificationType: 64, message: 512 });

/**
 * True when nothing but the body's own opening brace opens an object or array before `index`: a key
 * that starts there is a top-level key of the hook JSON. The rule every writer and the hub use on a
 * body that is not valid JSON (cut short at INBOX_PAYLOAD_LIMITS), where a `tool_input` may hold a
 * `cwd` or a `session_id` of its own.
 */
export function isTopLevelAt(body: string, index: number): boolean {
  const before = body.slice(0, Math.max(0, index));
  const open = before.indexOf('{');
  return open !== -1 && !/[{[]/.test(before.slice(open + 1));
}

/** A top-level string field of a hook body: from the parsed object, else the first complete top-level one in a cut-short body. */
function hookStringField(payload: Readonly<Record<string, unknown>> | undefined, body: string, key: string): string | undefined {
  if (payload !== undefined) {
    const v = payload[key];
    return typeof v === 'string' ? v : undefined;
  }
  const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.){0,2048})"`).exec(body);
  if (m === null || !isTopLevelAt(body, m.index)) return undefined;
  try {
    const v: unknown = JSON.parse(`"${m[1]!}"`);
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The part of a hook's stdin JSON a writer keeps (the body after `--`): `session_id` (when given),
 * `cwd`, and for 'permission' `tool_name`, for 'notify' `notification_type` and `message`: exactly
 * what `parseInboxEvent` and `hookEventState` read. Anything else (the prompt, `tool_input`,
 * `tool_response`, `last_assistant_message`, `transcript_path`) is dropped. `body` may be cut short
 * (not valid JSON): fields are then recovered loosely.
 */
export function minimalHookPayload(event: HookEvent, body: string, session?: string): Record<string, string> {
  let payload: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
  } catch {
    payload = undefined;
  }
  const out: Record<string, string> = {};
  const keep = (key: string, ok: (v: string) => boolean): void => {
    const v = hookStringField(payload, body, key);
    if (v !== undefined && v !== '' && ok(v)) out[key] = v;
  };
  if (session !== undefined && isSafeSessionId(session)) out.session_id = session;
  keep('cwd', (v) => v.length <= HOOK_FIELD_LIMITS.cwd);
  if (event === 'permission') keep('tool_name', (v) => v.length <= HOOK_FIELD_LIMITS.toolName && /^[A-Za-z0-9_.:@/-]+$/.test(v));
  if (event === 'notify') {
    keep('notification_type', (v) => v.length <= HOOK_FIELD_LIMITS.notificationType && /^[a-z_]+$/.test(v));
    keep('message', (v) => v.length <= HOOK_FIELD_LIMITS.message);
  }
  return out;
}

/** `sudocade report` reads stdin for at most this long: a hook whose stdin never closes must not hang. */
export const REPORT_STDIN_TIMEOUT_MS = 1_500;

/**
 * The `seq` of a record folded from one event: the writer's own ms timestamp (`ts=`) when given,
 * else the file's mtime in ms (sub-second order for the sh shim, whose name has seconds only), else
 * the name's seconds. Ordering inside one second then comes from fold order (`foldSeq`).
 */
export function inboxEventSeq(name: Pick<InboxFileName, 'epochS'>, ts?: number, mtimeMs?: number): number {
  if (ts !== undefined && Number.isFinite(ts) && ts > 0) return Math.floor(ts);
  const fromName = Math.floor(name.epochS) * 1000;
  // An mtime far from the name's second means a copied or touched file: trust the name.
  if (mtimeMs !== undefined && Number.isFinite(mtimeMs) && Math.abs(mtimeMs - fromName) < 5_000) return Math.max(Math.floor(mtimeMs), fromName);
  return fromName;
}

/** Hook events of one session folded within this many ms of each other are ordered by fold order (`foldSeq`). */
export const FOLD_TIE_MS = 1_000;

/**
 * The seq to give an event the hub folds after `existing` (events are folded in mtime order, name as
 * the tie-break). Coarse timestamps can collide (seconds-only names, coarse mtimes): a later-folded
 * hook event within FOLD_TIE_MS of the hook record it follows is then taken as newer, so it gets
 * `existing.seq + 1` instead of losing to `shouldReplace`'s "equal seq never replaces". An `exact`
 * seq (the writer's own `ts=` in ms) needs no guessing: an older one keeps its seq and loses even
 * when it is folded late (async hooks finish out of order), and only an exactly equal one is
 * ordered by fold order. A clearly older event (a late async hook) always keeps its seq and loses.
 */
export function foldSeq(existing: Pick<SessionRecord, 'seq' | 'source'> | undefined, eventSeq: number, exact = false): number {
  if (existing === undefined || existing.source !== 'hook') return eventSeq;
  if (exact) return eventSeq === existing.seq ? existing.seq + 1 : eventSeq;
  if (eventSeq <= existing.seq && existing.seq - eventSeq < FOLD_TIE_MS) return existing.seq + 1;
  return eventSeq;
}

/** True when an event's seq comes from the writer's own ms timestamp (`ts=`), not a name or an mtime. */
export function hasExactSeq(ev: Pick<InboxEvent, 'ts'>): boolean {
  return ev.ts !== undefined && Number.isFinite(ev.ts) && ev.ts > 0;
}

/**
 * `session_id` from a hook body that may be cut short (invalid JSON): the first
 * `"session_id": "<file-safe id>"` in it, when it is a top-level key (`isTopLevelAt`).
 */
export function looseSessionId(body: string): string | undefined {
  const m = /"session_id"\s*:\s*"([A-Za-z0-9][A-Za-z0-9._-]{0,127})"/.exec(body);
  return m !== null && isTopLevelAt(body, m.index) && isSafeSessionId(m[1]!) ? m[1] : undefined;
}

/**
 * `cwd` from a hook body that may be cut short: the first complete `"cwd": "…"` string, when it is a
 * top-level key (`isTopLevelAt`), unescaped and cleaned.
 */
export function looseCwd(body: string): string | undefined {
  const m = /"cwd"\s*:\s*"((?:[^"\\]|\\.){1,2048})"/.exec(body);
  if (m === null || !isTopLevelAt(body, m.index)) return undefined;
  try {
    const v: unknown = JSON.parse(`"${m[1]!}"`);
    return typeof v === 'string' && v !== '' ? cleanText(v, 1024) : undefined;
  } catch {
    return undefined;
  }
}

/** The separator line between the header and the hook JSON. */
export const INBOX_SEPARATOR = '--';

/** What an event file's name says. */
export interface InboxFileName {
  /** Epoch seconds when the hook ran (sh `date +%s`). */
  readonly epochS: number;
  /** The hook process's pid (only a tie-break; pids are not monotonic). */
  readonly pid: number;
  readonly agent: AgentId;
  readonly event: HookEvent;
}

/** `<epoch-s>-<pid>-<agent>-<event>.evt` for a finished event file. */
export function inboxFileName(epochS: number, pid: number, agent: AgentId, event: HookEvent): string {
  return `${Math.floor(epochS)}-${Math.floor(pid)}-${agent}-${event}${INBOX_EVENT_EXT}`;
}

/** Parses an event file name; undefined for temp files and anything else. */
export function parseInboxFileName(name: string): InboxFileName | undefined {
  const m = /^(\d{1,13})-(\d{1,10})-(.+)-([a-z]+)\.evt$/.exec(name);
  if (m === null) return undefined;
  const agent = m[3]!;
  const event = m[4]!;
  if (!isSafeAgentId(agent) || !isHookEvent(event)) return undefined;
  return { epochS: Number(m[1]), pid: Number(m[2]), agent, event };
}

/** One decoded hook event. */
export interface InboxEvent {
  readonly agent: AgentId;
  readonly event: HookEvent;
  /** `$PPID` of the sh hook (the agent, or a wrapper the hub walks up from). */
  readonly ppid?: number;
  /**
   * The agent's own pid, when the writer resolved it (`agentpid=`; the win32 Node writer, whose
   * `$PPID` is cmd.exe). The hub prefers it over walking up from `ppid`, after checking its name.
   */
  readonly agentPid?: number;
  /** Epoch ms when the hook ran, when the writer knew it (`ts=` header; Node writers set it). */
  readonly ts?: number;
  readonly env: TerminalEnv;
  /**
   * The session id: the `session=` header, else the payload's `session_id`, else one recovered from a
   * cut-short body (`looseSessionId`). Undefined when none is file-safe.
   */
  readonly session?: string;
  /** The session's cwd (cleaned): the payload's `cwd` (or `looseCwd` from a cut body), else the `cwd=` header. */
  readonly cwd?: string;
  /** The hook's stdin JSON object, when it parsed. */
  readonly payload?: Readonly<Record<string, unknown>>;
  /** The body was present but not valid JSON (usually cut at INBOX_PAYLOAD_LIMITS). */
  readonly truncated?: boolean;
}

/** The outcome of decoding an event file. */
export type InboxEventCheck = { readonly ok: true; readonly event: InboxEvent } | { readonly ok: false; readonly problem: string };

/** Decodes an event file's content (untrusted: user-writable, written by a shell script). */
export function parseInboxEvent(text: string): InboxEventCheck {
  if (text.length > MAX_INBOX_EVENT_BYTES * 2) return { ok: false, problem: 'event file too large' };
  const lines = text.split('\n');
  const header: Record<string, string> = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i]!.replace(/\r$/, '');
    if (line === INBOX_SEPARATOR) break;
    const eq = line.indexOf('=');
    if (eq > 0) header[line.slice(0, eq)] = line.slice(eq + 1);
  }
  const agent = header.agent;
  const event = header.event;
  if (agent === undefined || !isSafeAgentId(agent)) return { ok: false, problem: 'agent missing or unsafe' };
  if (event === undefined || !isHookEvent(event)) return { ok: false, problem: `unknown event "${cleanText(event ?? '', 32)}"` };
  const ppid = /^\d{1,10}$/.test(header.ppid ?? '') ? Number(header.ppid) : undefined;
  const agentPid = /^\d{1,10}$/.test(header.agentpid ?? '') ? Number(header.agentpid) : undefined;
  const ts = /^\d{1,16}$/.test(header.ts ?? '') ? Number(header.ts) : undefined;
  const body = i < lines.length ? lines.slice(i + 1).join('\n').trim() : '';
  let payload: Record<string, unknown> | undefined;
  let truncated = false;
  if (body !== '') {
    try {
      const parsed: unknown = JSON.parse(body);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
    } catch {
      payload = undefined;
      truncated = true;
    }
  }
  const headerSession = header.session !== undefined && isSafeSessionId(header.session) ? header.session : undefined;
  const session = headerSession ?? payloadSessionId(payload) ?? (truncated ? looseSessionId(body) : undefined);
  const headerCwd = header.cwd !== undefined && header.cwd !== '' ? cleanText(header.cwd, 1024) : undefined;
  const cwd = payloadCwd(payload) ?? (truncated ? looseCwd(body) : undefined) ?? (headerCwd !== '' ? headerCwd : undefined);
  return {
    ok: true,
    event: {
      agent,
      event,
      env: pickTerminalEnv(header),
      ...(ppid !== undefined && ppid > 0 ? { ppid } : {}),
      ...(agentPid !== undefined && agentPid > 0 && agentPid < 2 ** 31 ? { agentPid } : {}),
      ...(ts !== undefined ? { ts } : {}),
      ...(session !== undefined ? { session } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
      ...(payload !== undefined ? { payload } : {}),
      ...(truncated ? { truncated: true } : {}),
    },
  };
}

/** Encodes an event in the inbox format (the Node writer `sudocade report`, and tests). */
export function formatInboxEvent(ev: InboxEvent, rawPayload?: string): string {
  const lines = [`agent=${ev.agent}`, `event=${ev.event}`];
  if (ev.ppid !== undefined) lines.push(`ppid=${ev.ppid}`);
  if (ev.agentPid !== undefined) lines.push(`agentpid=${ev.agentPid}`);
  if (ev.ts !== undefined) lines.push(`ts=${Math.floor(ev.ts)}`);
  if (ev.session !== undefined && isSafeSessionId(ev.session)) lines.push(`session=${ev.session}`);
  if (ev.cwd !== undefined && !/[\r\n]/.test(ev.cwd)) lines.push(`cwd=${ev.cwd}`);
  for (const [k, v] of Object.entries(ev.env)) if (typeof v === 'string' && !/[\r\n]/.test(v)) lines.push(`${k}=${v}`);
  lines.push(INBOX_SEPARATOR);
  lines.push(rawPayload ?? (ev.payload !== undefined ? JSON.stringify(ev.payload) : ''));
  return `${lines.join('\n')}\n`;
}

/** The session id in a hook payload (`session_id`), when present and file-safe. */
export function payloadSessionId(payload: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const id = payload?.session_id;
  return typeof id === 'string' && isSafeSessionId(id) ? id : undefined;
}

/** The working directory in a hook payload. */
export function payloadCwd(payload: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const cwd = payload?.cwd;
  return typeof cwd === 'string' && cwd !== '' ? cleanText(cwd, 1024) : undefined;
}

/** What a hook event means for the session (research 06 §5.5). */
export interface HookStateChange {
  readonly state: SessionState;
  readonly waitingFor?: string;
}

/** Notification types (Claude's Notification hook) that mean "needs permission". */
const PERMISSION_NOTIFICATIONS: ReadonlySet<string> = new Set(['permission_prompt']);
/** Notification types that mean "needs input". */
const INPUT_NOTIFICATIONS: ReadonlySet<string> = new Set(['idle_prompt', 'elicitation_dialog', 'agent_needs_input']);

/**
 * Maps a hook event (plus its payload) to the session state it implies, or undefined when the event
 * changes nothing (a 'tool' event while not waiting is still 'working'; the hub decides).
 *
 * - start → idle · prompt → working · tool → working · permission → needs-permission
 * - notify → needs-permission or needs-input by `notification_type` (falling back to the message
 *   text; the exact Claude field name is to be checked against a recorded payload)
 * - stop → done · error → error · interrupt → idle · end → gone
 */
export function hookEventState(event: HookEvent, payload?: Readonly<Record<string, unknown>>): HookStateChange | undefined {
  switch (event) {
    case 'start':
      return { state: 'idle' };
    case 'prompt':
    case 'tool':
      return { state: 'working' };
    case 'permission': {
      const tool = typeof payload?.tool_name === 'string' ? cleanText(payload.tool_name, 60) : undefined;
      return tool !== undefined ? { state: 'needs-permission', waitingFor: `permission to use ${tool}` } : { state: 'needs-permission', waitingFor: 'permission' };
    }
    case 'notify': {
      const type = typeof payload?.notification_type === 'string' ? payload.notification_type : undefined;
      const message = typeof payload?.message === 'string' ? cleanText(payload.message, 200) : undefined;
      const withMessage = (state: SessionState): HookStateChange => (message !== undefined ? { state, waitingFor: message } : { state });
      if (type !== undefined && PERMISSION_NOTIFICATIONS.has(type)) return withMessage('needs-permission');
      if (type !== undefined && INPUT_NOTIFICATIONS.has(type)) return withMessage('needs-input');
      if (message !== undefined && /permission/i.test(message)) return withMessage('needs-permission');
      return message !== undefined ? withMessage('needs-input') : undefined;
    }
    case 'stop':
      return { state: 'done' };
    case 'error':
      return { state: 'error' };
    case 'interrupt':
      return { state: 'idle' };
    case 'end':
      return { state: 'gone' };
  }
}
