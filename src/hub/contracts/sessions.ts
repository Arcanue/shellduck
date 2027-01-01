/**
 * Agent sessions: the record every Claude Code and Codex session leaves in `sessions/`, the states
 * it can be in, the order the hub shows them in, and the rules for merging reports from several
 * sources (synthesis §1 row 7, §3.4 and §4.8; research 06 §4–§5.5 and 07 §2.4, §7.4).
 *
 * One record per session at `sessions/<agent>-<id>.json`, written atomically (home.ts). Writers:
 * - 'mod': the Claude Code mod, in-process (`$.fs.write`). Most precise, so it wins.
 * - 'hook': `sudocade report` and the hub folding `inbox/*.evt` (Codex hooks, Claude fallback hooks).
 * - 'reconcile': the hub's own checks (`claude agents --json`, pid liveness).
 * The hub is the only reader that acts on them; hooks never read them except `sudocade report`'s
 * "a mod record exists, exit at once" shortcut.
 *
 * Privacy: records hold whitelisted terminal variables only (TERMINAL_ENV_KEYS), never the whole
 * environment (it holds tokens), and never transcript paths or prompts.
 */

import type { TieredGlyph } from '../../engine/contracts/index.js';
import { cleanUntrustedText, isSafeArgValue } from './text.js';
import type { Precision, WindowTarget } from './windows.js';

/** Schema version of SessionRecord. */
export const SESSION_RECORD_VERSION = 1;

/** The agent a session belongs to. Plugins may add agents (namespaced ids). */
export type AgentId = 'claude' | 'codex' | (string & {});

/** Session states, in priority order (most urgent first; synthesis §3.4). */
export const SESSION_STATES = Object.freeze(['needs-permission', 'needs-input', 'error', 'done', 'working', 'idle', 'gone'] as const);

/** A session's state. */
export type SessionState = (typeof SESSION_STATES)[number];

/** Who wrote a record (see the file comment). */
export type SessionSourceKind = 'mod' | 'hook' | 'reconcile';

/** Source precedence: a record from a higher source is not overwritten by a lower one (see shouldReplace). */
export const SOURCE_RANK: Readonly<Record<SessionSourceKind, number>> = Object.freeze({ mod: 3, hook: 2, reconcile: 1 });

/**
 * A lower-ranked source may overwrite a higher-ranked record once that record is this old: if the mod
 * stops writing (mods disabled mid-session), the fallback hooks take over.
 */
export const SOURCE_DEFER_MS = 120_000;

/**
 * Terminal variables a record may keep (research 07 §2.2): enough to find the session's window,
 * nothing secret. Writers must copy only these keys.
 */
export const TERMINAL_ENV_KEYS = Object.freeze([
  'TERM',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'LC_TERMINAL',
  '__CFBundleIdentifier',
  'GHOSTTY_SURFACE_ID',
  'ITERM_SESSION_ID',
  'TERM_SESSION_ID',
  'KITTY_WINDOW_ID',
  'KITTY_LISTEN_ON',
  'KITTY_PID',
  'WEZTERM_PANE',
  'WEZTERM_UNIX_SOCKET',
  'ALACRITTY_WINDOW_ID',
  'ALACRITTY_SOCKET',
  'KONSOLE_DBUS_SERVICE',
  'KONSOLE_DBUS_WINDOW',
  'KONSOLE_DBUS_SESSION',
  'GNOME_TERMINAL_SCREEN',
  'WINDOWID',
  'WT_SESSION',
  'WARP_FOCUS_URL',
  'TERMINAL_EMULATOR',
  'TMUX',
  'TMUX_PANE',
  'SSH_CONNECTION',
  'HYPRLAND_INSTANCE_SIGNATURE',
  'WAYLAND_DISPLAY',
  'DISPLAY',
] as const);

/** A whitelisted terminal variable name. */
export type TerminalEnvKey = (typeof TERMINAL_ENV_KEYS)[number];

/** Whitelisted terminal variables of one process. */
export type TerminalEnv = Readonly<Partial<Record<TerminalEnvKey, string>>>;

