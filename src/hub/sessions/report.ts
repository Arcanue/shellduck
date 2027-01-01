/**
 * `sudocade report <agent> <event> [--session <id>]`: the Node hook writer in the sudocade CLI (inbox.ts).
 * The shipped hooks run the plugins' own writers (the POSIX sh `sudocade-report`, and on Windows the
 * Node `sudocade-report.mjs`, which need no sudocade install); this is the same writer for hooks you wire
 * up yourself, and the reference the shims are tested against. Stdin is the hook's JSON. It must be
 * fast, silent and harmless. The rules are the same in all three writers:
 *
 * 1. `SUDOCADE_INTERNAL` set (Sudocade's own AI opponents): exit at once, write nothing.
 * 2. Unknown agent or event: write nothing.
 * 3. Claude: when SUDOCADE_CLAUDE_MOD equals CLAUDE_PID, the Sudocade mod reports this session in-process
 *    (it sets the variable for its own process and the hooks it starts, and clears it when it is
 *    unloaded): write nothing, read nothing (research 06 §2.4).
 * 4. Read stdin, at most INBOX_PAYLOAD_LIMITS[event] bytes and REPORT_STDIN_TIMEOUT_MS.
 * 5. Find the session id: `--session`, the payload's top-level `session_id` (or, from a cut body,
 *    the first top-level one), else the agent's environment (`CLAUDE_CODE_SESSION_ID`,
 *    `CODEX_THREAD_ID`). None: write nothing (the hub could not key it).
 * 6. Permission markers in `pending/<agent>-<id>`: 'permission' sets one; 'tool' (PostToolUse,
 *    which fires after every tool) is written only when a marker exists, and consumes it, because
 *    its one job is to clear a needs-permission state; 'notify' leaves it alone (a notification
 *    about the same prompt must not end it); every other event clears it.
 * 7. Write `inbox/<epoch-s>-<pid>-<agent>-<event>.evt` atomically (a dot temp file, O_EXCL, 0600,
 *    then rename) with `ts=` (ms), `ppid=` (CLAUDE_PID for Claude when set, else the parent),
 *    `session=`, `cwd=`, the whitelisted terminal variables and `minimalHookPayload` (never the
 *    prompt, the tool input or output, or the last message; top-level keys only). Nothing is written
 *    while more than INBOX_LIMITS.writerMaxFiles events wait (no hub has emptied the inbox for a
 *    long while).
 * Every error is swallowed: a full disk only means "no status". The command prints `{}` (nothing
 * for 'permission', so it never answers an allow/deny question) and exits 0 whatever happens.
 * (The Windows `agentpid=` lookup is the .mjs writer's alone: it is the one Codex runs under cmd.exe.)
 */

import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { atomicTempPath, joinPath, type SudocadePaths } from '../contracts/home.js';
import { formatInboxEvent, inboxFileName, INBOX_EVENT_EXT, INBOX_LIMITS, INBOX_PAYLOAD_LIMITS, isHookEvent, isTopLevelAt, looseSessionId, minimalHookPayload, payloadSessionId, REPORT_STDIN_TIMEOUT_MS } from '../contracts/inbox.js';
import { isInternalAgentEnv, isSafeAgentId, isSafeSessionId, pickTerminalEnv, sessionFileName, type AgentId } from '../contracts/sessions.js';
import { cleanUntrustedText } from '../contracts/text.js';
import { unlinkQuiet } from './fsutil.js';

/** What happened (for tests and `--debug`; never printed by the hook). */
export type ReportOutcome = 'written' | 'internal' | 'bad-args' | 'no-session' | 'mod-owns' | 'tool-skipped' | 'inbox-full' | 'failed';

/** What `reportHookEvent` needs (all injected; `src/commands/report.ts` passes the real process). */
export interface ReportDeps {
  readonly paths: SudocadePaths;
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly pid: number;
  readonly ppid: number;
  now(): number;
  /** Reads the hook's stdin: at most `maxBytes` bytes, for at most `timeoutMs`. */
  readStdin(maxBytes: number, timeoutMs: number): Promise<string>;
}

/** The marker file name for a session, or undefined when not file-safe. */
export function pendingMarkerName(agent: AgentId, id: string): string | undefined {
  return sessionFileName(agent, id)?.replace(/\.json$/, '');
}

/** `--session <id>` / `--session=<id>` from the remaining arguments. */
export function sessionArg(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const v = a === '--session' ? args[i + 1] : a.startsWith('--session=') ? a.slice('--session='.length) : undefined;
    if (v !== undefined) return isSafeSessionId(v) ? v : undefined;
  }
  return undefined;
}

/** The session id the agent's own environment names. */
function envSessionId(agent: AgentId, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const v = agent === 'claude' ? env.CLAUDE_CODE_SESSION_ID : agent === 'codex' ? env.CODEX_THREAD_ID : undefined;
  return v !== undefined && isSafeSessionId(v) ? v : undefined;
}

/** The Claude mod reports this session itself: it set SUDOCADE_CLAUDE_MOD to its CLAUDE_PID. */
export function modReportsSession(agent: AgentId, env: Readonly<Record<string, string | undefined>>): boolean {
  const marker = env.SUDOCADE_CLAUDE_MOD;
  return agent === 'claude' && marker !== undefined && marker !== '' && marker === env.CLAUDE_PID;
}

/**
 * True when the first `"<key>":` of a body that is not valid JSON is a top-level key: nothing but the
 * body's own opening brace opens an object or array before it (a tool_input's `cwd` is not the
 * session's). The writers without a JSON parser use the same rule.
 */
export function isTopLevelKey(body: string, key: string): boolean {
  const m = new RegExp(`"${key}"\\s*:`).exec(body);
  return m !== null && isTopLevelAt(body, m.index);
}