/** Longest value kept for one terminal variable. */
export const MAX_ENV_VALUE_LENGTH = 512;

/** Copies only the whitelisted, non-empty variables (values cleaned and capped). */
export function pickTerminalEnv(env: Readonly<Record<string, unknown>>): TerminalEnv {
  const out: Partial<Record<TerminalEnvKey, string>> = {};
  for (const key of TERMINAL_ENV_KEYS) {
    const v = env[key];
    if (typeof v === 'string' && v !== '') out[key] = cleanText(v, MAX_ENV_VALUE_LENGTH);
  }
  return out;
}

/**
 * One agent session as the hub knows it. `seq` decides which report is newer: writers set it to
 * their own `Date.now()` at the moment of the event, so a late async hook cannot undo a newer state.
 */
export interface SessionRecord {
  readonly v: 1;
  readonly agent: AgentId;
  /** The agent's session id (hook stdin `session_id`, `CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`). */
  readonly id: string;
  /** Epoch ms of the event this record reflects; newer wins (shouldReplace). */
  readonly seq: number;
  readonly state: SessionState;
  /** Epoch ms when the session entered `state` (unchanged while the state repeats). */
  readonly since: number;
  /** The session's working directory. */
  readonly cwd: string;
  /** A short title (Claude's session title, the project name, or the first prompt's words). */
  readonly title?: string;
  /** What it waits for ("permission to run Bash: npm test"), for needs-* states. */
  readonly waitingFor?: string;
  /** The agent's pid (Claude: CLAUDE_PID; Codex: the first `codex` ancestor of the hook). */
  readonly agentPid?: number;
  /** The agent's start time (`ps -o lstart=` or `/proc/<pid>/stat` field 22), guarding pid reuse. */
  readonly agentStart?: string;
  /** The agent's controlling tty, resolved by the hub (`/dev/ttys004`). */
  readonly tty?: string;
  /** The raw `$PPID` a sh hook saw, for the hub's parent walk. */
  readonly hookPpid?: number;
  /**
   * The agent pid a hook writer resolved itself (`agentpid=`, inbox.ts; the win32 writer, whose
   * `$PPID` is a short-lived cmd.exe). Unverified: the hub adopts it as `agentPid` only after the
   * process checks out (named like the agent, never a shell, not started after the hook).
   */
  readonly hookAgentPid?: number;
  readonly env: TerminalEnv;
  /** A cached window target from an earlier jump (windows.ts). */
  readonly target?: WindowTarget;
  readonly source: SessionSourceKind;
}

/** A record plus the hub's view state for it (never written to the record file). */
export interface SessionView {
  /** `sessionKey(agent, id)`. */
  readonly key: string;
  readonly record: SessionRecord;
  /** The state shown: 'done' turns into 'idle' once seen or after SESSION_TIMING.doneToIdleMs. */
  readonly shown: SessionState;
  /** The user visited it since it became done or needs-*. */
  readonly seen: boolean;
  /** Hidden by the user (`x` in Sessions) until its state changes. */
  readonly hidden: boolean;
  /** Precision the last jump reached, or what its terminal promises before any jump. */
  readonly precision?: Precision;
}

/** Hub timing rules for sessions (research 06 §4.2, 07 §7.4). */
export const SESSION_TIMING = Object.freeze({
  /** Rescan `sessions/` and `inbox/` even without a watch event. */
  rescanMs: 2_000,
  /** `claude agents --json` reconciliation, only while sessions are visible. */
  reconcileMs: 3_000,
  /** 'done' shows as 'idle' this long after it happened, even if never visited. */
  doneToIdleMs: 15 * 60_000,
  /** 'gone' sessions are hidden after this long and their files deleted. */
  goneHideMs: 10 * 60_000,
  /** Records not updated for this long are dropped on start unless their pid is alive. */
  staleMs: 12 * 60 * 60_000,
  /**
   * A session whose agent pid the hub never found (a Windows Codex hook whose parent was a
   * short-lived cmd.exe, an older writer) cannot be checked for liveness: it becomes gone after this
   * long without an event instead of lingering for `staleMs`. Background sessions (no process) are
   * left to `claude agents`.
   */
  pidlessStaleMs: 2 * 60 * 60_000,
});

/** File-safe session id: what agents actually use (UUIDs, thread ids). */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** File-safe agent id: kebab-case, optionally namespaced with dots. */
const SAFE_AGENT = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*$/;

/** True when `id` can be part of a file name. */
export function isSafeSessionId(id: string): boolean {
  return SAFE_ID.test(id) && !id.includes('..');
}

/** True when `agent` can be part of a file name. */
export function isSafeAgentId(agent: string): boolean {
  return SAFE_AGENT.test(agent) && agent.length <= 32;
}

/** The registry key and file stem: `<agent>-<id>`. */
export function sessionKey(agent: AgentId, id: string): string {
  return `${agent}-${id}`;
}

/** The record's file name, or undefined when agent or id is unsafe. */
export function sessionFileName(agent: AgentId, id: string): string | undefined {
  return isSafeAgentId(agent) && isSafeSessionId(id) ? `${sessionKey(agent, id)}.json` : undefined;
}

/** Needs the user: permission or input. */
export function needsYou(state: SessionState): boolean {
  return state === 'needs-permission' || state === 'needs-input';
}

/**
 * Whether `incoming` should replace `existing` for the same session:
 * - an older or equal `seq` never replaces;
 * - 'gone' always replaces (liveness is authoritative);
 * - a lower-ranked source replaces only when the existing record is SOURCE_DEFER_MS older.
 */
export function shouldReplace(existing: SessionRecord | undefined, incoming: SessionRecord): boolean {
  if (existing === undefined) return true;
  if (incoming.seq <= existing.seq) return false;
  if (incoming.state === 'gone') return true;
  if (SOURCE_RANK[incoming.source] >= SOURCE_RANK[existing.source]) return true;
  return incoming.seq - existing.seq >= SOURCE_DEFER_MS;
}

/**
 * Merges an accepted report into the existing record: keeps `since` while the state repeats, and
 * keeps fields the new report lacks (tty, pid, target, title) so a terse hook does not erase what a
 * richer source learned.
 */