/** Records one hook event in the inbox (see the file comment). Never throws. */
export async function reportHookEvent(agent: string, event: string, args: readonly string[], deps: ReportDeps): Promise<ReportOutcome> {
  if (isInternalAgentEnv(deps.env)) return 'internal';
  if (!isSafeAgentId(agent) || !isHookEvent(event)) return 'bad-args';
  if (modReportsSession(agent, deps.env)) return 'mod-owns';
  try {
    const body = await deps.readStdin(INBOX_PAYLOAD_LIMITS[event], REPORT_STDIN_TIMEOUT_MS);
    let payload: Record<string, unknown> | undefined;
    try {
      const parsed: unknown = JSON.parse(body);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
    } catch {
      payload = undefined;
    }
    const cutSession = payload === undefined && isTopLevelKey(body, 'session_id') ? looseSessionId(body) : undefined;
    const session = sessionArg(args) ?? payloadSessionId(payload) ?? cutSession ?? envSessionId(agent, deps.env);
    if (session === undefined) return 'no-session';

    const marker = pendingMarkerName(agent, session);
    const markerPath = marker !== undefined ? joinPath(deps.platform, deps.paths.pending, marker) : undefined;
    if (event === 'tool') {
      // PostToolUse fires after every tool; it matters only after a permission prompt.
      if (markerPath === undefined || !(await exists(markerPath))) return 'tool-skipped';
      await unlinkQuiet(markerPath);
    } else if (event === 'permission') {
      if (markerPath !== undefined) await writeMarker(deps, markerPath);
    } else if (event !== 'notify' && markerPath !== undefined) {
      await unlinkQuiet(markerPath);
    }

    if (await inboxFull(deps)) return 'inbox-full';
    const now = deps.now();
    const claudePid = agent === 'claude' && /^\d{1,10}$/.test(deps.env.CLAUDE_PID ?? '') ? Number(deps.env.CLAUDE_PID) : undefined;
    const ppid = claudePid !== undefined && claudePid > 0 ? claudePid : deps.ppid;
    const cwd = cleanUntrustedText(deps.cwd, 1024);
    const text = formatInboxEvent(
      {
        agent,
        event,
        ts: now,
        session,
        env: pickTerminalEnv(deps.env),
        ...(ppid > 0 ? { ppid } : {}),
        ...(cwd !== '' ? { cwd } : {}),
      },
      JSON.stringify(topLevelPayload(minimalHookPayload(event, body, session), payload, body)),
    );
    const target = joinPath(deps.platform, deps.paths.inbox, inboxFileName(Math.floor(now / 1000), deps.pid, agent, event));
    await writeAtomic(deps, target, text);
    return 'written';
  } catch {
    return 'failed';
  }
}

/** `kept` without the fields a cut-short body had only inside a nested object (session_id stays: it was chosen above). */
function topLevelPayload(kept: Record<string, string>, payload: Record<string, unknown> | undefined, body: string): Record<string, string> {
  if (payload !== undefined) return kept;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(kept)) if (key === 'session_id' || isTopLevelKey(body, key)) out[key] = value;
  return out;
}

/** More events wait in the inbox than a hub would ever need. */
async function inboxFull(deps: ReportDeps): Promise<boolean> {
  try {
    let n = 0;
    for (const name of await fsp.readdir(deps.paths.inbox)) if (name.endsWith(INBOX_EVENT_EXT) && ++n > INBOX_LIMITS.writerMaxFiles) return true;
  } catch {
    return false;
  }
  return false;
}

async function exists(path: string): Promise<boolean> {
  try {
    await fsp.lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function writeMarker(deps: ReportDeps, path: string): Promise<void> {
  await fsp.mkdir(deps.paths.pending, { recursive: true, mode: 0o700 });
  await fsp.writeFile(path, '', { mode: 0o600 });
}

/** The atomic write contract (home.ts AtomicWriter) without fsync: a hook stays in milliseconds. */
async function writeAtomic(deps: ReportDeps, target: string, text: string): Promise<void> {
  await fsp.mkdir(deps.paths.inbox, { recursive: true, mode: 0o700 });
  const temp = atomicTempPath(target, deps.pid, randomBytes(6).toString('hex'));
  try {
    await fsp.writeFile(temp, text, { flag: 'wx', mode: 0o600 });
    await fsp.rename(temp, target);
  } catch (error) {
    await unlinkQuiet(temp);
    throw error;
  }
}

/** A readable byte stream (process.stdin or a test stream). */
export interface StdinLike {
  readonly isTTY?: boolean;
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  on(event: 'end' | 'close', listener: () => void): unknown;
  on(event: 'error', listener: (error: unknown) => void): unknown;
  removeAllListeners(event?: string): unknown;
  resume?(): unknown;
  pause?(): unknown;
  destroy?(): unknown;
}

/**
 * Reads at most `maxBytes` of `stream` within `timeoutMs`. After the cap it keeps draining (and
 * discarding) until the writer closes or the time is up, so the agent never sees a broken pipe. A
 * TTY (someone ran it by hand) reads nothing. Destroys the stream afterwards so the process can exit.
 */
export function readStdinCapped(stream: StdinLike, maxBytes: number, timeoutMs: number): Promise<string> {
  if (stream.isTTY === true) return Promise.resolve('');
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stream.removeAllListeners('data');
      stream.removeAllListeners('end');
      stream.removeAllListeners('close');
      stream.removeAllListeners('error');
      stream.destroy?.();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    stream.on('data', (chunk) => {
      if (total >= maxBytes) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      const keep = buf.subarray(0, maxBytes - total);
      chunks.push(keep);
      total += keep.length;
    });
    stream.on('end', finish);
    stream.on('close', finish);
    stream.on('error', finish);
    stream.resume?.();
  });
}