export function mergeRecord(existing: SessionRecord | undefined, incoming: SessionRecord): SessionRecord {
  if (existing === undefined) return incoming;
  const sameState = existing.state === incoming.state;
  const title = incoming.title ?? existing.title;
  const tty = incoming.tty ?? existing.tty;
  const agentPid = incoming.agentPid ?? existing.agentPid;
  const agentStart = incoming.agentStart ?? existing.agentStart;
  const target = incoming.target ?? existing.target;
  const hookPpid = incoming.hookPpid ?? existing.hookPpid;
  const hookAgentPid = incoming.hookAgentPid ?? existing.hookAgentPid;
  // What a session waits for belongs to its current needs-* state only.
  const waitingFor = needsYou(incoming.state) ? (incoming.waitingFor ?? (sameState ? existing.waitingFor : undefined)) : undefined;
  return {
    v: 1,
    agent: incoming.agent,
    id: incoming.id,
    seq: incoming.seq,
    state: incoming.state,
    since: sameState ? existing.since : incoming.since,
    cwd: incoming.cwd !== '' ? incoming.cwd : existing.cwd,
    env: Object.keys(incoming.env).length > 0 ? incoming.env : existing.env,
    source: incoming.source,
    ...(title !== undefined ? { title } : {}),
    ...(waitingFor !== undefined ? { waitingFor } : {}),
    ...(tty !== undefined ? { tty } : {}),
    ...(agentPid !== undefined ? { agentPid } : {}),
    ...(agentStart !== undefined ? { agentStart } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(hookPpid !== undefined ? { hookPpid } : {}),
    ...(hookAgentPid !== undefined ? { hookAgentPid } : {}),
  };
}

/** The state to show, given view state and time. */
export function shownState(record: SessionRecord, seen: boolean, now: number): SessionState {
  if (record.state === 'done' && (seen || now - record.since >= SESSION_TIMING.doneToIdleMs)) return 'idle';
  return record.state;
}

/** Sort rank of a shown state (lower = more urgent). */
export function sessionRank(state: SessionState): number {
  return SESSION_STATES.indexOf(state);
}

/**
 * Display order: by rank; within needs-*, error and done the longest-waiting first (it has blocked
 * longest); within working and idle the most recently active first; then by key for stability.
 */
export function compareSessions(a: Pick<SessionView, 'key' | 'shown' | 'record'>, b: Pick<SessionView, 'key' | 'shown' | 'record'>): number {
  const r = sessionRank(a.shown) - sessionRank(b.shown);
  if (r !== 0) return r;
  const waiting = sessionRank(a.shown) <= sessionRank('done');
  const t = waiting ? a.record.since - b.record.since : b.record.since - a.record.since;
  return t !== 0 ? t : a.key.localeCompare(b.key);
}

/** Session counts for the header strip and `sudocade status`. */
export type SessionCounts = Readonly<Record<SessionState, number>> & {
  /** needs-permission + needs-input. */
  readonly needsYou: number;
  /** Every session that is not gone. */
  readonly total: number;
};

/** Counts the shown states of `views` (hidden ones included; gone ones not in `total`). */
export function countSessions(views: readonly Pick<SessionView, 'shown'>[]): SessionCounts {
  const counts: Record<SessionState, number> = { 'needs-permission': 0, 'needs-input': 0, error: 0, done: 0, working: 0, idle: 0, gone: 0 };
  for (const v of views) counts[v.shown]++;
  return { ...counts, needsYou: counts['needs-permission'] + counts['needs-input'], total: views.length - counts.gone };
}

/** State markers (synthesis §4.1 and report 03 §4.9): ▲ needs you · ✕ error · ◆ done · ● working · ○ idle. */
export const SESSION_STATE_GLYPHS: Readonly<Record<SessionState, TieredGlyph>> = Object.freeze({
  'needs-permission': Object.freeze({ g0: '!', g1: '▲' }),
  'needs-input': Object.freeze({ g0: '!', g1: '▲' }),
  error: Object.freeze({ g0: 'x', g1: '✕' }),
  done: Object.freeze({ g0: '+', g1: '◆' }),
  working: Object.freeze({ g0: '*', g1: '●' }),
  idle: Object.freeze({ g0: 'o', g1: '○' }),
  gone: Object.freeze({ g0: '.', g1: '·' }),
});

/** Short words for each state. */
export const SESSION_STATE_LABELS: Readonly<Record<SessionState, string>> = Object.freeze({
  'needs-permission': 'needs permission',
  'needs-input': 'needs input',
  error: 'error',
  done: 'done',
  working: 'working',
  idle: 'idle',
  gone: 'gone',
});

/** The project name shown for a session: the last segment of its cwd. */
export function projectName(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, '');
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return trimmed.slice(i + 1) || trimmed || cwd.slice(0, 1) || '?';
}

/**
 * Strips control characters (escape sequences included), bidi overrides and other invisible
 * characters, and caps the length in code points (text.ts `cleanUntrustedText`).
 */
export function cleanText(text: string, max: number): string {
  return cleanUntrustedText(text, max);
}

// ─── Values that reach other programs ────────────────────────────────────────────────────────────

/**
 * Known formats of the terminal variables window adapters pass to other programs. A record is
 * untrusted (any process of the user can write `sessions/`), so an adapter never passes a value it
 * did not check with `terminalEnvArg`. Keys without a format here only get the generic check.
 */
export const TERMINAL_ENV_FORMATS: Readonly<Partial<Record<TerminalEnvKey, RegExp>>> = Object.freeze({
  TMUX_PANE: /^%\d{1,9}$/,
  KITTY_WINDOW_ID: /^\d{1,9}$/,
  KITTY_PID: /^\d{1,10}$/,
  WEZTERM_PANE: /^\d{1,9}$/,
  ALACRITTY_WINDOW_ID: /^\d{1,20}$/,
  WINDOWID: /^\d{1,20}$/,
  GHOSTTY_SURFACE_ID: /^0x[0-9a-fA-F]{1,16}$/,
  KONSOLE_DBUS_SESSION: /^\/Sessions\/\d{1,6}$/,
  KONSOLE_DBUS_WINDOW: /^\/Windows\/\d{1,6}$/,
  // Handed to `open`: only Warp's own scheme (warp, warppreview…) and a session id.
  WARP_FOCUS_URL: /^warp[a-z]{0,16}:\/\/session\/[0-9a-f]{32}$/,
  TERMINAL_EMULATOR: /^[\w.+-]{1,64}$/,
});

/**
 * The value of `key` in `env` when it is safe to pass as one argument: it matches the key's known
 * format (TERMINAL_ENV_FORMATS), or, for keys without one, passes `isSafeArgValue` (no leading '-',
 * no controls). Undefined otherwise: the adapter then skips that handle.
 */
export function terminalEnvArg(env: TerminalEnv, key: TerminalEnvKey): string | undefined {
  const v = env[key];
  if (v === undefined) return undefined;
  const format = TERMINAL_ENV_FORMATS[key];
  if (format !== undefined) return format.test(v) ? v : undefined;
  return isSafeArgValue(v) ? v : undefined;
}

/** A controlling tty path the hub may pass on (`/dev/ttys004`, `/dev/pts/3`, `/dev/tty1`). */
export function isSafeTtyPath(tty: string): boolean {
  return /^\/dev\/(?:ttys?\d{1,4}|pts\/\d{1,6}|tty[A-Za-z0-9]{1,8})$/.test(tty);
}

/**
 * A `ps` tty column ("ttys004", "pts/3", "/dev/pts/3") as a safe device path; undefined for no
 * terminal ("??", "?", "-") and for anything isSafeTtyPath refuses. The one tty reading the hub's ps
 * parsers share (sessions liveness, window procinfo).
 */
export function normalizeTty(raw: string): string | undefined {
  const t = raw.trim();
  if (t === '' || /^[?-]+$/.test(t)) return undefined;
  const path = t.startsWith('/dev/') ? t : `/dev/${t}`;
  return isSafeTtyPath(path) ? path : undefined;
}

/**
 * Set to '1' in the environment of every agent process Sudocade starts itself (AI opponents, synthesis
 * §3.6). Every status writer (the sh shim, `sudocade report`, the mod) exits at once without writing when
 * it is set, so the hub never lists its own opponents as sessions.
 */
export const SUDOCADE_INTERNAL_ENV = 'SUDOCADE_INTERNAL';

/** The legacy claude-game marker on its own `claude -p` children (an older install may still set only this). */
export const LEGACY_INTERNAL_ENV = 'CLAUDE_GAME_INTERNAL';

/** True when a status writer must stay silent (SUDOCADE_INTERNAL_ENV, or the legacy LEGACY_INTERNAL_ENV, is set). */
export function isInternalAgentEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  const on = (v: string | undefined): boolean => v !== undefined && v !== '' && v !== '0';
  return on(env[SUDOCADE_INTERNAL_ENV]) || on(env[LEGACY_INTERNAL_ENV]);
}

/** Field caps applied by validateSessionRecord. */
export const SESSION_FIELD_LIMITS = Object.freeze({ title: 200, cwd: 1024, waitingFor: 200, tty: 64, agentStart: 64, targetId: 512 });

/** The outcome of validating a record read from disk or sent by a client. */
export type SessionRecordCheck = { readonly ok: true; readonly record: SessionRecord } | { readonly ok: false; readonly problems: readonly string[] };

/**
 * Validates and cleans an untrusted record (files are user-writable; a hook may be buggy). Strings
 * are stripped of control characters and capped, unknown env keys are dropped, unknown fields are
 * ignored. A record whose version is newer than SESSION_RECORD_VERSION is refused.
 */
export function validateSessionRecord(input: unknown): SessionRecordCheck {
  const problems: string[] = [];
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { ok: false, problems: ['not an object'] };
  const o = input as Record<string, unknown>;
  if (o.v !== SESSION_RECORD_VERSION) problems.push(`v must be ${SESSION_RECORD_VERSION}`);
  const agent = typeof o.agent === 'string' && isSafeAgentId(o.agent) ? o.agent : undefined;
  if (agent === undefined) problems.push('agent is missing or unsafe');
  const id = typeof o.id === 'string' && isSafeSessionId(o.id) ? o.id : undefined;
  if (id === undefined) problems.push('id is missing or unsafe');
  const state = typeof o.state === 'string' && (SESSION_STATES as readonly string[]).includes(o.state) ? (o.state as SessionState) : undefined;
  if (state === undefined) problems.push('state is not a session state');
  const source = o.source === 'mod' || o.source === 'hook' || o.source === 'reconcile' ? o.source : undefined;
  if (source === undefined) problems.push("source must be 'mod', 'hook' or 'reconcile'");
  const seq = finiteNonNegative(o.seq);
  if (seq === undefined) problems.push('seq must be a non-negative number');
  const since = finiteNonNegative(o.since) ?? seq;
  if (typeof o.cwd !== 'string') problems.push('cwd must be a string');
  if (problems.length > 0 || agent === undefined || id === undefined || state === undefined || source === undefined || seq === undefined || since === undefined) {
    return { ok: false, problems };
  }
  const L = SESSION_FIELD_LIMITS;
  const optText = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() !== '' ? cleanText(v, max) : undefined);
  const title = optText(o.title, L.title);
  const waitingFor = optText(o.waitingFor, L.waitingFor);
  const tty = optText(o.tty, L.tty);
  const agentStart = optText(o.agentStart, L.agentStart);
  const agentPid = positiveInt(o.agentPid);
  const hookPpid = positiveInt(o.hookPpid);
  const hookAgentPid = positiveInt(o.hookAgentPid);
  const target = validTarget(o.target);
  const env = o.env !== null && typeof o.env === 'object' && !Array.isArray(o.env) ? pickTerminalEnv(o.env as Record<string, unknown>) : {};
  const record: SessionRecord = {
    v: 1,
    agent,
    id,
    seq,
    state,
    since,
    cwd: cleanText(o.cwd as string, L.cwd),
    env,
    source,
    ...(title !== undefined ? { title } : {}),
    ...(waitingFor !== undefined ? { waitingFor } : {}),
    ...(tty !== undefined ? { tty } : {}),
    ...(agentStart !== undefined ? { agentStart } : {}),
    ...(agentPid !== undefined ? { agentPid } : {}),
    ...(hookPpid !== undefined ? { hookPpid } : {}),
    ...(hookAgentPid !== undefined ? { hookAgentPid } : {}),
    ...(target !== undefined ? { target } : {}),
  };
  return { ok: true, record };
}

function finiteNonNegative(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function positiveInt(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 2 ** 31 ? v : undefined;
}

const PRECISION_SET: ReadonlySet<string> = new Set(['exact', 'tab', 'window', 'app', 'none']);

function validTarget(v: unknown): WindowTarget | undefined {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const t = v as Record<string, unknown>;
  if (typeof t.kind !== 'string' || typeof t.id !== 'string' || typeof t.precision !== 'string' || !PRECISION_SET.has(t.precision)) return undefined;
  const kind = cleanText(t.kind, 32);
  const id = cleanText(t.id, SESSION_FIELD_LIMITS.targetId);
  if (kind === '' || id === '') return undefined;
  return {
    kind,
    id,
    precision: t.precision as Precision,
    ...(typeof t.adapter === 'string' ? { adapter: cleanText(t.adapter, 64) } : {}),
    ...(typeof t.app === 'string' ? { app: cleanText(t.app, 128) } : {}),
    ...(finiteNonNegative(t.resolvedAt) !== undefined ? { resolvedAt: t.resolvedAt as number } : {}),
  };
}
